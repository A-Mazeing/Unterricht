// "Noten" tab of the report, per subject: how each student stands (weighted average of their grades),
// every grade with its weight, the class average of each test, bonus points (Zusatzpunkte): what they
// were for and in which test they were used, and the WÜ calculator: points of the WÜs handed in, the
// two best make one grade.
import * as G from './grades.js';
import { byName } from './classroom.js';
import { localDate } from './core.js';
import { $, el, toast, confirmed } from './dom.js';

const dateDe = (d) => (d ? `${d.slice(8)}.${d.slice(5, 7)}.` : '');
const pct = (p) => `${Math.round(p * 100)} %`;
const num = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
const short = (t) => (t.length > 22 ? `${t.slice(0, 21)}…` : t);
const kindName = (k) => ({ note: 'weitere Noten', wue: 'WÜ-Note' }[k] ?? G.KINDS[k]);
const avgOf = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const weakGrade = (g) => g !== null && Math.round(g) >= G.WEAK_GRADE;

export function initGradebook({ core, change }) {
  let classId = null;
  let subject = null; // the subject shown; null: the class's first
  const open = new Set(); // students whose details are shown

  const cls = () => core.state.classes.find((c) => c.id === classId);
  // fn(class) on the stored data, then the tab again.
  const changeClass = (fn) => change((st) => {
    const c = st.classes.find((k) => k.id === classId);
    if (c) fn(c);
  }).then(() => render());
  const update = (sid, fn) => changeClass((c) => {
    const s = c.students.find((x) => x.id === sid);
    if (s) fn(c, s);
  });
  // The stored copy of a result shown on the page.
  const stored = (c, r) => c.results.find((x) => G.sameResult(c, x, r));

  function render(id = classId) {
    if (id !== classId) {
      open.clear();
      subject = null;
    }
    classId = id;
    const c = cls();
    if (!c) return;
    const subjects = G.gradeSubjects(c);
    if (!subjects.includes(subject)) subject = subjects[0];
    $('#grades-subject').hidden = subjects.length < 2;
    $('#grades-subject').replaceChildren(...subjects.map((x) => el('option', { value: x, textContent: x || 'ohne Fach', selected: x === subject })));
    const set = core.state.settings;
    const w = set.gradeWeights;
    const results = G.resultsIn(c, subject);
    const asLk = set.wueAsLk.includes(subject);
    // Columns: tests, LKs, Protokolle and grade columns by date, then the grade of the two best WÜs.
    const cols = results.filter((r) => G.TESTS.includes(r.kind) || r.kind === 'note').sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    const hasWue = results.some((r) => r.kind === 'wue' && Object.keys(r.points).length);
    const kinds = [...new Set([...cols.map((r) => r.kind), ...(hasWue ? [asLk ? 'lk' : 'wue'] : [])])];
    $('#grades-weights').hidden = !kinds.length;
    $('#grades-weights').replaceChildren(el('legend', { textContent: 'Gewichtung für den Stand (0 = zählt nicht)' }),
      ...kinds.map((k) => el('label', {}, `${kindName(k)} ×`, el('input', {
        type: 'number', min: 0, max: 10, step: 0.5, value: w[k] ?? 1,
        onchange: (e) => {
          const v = Math.min(10, Math.max(0, Number(e.target.value) || 0));
          change((st) => { st.settings.gradeWeights = { ...st.settings.gradeWeights, [k]: v }; }).then(() => render());
        },
      }))));
    renderKey(set.gradeKey);

    const rows = [...c.students].sort(byName).map((s) => ({ s, st: G.standing(c, s, set, subject), b: G.bonus(c, s) }));
    const any = cols.length || hasWue || rows.some((r) => r.b.got);
    $('#grades-none').textContent = any ? '' : `Noch keine Noten${subject ? ` in ${subject}` : ''}. „Excel importieren …“ liest deine Punktelisten von Tests, LKs und Protokollen, die WÜ-Liste und Zusatzpunkte; WÜ-Punkte trägst du unten im WÜ-Rechner ein.`;
    $('#grades-table').hidden = !any;
    const avgs = rows.map((r) => r.st.avg).filter((a) => a !== null);
    $('#grades-sum').textContent = avgs.length
      ? `Schnitt der Klasse ${G.gradeText(avgOf(avgs))} · ${avgs.filter(weakGrade).length} bei 4 oder schlechter` : '';

    const wueTitle = asLk ? ['LK', 'aus WÜs (zwei beste)'] : ['WÜ', 'zwei beste'];
    $('#grades-table thead').replaceChildren(el('tr', {},
      el('th', { textContent: 'Name' }), el('th', { textContent: 'Stand' }),
      ...cols.map((r) => el('th', { title: `${r.title}${r.max ? `, ${num(r.max)} BE` : ''} · zählt ×${num(w[r.kind] ?? 1)}` },
        G.KINDS[r.kind], el('small', { textContent: `${short(r.title)} ${dateDe(r.date)}` }))),
      ...(hasWue ? [el('th', { title: `zählt ×${num(w[asLk ? 'lk' : 'wue'] ?? 1)}` }, wueTitle[0], el('small', { textContent: wueTitle[1] }))] : []),
      el('th', { textContent: 'ZP offen', title: 'Zusatzpunkte: gesammelt und noch nicht in einem Test angewendet' })));

    const cell = (it) => el('td', {
      className: `g${weakGrade(it?.grade ?? null) ? ' low' : ''}`,
      textContent: it?.grade != null ? `${G.gradeText(it.grade)}${it.zp ? ` (+${num(it.zp)} ZP)` : ''}` : '–',
      title: it?.points != null && it.max ? `${num(it.points)}${it.zp ? ` + ${num(it.zp)} ZP` : ''} von ${num(it.max)} BE` : '',
    });
    const wueItem = (st) => st.items.find((it) => it.wue);
    $('#grades-table tbody').replaceChildren(...rows.flatMap(({ s, st, b }) => {
      const shown = open.has(s.id);
      const low = weakGrade(st.avg);
      const row = el('tr', {},
        el('td', {}, el('button', {
          type: 'button', className: 'link', ariaExpanded: String(shown), textContent: `${shown ? '▾' : '▸'} ${s.name}`,
          title: 'Alle Noten und Zusatzpunkte', onclick: () => { if (!open.delete(s.id)) open.add(s.id); render(); },
        })),
        el('td', { className: `g${low ? ' weak' : ''}`, textContent: st.avg === null ? '–' : G.gradeText(st.avg), title: low ? 'Steht bei 4 oder schlechter: wird beim Ziehen etwas öfter gezogen' : '' }),
        ...cols.map((r) => cell(st.items.find((it) => it.r === r))),
        ...(hasWue ? [cell(wueItem(st))] : []),
        el('td', { className: 'g', textContent: b.got ? num(b.open) : '–', title: b.got ? `${num(b.got)} gesammelt, ${num(b.used)} angewendet` : '' }));
      return shown ? [row, el('tr', { className: 'detail' }, el('td', { colSpan: cols.length + (hasWue ? 4 : 3) }, detail(c, s, st, b, results)))] : [row];
    }));
    // Last row: the class average of the standing and of each test.
    const avgCell = (grades, title = '') => {
      const a = avgOf(grades.filter((g) => g !== null && g !== undefined));
      return el('td', { className: 'g', textContent: a === null ? '–' : G.gradeText(a), title });
    };
    $('#grades-table tfoot').replaceChildren(el('tr', {},
      el('th', { scope: 'row', textContent: 'Durchschnitt' }),
      avgCell(avgs),
      ...cols.map((r) => {
        const pts = Object.values(r.points).filter((p) => typeof p === 'number');
        return avgCell(rows.map(({ st }) => st.items.find((it) => it.r === r)?.grade),
          pts.length && r.max ? `Ø ${num(avgOf(pts))} von ${num(r.max)} BE, ${pts.length}× geschrieben` : '');
      }),
      ...(hasWue ? [avgCell(rows.map(({ st }) => wueItem(st)?.grade))] : []),
      el('td', {})));

    renderWue(c, results, rows, set, asLk);
  }

  // ---------- grading key ----------
  function renderKey(key) {
    const same = key.join() === G.DEFAULT_KEY.join();
    $('#grades-key').replaceChildren(el('legend', { textContent: 'Notenschlüssel (Prozent der Punkte)' }),
      ...key.map((v, i) => el('label', {}, `${i + 1} ab`, el('input', { type: 'number', min: 0, max: 100, step: 0.5, value: v, onchange: saveKey }), '%')),
      el('span', { className: 'muted small', textContent: 'darunter 6' }),
      same ? '' : el('button', { type: 'button', className: 'link', textContent: 'wie in den Vorlagen', onclick: () => saveKey(null, G.DEFAULT_KEY) }));
  }
  function saveKey(e, key = [...$('#grades-key').querySelectorAll('input')].map((x) => Math.min(100, Math.max(0, Number(x.value) || 0)))) {
    const sorted = [...key].sort((a, b) => b - a); // a 1 always needs the most
    change((st) => { st.settings.gradeKey = sorted; }).then(() => render());
  }

  // ---------- WÜ calculator ----------
  function renderWue(c, results, rows, set, asLk) {
    const wues = results.filter((r) => r.kind === 'wue');
    $('#wue-lk-wrap').hidden = !subject;
    $('#wue-lk').checked = asLk;
    $('#wue-subject').textContent = subject;
    $('#wue-none').textContent = wues.length ? '' : '„+ WÜ“ legt eine WÜ an; deine WÜ-Excel kannst du auch importieren.';
    $('#wue-table').hidden = !wues.length;
    if (!wues.length) return;
    // Keep the cursor (and what is being typed) in its cell while the table is drawn again.
    const active = document.activeElement?.closest?.('#wue-table') ? document.activeElement : null;
    const focus = active?.dataset.cell;
    const typed = active?.value;

    $('#wue-table thead').replaceChildren(el('tr', {},
      el('th', { textContent: 'Name' }),
      ...wues.map((r) => el('th', { className: 'g' },
        r.title, el('small', { textContent: dateDe(r.date) }),
        el('label', { className: 'wue-max' }, 'max', el('input', {
          type: 'number', min: 0.5, step: 0.5, value: r.max ?? '', ariaLabel: `Max. Punkte ${r.title}`, onchange: (e) => setMax(r, e.target),
        })),
        el('button', { type: 'button', className: 'link small', textContent: 'löschen', onclick: () => removeWue(r) }))),
      el('th', { textContent: 'Gewertet' }), el('th', { className: 'g', textContent: 'Punkte' }), el('th', { className: 'g', textContent: '%' }),
      el('th', { className: 'g', textContent: asLk ? 'LK-Note' : 'Note' })));

    const input = (r, s, i, j) => {
      const x = el('input', {
        type: 'number', min: 0, max: r.max || '', step: 0.5, value: r.points[s.id] ?? '', className: 'wue-cell', ariaLabel: `${r.title}: ${s.name}`,
        onchange: (e) => setPoints(r, s.id, e.target),
        onkeydown: (e) => { // Enter: the next student, like in Excel
          if (e.key !== 'Enter') return;
          e.preventDefault();
          $(`#wue-table [data-cell="${j}:${i + (e.shiftKey ? -1 : 1)}"]`)?.focus();
        },
      });
      x.dataset.cell = `${j}:${i}`;
      return x;
    };
    const grades = [];
    $('#wue-table tbody').replaceChildren(...rows.map(({ s }, i) => {
      const sum = G.wueSummary(results, s.id);
      const grade = sum.percent === null ? null : G.gradeFor(sum.percent, set.gradeKey);
      grades.push(grade);
      return el('tr', {},
        el('td', { textContent: s.name }),
        ...wues.map((r, j) => el('td', { className: 'g' }, input(r, s, i, j))),
        el('td', { className: `small${sum.must ? ' must' : ''}`, textContent: sum.best.map((r) => r.title).join(' + ') || (sum.must ? 'muss nächste abgeben' : '–') }),
        el('td', { className: 'g', textContent: sum.max ? `${num(sum.points)} / ${num(sum.max)}` : '–' }),
        el('td', { className: 'g', textContent: sum.percent === null ? '–' : pct(sum.percent) }),
        el('td', { className: `g${weakGrade(grade) ? ' weak' : ''}`, textContent: grade ?? '–' }));
    }));
    const ga = avgOf(grades.filter((g) => g !== null));
    $('#wue-table tfoot').replaceChildren(el('tr', {},
      el('th', { scope: 'row', textContent: 'Durchschnitt' }),
      ...wues.map((r) => {
        const pts = rows.map(({ s }) => r.points[s.id]).filter((p) => typeof p === 'number');
        return el('td', { className: 'g', textContent: pts.length ? num(avgOf(pts)) : '–', title: `${pts.length}× abgegeben` });
      }),
      el('td', {}), el('td', {}), el('td', {}),
      el('td', { className: 'g', textContent: ga === null ? '–' : G.gradeText(ga) })));

    const back = focus && $(`#wue-table [data-cell="${focus}"]`);
    if (back) {
      back.focus();
      if (typed !== undefined && back.value !== typed) back.value = typed;
    }
  }

  function setPoints(r, id, input) {
    const raw = input.value.trim().replace(',', '.');
    const v = raw === '' ? null : Number(raw);
    if (v !== null && !(v >= 0 && (!r.max || v <= r.max))) {
      toast(`${r.title}: 0 bis ${num(r.max)} Punkte`);
      input.value = r.points[id] ?? '';
      return;
    }
    changeClass((k) => {
      const x = stored(k, r);
      if (!x) return;
      if (v === null) delete x.points[id];
      else x.points[id] = v;
    });
  }

  function setMax(r, input) {
    const v = Number(input.value.replace(',', '.'));
    if (!(v > 0)) { input.value = r.max ?? ''; return; }
    changeClass((k) => { const x = stored(k, r); if (x) x.max = v; });
  }

  async function removeWue(r) {
    const n = Object.keys(r.points).length;
    if (!await confirmed(`„${r.title}“ löschen?`, n ? `Die eingetragenen Punkte von ${n} Schüler${n === 1 ? '' : 'n'} werden mitgelöscht.` : 'Es sind noch keine Punkte eingetragen.', 'Löschen', true)) return;
    changeClass((k) => { k.results = k.results.filter((x) => !G.sameResult(k, x, r)); });
  }

  $('#wue-add').onclick = () => {
    const sub = subject ?? '';
    changeClass((c) => {
      const list = G.resultsIn(c, sub).filter((r) => r.kind === 'wue');
      let n = list.length + 1;
      while (list.some((r) => r.title === `WÜ ${n}`)) n++;
      c.results.push({ kind: 'wue', title: `WÜ ${n}`, date: localDate(), max: list.at(-1)?.max ?? 10, points: {}, subject: sub });
    });
  };
  $('#wue-lk').onchange = (e) => {
    const sub = subject;
    change((st) => {
      const list = st.settings.wueAsLk.filter((x) => x !== sub);
      st.settings.wueAsLk = e.target.checked ? [...list, sub] : list;
    }).then(() => render());
  };
  $('#grades-subject').onchange = (e) => {
    subject = e.target.value;
    open.clear();
    render();
  };

  // ---------- one student: grades and bonus points ----------
  function detail(c, s, st, b, results) {
    const list = (items, none) => (items.length ? el('ul', {}, ...items) : el('p', { className: 'muted', textContent: none }));
    const grades = st.items.map((it) => el('li', {},
      it.wue
        ? `${it.title}: ${num(it.points)} von ${num(it.max)} BE (${pct(it.percent)})`
        : `${it.date ? `${dateDe(it.date)} ` : ''}${G.KINDS[it.kind]} „${it.title}“${it.points !== null && it.max
          ? `: ${num(it.points)}${it.zp ? ` + ${num(it.zp)} ZP` : ''} von ${num(it.max)} BE (${pct(Math.min(1, (it.points + it.zp) / it.max))})` : ''}`,
      ` → Note ${it.grade === null ? '–' : G.gradeText(it.grade)}, zählt ×${num(it.weight)} `,
      it.zp ? el('button', {
        type: 'button', className: 'link', textContent: 'ZP zurücknehmen',
        onclick: () => update(s.id, (k) => { delete stored(k, it.r)?.zp?.[s.id]; }),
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
    const tests = results.filter((r) => G.TESTS.includes(r.kind) && typeof r.points[s.id] === 'number' && r.max);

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
          const x = stored(k, r);
          if (x) x.zp = { ...x.zp, [s.id]: (x.zp?.[s.id] ?? 0) + pts };
        });
      },
    }, el('input', { name: 'pts', type: 'number', min: 0.5, max: 20, step: 0.5, value: 1, ariaLabel: 'Punkte' }),
    'ZP in',
    el('select', { name: 'test', ariaLabel: 'In welchem Test?' }, ...tests.map((r, i) => el('option', { value: i, textContent: `${G.KINDS[r.kind]} „${short(r.title)}“ ${dateDe(r.date)}` }))),
    el('button', { textContent: 'Anwenden' })) : '';

    return el('div', { className: 'detail-grid' },
      el('div', {},
        el('h4', { textContent: `Noten${subject ? ` ${subject}` : ''} · Stand ${st.avg === null ? '–' : G.gradeText(st.avg)}` }), list(grades, 'noch keine')),
      el('div', {},
        el('h4', { textContent: `Zusatzpunkte · ${num(b.open)} offen (${num(b.got)} gesammelt, ${num(b.used)} angewendet)` }),
        list(got, 'noch keine gesammelt'), add,
        el('h4', { textContent: 'Angewendet in' }), list(used, 'noch in keinem Test'), apply));
  }

  $('#grades-import').onclick = () => $('#xlsx-pick').click();

  return {
    render,
    subject: () => subject ?? '',
    // When locking: no names stay on the page.
    clear() {
      open.clear();
      for (const id of ['#grades-table thead', '#grades-table tbody', '#grades-table tfoot', '#grades-weights', '#grades-key',
        '#wue-table thead', '#wue-table tbody', '#wue-table tfoot']) $(id).replaceChildren();
      $('#grades-sum').textContent = '';
    },
  };
}
