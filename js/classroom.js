// Pure data operations on one class. A seat is [row, col]; row 0 is the front row at the board.
// blocked: grid cells without a seat ("r,c"), e.g. an aisle. sideways: the desk rows run from the
// board to the back (computer rooms), so the students next to someone sit in front of and behind them.

export const newClass = (name, subjects = []) => ({
  id: crypto.randomUUID(), name, subjects, rows: 5, cols: 6, blocked: [], sideways: false, students: [], roomId: 'main',
  rooms: [{ id: 'main', name: 'Klassenraum' }], results: [], reviews: [],
});

// Class lists everywhere in name order, "5a" before "10b".
export const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' });

export const isBlocked = (cls, seat) => cls.blocked.includes(seat.join());

// A cell without a seat can't be given to anyone; whoever sat there loses the seat.
export function toggleBlocked(cls, seat) {
  const key = seat.join();
  if (isBlocked(cls, seat)) cls.blocked = cls.blocked.filter((k) => k !== key);
  else {
    cls.blocked.push(key);
    for (const s of cls.students) if (s.seat?.join() === key) s.seat = null;
  }
}

// Free seats, front rows first.
function freeSeats(cls) {
  const taken = new Set([...cls.students.filter((s) => s.seat).map((s) => s.seat.join()), ...cls.blocked]);
  const free = [];
  for (let r = 0; r < cls.rows; r++) for (let c = 0; c < cls.cols; c++) if (!taken.has(`${r},${c}`)) free.push([r, c]);
  return free;
}

// Adds students and seats them on free places, front rows first; the rest stay without a seat.
export function addStudents(cls, names) {
  const free = freeSeats(cls);
  for (const name of names) {
    cls.students.push({
      id: crypto.randomUUID(), name, activity: 0, seat: free.shift() ?? null, picks: [], disruptions: [], ratings: [], tags: [],
      nta: '', rules: [], praise: [], absences: [], observed: [], perceived: [], bonus: [], entries: [], wueDraws: [], hands: [],
    });
  }
}

// Moves a student with everything recorded about them (picks, answers, disruptions, praise, absences,
// tags, accommodation, imported results) into another class, onto the first free seat there.
export function moveToClass(from, to, id) {
  const s = from.students.find((x) => x.id === id);
  if (!s || from === to) return;
  from.students = from.students.filter((x) => x !== s);
  for (const r of from.rooms) delete r.seats?.[id];
  if (from.observe) for (const k of ['ids', 'done']) from.observe[k] = from.observe[k].filter((x) => x !== id);
  for (const r of from.results) {
    const maps = ['points', 'grades', 'zp'].filter((k) => r[k] && id in r[k]);
    if (!maps.length) continue;
    const subject = lessonSubject(r, from); // a result's subject, as for a lesson
    let mine = to.results.find((x) => x.kind === r.kind && x.title === r.title && lessonSubject(x, to) === subject);
    if (!mine) to.results.push(mine = { ...r, subject, points: {}, grades: {}, zp: {} });
    for (const k of maps) {
      (mine[k] ??= {})[id] = r[k][id];
      delete r[k][id];
    }
  }
  for (const d of s.disruptions) d.room = ''; // the old seats mean nothing in the new rooms (heatmap)
  s.seat = freeSeats(to)[0] ?? null;
  to.students.push(s);
}

// Moves a student to a seat (null = no seat). Whoever sits there swaps places.
export function moveStudent(cls, id, seat) {
  const s = cls.students.find((x) => x.id === id);
  if (!s || (seat && isBlocked(cls, seat))) return;
  const other = seat && cls.students.find((x) => x !== s && x.seat?.[0] === seat[0] && x.seat?.[1] === seat[1]);
  if (other) other.seat = s.seat;
  s.seat = seat;
}

// Students outside the new size lose their seat instead of disappearing.
export function resize(cls, rows, cols) {
  cls.rows = rows;
  cls.cols = cols;
  for (const s of cls.students) if (s.seat && (s.seat[0] >= rows || s.seat[1] >= cols)) s.seat = null;
  cls.blocked = cls.blocked.filter((k) => { const [r, c] = k.split(',').map(Number); return r < rows && c < cols; });
}

// ---------- accommodations (Nachteilsausgleich) ----------
// rules per student: 'noPick' = not called on at random, 'front' = rows 1–2, 'alone' = nobody right next to them.
export const RULES = { noPick: 'Nicht zufällig drannehmen', front: 'Sitzt vorne (Reihe 1–2)', alone: 'Sitzt allein (niemand direkt daneben)' };

