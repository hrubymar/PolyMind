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
    let depth = 0;

    return function enqueue(svc, task) {
      if (!needsFront()) return task();
      depth++;
      const run = async () => {
        bringToFront(svc);
        if (settle) await settle(svc);
        try {
          return await task();
        } finally {
          // Popředí uvolnit až po posledním odeslání ve frontě,
          // jinak by mezi panely problikával composer overlay.
          if (depth <= 1 && clearFront) clearFront();
        }
      };
      const result = chain.then(run, run);
      // Fronta pokračuje i po selhání jednoho odeslání.
      chain = result.then(() => {}, () => {});
      return result.finally(() => { depth--; });
    };
  }

  const api = { createSendQueue };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PolyMindSendQueue = api;
})(typeof window !== 'undefined' ? window : globalThis);
