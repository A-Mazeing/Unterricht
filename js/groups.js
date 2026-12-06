// Group maker: the students present today in groups, shown large. While the dialog is open,
// the beamer window shows the groups too.
import * as K from './classroom.js';
import { localDate } from './core.js';
import { $, el } from './dom.js';

// Also used by the beamer window.
export const groupList = (groups) => el('ol', { className: 'groups' }, ...groups.map((names, i) =>
  el('li', { className: 'group' }, el('h3', { textContent: `Gruppe ${i + 1}` }), el('ul', {}, ...names.map((n) => el('li', { textContent: n }))))));

export function initGroups({ currentClass }) {
  let groups = []; // names only

  function make() {
    const cls = currentClass();
    if (!cls) return;
    const size = Math.max(2, Math.min(8, Math.round(Number($('#group-size').value)) || 4));
    $('#group-size').value = size;
    const absent = K.absentIds(cls, localDate());
    groups = K.makeGroups(cls.students.filter((s) => !absent.has(s.id)), size, $('#group-mode').value).map((g) => g.map((s) => s.name));
    $('#group-list').replaceChildren(groups.length ? groupList(groups) : el('p', { textContent: 'Heute ist niemand anwesend.' }));
  }

  $('#group-make').onclick = $('#group-size').onchange = $('#group-mode').onchange = make;
  $('#groups-close').onclick = () => $('#groups').close();
  $('#btn-groups').onclick = () => {
    if (!currentClass()) return;
    make();
    $('#groups').showModal();
  };

  return {
    beamer: () => ($('#groups').open && groups.length ? groups : null),
    clear() {
      groups = [];
      $('#group-list').replaceChildren();
    },
  };
}