// The seats right next to one (the same desk row), depending on how the desk rows run.
export const besides = (cls, [r, c]) => (cls.sideways ? [[r - 1, c], [r + 1, c]] : [[r, c - 1], [r, c + 1]]);

// What is wrong with a student's seat under their rules, as short texts.
export function ruleProblems(cls, s) {
  if (!s.seat) return [];
  const out = [];
  if (s.rules.includes('front') && s.seat[0] > 1) out.push('sitzt nicht in Reihe 1–2');
  const taken = new Set(cls.students.filter((x) => x.seat && x !== s).map((x) => x.seat.join()));
  if (s.rules.includes('alone') && besides(cls, s.seat).some((p) => taken.has(p.join()))) out.push('sitzt nicht allein');
  return out;
}

// Absences are kept per student as days ('YYYY-MM-DD'); a click on the seat marks today.
export const absentIds = (cls, today) => new Set(cls.students.filter((s) => s.absences.includes(today)).map((s) => s.id));

export function toggleAbsent(cls, id, today) {
  const s = cls.students.find((x) => x.id === id);
  if (s) s.absences = s.absences.includes(today) ? s.absences.filter((d) => d !== today) : [...s.absences, today].sort();
}

// Disruptions are stored at the student, with the seat at that moment (for the room heatmap).
export function addDisruption(cls, id, cat, ts) {
  const s = cls.students.find((x) => x.id === id);
  if (s) s.disruptions.push({ ts, cat, seat: s.seat, room: cls.roomId });
}

export function removeDisruption(cls, id, ts) {
  const s = cls.students.find((x) => x.id === id);
  if (s) s.disruptions = s.disruptions.filter((d) => d.ts !== ts);
}

// Praise and positive notes { ts, text }, the counterweight to disruptions.
export function addPraise(cls, id, text, ts) {
  const s = cls.students.find((x) => x.id === id);
  if (s) s.praise.push({ ts, text });
}

export function removePraise(cls, id, ts) {
  const s = cls.students.find((x) => x.id === id);
  if (s) s.praise = s.praise.filter((p) => p.ts !== ts);
}

// All disruptions of a class since a time, oldest first, each with its student.
export const disruptionsSince = (cls, since) => cls.students
  .flatMap((s) => s.disruptions.filter((d) => d.ts >= since).map((d) => ({ ...d, student: s })))
  .sort((a, b) => a.ts - b.ts);

export function countBy(items, key) {
  const m = new Map();
  for (const it of items) m.set(key(it), (m.get(key(it)) ?? 0) + 1);
  return m;
}

// ---------- rooms ----------
// A class can have several seat plans, e.g. classroom and lab. The active one lives in
// rows/cols/student.seat, so all other code keeps working; rooms[] keeps the others' seats.
const snapshot = (cls) => ({
  rows: cls.rows, cols: cls.cols, blocked: [...cls.blocked], sideways: cls.sideways,
  seats: Object.fromEntries(cls.students.filter((s) => s.seat).map((s) => [s.id, [...s.seat]])),
});

export function switchRoom(cls, id) {
  const target = cls.rooms.find((r) => r.id === id);
  if (!target || id === cls.roomId) return;
  Object.assign(cls.rooms.find((r) => r.id === cls.roomId), snapshot(cls));
  cls.roomId = id;
  cls.rows = target.rows ?? cls.rows;
  cls.cols = target.cols ?? cls.cols;
  cls.blocked = [...(target.blocked ?? [])];
  cls.sideways = target.sideways ?? false;
  for (const s of cls.students) s.seat = target.seats?.[s.id] ? [...target.seats[s.id]] : null;
}

// A new room starts as a copy of the current seat plan.
export function addRoom(cls, name) {
  const id = crypto.randomUUID();
  cls.rooms.push({ id, name, ...snapshot(cls) });
  switchRoom(cls, id);
  return id;
}

// Moves the whole seat plan (size, cells without a seat, every student's seat) into another room of
// the class, e.g. when the class changes rooms; that room's old arrangement is replaced.
export function copyRoom(cls, id) {
  const target = cls.rooms.find((r) => r.id === id);
  if (!target || id === cls.roomId) return;
  Object.assign(target, snapshot(cls));
  switchRoom(cls, id);
}

export function deleteRoom(cls, id) {
  if (cls.rooms.length < 2) return;
  if (id === cls.roomId) switchRoom(cls, cls.rooms.find((r) => r.id !== id).id);
  cls.rooms = cls.rooms.filter((r) => r.id !== id);
}

