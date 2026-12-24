// Fronta odesílání do panelů, které nejsou všechny vidět najednou.
//
// Na desktopu v režimu více panelů běží odesílání paralelně jako
// dřív. Na mobilu (jeden panel přes celou obrazovku, ostatní
// nativní WebView na pozadí) a na desktopu v režimu tabs ale
// paralelní odeslání do panelů na pozadí selhává: injekční skript
// se v právě se načítající / skryté stránce do časového limitu
// nevrátí a syntetický Enter/klik na panel na pozadí nedorazí
// (živý log 1.5.15, 24. 12. 2026: z 9 AI se odeslaly jen 2).
// Proto se v těchto režimech odesílá sekvenčně a každý cílový
// panel se před navigací/vyplněním/odesláním přivede dopředu.
//
// Čistý modul bez DOM: sdílí ho desktop i mobil (kopie přes
// mobile/scripts/sync-www.mjs) a test scripts/sendqueue.test.mjs
// ho načítá v Node. Čtení odpovědí (capture) frontou neprochází,
// takže čekání na odpověď frontu neblokuje.
(function (global) {
  'use strict';

  // options:
  // - needsFront(): true, když je vidět jen jeden panel (mobil/tabs)
  // - bringToFront(svc): ukázat panel v popředí
  // - clearFront(): po posledním odeslání fronty uvolnit popředí
  // - settle(svc): volitelné krátké ustálení po přepnutí dopředu
  function createSendQueue(options) {
    const { needsFront, bringToFront, clearFront, settle } = options;
    let chain = Promise.resolve();
    // Počet úloh ve frontě (čekajících i běžící). Paralelní
    // odeslání mimo frontu se nepočítá.
    let depth = 0;
    // Běžící úloha fronty; slouží k detekci vnořeného enqueue.
    let running = null;
    // true jen během synchronního volání těla úlohy: enqueue
    // zavolané přímo z úlohy (před prvním await) je vnořené a
    // nesmí čekat na vlastní rodičovskou úlohu (deadlock).
    let inTaskSync = false;

    // Vnořené odeslání z běžící úlohy: rodič už drží slot fronty
    // i popředí, takže vnitřní úloha běží hned (po přivedení
    // svého panelu dopředu) a po ní se popředí vrátí rodiči.
    // Vnoření po await rodiče synchronní detekce nepozná; pro
    // něj dostává každá úloha jako argument právě tuhle funkci
    // (task(enqueueInner)) a má ji použít místo vnějšího enqueue.
    async function enqueueInner(svc, task) {
      const parent = running;
      if (!parent) return enqueue(svc, task);
      let brought = false;
      try {
        if (needsFront()) {
          bringToFront(svc);
          brought = true;
          if (settle) await settle(svc);
        }
        return await task(enqueueInner);
      } finally {
        if (brought && parent.svc && parent.svc !== svc) {
          try { bringToFront(parent.svc); } catch { /* popředí vrátí clearFront */ }
        }
      }
    }

    function enqueue(svc, task) {
      if (running && inTaskSync) return enqueueInner(svc, task);
      // Mimo frontu jen když popředí není potřeba A fronta je
      // prázdná: přepnutí tabs -> toggle během čekání nesmí
      // novým odesláním přeskočit už zařazené úlohy.
      if (!needsFront() && depth === 0) return task(enqueueInner);
      depth++;
      const run = async () => {
        const slot = { svc };
        running = slot;
        try {
          // Režim se mohl během čekání přepnout (tabs -> toggle):
          // úloha zůstává v pořadí fronty, ale panel už se
          // násilně nepřivádí dopředu.
          if (needsFront()) {
            bringToFront(svc);
            if (settle) await settle(svc);
          }
          inTaskSync = true;
          let result;
          try {
            result = task(enqueueInner);
          } finally {
            inTaskSync = false;
          }
          return await result;
        } finally {
          if (running === slot) running = null;
          // Popředí uvolnit až po posledním odeslání ve frontě,
          // jinak by mezi panely problikával composer overlay.
          // finally: výjimka v bringToFront/settle/úloze nesmí
          // nechat sendFront viset navždy.
          if (depth <= 1 && clearFront) {
            try { clearFront(); } catch { /* uvolnění nesmí maskovat výsledek */ }
          }
        }
      };
      const result = chain.then(run, run);
      // Fronta pokračuje i po selhání jednoho odeslání.
      chain = result.then(() => {}, () => {});
      return result.finally(() => { depth--; });
    }

    return enqueue;
  }

  const api = { createSendQueue };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PolyMindSendQueue = api;
})(typeof window !== 'undefined' ? window : globalThis);
