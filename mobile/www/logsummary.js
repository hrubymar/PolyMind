// Diagnostický souhrn z polymind.log (Nastavení → Obecné → Diagnostika).
//
// Čistý parser bez DOM: sdílí ho desktop (Electron) i mobil
// (Capacitor, kopie přes mobile/scripts/sync-www.mjs) a test
// scripts/logsummary.test.mjs ho načítá v Node.
//
// Dva formáty logu v praxi:
// - desktop: JSON řádky {"at":ISO,"level":…,"event":…,…} (main.js)
// - mobil:   "YYYY-MM-DD HH:mm:ss [level] event {JSON data}"
//            (nativní pluginy Android/iOS)
// Souhrn nikdy nepřenáší texty promptů ani odpovědí: z logu bere
// jen časy, názvy AI, kola, délky a příznaky selhání. Pole jako
// preview/topicPreview/promptPreview/detail/url se záměrně ignorují.
(function (global) {
  'use strict';

  // Odpověď zachycená jen jako nadpis: v reálném logu debaty
  // Kimi K3 + DeepSeek (2026-12-20) měla Kimi opakovaně 1 blok
  // o 65–97 znacích, zatímco celé odpovědi měly 13–21 bloků a
  // tisíce znaků. 1 blok do 160 znaků proto označujeme jako
  // pravděpodobně jen nadpis.
  const HEADING_ONLY_MAX_LENGTH = 160;
  const MAX_TIMELINE_LINES = 200;
  const MAX_STUCK_LINES = 20;

  const DEFAULT_LABELS = {
    title: 'PolyMind diagnostic summary',
    noEvents: 'No sending, relay or arbiter events found in the log.',
    appStart: 'app start',
    relayStart: 'relay start',
    relayDone: 'relay done',
    relayCancelled: 'relay cancelled',
    relayFailed: 'relay failed',
    arbiterStart: 'arbiter start',
    arbiterDone: 'arbiter done',
    arbiterCancelled: 'arbiter cancelled',
    arbiterBlocked: 'arbiter blocked',
    arbiterFailed: 'arbiter failed',
    turn: 'turn',
    round: 'rounds',
    step: 'step',
    sendOk: 'sent',
    sendFailed: 'SEND FAILED',
    injectFailed: 'FILL FAILED',
    capture: 'answer captured',
    captureFailed: 'CAPTURE FAILED (timeout)',
    headingOnly: 'probably heading only',
    blocks: 'blocks',
    chars: 'chars',
    wait: 'wait',
    promptChars: 'prompt',
    topicChars: 'topic',
    taskChars: 'task',
    handover: 'conversation hand-over',
    stuck: 'Where it got stuck',
    stuckTurn: 'turn',
    omitted: 'older events omitted',
    truncated: 'Only the end of the log was read; the beginning is missing.',
    styleChain: 'chain',
    styleDebate: 'debate',
    panelLoad: 'Panel loading: avg {avg} s, max {max} s ({count} loads)',
  };

  function parseLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
      try {
        const entry = JSON.parse(trimmed);
        if (entry && typeof entry.event === 'string') return entry;
      } catch { /* poškozený řádek přeskočit */ }
      return null;
    }
    const match = trimmed.match(
      /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) \[(\w+)\] (\S+)(?: (.*))?$/);
    if (!match) return null;
    let data = {};
    if (match[5]) {
      try { data = JSON.parse(match[5]) || {}; } catch { data = {}; }
    }
    return {
      ...data,
      at: `${match[1]} ${match[2]}`,
      level: match[3],
      event: match[4],
    };
  }

  function formatTime(at) {
    if (!at) return '--:--:--';
    const text = String(at);
    // Mobilní formát je už lokální "YYYY-MM-DD HH:mm:ss".
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return text;
    const date = new Date(text);
    if (Number.isNaN(date.getTime())) return text.slice(0, 19);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-` +
      `${pad(date.getDate())} ${pad(date.getHours())}:` +
      `${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function isHeadingOnly(entry) {
    return entry.blocks === 1 &&
      typeof entry.length === 'number' &&
      entry.length <= HEADING_ONLY_MAX_LENGTH;
  }

  // labels: překlady z i18n (chybějící se doplní anglicky),
  // names: id AI -> zobrazovaný název, truncated: log byl oříznutý.
  function buildLogSummary(text, options = {}) {
    const labels = { ...DEFAULT_LABELS, ...(options.labels || {}) };
    const names = options.names || {};
    const name = (id) => names[id] || id || '?';
    const entries = String(text || '').split('\n')
      .map(parseLine).filter(Boolean);

    const lines = [];
    const stuck = [];
    // Deduplikace „Kde se to zaseklo“: stejné selhání (AI + kolo
    // + druh) se v logu může opakovat (retry, relay-failed po
    // capture-failed) a souhrn ho nemá vypisovat víckrát.
    const stuckKeys = new Set();
    const addStuck = (entry, service, kind, generic = false) => {
      const stuckTurn = inRelay ? turn : 0;
      // Generické relay/arbiter selhání po konkrétním selhání
      // téhož kola je jen jeho důsledek, ne další zaseknutí.
      if (generic && stuck.some((item) => item.service === service &&
          item.turn === stuckTurn)) return;
      const key = `${service}|${stuckTurn}|${kind}`;
      if (stuckKeys.has(key)) return;
      stuckKeys.add(key);
      stuck.push({ entry, service, turn: stuckTurn, kind });
    };
    // Doba načítání panelů průběžně (count/sum/max), ne pole:
    // dlouhý log by jinak držel tisíce čísel a Math.max(...pole)
    // umí přetéct zásobník argumentů.
    let loadCount = 0;
    let loadSum = 0;
    let loadMax = 0;
    let turn = 0;
    let inRelay = false;

    const push = (entry, body) => {
      lines.push(`${formatTime(entry.at)}  ${body}`);
    };
    const turnTag = () => (inRelay && turn > 0
      ? ` [${labels.turn} ${turn}]` : '');

    for (const entry of entries) {
      switch (entry.event) {
        case 'app-start':
          // Nový start aplikace ukončuje i případnou nedokončenou
          // štafetu z předchozího běhu; další události nesmí
          // dostat staré číslo kola.
          inRelay = false;
          turn = 0;
          push(entry, `${labels.appStart}` +
            (entry.version ? ` ${entry.version}` : '') +
            (entry.platform ? ` (${entry.platform})` : ''));
          break;
        case 'relay-start': {
          inRelay = true;
          turn = 0;
          const style = entry.style === 'debate'
            ? labels.styleDebate : labels.styleChain;
          const services = Array.isArray(entry.services)
            ? entry.services.map(name).join(', ') : '';
          push(entry, `${labels.relayStart}: ${style}` +
            (entry.rounds ? `, ${entry.rounds} ${labels.round}` : '') +
            (services ? ` — ${services}` : '') +
            (typeof entry.topicLength === 'number'
              ? ` (${labels.topicChars} ${entry.topicLength} ${labels.chars})`
              : ''));
          break;
        }
        case 'relay-turn':
          turn += 1;
          push(entry, `${labels.turn} ${turn}: ${name(entry.service)}` +
            (entry.step ? ` (${labels.step}: ${entry.step})` : '') +
            (typeof entry.promptLength === 'number'
              ? `, ${labels.promptChars} ${entry.promptLength} ${labels.chars}`
              : ''));
          break;
        case 'send-result': {
          const via = entry.via ? `, ${entry.via}` : '';
          if (entry.ok) {
            push(entry, `${name(entry.service)}: ${labels.sendOk}${via}` +
              turnTag());
          } else {
            push(entry, `${name(entry.service)}: ${labels.sendFailed}` +
              `${via}${turnTag()}`);
            addStuck(entry, entry.service, labels.sendFailed);
          }
          break;
        }
        case 'inject-failed':
          push(entry, `${name(entry.service)}: ${labels.injectFailed}` +
            turnTag());
          addStuck(entry, entry.service, labels.injectFailed);
          break;
        case 'relay-capture': {
          const heading = isHeadingOnly(entry);
          // Chybějící délky/bloky v logu se vynechají, ne
          // vypíšou jako „undefined“.
          const size = [
            typeof entry.length === 'number'
              ? `${entry.length} ${labels.chars}` : '',
            typeof entry.blocks === 'number'
              ? `${entry.blocks} ${labels.blocks}` : '',
          ].filter(Boolean).join(', ');
          push(entry, `${name(entry.service)}: ${labels.capture}` +
            (size ? ` ${size}` : '') +
            (typeof entry.waitMs === 'number'
              ? `, ${labels.wait} ${Math.round(entry.waitMs / 1000)} s` : '') +
            (heading ? ` ⚠ ${labels.headingOnly}` : '') + turnTag());
          break;
        }
        case 'relay-capture-failed':
          push(entry, `${name(entry.service)}: ${labels.captureFailed}` +
            (typeof entry.waitMs === 'number'
              ? `, ${labels.wait} ${Math.round(entry.waitMs / 1000)} s` : '') +
            (typeof entry.lastLength === 'number'
              ? `, ${entry.lastLength} ${labels.chars}` : '') + turnTag());
          addStuck(entry, entry.service, labels.captureFailed);
          break;
        case 'relay-done':
          push(entry, labels.relayDone);
          inRelay = false;
          break;
        case 'relay-cancelled':
          push(entry, labels.relayCancelled);
          inRelay = false;
          break;
        case 'relay-failed':
          push(entry, `${labels.relayFailed} ✗ ${name(entry.service)}` +
            turnTag());
          addStuck(entry, entry.service, labels.relayFailed, true);
          inRelay = false;
          break;
        case 'arbiter-start': {
          const contestants = Array.isArray(entry.contestants)
            ? entry.contestants.map(name).join(', ') : '';
          push(entry, `${labels.arbiterStart}: ${name(entry.arbiter)}` +
            (contestants ? ` ← ${contestants}` : '') +
            (typeof entry.taskLength === 'number'
              ? ` (${labels.taskChars} ${entry.taskLength} ${labels.chars})`
              : ''));
          break;
        }
        case 'arbiter-done':
          push(entry, labels.arbiterDone +
            (typeof entry.verdictMs === 'number'
              ? ` (${Math.round(entry.verdictMs / 1000)} s)` : ''));
          break;
        case 'arbiter-cancelled':
          push(entry, labels.arbiterCancelled);
          break;
        case 'arbiter-blocked':
          push(entry, labels.arbiterBlocked);
          break;
        case 'arbiter-failed':
          push(entry, `${labels.arbiterFailed} ✗ ${name(entry.service)}`);
          addStuck(entry, entry.service, labels.arbiterFailed, true);
          break;
        case 'continue-extract':
          push(entry, `${labels.handover}: ${name(entry.from)} → ` +
            `${name(entry.to)}` +
            (typeof entry.length === 'number'
              ? ` (${entry.length} ${labels.chars})` : ''));
          break;
        case 'panel-load-ms':
          if (typeof entry.ms === 'number' && entry.ms >= 0) {
            loadCount++;
            loadSum += entry.ms;
            if (entry.ms > loadMax) loadMax = entry.ms;
          }
          break;
        default:
          break;
      }
    }

    const out = [labels.title, ''];
    if (options.truncated) out.push(`⚠ ${labels.truncated}`, '');
    if (loadCount) {
      const avg = loadSum / loadCount;
      out.push(labels.panelLoad
        .replace('{avg}', (avg / 1000).toFixed(1))
        .replace('{max}', (loadMax / 1000).toFixed(1))
        .replace('{count}', String(loadCount)), '');
    }
    if (!lines.length) {
      out.push(labels.noEvents);
      return out.join('\n');
    }
    if (lines.length > MAX_TIMELINE_LINES) {
      out.push(`… ${lines.length - MAX_TIMELINE_LINES} ${labels.omitted}`);
      out.push(...lines.slice(-MAX_TIMELINE_LINES));
    } else {
      out.push(...lines);
    }
    if (stuck.length) {
      out.push('', `${labels.stuck}:`);
      for (const item of stuck.slice(-MAX_STUCK_LINES)) {
        out.push(`- ${formatTime(item.entry.at)} ${name(item.service)}` +
          (item.turn ? `, ${labels.stuckTurn} ${item.turn}` : '') +
          `: ${item.kind}`);
      }
      if (stuck.length > MAX_STUCK_LINES) {
        out.push(`… ${stuck.length - MAX_STUCK_LINES} ${labels.omitted}`);
      }
    }
    return out.join('\n');
  }

  const api = { buildLogSummary, parseLine, isHeadingOnly,
    HEADING_ONLY_MAX_LENGTH, MAX_STUCK_LINES };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PolyMindLogSummary = api;
})(typeof window !== 'undefined' ? window : globalThis);
