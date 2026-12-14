// "Förderung" tab of the report: per student the WÜs and tests from Excel, answers, disruptions,
// tags and the accommodation (Nachteilsausgleich), those who need attention first.
// Also the Excel import and the editor for tags and accommodation (used in edit mode too).
import * as G from './grades.js';
import { localDate } from './core.js';
import { RULES, byName } from './classroom.js';
import { $, el, toast, notify, confirmed } from './dom.js';

const pct = (p) => (p === null ? '–' : `${Math.round(p * 100)} %`);
const dateDe = (d) => (d ? d.split('-').reverse().slice(0, 2).join('.') + '.' : '');
const day = (ts) => new Date(ts).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
const RANK = { focus: 0, ok: 1, good: 2 };
const FILE = 'xlsx-file'; // handle of the last Excel file (no content), to read it again with one click
const XLSX_TYPE = { description: 'Excel', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } };

// Tags as toggle chips and the accommodation text of one student. update(fn) changes the stored student.
export function profileEditor(s, tags, update) {
  const all = [...tags, ...s.tags.filter((n) => !tags.some((t) => t.name === n)).map((name) => ({ name, tone: 0 }))];
  return [
    el('div', { className: 'chips', role: 'group', ariaLabel: 'Tags' }, ...all.map((t) => {
      const on = s.tags.includes(t.name);
      return el('button', {
        type: 'button', className: `chip tone${t.tone}`, textContent: t.name, ariaPressed: String(on),
        onclick: () => update((x) => { x.tags = on ? x.tags.filter((n) => n !== t.name) : [...x.tags, t.name]; }),
      });
    })),
    el('label', {}, 'Nachteilsausgleich / Hinweis beim Drannehmen',
      el('textarea', {
        rows: 2, maxLength: 300, value: s.nta, placeholder: 'z. B. nicht schriftlich an der Tafel drannehmen',
        onchange: (e) => update((x) => { x.nta = e.target.value.trim(); }),
      })),
    // What the app itself keeps to: the random pick and the seat plan suggestion.
    el('div', { className: 'rules', role: 'group', ariaLabel: 'Nachteilsausgleich-Regeln' }, ...Object.entries(RULES).map(([key, label]) => el('label', { className: 'check' },
      el('input', {
        type: 'checkbox', checked: s.rules.includes(key),
        onchange: (e) => update((x) => { x.rules = e.target.checked ? [...new Set([...x.rules, key])] : x.rules.filter((r) => r !== key); }),
      }), label))),
  ];
}

