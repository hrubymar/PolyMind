// Obsah bubliny s využitím limitu; data posílá hlavní okno přes preload.
window.tooltipApi.onContent((payload) => {
  const bubble = document.getElementById('bubble');
  bubble.innerHTML = '';
  bubble.style.setProperty('--svc', payload.color || '#3d5afe');

  const head = document.createElement('div');
  head.className = 'tip-head';
  const dot = document.createElement('span');
  dot.className = 'dot';
  const title = document.createElement('strong');
  title.textContent = payload.name;
  head.append(dot, title);
  bubble.appendChild(head);

  if (!payload.lines || payload.lines.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tip-empty';
    empty.textContent = 'Využití se nepodařilo zjistit. Zkus v panelu otevřít ' +
      'nastavení využití a najet sem znovu.';
    bubble.appendChild(empty);
    return;
  }

  for (const line of payload.lines) {
    const row = document.createElement('div');
    row.className = 'tip-row';
    const top = document.createElement('div');
    top.className = 'tip-row-top';
    const label = document.createElement('span');
    label.textContent = line.label;
    const value = document.createElement('b');
    value.textContent = line.percentText;
    top.append(label, value);
    const bar = document.createElement('div');
    bar.className = 'tip-bar';
    const fill = document.createElement('i');
    const pct = Math.max(0, Math.min(100, line.percent || 0));
    fill.style.width = `${pct}%`;
    fill.className = pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low';
    bar.appendChild(fill);
    row.append(top, bar);
    if (line.resetText) {
      const reset = document.createElement('div');
      reset.className = 'tip-reset';
      reset.textContent = `Obnoví se ${line.resetText}`;
      row.appendChild(reset);
    }
    bubble.appendChild(row);
  }

  if (payload.note) {
    const note = document.createElement('div');
    note.className = 'tip-note';
    note.textContent = payload.note;
    bubble.appendChild(note);
  }
});
