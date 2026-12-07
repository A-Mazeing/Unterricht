// Results of weekly exercises ("WÜ") and tests from Excel, and what they say about each student,
// without any UI. An .xlsx file is a ZIP archive of XML files like a .docx, so no library is needed.
import { unzip } from './plans.js';
import { addStudents } from './classroom.js';

const M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NOT_XLSX = 'Die Datei ist keine lesbare Excel-Datei (.xlsx).';

async function xml(buf, name) {
  const bytes = await unzip(buf, name);
  return bytes && new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
}
const texts = (node) => [...node.getElementsByTagNameNS(M, 't')].map((t) => t.textContent).join('');
// "C7" → [6, 2]: row and column, counted from 0
function ref(r) {
  const [, letters, digits] = /^([A-Z]+)(\d+)$/.exec(r);
  let col = 0;
  for (const ch of letters) col = col * 26 + ch.charCodeAt(0) - 64;
  return [Number(digits) - 1, col - 1];
}
const excelDate = (serial) => new Date(Math.round((serial - 25569) * 864e5)).toISOString().slice(0, 10);

// All sheets in tab order, each as rows of cell values (number, string, boolean; missing = empty).
// Formulas count with the result Excel saved last.
export async function readXlsx(buf) {
  let wb;
  try { wb = await xml(buf, 'xl/workbook.xml'); } catch { throw new Error(NOT_XLSX); }
  if (!wb) throw new Error(NOT_XLSX);
  const rels = await xml(buf, 'xl/_rels/workbook.xml.rels');
  const target = new Map([...rels.getElementsByTagName('Relationship')].map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const shared = await xml(buf, 'xl/sharedStrings.xml');
  const strings = shared ? [...shared.getElementsByTagNameNS(M, 'si')].map(texts) : [];
  const sheets = [];
  for (const s of wb.getElementsByTagNameNS(M, 'sheet')) {
    const t = target.get(s.getAttributeNS(R, 'id')) ?? '';
    const doc = await xml(buf, t.startsWith('/') ? t.slice(1) : `xl/${t}`);
    if (!doc) continue;
    const rows = [];
    for (const c of doc.getElementsByTagNameNS(M, 'c')) {
      if (!c.hasAttribute('r')) continue; // shortcut: Excel always writes it; other tools may not
      const [r, col] = ref(c.getAttribute('r'));
      const type = c.getAttribute('t');
      const v = c.getElementsByTagNameNS(M, 'v')[0]?.textContent;
      let value = null;
      if (type === 's') value = strings[Number(v)] ?? null;
      else if (type === 'inlineStr') value = texts(c);
      else if (type === 'str') value = v ?? null;
      else if (type === 'b') value = v === '1';
      else if (type !== 'e' && v) value = Number(v); // 'e' = error like #DIV/0!
      if (value !== null && value !== '') (rows[r] ??= [])[col] = value;
    }
    sheets.push({ name: s.getAttribute('name'), rows });
  }
  return sheets;
}

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
// 1–6 from a number or a text like "4-" or "3,5"; anything else is no grade.
const grade = (v) => {
  const n = Number(/^[1-6]([.,]\d+)?/.exec(str(v))?.[0].replace(',', '.'));
  return n >= 1 && n <= 6 ? n : null;
};
const SUMMARY = /^(durchschnitt|mittelwert|schnitt|summe|bei nur|anzahl|note\b|notendurchschnitt|notenspiegel)/i;
// Computed columns right of the results (in grade lists often without an empty column before them).
const COMPUTED = /^(summe|gesamt|prozent|note|zensur)\b|^%/i;

// Kinds of results. Tests, LKs, Klassenarbeiten and Protokolle carry points per student and one grade
// each; WÜs count together (the two best make one grade); "note" is a grade column of its own.
export const KINDS = { lk: 'LK', test: 'Test', ka: 'Klassenarbeit', protokoll: 'Protokoll', wue: 'WÜ', note: 'Note' };
export const TESTS = ['lk', 'test', 'ka', 'protokoll'];
export const DEFAULT_WEIGHTS = { lk: 1, test: 1, ka: 2, protokoll: 1, wue: 1, note: 1 };
const kindOf = (words) => (/protokoll/i.test(words) ? 'protokoll' : /übung|\bwü/i.test(words) ? 'wue'
  : /klassenarbeit|klausur/i.test(words) ? 'ka' : /leistungskontrolle|\blk\b/i.test(words) ? 'lk' : 'test');
// "Test: Vernetzte Systeme – Klasse 08f (03.11.2026, 23 BE)" → "Test: Vernetzte Systeme"
const cleanTitle = (t) => t.replace(/_/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/\b(klasse|kl)\.?\s*0?\d+\s*[a-zäöü]?(?![a-zäöü])/gi, ' ')
  .replace(/[_\s]+/g, ' ').replace(/^[\s–-]+|[\s–:-]+$/g, '').replace(/\s+[–-]\s+[–-]\s+/g, ' – ').trim();
const classIn = (t) => /\b(?:klasse|kl)\.?[\s-]*0?(\d+\s*[a-zäöü]?)(?![a-zäöü])/i.exec(t.replace(/_/g, ' '))?.[1].replace(/\s+/g, '') ?? null;
const dateIn = (t) => {
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(t);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
};
const ddmm = (d) => `${d.slice(8)}.${d.slice(5, 7)}.`;

// One sheet from Excel, three layouts:
// - WÜ template: a header row with "Name" and one column per exercise, optional rows "Datum" and
//   "Max. Punkte", then one row per student; computed columns to the right are left out.
// - Test/LK template: like that, but the columns are the tasks of one test, followed by "Summe", "Prozent",
//   "Note" and maybe "ZP" (bonus points used in this test). The whole sheet is one result.
// - Bonus points ("Zusatzpunkte" in the title): a row "Woche" or "Datum" with a date per column, a number
//   per student and column.
// file: { name, modified } of the Excel file (title, class, kind and date may only be in its name).
// Returns null for sheets without such a table (e.g. the instructions or the grading key).
export function parseSheet({ name, rows }, file = { name: '', modified: null }) {
  const at = (r, c) => rows[r]?.[c] ?? null;
  const head = rows.findIndex((row) => row?.some((v) => /^name\b/i.test(str(v))));
  if (head < 0) return null;
  const nameCol = rows[head].findIndex((v) => /^name\b/i.test(str(v)));
  const label = (re) => {
    for (const row of rows.slice(0, head)) {
      const i = row?.findIndex((v) => re.test(str(v))) ?? -1;
      if (i >= 0) return str(row[i + 1]) || null;
    }
    return null;
  };
  const fileBase = file.name.replace(/\.[^.]*$/, '').replace(/_/g, ' ');
  const top = rows.slice(0, head).flat().map(str).filter(Boolean);
  const titleCell = top.find((v) => v.length > 3 && !/^(legende|klasse|fach|schuljahr|datum)\b/i.test(v)) ?? '';
  const rowOf = (re) => rows.findIndex((row, r) => r > head && re.test(str(row?.[nameCol])));
  const maxRow = rowOf(/^max/i);
  const dateRow = rowOf(/^(datum|woche)\b/i);
  const cls = label(/^klasse:?$/i) ?? classIn(titleCell) ?? /^\s*(\d+\s*[a-zäöü]?)(?![a-zäöü])/i.exec(name)?.[1].replace(/\s+/g, '') ?? classIn(fileBase);
  const base = { sheet: name, src: `${file.name}|${name}`, cls, subject: label(/^fach:?$/i), grades: false, skipped: [] };
  const studentRows = () => rows.map((row, r) => r).filter((r) => r > head && r !== maxRow && r !== dateRow
    && str(at(r, nameCol)) && !SUMMARY.test(str(at(r, nameCol))));
  const num = (v) => (typeof v === 'number' ? v : null);

  if (/zusatzpunkt|\bzp\b|bonus/i.test([name, fileBase, ...top].join(' '))) {
    const width = Math.max(...rows.map((row) => row?.length ?? 0));
    const items = [];
    for (let c = nameCol + 1; c < width; c++) {
      const date = num(at(dateRow, c)) === null ? null : excelDate(at(dateRow, c));
      const title = str(at(head, c));
      if (date || title) items.push({ col: c, title: title || `Woche ab ${ddmm(date)}`, date, max: null });
    }
    return {
      ...base, kind: 'zp', items: items.map(({ title, date }) => ({ title, date, max: null })),
      students: studentRows().map((r) => ({ name: str(at(r, nameCol)), values: items.map((it) => num(at(r, it.col))), grade: null })),
    };
  }

  const kind = kindOf([name, fileBase, ...top, ...rows[head].map(str)].join(' '));
  const sumCol = rows[head].findIndex((v, c) => c > nameCol && /^(summe|gesamt)\b/i.test(str(v)));
  // A grade column ("Note") may sit among the computed columns on the right.
  const gradeCol = rows[head].findIndex((v, c) => c > nameCol && /^(note|zensur)\b/i.test(str(v)));

  if (kind !== 'wue' && sumCol > 0) {
    const zpCol = [head, maxRow].map((r) => (rows[r] ?? []).findIndex((v, c) => c > nameCol && /^(zp|zusatzpunkte?)$/i.test(str(v)))).find((c) => c > 0) ?? -1;
    const tasks = (r) => rows[r]?.slice(nameCol + 1, sumCol).filter((v) => typeof v === 'number') ?? [];
    const max = num(at(maxRow, sumCol)) ?? (tasks(maxRow).reduce((a, b) => a + b, 0) || null);
    const students = studentRows().map((r) => ({
      name: str(at(r, nameCol)),
      values: [num(at(r, sumCol)) ?? (tasks(r).length ? tasks(r).reduce((a, b) => a + b, 0) : null)],
      grade: gradeCol < 0 ? null : grade(at(r, gradeCol)),
      zp: zpCol < 0 ? 0 : num(at(r, zpCol)) ?? 0,
    })).filter((x) => x.values[0] !== null || x.grade !== null);
    const title = cleanTitle(titleCell || fileBase) || name;
    const date = dateIn(titleCell) ?? (dateRow > 0 && num(at(dateRow, sumCol)) ? excelDate(at(dateRow, sumCol)) : null) ?? file.modified;
    return {
      ...base, kind, whole: true, items: [{ title, date, max }], students,
      grades: students.some((x) => x.grade !== null), skipped: max ? [] : [title],
    };
  }

  const items = [];
  for (let c = nameCol + 1; str(at(head, c)) && !COMPUTED.test(str(at(head, c))); c++) items.push({ col: c, title: str(at(head, c)), date: null, max: null });
  for (const it of items) {
    if (num(at(dateRow, it.col)) !== null) it.date = excelDate(at(dateRow, it.col));
    if (at(maxRow, it.col) > 0) it.max = at(maxRow, it.col);
  }
  const students = studentRows().map((r) => ({
    name: str(at(r, nameCol)), values: items.map((it) => num(at(r, it.col))), grade: gradeCol < 0 ? null : grade(at(r, gradeCol)),
  }));
  // Only columns somebody wrote; without the maximum there is no percentage.
  const written = items.map((it, i) => ({ ...it, i })).filter((it) => students.some((x) => x.values[it.i] !== null));
  const used = written.filter((it) => it.max);
  return {
    ...base, kind,
    items: used.map(({ title, date, max }) => ({ title, date, max })),
    students: students.map((x) => ({ name: x.name, values: used.map((it) => x.values[it.i]), grade: x.grade })),
    grades: students.some((x) => x.grade !== null),
    skipped: written.filter((it) => !it.max).map((it) => it.title),
  };
}

// ---------- names ----------

const norm = (s) => s.normalize('NFC').toLowerCase().replace(/[.\s]+/g, ' ').trim();
// "Nachname, Vorname" or "Vorname Nachname" → [first, last]
function split(name) {
  const [a, b] = name.split(',');
  if (b !== undefined) return [b.trim(), a.trim()];
  const words = name.trim().split(/\s+/);
  return [words[0], words.slice(1).join(' ')];
}

// The app's student a name from Excel belongs to. The app may keep just "Vorname N." or the
// first name; it counts only if exactly one student fits.
export function matchStudent(name, students) {
  const [first, last] = split(name).map(norm);
  const full = `${first} ${last}`.trim();
  const fits = (s) => {
    const n = norm(s.name);
    if (n === norm(name) || n === full) return true;
    // "anna b" fits "anna bauer", "anna" fits "anna bauer", but "anna" does not fit "annabelle x"
    return full.startsWith(n) && (full[n.length] === ' ' || / \S$/.test(n));
  };
  const hits = students.filter(fits);
  return hits.length === 1 ? hits[0] : null;
}

// "Bauer, Anna" → "Anna B.", the short form the app suggests for names.
export function shortName(name) {
  const [first, last] = split(name);
  return last ? `${first} ${last[0]}.` : first;
}

// Pairs the rows of a sheet with students; two rows on the same student both count as not found.
export function matchRows(cls, sheet) {
  const hits = sheet.students.map((r) => matchStudent(r.name, cls.students));
  const twice = new Set(hits.filter((h, i) => h && hits.indexOf(h) !== i));
  return sheet.students.map((r, i) => ({ ...r, student: twice.has(hits[i]) ? null : hits[i] }));
}

// Stores the results of a sheet in a class. The sheet is the source: a result with the same
// kind and title is replaced. addMissing creates students for rows without a match.
export function importSheet(cls, sheet, addMissing = false) {
  const rows = matchRows(cls, sheet);
  const missing = rows.filter((r) => !r.student);
  if (addMissing && missing.length) {
    const taken = new Set(cls.students.map((s) => s.name));
    const names = missing.map((r) => {
      const n = taken.has(shortName(r.name)) ? split(r.name).join(' ') : shortName(r.name);
      taken.add(n);
      return n;
    });
    const start = cls.students.length;
    addStudents(cls, names);
    missing.forEach((r, i) => { r.student = cls.students[start + i]; });
  }
  if (sheet.kind === 'zp') { // the sheet is the source of its bonus points; those added in the app stay
    for (const x of cls.students) x.bonus = x.bonus.filter((b) => b.src !== sheet.src);
    for (const r of rows) {
      if (!r.student) continue;
      sheet.items.forEach((it, j) => {
        if (r.values[j] > 0) r.student.bonus.push({ date: it.date, pts: r.values[j], reason: it.title, src: sheet.src });
      });
    }
    return { matched: rows.length - missing.length, added: addMissing ? missing.length : 0, missing: addMissing ? [] : missing.map((r) => r.name) };
  }
  sheet.items.forEach((it, j) => {
    const points = {};
    for (const r of rows) if (r.student && r.values[j] !== null) points[r.student.id] = r.values[j];
    const entry = { kind: sheet.kind, title: it.title, date: it.date, max: it.max, points };
    if (sheet.whole) {
      entry.grades = Object.fromEntries(rows.filter((r) => r.student && r.grade !== null).map((r) => [r.student.id, r.grade]));
      entry.zp = Object.fromEntries(rows.filter((r) => r.student && r.zp > 0).map((r) => [r.student.id, r.zp]));
    }
    const i = cls.results.findIndex((x) => x.kind === entry.kind && x.title === entry.title);
    if (i >= 0) cls.results[i] = entry;
    else cls.results.push(entry);
  });
  if (sheet.grades && !sheet.whole) { // one entry per sheet: { kind: 'note', title, date, points: id → grade }
    const points = {};
    for (const r of rows) if (r.student && r.grade !== null) points[r.student.id] = r.grade;
    const date = sheet.items.map((it) => it.date).filter(Boolean).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
    const entry = { kind: 'note', title: sheet.sheet, date, max: null, points };
    const i = cls.results.findIndex((x) => x.kind === 'note' && x.title === entry.title);
    if (i >= 0) cls.results[i] = entry;
    else cls.results.push(entry);
  }
  return { matched: rows.length - missing.length, added: addMissing ? missing.length : 0, missing: addMissing ? [] : missing.map((r) => r.name) };
}

// ---------- what the results say ----------

// Weekly exercises as the template counts them: the two best by percentage (the earlier one
// on a tie). "must": two were held and nothing was handed in, so the next one is compulsory.
export function wueSummary(results, id) {
  const wue = results.filter((r) => r.kind === 'wue');
  const done = wue.map((r, i) => ({ r, i, p: r.points[id] })).filter((x) => typeof x.p === 'number');
  const best = [...done].sort((a, b) => b.p / b.r.max - a.p / a.r.max || a.i - b.i).slice(0, 2);
  const max = best.reduce((n, x) => n + x.r.max, 0);
  return {
    held: wue.length,
    written: done.length,
    percent: max ? best.reduce((n, x) => n + x.p, 0) / max : null,
    must: done.length === 0 && wue.length >= 2,
  };
}

// The student's latest imported grade (by date, then import order), or null.
export function latestGrade(results, id) {
  const notes = results.filter((r) => r.kind === 'note' && typeof r.points[id] === 'number');
  return notes.length ? notes.reduce((a, b) => ((b.date ?? '') >= (a.date ?? '') ? b : a)).points[id] : null;
}
// ---------- grades and bonus points ----------

// The grading key of the Excel templates (Notenschlüssel): from 93 % a 1, 80 % a 2, …
// shortcut: one fixed key as in the templates; make it a setting if a class or school uses another
const KEY = [[0.93, 1], [0.8, 2], [0.6, 3], [0.45, 4], [0.25, 5]];
export const gradeFor = (p) => KEY.find(([min]) => p >= min - 1e-6)?.[1] ?? 6;
export const gradeText = (g) => String(Math.round(g * 10) / 10).replace('.', ',');

// Every grade of a student: tests and the like (with the bonus points used in them: they add to the
// points, and the grade follows the key), the WÜ grade (two best WÜs) and grade columns.
// → [{ kind, title, date, points, max, zp, grade, weight, r }], and avg: the weighted average (null without grades)
export function standing(cls, s, weights = DEFAULT_WEIGHTS) {
  const items = [];
  for (const r of cls.results) {
    if (TESTS.includes(r.kind)) {
      const p = r.points[s.id];
      const g = r.grades?.[s.id];
      if (typeof p !== 'number' && typeof g !== 'number') continue;
      const zp = r.zp?.[s.id] ?? 0;
      const grade = typeof p === 'number' && r.max && (zp || typeof g !== 'number') ? gradeFor(Math.min(1, (p + zp) / r.max)) : g ?? null;
      items.push({ kind: r.kind, title: r.title, date: r.date, points: p ?? null, max: r.max, zp, grade, r });
    } else if (r.kind === 'note' && typeof r.points[s.id] === 'number') {
      items.push({ kind: 'note', title: r.title, date: r.date, points: null, max: null, zp: 0, grade: r.points[s.id], r });
    }
  }
  const wue = wueSummary(cls.results, s.id);
  if (wue.percent !== null) items.push({ kind: 'wue', title: 'WÜ (zwei beste)', date: null, points: null, max: null, zp: 0, grade: gradeFor(wue.percent), percent: wue.percent });
  for (const it of items) it.weight = weights[it.kind] ?? 1;
  const counted = items.filter((it) => it.grade !== null && it.weight > 0);
  const w = counted.reduce((n, it) => n + it.weight, 0);
  return { items: items.sort((a, b) => (a.date ?? '9').localeCompare(b.date ?? '9')), avg: w ? counted.reduce((n, it) => n + it.grade * it.weight, 0) / w : null };
}

// Bonus points: collected (s.bonus, imported or added in the app) and used in tests (result.zp).
export function bonus(cls, s) {
  const got = s.bonus.reduce((n, b) => n + b.pts, 0);
  const used = cls.results.reduce((n, r) => n + (r.zp?.[s.id] ?? 0), 0);
  return { got, used, open: Math.max(0, got - used) }; // ZP from an Excel test may have no entry where they were collected
}

// A reason for bonus points as typed in the settings or the menu: "Physik-Olympiade +3" → 3 points, without "+n" 1.
export function bonusReason(line) {
  const m = /^(.*?)\s*\+\s*(\d+(?:[.,]\d+)?)\s*(?:zp|punkte?)?$/i.exec(line.trim());
  const pts = m ? Number(m[2].replace(',', '.')) : 1;
  return { reason: (m ? m[1] : line).trim(), pts: pts > 0 ? Math.min(pts, 20) : 1 };
}

// "4 oder schlechter": such students are called on a bit more often, so they stay in view.
export const WEAK_GRADE = 4;
export const GRADE_BOOST = 1.5; // shortcut: fixed factor; make it a setting if it feels too strong or weak

// Tests: the average percentage of all tests written.
export function testSummary(results, id) {
  const done = results.filter((r) => TESTS.includes(r.kind) && r.max && typeof r.points[id] === 'number');
  return { written: done.length, percent: done.length ? done.reduce((n, r) => n + r.points[id] / r.max, 0) / done.length : null };
}

// Tags in the settings are written one per line, "+" in front = good sign, "-" = needs attention.
export function parseTags(text) {
  return [...new Set(text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 16).map((l) => {
    const tone = /^\+/.test(l) ? 1 : /^[-−–]/.test(l) ? -1 : 0;
    return { name: l.replace(/^[+\-−–]\s*/, '').slice(0, 30), tone };
  }).filter((t) => t.name);
}
export const tagsText = (tags) => tags.map((t) => `${t.tone > 0 ? '+ ' : t.tone < 0 ? '- ' : ''}${t.name}`).join('\n');

const pct = (p) => `${Math.round(p * 100)} %`;
export const WEAK = 0.5; // shortcut: fixed thresholds for "weak" and "strong"; make them settings if they do not fit
export const STRONG = 0.85;

// Everything about one student at a glance, with the reasons to look closer ("focus")
// and the signs that things go well ("good"). since: start of the period for disruptions, answers and praise.
export function profile(cls, s, { since, tags, weights = DEFAULT_WEIGHTS }) {
  const wue = wueSummary(cls.results, s.id);
  const test = testSummary(cls.results, s.id);
  const note = standing(cls, s, weights).avg;
  const disruptions = s.disruptions.filter((d) => d.ts >= since).length;
  const ratings = s.ratings.filter((r) => r.ts >= since);
  const plus = ratings.filter((r) => r.v > 0).length;
  const minus = ratings.filter((r) => r.v < 0).length;
  const praise = s.praise.filter((p) => p.ts >= since).length;
  const tone = (name) => tags.find((t) => t.name === name)?.tone ?? 0;
  const focus = [];
  const good = [];
  if (wue.must) focus.push('muss nächste WÜ abgeben');
  if (wue.percent !== null && wue.percent < WEAK) focus.push(`WÜ ${pct(wue.percent)}`);
  if (test.percent !== null && test.percent < WEAK) focus.push(`Tests ${pct(test.percent)}`);
  if (note !== null && Math.round(note) >= WEAK_GRADE) focus.push(`Note ${gradeText(note)}`);
  if (disruptions >= 3) focus.push(`${disruptions} Störungen`);
  if (minus >= 2 && minus > plus) focus.push('oft schwache Antworten');
  focus.push(...s.tags.filter((t) => tone(t) < 0));
  if (wue.percent >= STRONG) good.push(`WÜ ${pct(wue.percent)}`);
  if (test.percent >= STRONG) good.push(`Tests ${pct(test.percent)}`);
  if (plus >= 2 && plus > minus) good.push('oft gute Antworten');
  if (praise >= 2) good.push(`${praise}× Lob`);
  good.push(...s.tags.filter((t) => tone(t) > 0));
  return { wue, test, note, disruptions, plus, minus, praise, focus, good, status: focus.length ? 'focus' : good.length ? 'good' : 'ok' };
}
