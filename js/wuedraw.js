// WÜ draw: who writes the weekly exercise, among the students who volunteer. Fair by grades.js wueQueue:
// whoever had fewer chances comes first, then the weaker grade in the subject, then the lot.
// Grades are never shown here, since the class may see the screen.
import * as K from './classroom.js';
import { localDate } from './core.js';
import { wueQueue } from './grades.js';
import { $, el } from './dom.js';

export function initWueDraw({ core, change, currentClass }) {
  let volunteers = new Set();
  let last = null; // { classId, ts } of the last draw, for undo

  const names = (list) => list.map((s) => s.name).join(', ');

  function render() {
    const cls = currentClass();
    if (!cls) return;
    const absent = K.absentIds(cls, localDate());
    const present = cls.students.filter((s) => !absent.has(s.id)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    $('#wuedraw-list').replaceChildren(...present.map((s) => {
      const b = el('button', { type: 'button', className: 'chip tone0', textContent: s.name, ariaPressed: String(volunteers.has(s.id)) });
      b.onclick = () => {
        if (volunteers.has(s.id)) volunteers.delete(s.id); else volunteers.add(s.id);
        b.ariaPressed = String(volunteers.has(s.id));
        $('#wuedraw-count').textContent = volunteers.size ? `${volunteers.size} gemeldet` : '';
      };
      return b;
    }));
    $('#wuedraw-count').textContent = volunteers.size ? `${volunteers.size} gemeldet` : '';
    $('#wuedraw-undo').hidden = !last;
  }

  async function draw() {
    const cls = currentClass();
    if (!cls) return;
    if (!volunteers.size) {
      $('#wuedraw-result').textContent = 'Tippe zuerst alle an, die sich melden.';
      return;
    }
    const n = Math.max(1, Math.min(30, Math.round(Number($('#wuedraw-n').value)) || 1));
    $('#wuedraw-n').value = n;
    const subject = $('#wuedraw-subject').value;
    const queue = wueQueue(cls, [...volunteers], subject, core.state.settings);
    const won = queue.slice(0, n);
    const ts = Date.now();
    await change((s) => {
      const c = s.classes.find((k) => k.id === cls.id);
      for (const x of c?.students ?? []) if (won.some((w) => w.id === x.id)) x.wueDraws.push({ ts, subject });
    });
    last = { classId: cls.id, ts };
    $('#wuedraw-result').replaceChildren(el('strong', { textContent: `WÜ: ${names(won)}` }),
      ...(queue.length > n ? [el('span', { className: 'muted', textContent: ` · danach: ${names(queue.slice(n))}` })] : []));
    render();
  }

  $('#wuedraw-go').onclick = draw;
  $('#wuedraw-undo').onclick = async () => {
    if (!last) return;
    const { classId, ts } = last;
    last = null;
    await change((s) => {
      for (const x of s.classes.find((k) => k.id === classId)?.students ?? []) x.wueDraws = x.wueDraws.filter((d) => d.ts !== ts);
    });
    $('#wuedraw-result').textContent = 'Ziehung zurückgenommen.';
    render();
  };
  $('#wuedraw-close').onclick = () => $('#wuedraw').close();
  $('#btn-wue').onclick = () => {
    const cls = currentClass();
    if (!cls) return;
    volunteers = new Set();
    last = null;
    // Subject: the one of the lesson now, else the class's first.
    const e = K.lessonAt(core.state.settings.timetable, new Date());
    const now = e?.cls === cls.id ? K.lessonSubject(e, cls) : '';
    $('#wuedraw-subject').replaceChildren(...cls.subjects.map((x) => el('option', { value: x, textContent: x, selected: x === now })));
    $('#wuedraw-subject-wrap').hidden = cls.subjects.length < 2;
    $('#wuedraw-result').textContent = '';
    render();
    $('#wuedraw').showModal();
  };

  return {
    clear() {
      volunteers = new Set();
      last = null;
      $('#wuedraw-list').replaceChildren();
      $('#wuedraw-result').textContent = '';
    },
  };
}
