// Results of weekly exercises ("WÜ") and tests from Excel, and what they say about each student,
// without any UI. An .xlsx file is a ZIP archive of XML files like a .docx, so no library is needed.
import { unzip, sameClass } from './plans.js';
import { addStudents, lessonSubject } from './classroom.js';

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
// Grading key (Notenschlüssel) of the Excel templates: from 93 % a 1, 80 % a 2, 60 % a 3, 45 % a 4, 25 % a 5.
export const DEFAULT_KEY = [93, 80, 60, 45, 25];
// Subjects in which the grade of the two best WÜs counts as an LK instead of a WÜ grade of its own.
export const WUE_AS_LK = ['Physik', 'Informatik'];

// A result's subject: its own, or the class's only subject ('' if nothing says which).
export const subjectOf = lessonSubject;
export const resultsIn = (cls, subject) => cls.results.filter((r) => subjectOf(r, cls) === subject);
// The subjects a class has grades in: its own first, then those only results name; [''] if none.
export function gradeSubjects(cls) {
  const list = [...new Set([...cls.subjects, ...cls.results.map((r) => subjectOf(r, cls))])];
  return list.length ? list : [''];
}
// The same test (or WÜ): same kind, title and subject.
export const sameResult = (cls, a, b) => a.kind === b.kind && a.title === b.title && subjectOf(a, cls) === subjectOf(b, cls);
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
  const studentRows = () => {
    const out = [];
    for (let r = head + 1; r < rows.length; r++) {
      const n = str(at(r, nameCol));
      if (r === maxRow || r === dateRow || !n) continue;
      if (SUMMARY.test(n)) { if (out.length) break; continue; } // below the averages come notes, not students
      out.push(r);
    }
    return out;
  };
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

// "Nachname, Vorname" or "Vorname Nachname" → [first, last]
function split(name) {
  const [a, b] = name.split(',');
  if (b !== undefined) return [b.trim(), a.trim()];
  const words = name.trim().split(/\s+/);
  return [words[0], words.slice(1).join(' ')];
}

// Words of a name, umlauts written out, accents off: "Müller-Lüdenscheidt, Anna B." → mueller, luedenscheidt, anna, b
const FOLD = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
const words = (name) => name.normalize('NFC').toLowerCase().replace(/[äöüß]/g, (c) => FOLD[c])
  .normalize('NFD').replace(/\p{M}/gu, '').split(/[\s,.\-]+/).filter(Boolean);

// How well two names fit: every word of the shorter one is in the longer one, or a single letter stands for
// it ("k" for "karl"), and at least one whole word is the same. → 0 the same words, 1 a part of the words
// ("anna" in "anna bauer", "lea meier" in "lea sophie meier"), 2 with initials, -1 no fit.
function fit(x, y) {
  const [a, b] = x.length <= y.length ? [x, y] : [y, x];
  const rest = [...b];
  let whole = 0;
  let loose = 0;
  for (const w of [...a].sort((p, q) => q.length - p.length)) { // whole words first, initials take what is left
    let i = rest.indexOf(w);
    if (i >= 0) whole += w.length > 1;
    else {
      i = rest.findIndex((v) => (v.length === 1 || w.length === 1) && v[0] === w[0]);
      loose++;
    }
    if (i < 0) return -1;
    rest.splice(i, 1);
  }
  return !whole ? -1 : loose ? 2 : a.length === b.length ? 0 : 1;
}

// The app's student a name from Excel belongs to. The app may keep "Vorname N.", the first name or
// "Nachname, Vorname"; a list may say "Nachname, Vorname Zweitname", "Vorname, N." or "Meier, K".
// The closest fit wins, but only if exactly one student fits that closely; two equally close: no guess.
// aliases: spellings from earlier imports that were assigned by hand.
export function matchStudent(name, students) {
  const mine = words(name);
  const tiers = [[], [], []];
  for (const s of students) {
    const t = Math.min(...[s.name, ...(s.aliases ?? [])].map((n) => fit(mine, words(n))).filter((x) => x >= 0));
    if (t < 3) tiers[t].push(s);
  }
  const best = tiers.find((t) => t.length);
  return best?.length === 1 ? best[0] : null;
}

// "Bauer, Anna" → "Anna B.", the short form the app suggests for names.
export function shortName(name) {
  const [first, last] = split(name);
  return last ? `${first} ${last[0]}.` : first;
}

