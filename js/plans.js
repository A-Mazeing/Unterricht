// Lesson plans ("Verlaufspläne"), without any UI. A .docx file is a ZIP archive; the browser
// can unpack it itself, so no library is needed. Each row of the plan table becomes one phase.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NOT_DOCX = 'Die Datei ist keine lesbare .docx-Datei.';

// Bytes of one file inside a ZIP archive, or null if it is not there.
export async function unzip(buf, wanted) {
  const v = new DataView(buf);
  let end = buf.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error(NOT_DOCX);
  let p = v.getUint32(end + 16, true);
  const names = new TextDecoder();
  for (let i = v.getUint16(end + 10, true); i > 0 && v.getUint32(p, true) === 0x02014b50; i--) {
    const [method, size, n] = [v.getUint16(p + 10, true), v.getUint32(p + 20, true), v.getUint16(p + 28, true)];
    if (names.decode(new Uint8Array(buf, p + 46, n)) === wanted) {
      const local = v.getUint32(p + 42, true);
      const data = new Uint8Array(buf, local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), size);
      if (method === 0) return data;
      if (method !== 8) throw new Error(NOT_DOCX);
      const raw = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(raw).arrayBuffer());
    }
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return null;
}

// Child elements by local name, looking through content controls and similar wrappers.
const WRAPPERS = new Set(['sdt', 'sdtContent', 'customXml', 'smartTag']);
function kids(el, name) {
  const out = [];
  for (const c of el.children) {
    if (c.namespaceURI !== W) continue;
    if (c.localName === name) out.push(c);
    else if (WRAPPERS.has(c.localName)) out.push(...kids(c, name));
  }
  return out;
}
const prop = (el, pr, name) => kids(el, pr)[0] && kids(kids(el, pr)[0], name)[0];
const val = (el) => el?.getAttributeNS(W, 'val') ?? null;

function paraText(p) {
  let s = prop(p, 'pPr', 'numPr') ? '• ' : '';
  for (const n of p.getElementsByTagNameNS(W, '*')) {
    if (n.parentNode.localName !== 'r') continue; // skips tab stop definitions in the paragraph settings
    if (n.localName === 't') s += n.textContent;
    else if (n.localName === 'tab') s += ' ';
    else if (n.localName === 'br' || n.localName === 'cr') s += '\n';
    else if (n.localName === 'noBreakHyphen') s += '-';
  }
  return s;
}

// Trimmed lines, at most one empty line in a row.
const tidy = (s) => s.replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const cellText = (tc) => tidy([...tc.getElementsByTagNameNS(W, 'p')].map(paraText).join('\n'));

// A table as rows of { col, span, text }; text is null for the lower part of a vertically merged cell.
function grid(tbl) {
  return kids(tbl, 'tr').map((tr) => {
    let col = Number(val(prop(tr, 'trPr', 'gridBefore'))) || 0;
    return kids(tr, 'tc').map((tc) => {
      const span = Number(val(prop(tc, 'tcPr', 'gridSpan'))) || 1;
      const merge = prop(tc, 'tcPr', 'vMerge');
      const cell = { col, span, text: merge && val(merge) !== 'restart' ? null : cellText(tc) };
      col += span;
      return cell;
    });
  });
}

const HEAD = /zeit|dauer|phase|schritt|inhalt|geschehen|verlauf|aktivität|sozialform|methode|medien|material|kommentar|didakt/i;
const TIME = /zeit|dauer|^min|^t$/i;
const TITLE = /phase|schritt|abschnitt|stufe|artikulation/i;

// "5 min", "5'", "ca. 10 Min." → minutes; "8:00–8:10" → minutes; "8.05" alone → a start time;
// "13–16" → a range (minutes 13 to 16 of the lesson, or "10–15 min" as a rough length; see fromTable).
export function parseTime(text) {
  const clock = [...text.matchAll(/(\d{1,2})[:.](\d{2})/g)].map((m) => m[1] * 60 + Number(m[2]));
  if (clock.length >= 2) return { minutes: clock[1] - clock[0] };
  if (clock.length === 1) return { start: clock[0] };
  const range = /(\d+)\s*[-–—]\s*(\d+)/.exec(text);
  if (range) return { minutes: Number(range[1]), from: Number(range[1]), to: Number(range[2]) };
  const n = /\d+(?:[.,]\d+)?/.exec(text);
  return { minutes: n ? Number(n[0].replace(',', '.')) : null };
}

