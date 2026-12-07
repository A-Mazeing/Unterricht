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
const SUMMARY = /^(durchschnitt|mittelwert|schnitt|summe|bei nur)/i;
// Computed columns right of the results (in grade lists often without an empty column before them).
const COMPUTED = /^(summe|gesamt|prozent|note|zensur)\b|^%/i;

// One sheet in the layout of the WÜ template: a header row with "Name" and one column per
// exercise or test, optional rows "Datum" and "Max. Punkte", then one row per student.
// The computed columns to the right (after an empty header, or "Summe", "%", "Note") are left out;
// a "Note" column is read as the grade.
// Returns null for sheets without such a table (e.g. the instructions sheet).
export function parseSheet({ name, rows }) {
  const at = (r, c) => rows[r]?.[c] ?? null;
  const head = rows.findIndex((row) => row?.some((v) => /^name$/i.test(str(v))));
  if (head < 0) return null;
  const nameCol = rows[head].findIndex((v) => /^name$/i.test(str(v)));
  const label = (re) => {
    for (const row of rows.slice(0, head)) {
      const i = row?.findIndex((v) => re.test(str(v))) ?? -1;
      if (i >= 0) return str(row[i + 1]) || null;
    }
    return null;
  };
  const items = [];
  for (let c = nameCol + 1; str(at(head, c)) && !COMPUTED.test(str(at(head, c))); c++) items.push({ col: c, title: str(at(head, c)), date: null, max: null });
  // A grade column ("Note") may sit among the computed columns on the right.
  const gradeCol = rows[head].findIndex((v, c) => c > nameCol && /^(note|zensur)\b/i.test(str(v)));
  const students = [];
  for (let r = head + 1; r < rows.length; r++) {
    const who = str(at(r, nameCol));
    if (!who || SUMMARY.test(who)) continue;
    if (/^datum$/i.test(who)) {
      for (const it of items) if (typeof at(r, it.col) === 'number') it.date = excelDate(at(r, it.col));
    } else if (/^max/i.test(who)) {
      for (const it of items) if (at(r, it.col) > 0) it.max = at(r, it.col);
    } else {
      students.push({ name: who, values: items.map((it) => (typeof at(r, it.col) === 'number' ? at(r, it.col) : null)), grade: gradeCol < 0 ? null : grade(at(r, gradeCol)) });
    }
  }
  // Only columns somebody wrote; without the maximum there is no percentage.
  const written = items.map((it, i) => ({ ...it, i })).filter((it) => students.some((s) => s.values[it.i] !== null));
  const used = written.filter((it) => it.max);
  const words = [name, ...rows.slice(0, head).flat(), ...items.map((it) => it.title)].map(str).join(' ');
  return {
    sheet: name,
    cls: label(/^klasse:?$/i) ?? /^\s*(\d+\s*[a-zäöü]?)(?![a-zäöü])/i.exec(name)?.[1].replace(/\s+/g, '') ?? null,
    subject: label(/^fach:?$/i),
    kind: /übung|\bwü/i.test(words) ? 'wue' : 'test',
    items: used.map(({ title, date, max }) => ({ title, date, max })),
    students: students.map((s) => ({ name: s.name, values: used.map((it) => s.values[it.i]), grade: s.grade })),
    grades: students.some((s) => s.grade !== null),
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
  sheet.items.forEach((it, j) => {
    const points = {};
    for (const r of rows) if (r.student && r.values[j] !== null) points[r.student.id] = r.values[j];
    const entry = { kind: sheet.kind, title: it.title, date: it.date, max: it.max, points };
    const i = cls.results.findIndex((x) => x.kind === entry.kind && x.title === entry.title);
    if (i >= 0) cls.results[i] = entry;
    else cls.results.push(entry);
  });
  if (sheet.grades) { // one entry per sheet: { kind: 'note', title, date, points: id → grade }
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
// "4 oder schlechter": such students are called on a bit more often, so they stay in view.
export const WEAK_GRADE = 4;
export const GRADE_BOOST = 1.5; // shortcut: fixed factor; make it a setting if it feels too strong or weak

// Tests: the average percentage of all tests written.
export function testSummary(results, id) {
  const done = results.filter((r) => r.kind === 'test' && typeof r.points[id] === 'number');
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
export function profile(cls, s, { since, tags }) {
  const wue = wueSummary(cls.results, s.id);
  const test = testSummary(cls.results, s.id);
  const note = latestGrade(cls.results, s.id);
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
  if (note !== null && Math.round(note) >= WEAK_GRADE) focus.push(`Note ${String(note).replace('.', ',')}`);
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