// Pairs the rows of a sheet with students (row.pick: a student id chosen by hand); two rows on the
// same student both count as not found.
export function matchRows(cls, sheet) {
  const hits = sheet.students.map((r) => (r.pick && cls.students.find((s) => s.id === r.pick)) || matchStudent(r.name, cls.students));
  const twice = new Set(hits.filter((h, i) => h && hits.indexOf(h) !== i));
  return sheet.students.map((r, i) => ({ ...r, student: twice.has(hits[i]) ? null : hits[i] }));
}

// The class a sheet belongs to: the one it names; else the one most of its names fit, the open
// class on a tie (a title like "Klasse 8" names none); null if nothing fits and none is open.
export function guessClass(classes, sheet, open = null) {
  const named = classes.find((c) => sameClass(c.name, sheet.cls));
  if (named) return named;
  const fit = (c) => matchRows(c, sheet).filter((r) => r.student).length;
  return classes.reduce((best, c) => { const n = fit(c); return n > best.n ? { c, n } : best; }, { c: open, n: open ? fit(open) : 0 }).c;
}

// Stores the results of a sheet in a class, in a subject. The sheet is the source: a result with the
// same kind, title and subject is replaced. addMissing creates students for rows without a match.
export function importSheet(cls, sheet, addMissing = false, subject = '') {
  const rows = matchRows(cls, sheet);
  const missing = rows.filter((r) => !r.student);
  // A spelling assigned by hand is remembered, so the next import of the file finds the student by itself.
  for (const r of rows) if (r.pick && r.student && !(r.student.aliases ?? []).includes(r.name)) r.student.aliases = [...(r.student.aliases ?? []), r.name];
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
    const entry = { kind: sheet.kind, title: it.title, date: it.date, max: it.max, points, subject };
    if (sheet.whole) {
      entry.grades = Object.fromEntries(rows.filter((r) => r.student && r.grade !== null).map((r) => [r.student.id, r.grade]));
      entry.zp = Object.fromEntries(rows.filter((r) => r.student && r.zp > 0).map((r) => [r.student.id, r.zp]));
    }
    const i = cls.results.findIndex((x) => sameResult(cls, x, entry));
    if (i >= 0) cls.results[i] = entry;
    else cls.results.push(entry);
  });
  if (sheet.grades && !sheet.whole) { // one entry per sheet: { kind: 'note', title, date, points: id → grade }
    const points = {};
    for (const r of rows) if (r.student && r.grade !== null) points[r.student.id] = r.grade;
    const date = sheet.items.map((it) => it.date).filter(Boolean).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
    const entry = { kind: 'note', title: sheet.sheet, date, max: null, points, subject };
    const i = cls.results.findIndex((x) => sameResult(cls, x, entry));
    if (i >= 0) cls.results[i] = entry;
    else cls.results.push(entry);
  }
  return { matched: rows.length - missing.length, added: addMissing ? missing.length : 0, missing: addMissing ? [] : missing.map((r) => r.name) };
}

// ---------- what the results say ----------

// Weekly exercises (of one subject) as the template counts them: the two best by percentage (the
// earlier one on a tie), their points added up and divided by their maximums added up.
// "must": two were held and nothing was handed in, so the next one is compulsory.
export function wueSummary(results, id) {
  const wue = results.filter((r) => r.kind === 'wue' && r.max > 0);
  const done = wue.map((r, i) => ({ r, i, p: r.points[id] })).filter((x) => typeof x.p === 'number');
  const best = [...done].sort((a, b) => b.p / b.r.max - a.p / a.r.max || a.i - b.i).slice(0, 2);
  const max = best.reduce((n, x) => n + x.r.max, 0);
  const points = best.reduce((n, x) => n + x.p, 0);
  return {
    held: wue.length,
    written: done.length,
    best: best.map((x) => x.r),
    points,
    max,
    percent: max ? points / max : null,
    must: done.length === 0 && wue.length >= 2,
  };
}

// The student's latest imported grade (by date, then import order), or null.
export function latestGrade(results, id) {
  const notes = results.filter((r) => r.kind === 'note' && typeof r.points[id] === 'number');
  return notes.length ? notes.reduce((a, b) => ((b.date ?? '') >= (a.date ?? '') ? b : a)).points[id] : null;
}
// ---------- grades and bonus points ----------

// The grade for a share of the points (0–1) by a key: percent from which a 1, 2, 3, 4, 5.
export function gradeFor(p, key = DEFAULT_KEY) {
  const i = key.findIndex((min) => p * 100 >= min - 1e-6);
  return i < 0 ? 6 : i + 1;
}
export const gradeText = (g) => String(Math.round(g * 10) / 10).replace('.', ',');

