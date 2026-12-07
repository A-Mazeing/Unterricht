// "Noten" tab of the report: how each student stands (weighted average of their grades), every grade
// with its weight, and bonus points (Zusatzpunkte): what they were for and in which test they were used.
import * as G from './grades.js';
import { byName } from './classroom.js';
import { localDate } from './core.js';
import { $, el, toast, confirmed } from './dom.js';

const dateDe = (d) => (d ? `${d.slice(8)}.${d.slice(5, 7)}.` : '');
const pct = (p) => `${Math.round(p * 100)} %`;
const num = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
const short = (t) => (t.length > 22 ? `${t.slice(0, 21)}…` : t);
const kindName = (k) => ({ note: 'weitere Noten', wue: 'WÜ-Note' }[k] ?? G.KINDS[k]);

export function initGradebook({ core, change }) {
  let classId = null;
  const open = new Set(); // students whose details are shown

  const cls = () => core.state.classes.find((c) => c.id === classId);
  // fn(class, student) on the stored data, then the tab again.
  const update = (sid, fn) => change((st) => {
    const c = st.classes.find((k) => k.id === classId);
    const s = c?.students.find((x) => x.id === sid);
    if (s) fn(c, s);
  }).then(() => render());

  function render(id = classId) {
    classId = id;
    const c = cls();
    if (!c) return;
    const w = core.state.settings.gradeWeights;
    // Columns: tests, LKs, Protokolle and grade columns by date, then the WÜ grade.
    const cols = c.results.filter((r) => G.TESTS.includes(r.kind) || r.kind === 'note').sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    const hasWue = c.results.some((r) => r.kind === 'wue');
    const kinds = [...new Set([...cols.map((r) => r.kind), ...(hasWue ? ['wue'] : [])])];
    $('#grades-weights').hidden = !kinds.length;
    $('#grades-weights').replaceChildren(el('legend', { textContent: 'Gewichtung für den Stand (0 = zählt nicht)' }),
      ...kinds.map((k) => el('label', {}, `${kindName(k)} ×`, el('input', {
        type: 'number', min: 0, max: 10, step: 0.5, value: w[k] ?? 1,
        onchange: (e) => {
          const v = Math.min(10, Math.max(0, Number(e.target.value) || 0));
          change((st) => { st.settings.gradeWeights = { ...st.settings.gradeWeights, [k]: v }; }).then(() => render());
        },
      }))));

    const rows = [...c.students].sort(byName).map((s) => ({ s, st: G.standing(c, s, w), b: G.bonus(c, s) }));
    const any = cols.length || hasWue || rows.some((r) => r.b.got);
    $('#grades-none').textContent = any ? '' : 'Noch keine Noten. „Excel importieren …“ liest deine Punktelisten von Tests, LKs und Protokollen, die WÜ-Liste und Zusatzpunkte.';
    $('#grades-table').hidden = !any;
    const weak = rows.filter((r) => r.st.avg !== null && Math.round(r.st.avg) >= G.WEAK_GRADE).length;
    const avgs = rows.map((r) => r.st.avg).filter((a) => a !== null);
    $('#grades-sum').textContent = avgs.length
      ? `Schnitt der Klasse ${G.gradeText(avgs.reduce((a, b) => a + b, 0) / avgs.length)} · ${weak} bei 4 oder schlechter` : '';

    $('#grades-table thead').replaceChildren(el('tr', {},
      el('th', { textContent: 'Name' }), el('th', { textContent: 'Stand' }),
      ...cols.map((r) => el('th', { title: `${r.title}${r.max ? `, ${num(r.max)} BE` : ''} · zählt ×${num(w[r.kind] ?? 1)}` },
        G.KINDS[r.kind], el('small', { textContent: `${short(r.title)} ${dateDe(r.date)}` }))),
      ...(hasWue ? [el('th', { title: `zählt ×${num(w.wue ?? 1)}` }, 'WÜ', el('small', { textContent: 'zwei beste' }))] : []),
      el('th', { textContent: 'ZP offen', title: 'Zusatzpunkte: gesammelt und noch nicht in einem Test angewendet' })));

    const cell = (it) => el('td', {
      className: 'g',
      textContent: it?.grade != null ? `${G.gradeText(it.grade)}${it.zp ? ` (+${num(it.zp)} ZP)` : ''}` : '–',
      title: it?.points != null && it.max ? `${num(it.points)}${it.zp ? ` + ${num(it.zp)} ZP` : ''} von ${num(it.max)} BE` : '',
    });
    $('#grades-table tbody').replaceChildren(...rows.flatMap(({ s, st, b }) => {
      const shown = open.has(s.id);
      const low = st.avg !== null && Math.round(st.avg) >= G.WEAK_GRADE;
      const row = el('tr', {},
        el('td', {}, el('button', {
          type: 'button', className: 'link', ariaExpanded: String(shown), textContent: `${shown ? '▾' : '▸'} ${s.name}`,
          title: 'Alle Noten und Zusatzpunkte', onclick: () => { if (!open.delete(s.id)) open.add(s.id); render(); },
        })),
        el('td', { className: `g${low ? ' weak' : ''}`, textContent: st.avg === null ? '–' : G.gradeText(st.avg), title: low ? 'Steht bei 4 oder schlechter: wird beim Ziehen etwas öfter gezogen' : '' }),
        ...cols.map((r) => cell(st.items.find((it) => it.r === r))),
        ...(hasWue ? [cell(st.items.find((it) => it.kind === 'wue'))] : []),
        el('td', { className: 'g', textContent: b.got ? num(b.open) : '–', title: b.got ? `${num(b.got)} gesammelt, ${num(b.used)} angewendet` : '' }));
      return shown ? [row, el('tr', { className: 'detail' }, el('td', { colSpan: cols.length + (hasWue ? 4 : 3) }, detail(c, s, st, b)))] : [row];
    }));
  }

  function detail(c, s, st, b) {
    const list = (items, none) => (items.length ? el('ul', {}, ...items) : el('p', { className: 'muted', textContent: none }));
    const grades = st.items.map((it) => el('li', {},
      it.kind === 'wue'
        ? `WÜ-Note aus den zwei besten WÜs: ${pct(it.percent)}`
        : `${it.date ? `${dateDe(it.date)} ` : ''}${G.KINDS[it.kind]} „${it.title}“${it.points !== null && it.max
          ? `: ${num(it.points)}${it.zp ? ` + ${num(it.zp)} ZP` : ''} von ${num(it.max)} BE (${pct(Math.min(1, (it.points + it.zp) / it.max))})` : ''}`,
      ` → Note ${it.grade === null ? '–' : G.gradeText(it.grade)}, zählt ×${num(it.weight)} `,
      it.zp ? el('button', {
        type: 'button', className: 'link', textContent: 'ZP zurücknehmen',
        onclick: () => update(s.id, (k) => { delete k.results.find((r) => r.kind === it.r.kind && r.title === it.r.title)?.zp?.[s.id]; }),
      }) : ''));

    const got = s.bonus.map((x, i) => el('li', {},
      `${x.date && !x.reason?.includes(dateDe(x.date)) ? `${dateDe(x.date)} ` : ''}${x.reason || 'ohne Angabe'}: +${num(x.pts)}${x.src ? ' (aus Excel)' : ''} `,
      el('button', {
        type: 'button', className: 'link', textContent: 'löschen',
        onclick: async () => {
          if (await confirmed('Zusatzpunkte löschen?', `${x.reason || 'ohne Angabe'}: +${num(x.pts)} bei ${s.name}`, 'Löschen', true)) update(s.id, (k, y) => { y.bonus.splice(i, 1); });
        },
      }))).reverse();
    const used = c.results.filter((r) => r.zp?.[s.id]).map((r) => el('li', { textContent: `${G.KINDS[r.kind]} „${r.title}“${r.date ? ` (${dateDe(r.date)})` : ''}: ${num(r.zp[s.id])} ZP` }));
    const tests = c.results.filter((r) => G.TESTS.includes(r.kind) && typeof r.points[s.id] === 'number' && r.max);

    // Reasons from the settings to choose from; choosing one sets its points.
    const reasons = core.state.settings.bonusReasons.map(G.bonusReason);
    const reason = el('input', {
      name: 'reason', type: 'text', maxLength: 80, placeholder: 'wofür? z. B. Gute Mitarbeit, Vortrag', ariaLabel: 'Wofür?',
      oninput: (e) => { const r = reasons.find((x) => x.reason === e.target.value); if (r) e.target.form.elements.pts.value = r.pts; },
    });
    reason.setAttribute('list', `zp-reasons-${s.id}`); // read-only as a property

    const add = el('form', {
      className: 'zp-form',
      onsubmit: (e) => {
        e.preventDefault();
        const f = e.target.elements;
        const pts = Number(f.pts.value);
        if (!(pts > 0)) return;
        update(s.id, (k, y) => { y.bonus.push({ date: localDate(), pts, reason: f.reason.value.replace(/\s+/g, ' ').trim() }); });
      },
    }, el('input', { name: 'pts', type: 'number', min: 0.5, max: 20, step: 0.5, value: 1, ariaLabel: 'Punkte' }),
    reason, el('datalist', { id: `zp-reasons-${s.id}` }, ...reasons.map((r) => el('option', { value: r.reason }))),
    el('button', { textContent: 'Gutschreiben' }));

    const apply = tests.length ? el('form', {
      className: 'zp-form',
      onsubmit: (e) => {
        e.preventDefault();
        const f = e.target.elements;
        const pts = Number(f.pts.value);
        const r = tests[Number(f.test.value)];
        if (!(pts > 0) || !r) return;
        if (pts > b.open) return toast(b.open > 0 ? `${s.name} hat nur ${num(b.open)} Zusatzpunkte offen.` : `${s.name} hat keine Zusatzpunkte offen.`);
        update(s.id, (k) => {
          const x = k.results.find((y) => y.kind === r.kind && y.title === r.title);
          if (x) x.zp = { ...x.zp, [s.id]: (x.zp?.[s.id] ?? 0) + pts };
        });
      },
    }, el('input', { name: 'pts', type: 'number', min: 0.5, max: 20, step: 0.5, value: 1, ariaLabel: 'Punkte' }),
    'ZP in',
    el('select', { name: 'test', ariaLabel: 'In welchem Test?' }, ...tests.map((r, i) => el('option', { value: i, textContent: `${G.KINDS[r.kind]} „${short(r.title)}“ ${dateDe(r.date)}` }))),
    el('button', { textContent: 'Anwenden' })) : '';

    return el('div', { className: 'detail-grid' },
      el('div', {},
        el('h4', { textContent: `Noten · Stand ${st.avg === null ? '–' : G.gradeText(st.avg)}` }), list(grades, 'noch keine')),
      el('div', {},
        el('h4', { textContent: `Zusatzpunkte · ${num(b.open)} offen (${num(b.got)} gesammelt, ${num(b.used)} angewendet)` }),
        list(got, 'noch keine gesammelt'), add,
        el('h4', { textContent: 'Angewendet in' }), list(used, 'noch in keinem Test'), apply));
  }

  $('#grades-import').onclick = () => $('#xlsx-pick').click();

  return {
    render,
    // When locking: no names stay on the page.
    clear() {
      open.clear();
      for (const id of ['#grades-table thead', '#grades-table tbody', '#grades-weights']) $(id).replaceChildren();
      $('#grades-sum').textContent = '';
    },
  };
}
