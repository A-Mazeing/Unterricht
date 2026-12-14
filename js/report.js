// Report for one class in four tabs: support (support.js: results, praise, tags, who needs attention),
// disruptions (table with history, room heatmap, CSV export), absences (with CSV) and oral participation.
import * as K from './classroom.js';
import { localDate } from './core.js';
import { $, el, download, confirmed } from './dom.js';

// Sequential one-hue ramp (light → dark) with the text ink that stays readable on each step.
const STEPS = [['#cce3fd', '#191919'], ['#9dc8f7', '#191919'], ['#6aabf1', '#191919'], ['#2370cd', '#ffffff'], ['#0f4a96', '#ffffff']];
const fmt = (ts) => new Date(ts).toLocaleString('de-DE', {
  weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit',
});
const plural = (n) => `${n} Störung${n === 1 ? '' : 'en'}`;
const dayDe = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const csvOk = () => confirmed('CSV-Datei ist nicht verschlüsselt', 'Speichere sie nur auf deinem eigenen Gerät und lösche sie nach Gebrauch.', 'Herunterladen');
const csvName = (kind, c) => `${kind}-${c.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}-${localDate()}.csv`;

const TABS = ['focus', 'grades', 'disr', 'abs', 'oral'];

export function initReport({ core, change, support, gradebook }) {
  let classId = null;
  let tab = 'focus';
  const expanded = new Set(); // students whose history is shown

  const cls = () => core.state.classes.find((c) => c.id === classId);
  function since() {
    const days = Number($('#report-range').value);
    if (days === 0) return 0;
    if (days === 1) return new Date().setHours(0, 0, 0, 0);
    return Date.now() - days * 864e5;
  }

  function render() {
    const c = cls();
    if (!c) return $('#report').close();
    $('#report-class').textContent = c.name;
    const events = K.disruptionsSince(c, since());
    $('#report-empty').hidden = events.length > 0;
    $('#report-body').hidden = !events.length;
    $('#report-csv').disabled = !events.length;
    if (events.length) {
      renderTable(c, events);
      renderHeat(c, events);
    }
    renderOral(c);
    renderAbsences(c);
    support.render(c.id, since());
    gradebook.render(c.id);
    for (const t of TABS) {
      $(`#tab-${t}`).setAttribute('aria-selected', t === tab);
      $(`#panel-${t}`).hidden = t !== tab;
    }
  }
  for (const t of TABS) $(`#tab-${t}`).onclick = () => { tab = t; render(); };

  function renderOral(c) {
    const from = since();
    $('#oral-table tbody').replaceChildren(...[...c.students].sort((a, b) => a.name.localeCompare(b.name, 'de')).map((s) => {
      const r = s.ratings.filter((x) => x.ts >= from);
      const n = (v) => r.filter((x) => x.v === v).length || '';
      return el('tr', {}, el('td', { textContent: s.name }), el('td', { textContent: s.hands.filter((t) => t >= from).length || '' }),
        el('td', { textContent: s.picks.filter((t) => t >= from).length || '' }),
        el('td', { textContent: n(1) }), el('td', { textContent: n(0) }), el('td', { textContent: n(-1) }));
    }));
  }

  // Students with absent days in the period, most first; days newest first.
  function absences(c) {
    const from = localDate(new Date(since()));
    return c.students.map((s) => ({ s, days: s.absences.filter((d) => d >= from) })).filter((x) => x.days.length)
      .sort((a, b) => b.days.length - a.days.length || a.s.name.localeCompare(b.s.name, 'de'));
  }

  function renderAbsences(c) {
    const rows = absences(c);
    $('#abs-table tbody').replaceChildren(...rows.map(({ s, days }) => el('tr', {},
      el('td', { textContent: s.name }), el('td', { textContent: days.length }),
      el('td', { textContent: [...days].reverse().map(dayDe).join(', ') }))));
    $('#abs-table').hidden = !rows.length;
    $('#abs-csv').disabled = !rows.length;
    $('#abs-none').textContent = rows.length ? `${c.students.length - rows.length} Schüler ohne Fehltag in diesem Zeitraum.` : 'Keine Fehltage in diesem Zeitraum.';
  }

  function renderTable(c, events) {
    const cats = [...new Set([...core.state.settings.categories, ...events.map((e) => e.cat)])]
      .filter((cat) => events.some((e) => e.cat === cat));
    const byStudent = new Map();
    for (const e of events) byStudent.set(e.student, [...(byStudent.get(e.student) ?? []), e]);
    const rows = [...byStudent].sort((a, b) => b[1].length - a[1].length || a[0].name.localeCompare(b[0].name, 'de'));

    $('#report-table thead').replaceChildren(el('tr', {},
      el('th', { textContent: 'Name' }), el('th', { textContent: 'Gesamt' }),
      ...cats.map((cat) => el('th', { textContent: cat })), el('th', { textContent: 'Zuletzt' })));

    const body = [];
    for (const [s, list] of rows) {
      const open = expanded.has(s.id);
      const counts = K.countBy(list, (e) => e.cat);
      const toggle = el('button', {
        type: 'button', className: 'link', textContent: `${open ? '▾' : '▸'} ${s.name}`,
        onclick: () => { if (!expanded.delete(s.id)) expanded.add(s.id); render(); },
      });
      toggle.setAttribute('aria-expanded', open);
      body.push(el('tr', {},
        el('td', {}, toggle), el('td', { textContent: list.length }),
        ...cats.map((cat) => el('td', { textContent: counts.get(cat) ?? '' })),
        el('td', { textContent: fmt(list.at(-1).ts) })));
      if (open) {
        body.push(el('tr', { className: 'history' }, el('td', { colSpan: cats.length + 3 }, el('ul', {},
          ...[...list].reverse().map((e) => el('li', {}, `${fmt(e.ts)} – ${e.cat} `,
            el('button', { type: 'button', className: 'link', textContent: 'löschen', onclick: () => remove(s, e) })))))));
      }
    }
    $('#report-table tbody').replaceChildren(...body);
    const none = c.students.length - rows.length;
    $('#report-quiet').textContent = none ? `${none} Schüler ohne Störung in diesem Zeitraum.` : '';
  }

  // Counted by the seat a student had at the moment of the disruption, in the room shown.
  function renderHeat(c, all) {
    const events = all.filter((e) => e.room === c.roomId);
    const counts = K.countBy(events.filter((e) => e.seat), (e) => e.seat.join());
    const max = Math.max(1, ...counts.values());
    const sitting = new Map(c.students.filter((s) => s.seat).map((s) => [s.seat.join(), s.name]));
    const teacher = core.state.settings.view === 'teacher';
    const cells = [];
    for (let i = 0; i < c.rows; i++) {
      for (let j = 0; j < c.cols; j++) {
        const key = (teacher ? [c.rows - 1 - i, c.cols - 1 - j] : [i, j]).join();
        const n = counts.get(key) ?? 0;
        const name = sitting.get(key);
        if (!n && !name) { cells.push(el('div', { className: 'heat-cell empty' })); continue; }
        const [bg, fg] = n ? STEPS[Math.ceil((n / max) * STEPS.length) - 1] : ['', ''];
        cells.push(el('div', {
          className: 'heat-cell', title: `${name ?? 'Platz jetzt leer'}: ${plural(n)}`, style: `background:${bg};color:${fg}`,
        }, el('strong', { textContent: n || '–' }), el('span', { textContent: name ?? '' })));
      }
    }
    $('#report-room').classList.toggle('teacher', teacher);
    $('#report-heat').style.gridTemplateColumns = `repeat(${c.cols}, minmax(0, 1fr))`;
    $('#report-heat').replaceChildren(...cells);
    $('#report-max').textContent = max;
    const loose = events.length - events.filter((e) => e.seat).length;
    const elsewhere = all.length - events.length;
    $('#report-unseated').textContent = [loose && `${plural(loose)} ohne Sitzplatz`, elsewhere && `${plural(elsewhere)} in anderen Räumen`]
      .filter(Boolean).join(', ') + (loose || elsewhere ? ' – nicht in der Karte.' : '');
    $('#report-room-name').textContent = c.rooms.length > 1 ? ` (${c.rooms.find((r) => r.id === c.roomId)?.name})` : '';
  }

  async function remove(s, e) {
    if (!await confirmed('Störung löschen?', `${fmt(e.ts)} – ${e.cat} bei ${s.name}`, 'Löschen', true)) return;
    await change((st) => {
      const c = st.classes.find((k) => k.id === classId);
      if (c) K.removeDisruption(c, s.id, e.ts);
    });
    render();
  }

  $('#report-range').onchange = render;
  $('#report-close').onclick = () => $('#report').close();
  $('#report-csv').onclick = async () => {
    const c = cls();
    if (!await csvOk()) return;
    const rows = K.disruptionsSince(c, since()).map((e) => {
      const d = new Date(e.ts);
      return [d.toLocaleDateString('de-DE'), d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
        c.name, e.student.name, e.cat, e.seat ? e.seat[0] + 1 : '', e.seat ? e.seat[1] + 1 : ''];
    });
    const csv = K.toCsv([['Datum', 'Uhrzeit', 'Klasse', 'Name', 'Kategorie', 'Reihe', 'Platz'], ...rows]);
    download(csvName('stoerungen', c), csv, 'text/csv;charset=utf-8');
  };
  $('#abs-csv').onclick = async () => {
    const c = cls();
    if (!await csvOk()) return;
    const rows = absences(c).flatMap(({ s, days }) => days.map((d) => [d, s.name]))
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1], 'de'))
      .map(([d, name]) => [d.split('-').reverse().join('.'), c.name, name]);
    download(csvName('fehlzeiten', c), K.toCsv([['Datum', 'Klasse', 'Name'], ...rows]), 'text/csv;charset=utf-8');
  };

  return {
    open(c) {
      if (!c) return;
      classId = c.id;
      expanded.clear();
      render();
      $('#report').showModal();
    },
    // Removes all names from the page (used when locking).
    clear() {
      for (const id of ['#report-table thead', '#report-table tbody', '#report-heat', '#oral-table tbody', '#abs-table tbody']) $(id).replaceChildren();
      $('#report-class').textContent = '';
      support.clear();
      gradebook.clear();
    },
    // After an Excel import: both tabs with results show the new data.
    refresh() { if ($('#report').open) render(); },
  };
}
