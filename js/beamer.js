// Second window for the projector, when the screen is extended rather than mirrored: seat plan in
// class view (board at the top), the picked name, the current phase with its time, groups and the
// noise light and the work timer. It only shows what this window writes into it, stores nothing and
// shows nothing but a running timer while locked.
import { el } from './dom.js';
import { groupList } from './groups.js';
import { WORDS } from './ampel.js';

function view({ cls, phase, groups, ampel, timer }) {
  const top = el('div', { className: 'b-top' },
    el('strong', { textContent: cls?.title ?? '' }),
    phase ? el('span', { className: `b-phase${phase.over ? ' over' : ''}`, textContent: [phase.title, phase.time].filter(Boolean).join(' · ') }) : '',
    ampel ? el('span', { className: `b-ampel ${ampel}`, textContent: WORDS[ampel] }) : '');
  const big = timer ? el('p', { className: `b-timer${timer.done ? ' done' : ''}${timer.paused ? ' paused' : ''}`, textContent: timer.text }) : '';
  if (groups) return [top, big, groupList(groups)];
  if (!cls) return [top, big];
  const bySeat = new Map(cls.seats.map(([r, c, name, picked, absent]) => [`${r},${c}`, { name, picked, absent }]));
  const cells = [];
  for (let r = 0; r < cls.rows; r++) {
    for (let c = 0; c < cls.cols; c++) {
      const s = bySeat.get(`${r},${c}`);
      cells.push(s
        ? el('div', { className: `seat${s.picked ? ' picked' : ''}${s.absent ? ' absent' : ''}` }, el('span', { className: 'name', textContent: s.name }))
        : el('div', { className: 'seat empty' }));
    }
  }
  return [top, big, el('p', { className: 'b-picked', textContent: cls.picked }),
    el('div', { className: 'room' }, el('div', { className: 'front', textContent: 'Tafel' }),
      el('div', { className: 'grid', style: `grid-template-columns: repeat(${cls.cols}, minmax(0, 1fr))` }, ...cells))];
}

// getState() returns { cls, phase, groups, ampel, timer }; only { timer } or a falsy value while locked.
export function initBeamer(getState) {
  let win = null;
  let last = '';

  setInterval(() => {
    const stage = win && !win.closed && win.document.getElementById('stage');
    if (!stage) return;
    const state = getState() || null;
    const key = JSON.stringify(state);
    if (key === last) return;
    last = key;
    // Nodes made here move into the other window's document when appended (same origin).
    stage.replaceChildren(...(state ? view(state) : [el('p', { className: 'muted', textContent: 'Gesperrt' })]));
  }, 250);
  addEventListener('pagehide', () => win?.close());

  return {
    open() {
      if (win && !win.closed) return win.focus();
      win = window.open('beamer.html', 'cockpit-beamer', 'popup,width=1280,height=800');
      last = '';
    },
  };
}