// Every grade of a student in one subject: tests and the like (a grade from Excel stays; with bonus
// points used in the test, or without a grade from Excel, the key decides), the grade of the two best
// WÜs (in some subjects an LK, see WUE_AS_LK) and grade columns. settings: the app's settings (weights,
// key, WÜ as LK). → items [{ kind, title, date, points, max, zp, grade, weight, r, wue? }], and
// avg: the weighted average (null without grades)
export function standing(cls, s, settings = {}, subject = gradeSubjects(cls)[0]) {
  const { gradeWeights: weights = DEFAULT_WEIGHTS, gradeKey: key = DEFAULT_KEY, wueAsLk = WUE_AS_LK } = settings;
  const results = resultsIn(cls, subject);
  const items = [];
  for (const r of results) {
    if (TESTS.includes(r.kind)) {
      const p = r.points[s.id];
      const g = r.grades?.[s.id];
      if (typeof p !== 'number' && typeof g !== 'number') continue;
      const zp = r.zp?.[s.id] ?? 0;
      const grade = typeof p === 'number' && r.max && (zp || typeof g !== 'number') ? gradeFor(Math.min(1, (p + zp) / r.max), key) : g ?? null;
      items.push({ kind: r.kind, title: r.title, date: r.date, points: p ?? null, max: r.max, zp, grade, r });
    } else if (r.kind === 'note' && typeof r.points[s.id] === 'number') {
      items.push({ kind: 'note', title: r.title, date: r.date, points: null, max: null, zp: 0, grade: r.points[s.id], r });
    }
  }
  const wue = wueSummary(results, s.id);
  if (wue.percent !== null) {
    const lk = wueAsLk.includes(subject);
    items.push({
      kind: lk ? 'lk' : 'wue', wue: true, title: `${lk ? 'LK aus den' : 'WÜ-Note aus den'} zwei besten WÜs (${wue.best.map((r) => r.title).join(', ')})`,
      date: null, points: wue.points, max: wue.max, zp: 0, grade: gradeFor(wue.percent, key), percent: wue.percent,
    });
  }
  for (const it of items) it.weight = weights[it.kind] ?? 1;
  const counted = items.filter((it) => it.grade !== null && it.weight > 0);
  const w = counted.reduce((n, it) => n + it.weight, 0);
  return { items: items.sort((a, b) => (a.date ?? '9').localeCompare(b.date ?? '9')), avg: w ? counted.reduce((n, it) => n + it.grade * it.weight, 0) / w : null };
}

// WÜ draw among volunteers (ids), in the order they get the WÜ: fewest chances in the subject first
// (drawn before or a WÜ written, whichever is more), then the weaker standing there (none counts as 4),
// then by lot. → students
export function wueQueue(cls, ids, subject, settings = {}, random = Math.random) {
  const wue = resultsIn(cls, subject).filter((r) => r.kind === 'wue');
  return ids.map((id) => cls.students.find((s) => s.id === id)).filter(Boolean).map((s) => ({
    s,
    chances: Math.max(s.wueDraws.filter((d) => d.subject === subject).length, wue.filter((r) => typeof r.points[s.id] === 'number').length),
    grade: Math.round(standing(cls, s, settings, subject).avg ?? 4),
    lot: random(),
  })).sort((a, b) => a.chances - b.chances || b.grade - a.grade || a.lot - b.lot).map((x) => x.s);
}

// The standing in the subject where the student is weakest (for picking and the focus list). → { avg, subject }
export function weakest(cls, s, settings) {
  return gradeSubjects(cls).map((subject) => ({ avg: standing(cls, s, settings, subject).avg, subject }))
    .reduce((a, b) => ((b.avg ?? 0) > (a.avg ?? 0) ? b : a));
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
export function profile(cls, s, { since, tags, settings = {} }) {
  // WÜs count per subject: the weakest percentage; "must" if it is so in any subject.
  const wues = gradeSubjects(cls).map((subject) => wueSummary(resultsIn(cls, subject), s.id));
  const pcts = wues.map((w) => w.percent).filter((p) => p !== null);
  const wue = {
    held: wues.reduce((n, w) => n + w.held, 0), written: wues.reduce((n, w) => n + w.written, 0),
    percent: pcts.length ? Math.min(...pcts) : null, must: wues.some((w) => w.must),
  };
  const test = testSummary(cls.results, s.id);
  const weak = weakest(cls, s, settings);
  const note = weak.avg;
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
  if (note !== null && Math.round(note) >= WEAK_GRADE) focus.push(`Note ${gradeText(note)}${weak.subject && gradeSubjects(cls).length > 1 ? ` (${weak.subject})` : ''}`);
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
