const HOME = { grok: 'https://grok.com', muse: 'https://muse.ai' };
const views = {
  grok: document.getElementById('view-grok'),
  muse: document.getElementById('view-muse'),
};
const panes = {
  grok: document.getElementById('pane-grok'),
  muse: document.getElementById('pane-muse'),
};
const splitter = document.getElementById('splitter');
const panesEl = document.getElementById('panes');

let mode = localStorage.getItem('mode') || 'both';
let split = parseFloat(localStorage.getItem('split')) || 50; // % pro Grok

function applyLayout() {
  panes.grok.classList.toggle('hidden', mode === 'muse');
  panes.muse.classList.toggle('hidden', mode === 'grok');
  splitter.classList.toggle('hidden', mode !== 'both');
  panes.grok.style.flexBasis = mode === 'both' ? `${split}%` : '100%';
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  localStorage.setItem('mode', mode);
  localStorage.setItem('split', String(split));
}

function setMode(next) {
  mode = next;
  applyLayout();
}

document.querySelectorAll('[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

document.querySelectorAll('[data-act]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = views[btn.dataset.pane];
    const act = btn.dataset.act;
    if (act === 'back' && view.canGoBack()) view.goBack();
    if (act === 'forward' && view.canGoForward()) view.goForward();
    if (act === 'reload') view.reload();
    if (act === 'home') view.loadURL(HOME[btn.dataset.pane]);
  });
});

// Tažení předělu. Webview během tažení nesmí krást události myši.
splitter.addEventListener('pointerdown', (event) => {
  splitter.setPointerCapture(event.pointerId);
  splitter.classList.add('dragging');
  Object.values(views).forEach((v) => { v.style.pointerEvents = 'none'; });

  const move = (e) => {
    const rect = panesEl.getBoundingClientRect();
    split = Math.min(85, Math.max(15, ((e.clientX - rect.left) / rect.width) * 100));
    applyLayout();
  };
  const up = () => {
    splitter.classList.remove('dragging');
    Object.values(views).forEach((v) => { v.style.pointerEvents = ''; });
    splitter.removeEventListener('pointermove', move);
    splitter.removeEventListener('pointerup', up);
  };
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('pointerup', up);
});

splitter.addEventListener('dblclick', () => { split = 50; applyLayout(); });

window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  const modes = { 1: 'grok', 2: 'both', 3: 'muse' };
  if (modes[event.key]) setMode(modes[event.key]);
});

// Zkratky zachycené v hlavním procesu, když je fokus uvnitř webview.
window.desktop?.onSetMode(setMode);

applyLayout();