// subject(): the subject open in the Noten tab, for sheets that do not say which.
export function initSupport({ core, change, imported, subject = () => '' }) {
  let classId = null;
  let since = 0;
  const open = new Set(); // students whose details are shown
  let pending = []; // sheets waiting in the import dialog: { sheet, classId, subject, add }

  const cls = () => core.state.classes.find((c) => c.id === classId);
  const fail = (e) => { if (e.name !== 'AbortError') notify('Excel-Import', e.message); };
  const updateStudent = (sid) => (fn) => change((st) => {
    const s = st.classes.find((c) => c.id === classId)?.students.find((x) => x.id === sid);
    if (s) fn(s);
  }).then(render);

  function render(id = classId, from = since) {
    classId = id;
    since = from;
    const c = cls();
    if (!c) return;
    const tags = core.state.settings.tags;
    const rows = c.students.map((s) => ({ s, p: G.profile(c, s, { since, tags, settings: core.state.settings }) }))
      .sort((a, b) => RANK[a.p.status] - RANK[b.p.status] || b.p.focus.length - a.p.focus.length || a.s.name.localeCompare(b.s.name, 'de'));

    const n = (status) => rows.filter((r) => r.p.status === status).length;
    const must = rows.filter((r) => r.p.wue.must).length;
    $('#focus-sum').replaceChildren(
      el('span', { className: 'n-focus', textContent: `${n('focus')} mit Fokus` }), ' · ',
      ...(must ? [el('span', { className: 'must', textContent: `${must} müssen nächste WÜ abgeben` }), ' · '] : []),
      el('span', { className: 'n-good', textContent: `${n('good')} stehen gut` }));
    const list = (kind) => c.results.filter((r) => r.kind === kind).map((r) => `${r.title}${r.date ? ` (${dateDe(r.date)})` : ''}`).join(', ');
    $('#focus-info').textContent = c.results.length
      ? Object.entries(G.KINDS).map(([k, label]) => list(k) && `${label}: ${list(k)}`).filter(Boolean).join(' · ')
      : 'Noch keine WÜs, Tests oder LKs importiert. „Excel importieren …“ liest deine WÜ-Liste (ein Blatt pro Klasse) und deine Punktelisten von Tests und LKs.';

    $('#focus-table tbody').replaceChildren(...rows.flatMap(({ s, p }) => {
      const shown = open.has(s.id);
      const name = el('button', {
        type: 'button', className: 'link', ariaExpanded: String(shown),
        title: s.nta ? `Nachteilsausgleich: ${s.nta}` : 'Details, Tags und Nachteilsausgleich',
        onclick: () => { if (!open.delete(s.id)) open.add(s.id); render(); },
      }, `${shown ? '▾' : '▸'} ${s.name}`, s.nta ? el('span', { className: 'nta-inline', textContent: ' ⓘ' }) : '');
      const neutral = s.tags.filter((t) => !p.focus.includes(t) && !p.good.includes(t));
      const row = el('tr', {},
        el('td', {}, el('span', { className: `dot ${p.status}`, title: { focus: 'Fokus', good: 'steht gut', ok: 'unauffällig' }[p.status] }), name),
        el('td', { className: p.wue.must ? 'must' : '', textContent: p.wue.held ? `${p.wue.written}/${p.wue.held} · ${pct(p.wue.percent)}` : '–' }),
        el('td', { textContent: p.test.written ? pct(p.test.percent) : '–' }),
        el('td', { textContent: p.plus || p.minus ? `${p.plus}+ ${p.minus}−` : '' }),
        el('td', { textContent: p.praise || '' }),
        el('td', { textContent: p.disruptions || '' }),
        el('td', {}, el('div', { className: 'chips' },
          ...p.focus.map((t) => el('span', { className: 'chip focus', textContent: t })),
          ...p.good.map((t) => el('span', { className: 'chip good', textContent: t })),
          ...neutral.map((t) => el('span', { className: 'chip tone0', textContent: t })))));
      if (!shown) return [row];
      const results = (kinds) => c.results.filter((r) => kinds.includes(r.kind)).map((r) => el('li', {
        textContent: `${r.title}: ${typeof r.points[s.id] === 'number' && r.max ? `${r.points[s.id]} / ${r.max} (${pct(r.points[s.id] / r.max)})` : 'nicht geschrieben'}`,
      }));
      const wue = results(['wue']);
      const tests = results(G.TESTS);
      const notes = c.results.filter((r) => r.kind === 'note' && typeof r.points[s.id] === 'number')
        .map((r) => el('li', { textContent: `${r.title}${r.date ? ` (${dateDe(r.date)})` : ''}: Note ${String(r.points[s.id]).replace('.', ',')}` }));
      const praise = [...s.praise].reverse().map((x) => el('li', {}, `${day(x.ts)} – ${x.text} `, el('button', {
        type: 'button', className: 'link', textContent: 'löschen',
        onclick: async () => {
          if (await confirmed('Lob löschen?', `${day(x.ts)} – ${x.text} bei ${s.name}`, 'Löschen', true)) updateStudent(s.id)((k) => { k.praise = k.praise.filter((y) => y.ts !== x.ts); });
        },
      })));
      const list = (items) => (items.length ? el('ul', {}, ...items) : el('p', { className: 'muted', textContent: 'keine' }));
      return [row, el('tr', { className: 'detail' }, el('td', { colSpan: 7 }, el('div', { className: 'detail-grid' },
        el('div', {},
          el('h4', { textContent: 'WÜs' }), list(wue),
          el('h4', { textContent: 'Tests, LKs, Protokolle' }), list(tests),
          el('h4', { textContent: 'Weitere Noten (Stand und Gewichtung: Tab „Noten“)' }), list(notes),
          el('h4', { textContent: 'Lob und positive Notizen' }), list(praise)),
        el('div', {}, el('h4', { textContent: 'Tags' }), ...profileEditor(s, tags, updateStudent(s.id))))))];
    }));
    if (!rows.length) $('#focus-table tbody').append(el('tr', {}, el('td', { colSpan: 7, className: 'muted', textContent: 'Noch keine Schüler in dieser Klasse.' })));
    core.store.get(FILE).then((h) => {
      $('#xlsx-again').hidden = !h;
      if (h) $('#xlsx-again span').textContent = `Neu einlesen: ${h.name}`;
    });
  }

  // ---------- Excel import ----------

  async function load(file) {
    const info = { name: file.name, modified: file.lastModified ? localDate(new Date(file.lastModified)) : localDate() };
    const sheets = (await G.readXlsx(await file.arrayBuffer())).map((x) => G.parseSheet(x, info))
      .filter((s) => s?.students.length && (s.items.length || s.grades));
    if (!sheets.length) throw new Error('In der Datei steht keine Tabelle mit einer Spalte „Name“ und Punkten.');
    const guess = (sheet) => G.guessClass(core.state.classes, sheet, cls() ?? null)?.id ?? '';
    pending = sheets.map((sheet) => ({ sheet, classId: guess(sheet), add: false, file: file.name }));
    for (const p of pending) p.subject = guessSubject(p);
    $('#xlsx-file').textContent = file.name;
    renderImport();
    $('#xlsx').showModal();
  }

  // A subject of the class named in the sheet ("Fach: Physik"), its name ("8a-Phy") or the file name;
  // else the one open in the Noten tab, else the class's first.
  function guessSubject(p) {
    const own = core.state.classes.find((k) => k.id === p.classId)?.subjects ?? [];
    const words = `${p.sheet.subject ?? ''} ${p.sheet.sheet} ${p.file}`.toLowerCase().split(/[^a-zäöüß]+/).filter((w) => w.length >= 3);
    return own.find((x) => words.some((w) => x.toLowerCase().startsWith(w))) ?? (own.includes(subject()) ? subject() : own[0] ?? '');
  }

  function renderImport() {
    const { classes } = core.state;
    $('#xlsx-list').replaceChildren(...pending.map((p) => {
      const c = classes.find((k) => k.id === p.classId);
      const rows = c ? G.matchRows(c, p.sheet) : [];
      const missing = rows.filter((r) => !r.student).map((r) => r.name);
      // Names not found, or assigned by hand: a choice among the students no other row has.
      const used = new Set(rows.map((r) => r.student?.id));
      const assign = (i) => {
        const row = p.sheet.students[i];
        const free = c.students.filter((s) => !used.has(s.id) || s.id === row.pick).sort(byName);
        return el('li', {}, el('label', { className: 'inline' }, `„${row.name}“ ist`,
          el('select', { onchange: (e) => { row.pick = e.target.value || undefined; renderImport(); } },
            el('option', { value: '', textContent: '– nicht gefunden –' }),
            ...free.map((s) => el('option', { value: s.id, textContent: s.name, selected: s.id === row.pick })))));
      };
      const { items, kind, skipped } = p.sheet;
      const what = kind === 'zp'
        ? `Zusatzpunkte: ${items.length} Spalte${items.length === 1 ? '' : 'n'} (${items.map((i) => i.title).join(', ')}), ${p.sheet.students.reduce((n, x) => n + x.values.filter((v) => v > 0).length, 0)} Einträge`
        : p.sheet.whole
          ? `${G.KINDS[kind]} mit ${items[0].max ?? '?'} BE vom ${dateDe(items[0].date) || '–'}, ${p.sheet.students.length} geschrieben`
            + (p.sheet.students.some((x) => x.zp) ? ', mit Zusatzpunkten (ZP)' : '')
          : `${items.length} ${G.KINDS[kind]}${items.length === 1 ? '' : 's'}: ${items.map((i) => i.title).join(', ') || '–'}`;
      const same = c && p.sheet.whole && c.results.find((r) => G.sameResult(c, r, { kind, title: items[0].title, subject: p.subject }));
      return el('li', {},
        el('div', { className: 'row' },
          el('strong', { textContent: `Blatt „${p.sheet.sheet}“${p.sheet.subject ? ` · ${p.sheet.subject}` : ''}` }),
          el('span', { className: 'spacer' }),
          el('label', { className: 'inline' }, 'Klasse',
            el('select', { onchange: (e) => { p.classId = e.target.value; p.subject = guessSubject(p); for (const r of p.sheet.students) delete r.pick; renderImport(); } },
              el('option', { value: '', textContent: '– nicht importieren –', selected: !c }),
              ...[...classes].sort(byName).map((k) => el('option', { value: k.id, textContent: k.name, selected: k === c })))),
          kind !== 'zp' && c?.subjects.length ? el('label', { className: 'inline' }, 'Fach',
            el('select', { onchange: (e) => { p.subject = e.target.value; renderImport(); } },
              ...c.subjects.map((x) => el('option', { value: x, textContent: x, selected: x === p.subject })))) : ''),
        kind === 'zp' ? '' : el('div', { className: 'row' },
          el('label', { className: 'inline' }, 'Art',
            el('select', { onchange: (e) => { p.sheet.kind = e.target.value; renderImport(); } },
              ...Object.entries(G.KINDS).filter(([k]) => k !== 'note' && (p.sheet.whole ? k !== 'wue' : true))
                .map(([k, label]) => el('option', { value: k, textContent: label, selected: k === kind })))),
          p.sheet.whole ? el('label', { className: 'inline grow' }, 'Name',
            el('input', { value: items[0].title, maxLength: 80, onchange: (e) => { items[0].title = e.target.value.trim() || items[0].title; renderImport(); } })) : ''),
        el('p', { className: 'muted', textContent: what
          + (p.sheet.grades ? ' · mit Spalte „Note“' : '')
          + (skipped.length ? ` · ohne Max.-Punkte, nicht übernommen: ${skipped.join(', ')}` : '')
          + (same ? ` · ersetzt „${same.title}“${same.date ? ` vom ${dateDe(same.date)}` : ''}` : '') }),
        c ? el('p', { textContent: `${rows.length - missing.length} von ${rows.length} Namen zugeordnet.${missing.length ? ' Anders geschrieben? Dann hier zuordnen – die App merkt sich die Schreibweise:' : ''}` }) : '',
        c ? el('ul', { className: 'xlsx-assign' }, ...rows.map((r, i) => (!r.student || p.sheet.students[i].pick ? assign(i) : '')).filter(Boolean)) : '',
        c && missing.length ? el('label', { className: 'check' },
          el('input', { type: 'checkbox', checked: p.add, onchange: (e) => { p.add = e.target.checked; } }),
          `Nicht gefundene als neue Schüler anlegen (${missing.map(G.shortName).join(', ')})`) : '');
    }));
  }

  async function pick() {
    if (!window.showOpenFilePicker) return $('#xlsx-input').click();
    const [h] = await showOpenFilePicker({ types: [XLSX_TYPE] });
    await core.store.put({ [FILE]: h });
    await load(await h.getFile());
  }

  async function again() {
    const h = await core.store.get(FILE);
    if (!h) return;
    if (await h.queryPermission() !== 'granted' && await h.requestPermission() !== 'granted') {
      throw new Error('Der Zugriff auf die Datei wurde nicht erlaubt.');
    }
    await load(await h.getFile());
  }

  $('#xlsx-pick').onclick = () => pick().catch(fail);
  $('#xlsx-again').onclick = () => again().catch(fail);
  $('#xlsx-input').onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) load(file).catch(fail);
  };
  $('#xlsx-cancel').onclick = () => $('#xlsx').close();
  $('#xlsx-do').onclick = async () => {
    const chosen = pending.filter((p) => p.classId);
    const done = [];
    if (chosen.length) {
      await change((st) => {
        for (const p of chosen) {
          const c = st.classes.find((k) => k.id === p.classId);
          if (!c) continue;
          const r = G.importSheet(c, p.sheet, p.add, c.subjects.includes(p.subject) ? p.subject : '');
          done.push(`${c.name}${p.subject && p.sheet.kind !== 'zp' ? ` ${p.subject}` : ''}: ${r.matched + r.added} Schüler, ${p.sheet.kind === 'zp' ? 'Zusatzpunkte' : p.sheet.whole ? `${G.KINDS[p.sheet.kind]} „${p.sheet.items[0].title}“` : `${p.sheet.items.length} ${G.KINDS[p.sheet.kind]}${p.sheet.items.length === 1 ? '' : 's'}`}${p.sheet.grades ? ', Noten' : ''}`);
        }
      });
    }
    $('#xlsx').close();
    pending = [];
    if (done.length) toast(`Importiert – ${done.join(' · ')}`);
    render();
    imported?.();
  };

  return {
    render,
    // When locking: no names stay on the page.
    clear() {
      pending = [];
      open.clear();
      for (const id of ['#focus-table tbody', '#xlsx-list', '#focus-sum']) $(id).replaceChildren();
      $('#focus-info').textContent = '';
    },
  };
}