function fromTable(rows) {
  const at = rows.slice(0, 3).findIndex((r) => r.some((c) => HEAD.test(c.text ?? '')));
  const head = rows[Math.max(at, 0)];
  const label = (c) => (c.text ?? '').replace(/\s+/g, ' ');
  const timeCol = head.find((c) => TIME.test(label(c)));
  const titleCol = head.find((c) => c !== timeCol && TITLE.test(label(c)));
  const headOf = (cell) => head.find((h) => cell.col >= h.col && cell.col < h.col + h.span) ?? head.at(-1);
  const headText = head.map(label).join('|');
  const above = new Map(); // grid column → text, for vertically merged cells
  const phases = [];
  for (const row of rows.slice(Math.max(at, 0) + 1)) {
    if (row.map(label).join('|') === headText) continue; // header repeated by hand
    if (row.length === 1 && head.length > 1) { // one cell across the table, e.g. "Hausaufgabe: …"
      if (row[0].text) phases.push({ title: row[0].text.replace(/\n+/g, ' – '), time: '', minutes: null, fields: [] });
      continue;
    }
    const byHead = new Map();
    for (const c of row) {
      const h = headOf(c);
      const text = c.text ?? (h === timeCol ? '' : above.get(c.col) ?? '');
      if (c.text !== null) above.set(c.col, c.text);
      byHead.set(h, [byHead.get(h), text].filter(Boolean).join('\n'));
    }
    if (![...byHead.values()].some(Boolean)) continue;
    const fields = head.filter((h) => h !== timeCol && h !== titleCol && byHead.get(h)).map((h) => [label(h), byHead.get(h)]);
    const time = (timeCol && byHead.get(timeCol)) || '';
    let title = titleCol ? byHead.get(titleCol)?.replace(/\n+/g, ' – ') : '';
    title ||= (titleCol && phases.at(-1)?.title) || fields[0]?.[1].split('\n')[0].slice(0, 60) || '–';
    phases.push({ title, time, ...parseTime(time), fields });
  }
  // Ranges that follow on each other (or start at 0) are minutes of the lesson: "13–16" lasts 3 minutes.
  // Otherwise "10–15 min" is a rough length and its first number counts.
  const ranges = phases.filter((ph) => ph.from !== undefined);
  const marks = ranges.some((ph, i) => ph.from === 0 || ph.from === ranges[i - 1]?.to);
  for (const ph of ranges) {
    if (marks) ph.minutes = ph.to - ph.from;
    delete ph.from;
    delete ph.to;
  }
  // Only start times given: each phase lasts until the next one starts.
  phases.forEach((ph, i) => {
    if (ph.start !== undefined) ph.minutes = phases[i + 1]?.start - ph.start || null;
    delete ph.start;
    if (!(ph.minutes > 0 && ph.minutes <= 300)) ph.minutes = null;
  });
  return phases;
}

// Without a plan table: every heading starts a phase; without headings, all text is one phase.
function fromHeadings(body) {
  const phases = [];
  for (const p of kids(body, 'p')) {
    const text = tidy(paraText(p));
    const heading = /heading|berschrift/i.test(val(prop(p, 'pPr', 'pStyle')) ?? '') || prop(p, 'pPr', 'outlineLvl');
    if (heading && text) phases.push({ title: text, time: '', minutes: null, fields: [] });
    else if (text) {
      if (!phases.length) phases.push({ title: 'Verlaufsplan', time: '', minutes: null, fields: [] });
      const f = phases.at(-1).fields;
      if (f.length) f[0][1] += `\n${text}`; else f.push(['', text]);
    }
  }
  return phases;
}

// { phases: [{ title, time, minutes, fields: [[label, text]] }], note }
export async function parseDocx(buf) {
  const xml = await unzip(buf, 'word/document.xml');
  if (!xml) throw new Error(NOT_DOCX);
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml');
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error(NOT_DOCX);
  const tables = kids(body, 'tbl').map(grid).filter((rows) => rows.length >= 2 && rows[0].length >= 2);
  // The plan table is the longest one with known column names (a header table with class/topic is shorter).
  const known = tables.filter((rows) => rows.slice(0, 3).some((r) => r.some((c) => HEAD.test(c.text ?? ''))));
  const best = (known.length ? known : tables).sort((a, b) => b.length - a.length)[0];
  const phases = best ? fromTable(best) : [];
  if (phases.length) return { phases, note: known.length ? '' : 'Spalten nicht erkannt – erste Zeile als Überschriften genommen.' };
  return { phases: fromHeadings(body), note: 'Keine Tabelle gefunden – Abschnitte nach Überschriften.' };
}

// File name convention: JJJJ-MM-TT_Klasse_Thema.docx (also .pdf). Other names work, without class/date.
export function planMeta(name) {
  const base = name.replace(/\.(docx|pdf)$/i, '');
  const m = /^(\d{4}-\d{2}-\d{2})_([^_]+)(?:_(.+))?$/.exec(base);
  return {
    name, kind: /\.pdf$/i.test(name) ? 'pdf' : 'docx',
    date: m?.[1] ?? null, cls: m?.[2] ?? null, title: (m?.[3] ?? base).replace(/_/g, ' '),
  };
}

export const sameClass = (a, b) => Boolean(a && b) && a.toLowerCase().replace(/\s+/g, '') === b.toLowerCase().replace(/\s+/g, '');

// shortcut: counts page objects, so it can be off for PDFs saved with incremental updates
// or compressed object streams (0 = unknown); use pdf.js if that matters.
export const pdfPages = (bytes) => (new TextDecoder('latin1').decode(bytes).match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;

// Reads a .docx into phases; a PDF only gets its name data (it is shown as it is).
export async function fromFile(file, source, id = crypto.randomUUID()) {
  const plan = { id, ...planMeta(file.name), modified: file.lastModified, source };
  if (plan.kind === 'docx') {
    try { Object.assign(plan, await parseDocx(await file.arrayBuffer())); } catch (e) { plan.error = e.message || NOT_DOCX; }
  }
  return plan;
}

// Brings the plans from Drive in line with the folder; only new or changed files are read.
export async function refresh(files, plans) {
  const old = new Map(plans.filter((p) => p.source === 'drive').map((p) => [p.name, p]));
  const fresh = [];
  for (const f of files) {
    const prev = old.get(f.name);
    fresh.push(prev?.modified === f.lastModified ? prev : await fromFile(f, 'drive', prev?.id));
  }
  return [...fresh, ...plans.filter((p) => p.source !== 'drive')];
}