// ---------- data protection: retention ----------
// Dated entries before `ts` (absent days before `day`, 'YYYY-MM-DD') are deleted: picks, answers,
// disruptions, praise, absences. Imported WÜs and tests stay; they come from the Excel files.
// Returns how many entries are (or with apply = false: would be) deleted.
export function prune(cls, ts, day, apply = true) {
  let n = 0;
  const keep = (list, ok) => {
    const kept = list.filter(ok);
    n += list.length - kept.length;
    return apply ? kept : list;
  };
  for (const s of cls.students) {
    s.picks = keep(s.picks, (t) => t >= ts);
    s.ratings = keep(s.ratings, (r) => r.ts >= ts);
    s.disruptions = keep(s.disruptions, (d) => d.ts >= ts);
    s.praise = keep(s.praise, (p) => p.ts >= ts);
    s.absences = keep(s.absences, (d) => d >= day);
    s.observed = keep(s.observed, (t) => t >= ts);
    s.perceived = keep(s.perceived, (p) => p.ts >= ts);
    s.entries = keep(s.entries, (e) => e.ts >= ts);
    s.wueDraws = keep(s.wueDraws, (w) => w.ts >= ts);
    s.hands = keep(s.hands, (t) => t >= ts);
  }
  cls.reviews = keep(cls.reviews, (r) => r.day >= day);
  return n;
}

// ---------- after the lesson ----------
// The tag the "how did you see them" question is about, e.g. "unaufmerksam" (null if there is none).
export const attentionTag = (tags) => tags.find((t) => t.tone < 0 && /aufmerksam|konzentr|abgelenkt/i.test(t.name))?.name ?? null;

// Students to ask about: with that tag, last seen as inattentive, or on today's observation list.
export function toAsk(cls, tag, day, max = 8) {
  const absent = absentIds(cls, day);
  const observed = cls.observe?.day === day ? cls.observe.ids : [];
  const rank = (s) => (tag && s.tags.includes(tag) ? 0 : s.perceived.at(-1)?.v === -1 ? 1 : observed.includes(s.id) ? 2 : 3);
  return cls.students.filter((s) => !absent.has(s.id) && rank(s) < 3)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'de')).slice(0, max);
}

// How the teacher saw a student in the lesson: 1 attentive, 0 as usual, -1 inattentive. Two answers in a
// row against the tag change it: twice attentive removes it, twice inattentive sets it. → 'removed' | 'added' | null
export function perceive(s, v, ts, tag) {
  s.perceived.push({ ts, v });
  const [a, b] = s.perceived.slice(-2).map((p) => p.v);
  if (!tag || s.perceived.length < 2 || a !== b) return null;
  if (a === 1 && s.tags.includes(tag)) {
    s.tags = s.tags.filter((t) => t !== tag);
    return 'removed';
  }
  if (a === -1 && !s.tags.includes(tag)) {
    s.tags.push(tag);
    return 'added';
  }
  return null;
}

// ---------- observation assignment ----------
// At the start of a lesson the teacher gets n students to watch closely. Whoever was not watched
// for the longest comes first; students with signs that need attention (focus) get a head start
// of 10 days. absent: ids to leave out. Returns ids.
export function chooseObserved(students, n, { now, focus = new Set(), absent = new Set(), random = Math.random }) {
  const days = (s) => (s.observed.length ? Math.min(30, (now - s.observed.at(-1)) / 864e5) : 30);
  return students.filter((s) => !absent.has(s.id))
    .map((s) => [days(s) + (focus.has(s.id) ? 10 : 0) + random() * 3, s.id])
    .sort((a, b) => b[0] - a[0]).slice(0, n).map(([, id]) => id);
}

