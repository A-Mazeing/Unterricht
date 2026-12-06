// Pure data operations on one class. A seat is [row, col]; row 0 is the front row at the board.

export const newClass = (name) => ({
  id: crypto.randomUUID(), name, rows: 5, cols: 6, students: [], roomId: 'main', rooms: [{ id: 'main', name: 'Klassenraum' }], results: [],
});

// Adds students and seats them on free places, front rows first; the rest stay without a seat.
export function addStudents(cls, names) {
  const taken = new Set(cls.students.filter((s) => s.seat).map((s) => s.seat.join()));
  const free = [];
  for (let r = 0; r < cls.rows; r++) for (let c = 0; c < cls.cols; c++) if (!taken.has(`${r},${c}`)) free.push([r, c]);
  for (const name of names) {
    cls.students.push({ id: crypto.randomUUID(), name, activity: 0, seat: free.shift() ?? null, picks: [], disruptions: [], ratings: [], tags: [], nta: '', praise: [], absences: [] });
  }
}

// Moves a student to a seat (null = no seat). Whoever sits there swaps places.
export function moveStudent(cls, id, seat) {
  const s = cls.students.find((x) => x.id === id);
  if (!s) return;
  const other = seat && cls.students.find((x) => x !== s && x.seat?.[0] === seat[0] && x.seat?.[1] === seat[1]);
  if (other) other.seat = s.seat;
  s.seat = seat;
}

// Students outside the new size lose their seat instead of disappearing.
export function resize(cls, rows, cols) {
  cls.rows = rows;
  cls.cols = cols;
  for (const s of cls.students) if (s.seat && (s.seat[0] >= rows || s.seat[1] >= cols)) s.seat = null;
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
  rows: cls.rows, cols: cls.cols, seats: Object.fromEntries(cls.students.filter((s) => s.seat).map((s) => [s.id, [...s.seat]])),
});

export function switchRoom(cls, id) {
  const target = cls.rooms.find((r) => r.id === id);
  if (!target || id === cls.roomId) return;
  Object.assign(cls.rooms.find((r) => r.id === cls.roomId), snapshot(cls));
  cls.roomId = id;
  cls.rows = target.rows ?? cls.rows;
  cls.cols = target.cols ?? cls.cols;
  for (const s of cls.students) s.seat = target.seats?.[s.id] ? [...target.seats[s.id]] : null;
}

// A new room starts as a copy of the current seat plan.
export function addRoom(cls, name) {
  const id = crypto.randomUUID();
  cls.rooms.push({ id, name, ...snapshot(cls) });
  switchRoom(cls, id);
  return id;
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
  }
  return n;
}

// ---------- seat plan suggestion ----------
// Swaps students among the seats in use (so the room layout stays) until students who often disrupt
// no longer sit next to (weight 2) or in front of each other (weight 1) and those in `front` sit as far
// forward as possible. Only swaps that make things better are made, so everyone else mostly stays.
// trouble: Map id → weight (0 or missing = none). Returns Map id → new seat for those who move.
export function suggestSeats(cls, { trouble = new Map(), front = new Set() }) {
  const who = cls.students.filter((s) => s.seat);
  const seats = who.map((s) => s.seat);
  const t = (i) => trouble.get(who[i].id) ?? 0;
  const near = (a, b) => (a[0] === b[0] && Math.abs(a[1] - b[1]) === 1 ? 2 : a[1] === b[1] && Math.abs(a[0] - b[0]) === 1 ? 1 : 0);
  const cost = () => {
    let c = 0;
    for (let i = 0; i < who.length; i++) {
      if (front.has(who[i].id)) c += seats[i][0];
      for (let j = i + 1; j < who.length; j++) c += near(seats[i], seats[j]) * t(i) * t(j);
    }
    return c;
  };
  const swap = (i, j) => { [who[i], who[j]] = [who[j], who[i]]; };
  let best = cost();
  for (let round = 0; round < 200; round++) { // steepest descent: the best swap each round
    let move = null;
    for (let i = 0; i < who.length; i++) {
      for (let j = i + 1; j < who.length; j++) {
        swap(i, j);
        const c = cost();
        if (c < best) [best, move] = [c, [i, j]];
        swap(i, j);
      }
    }
    if (!move) break;
    swap(...move);
  }
  return new Map(who.map((s, i) => [s.id, seats[i]]).filter(([id, seat]) => cls.students.find((s) => s.id === id).seat !== seat));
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
export function lessonAt(entries, date) {
  const now = date.getHours() * 60 + date.getMinutes();
  return entries.find((e) => e.day === date.getDay() && minutes(e.from) - 5 <= now && now < minutes(e.to)) ?? null;
}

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