// ---------- seat plan suggestion ----------
// Moves students between the seats of the room (free ones too, never cells without a seat) until
// students who often disrupt no longer sit beside (weight 2) or in front of each other (weight 1),
// those in `front` sit as far forward as possible and the accommodation rules hold ('front': rows 1–2,
// 'alone': nobody beside). Only swaps that make things better are made, so everyone else stays.
// trouble: Map id → weight (0 or missing = none). Returns Map id → new seat for those who move.
export function suggestSeats(cls, { trouble = new Map(), front = new Set() }) {
  const seats = [];
  for (let r = 0; r < cls.rows; r++) for (let c = 0; c < cls.cols; c++) if (!isBlocked(cls, [r, c])) seats.push([r, c]);
  const index = new Map(seats.map((p, i) => [p.join(), i]));
  const at = seats.map(() => null); // the student on each seat
  for (const s of cls.students) if (s.seat && index.has(s.seat.join())) at[index.get(s.seat.join())] = s;
  // Neighbours of each seat with their weight: 2 = beside (same desk row), 1 = in front or behind.
  const nb = seats.map((p) => {
    const other = cls.sideways ? [[p[0], p[1] - 1], [p[0], p[1] + 1]] : [[p[0] - 1, p[1]], [p[0] + 1, p[1]]];
    return [...besides(cls, p).map((q) => [q, 2]), ...other.map((q) => [q, 1])]
      .filter(([q]) => index.has(q.join())).map(([q, w]) => [index.get(q.join()), w]);
  });
  const t = (s) => trouble.get(s.id) ?? 0;
  const has = (s, rule) => Number(Boolean(s.rules?.includes(rule)));
  const own = (i) => {
    const s = at[i];
    if (!s) return 0;
    return (front.has(s.id) ? seats[i][0] : 0) + 100 * has(s, 'front') * Math.max(0, seats[i][0] - 1);
  };
  const pair = (a, b, w) => (a && b ? w * t(a) * t(b) + (w === 2 ? 50 * (has(a, 'alone') + has(b, 'alone')) : 0) : 0);
  // Everything that touches seats i and j; a pair i–j is counted once. Enough to compare a swap.
  const around = (i, j) => {
    let c = own(i) + own(j);
    for (const [k, w] of nb[i]) c += pair(at[i], at[k], w);
    for (const [k, w] of nb[j]) if (k !== i) c += pair(at[j], at[k], w);
    return c;
  };
  const swap = (i, j) => { [at[i], at[j]] = [at[j], at[i]]; };
  for (let round = 0; round < 500; round++) { // steepest descent: the best swap each round
    let best = 1e-9;
    let move = null;
    for (let i = 0; i < seats.length; i++) {
      for (let j = i + 1; j < seats.length; j++) {
        if (!at[i] && !at[j]) continue;
        const before = around(i, j);
        swap(i, j);
        const gain = before - around(i, j);
        swap(i, j);
        if (gain > best) [best, move] = [gain, [i, j]];
      }
    }
    if (!move) break;
    swap(...move);
  }
  const moves = new Map();
  at.forEach((s, i) => { if (s && s.seat.join() !== seats[i].join()) moves.set(s.id, seats[i]); });
  return moves;
}

// ---------- quick rating ----------
// +1, 0 or -1 for an answer, linked to the pick by its time stamp; null removes it.
export function rate(cls, id, ts, v) {
  const s = cls.students.find((x) => x.id === id);
  if (!s) return;
  s.ratings = s.ratings.filter((r) => r.ts !== ts);
  if (v !== null) s.ratings.push({ ts, v });
}

// ---------- groups ----------
// Splits students into groups of about `size` (sizes differ by at most one).
// mode 'random'; 'seats': neighbours, going along the rows in a snake so a group never jumps
// across the room; 'mixed': active and quiet students spread evenly over the groups.
export function makeGroups(students, size, mode, random = Math.random) {
  const n = students.length;
  if (!n) return [];
  const k = Math.max(1, Math.min(n, Math.round(n / size)));
  const order = students.map((s) => [random(), s]).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  const groups = Array.from({ length: k }, () => []);
  if (mode === 'seats') {
    const key = (s) => (s.seat ? s.seat[0] * 100 + (s.seat[0] % 2 ? 99 - s.seat[1] : s.seat[1]) : 1e6);
    order.sort((a, b) => key(a) - key(b));
    let i = 0;
    groups.forEach((g, j) => g.push(...order.slice(i, (i += Math.floor(n / k) + (j < n % k ? 1 : 0)))));
  } else {
    if (mode === 'mixed') order.sort((a, b) => b.activity - a.activity); // stable: random order within a level
    order.forEach((s, i) => { const j = i % k; groups[Math.floor(i / k) % 2 ? k - 1 - j : j].push(s); });
  }
  return groups;
}

// ---------- timetable ----------
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
// The timetable entry { day, from, to, cls, room } at a moment; a lesson counts from 5 minutes
// before it starts, for setting up. day: 1 = Monday … 5 = Friday.
// A weekday's lessons as blocks: lessons of a class in one subject with at most 15 minutes between them
// (a double lesson) are one block. → [{ cls, subject, from, to }] by time
export function blocks(timetable, day, classes) {
  const out = [];
  for (const e of timetable.filter((x) => x.day === day).sort((a, b) => a.from.localeCompare(b.from))) {
    const subject = lessonSubject(e, classes.find((c) => c.id === e.cls));
    const prev = out.at(-1);
    if (prev?.cls === e.cls && prev.subject === subject && minutes(e.from) - minutes(prev.to) <= 15) {
      if (e.to > prev.to) prev.to = e.to;
    } else out.push({ cls: e.cls, subject, from: e.from, to: e.to });
  }
  return out;
}

// The subject of a timetable lesson; a class with a single subject needs none chosen.
export const lessonSubject = (e, cls) => e.subject || (cls?.subjects.length === 1 ? cls.subjects[0] : '');

// Another lesson of the class in that subject, with a room: its room (seat plan) is taken over.
export const roomFor = (timetable, e, cls, subject) =>
  timetable.find((x) => x !== e && x.cls === e.cls && x.room && lessonSubject(x, cls) === subject)?.room ?? null;

export function lessonAt(entries, date) {
  const now = date.getHours() * 60 + date.getMinutes();
  return entries.find((e) => e.day === date.getDay() && minutes(e.from) - 5 <= now && now < minutes(e.to)) ?? null;
}

// ---------- school periods (Stundenraster) ----------
const hhmm = (d) => d.toTimeString().slice(0, 5);
// One period per line, e.g. "1. 07:30–08:15" or "Block 2 09:20-10:50" → [{ name, from, to }] by time.
export function parsePeriods(text) {
  return String(text).split(/\r?\n/).map((line) => {
    const m = line.match(/^(.*?)\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*[-–—]\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*$/);
    if (!m) return null;
    const from = `${m[2].padStart(2, '0')}:${m[3]}`;
    const to = `${m[4].padStart(2, '0')}:${m[5]}`;
    return from < to ? { name: m[1].replace(/\s+/g, ' ').trim().slice(0, 20), from, to } : null;
  }).filter(Boolean).sort((a, b) => a.from.localeCompare(b.from)).map((p, i) => ({ ...p, name: p.name || `${i + 1}.` }));
}
export const periodsText = (periods) => periods.map((p) => `${p.name} ${p.from}–${p.to}`).join('\n');

// The period at a moment on a school day, or the break before the next one ({ pause: true }); null outside.
export function periodAt(periods, date) {
  if (date.getDay() < 1 || date.getDay() > 5) return null;
  const now = hhmm(date);
  const i = periods.findIndex((p) => now < p.to);
  if (i < 0) return null;
  if (now >= periods[i].from) return { ...periods[i], pause: false };
  return i ? { name: 'Pause', from: periods[i - 1].to, to: periods[i].from, pause: true } : null;
}

// The class's lesson now, from 5 minutes before: its timetable block (a double lesson counts as one), else the
// current school period, else its last block today. → { start, end } in ms; without any: the day, end null.
export function lessonSpan({ timetable, periods = [] }, cls, now = new Date()) {
  const soon = hhmm(new Date(+now + 5 * 60e3));
  const started = (x) => x.from <= soon;
  const mine = blocks(timetable, now.getDay(), [cls]).filter((b) => b.cls === cls.id && started(b));
  const p = mine.find((b) => hhmm(now) < b.to) ?? periods.filter(started).at(-1) ?? mine.at(-1);
  const at = (t) => new Date(now).setHours(...t.split(':').map(Number), 0, 0);
  return p ? { start: at(p.from) - 5 * 60e3, end: at(p.to) } : { start: new Date(now).setHours(0, 0, 0, 0), end: null };
}

// ---------- iPad violations and warnings for unrest ----------
// The second of a kind in one lesson means a beste.schule entry (and the iPad goes to the front, locked
// for the rest of the lesson); from the third entry on, a talk with the student and maybe the parents.
export const STRIKES = { iPad: 'iPad-Verstoß', Unruhe: 'Ermahnung wegen Unruhe' };
export const TALK_AT = 3;
// Records the strike; → { count: of this kind in the lesson, entries: all entries if one was added now, else 0 }
export function strike(cls, id, cat, ts, start) {
  const s = cls.students.find((x) => x.id === id);
  if (!s) return { count: 0, entries: 0 };
  addDisruption(cls, id, cat, ts);
  const count = s.disruptions.filter((d) => d.cat === cat && d.ts >= start).length;
  if (count !== 2) return { count, entries: 0 };
  s.entries.push({ ts, cat });
  return { count, entries: s.entries.length };
}
export const ipadLocked = (s, start) => s.disruptions.filter((d) => d.cat === 'iPad' && d.ts >= start).length >= 2;

// Semicolon CSV with BOM, so German Excel opens it with umlauts intact.
// Cells starting with = + - @ get a ' so Excel never runs them as formulas.
export function toCsv(rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `﻿${rows.map((r) => r.map(cell).join(';')).join('\r\n')}`;
}
