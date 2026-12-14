// Self-checks for encryption, backup and sync. Open test.html in the browser.
import * as C from './crypto.js';
import * as D from './drive.js';
import { Core, decide, emptyState, migrate, checkPassword } from './core.js';
import { pick, LEVELS } from './picker.js';
import * as K from './classroom.js';
import * as P from './plans.js';
import * as A from './ampel.js';
import * as G from './grades.js';
import * as W from './worktimer.js';
import * as PL from './planner.js';
import * as R from './review.js';

const out = [];
let failed = 0;
async function test(name, fn) {
  try { await fn(); out.push(`✔ ${name}`); } catch (e) { failed++; out.push(`✘ ${name}\n   ${e.stack || e}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(`Assertion failed: ${msg}`); }
async function rejects(promise, msg) {
  try { await promise; } catch { return; }
  throw new Error(`Expected an error: ${msg}`);
}

const PW = 'richtig-langes-pw';
const PW2 = 'noch-ein-langes-pw';
const IT = 1000; // fast key derivation, tests only

// In-memory stand-ins for IndexedDB and a Drive folder.
function memStore() {
  const m = new Map();
  const clone = (v) => (v?.kind === 'directory' ? v : structuredClone(v));
  return { get: async (k) => clone(m.get(k)), put: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, clone(v)); } };
}
function fakeDir(name = 'Drive') {
  const files = new Map();
  const dirs = new Map();
  const nf = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });
  return {
    kind: 'directory', name, files, dirs,
    async getDirectoryHandle(n, { create = false } = {}) {
      if (!dirs.has(n)) { if (!create) throw nf(); dirs.set(n, fakeDir(n)); }
      return dirs.get(n);
    },
    async getFileHandle(n, { create = false } = {}) {
      if (!files.has(n)) { if (!create) throw nf(); files.set(n, ''); }
      return {
        kind: 'file',
        getFile: async () => ({ text: async () => files.get(n) }),
        createWritable: async () => {
          let buf = '';
          return { write: async (t) => { buf += t; }, close: async () => { files.set(n, buf); } };
        },
      };
    },
    async removeEntry(n) { if (!files.delete(n)) throw nf(); },
    async *entries() {
      for (const n of files.keys()) yield [n, { kind: 'file' }];
      for (const [n, d] of dirs) yield [n, d];
    },
  };
}

async function device(drive) {
  const c = new Core(memStore());
  await c.setFolder(drive);
  return c;
}
async function setup(c, name) { await c.create(PW, IT); await c.setDevice(name); }
const files = (drive) => [...drive.dirs.get('Backup').files.keys()];
const addClass = (c, name) => c.commit((s) => s.classes.push({ id: name, name }));
const classes = (c) => c.state.classes.map((k) => k.name).join(',');

await test('access: only a hash in the code, a wrong password is not remembered', async () => {
  const salt = 'AAAAAAAAAAAAAAAAAAAAAA==';
  const [a1, a2, b] = await Promise.all([C.accessHash('eins', salt, 1000), C.accessHash('eins', salt, 1000), C.accessHash('zwei', salt, 1000)]);
  assert(a1 === a2 && a1 !== b && a1.length === 44, 'same password, same hash; another one differs');
  const before = localStorage.getItem('cockpit-access');
  assert(!await C.grantAccess('falsch') && localStorage.getItem('cockpit-access') === before, 'refused, nothing stored');
});

await test('crypto: round trip, wrong password and foreign files fail', async () => {
  const v = await C.createVault(PW, IT);
  const text = await C.seal(v, { a: 1 });
  assert((await C.open(v, text)).a === 1, 'open');
  assert((await C.openWithPassword(PW, text)).obj.a === 1, 'openWithPassword');
  await rejects(C.openWithPassword('falsches-passwort', text), 'wrong password');
  await rejects(C.open(v, '{"foo":1}'), 'foreign file');
  await rejects(C.open(v, text.replace(/"iter":\d+/, '"iter":999999999')), 'absurd iteration count');
  assert(!text.includes('"a"'), 'plain text must not leak');
});

await test('decide: every case', () => {
  const cases = [
    [null, null, false, 'none'], [null, null, true, 'upload'], ['a', 'a', false, 'none'], ['a', 'a', true, 'upload'],
    [null, 'a', false, 'upload'], ['b', 'a', false, 'download'], ['b', 'a', true, 'conflict'], ['b', null, false, 'conflict'],
  ];
  for (const [r, b, d, want] of cases) assert(decide(r, b, d) === want, `${r},${b},${d} → ${want}`);
});

await test('short or guessable passwords are refused', async () => {
  await rejects(new Core(memStore()).create('kurz', IT), 'password < 12 chars');
  for (const pw of ['MeinPasswort2026', 'Schule-ist-toll', 'aaaaaaaaaaaaaaaa', 'xyz123xyz123xy', 'abababababab12']) {
    let refused = false;
    try { checkPassword(pw); } catch { refused = true; }
    assert(refused, `refused: ${pw}`);
  }
  checkPassword('Tasse Wolke Fahrrad Mond');
  checkPassword(PW);
});

await test('two devices: backup, restore, download, both conflict choices', async () => {
  const drive = fakeDir();
  const A = await device(drive);
  await setup(A, 'A');
  await addClass(A, '7b');
  assert(await A.sync() === 'gesichert', 'A first upload');
  assert(files(drive).includes(D.CURRENT), 'current file written');

  const B = await device(drive);
  await B.restore(await D.read(drive, D.CURRENT), PW);
  await B.setDevice('B');
  assert(classes(B) === '7b' && !B.dirty, 'B restored and in sync');
  assert(await B.sync() === 'aktuell', 'nothing to do right after restore');

  await addClass(B, '8a');
  assert(await B.sync() === 'gesichert', 'B upload');
  assert(await A.sync() === 'geladen' && classes(A) === '7b,8a', 'A downloads B change');

  // Both edit; B keeps the Drive state, its own edit survives as a conflict file.
  await addClass(A, 'A-only');
  await A.sync();
  await addClass(B, 'B-only');
  assert(await B.sync(async () => 'remote') === 'geladen' && classes(B) === '7b,8a,A-only', 'B took Drive state');
  const conflict = files(drive).find((n) => n.startsWith('konflikt-'));
  assert(conflict, 'conflict file written');
  assert((await C.open(B.vault, await D.read(drive, conflict))).state.classes.some((k) => k.name === 'B-only'), 'B edit kept');

  // Both edit; A keeps its own state, the Drive state survives as a conflict file.
  await addClass(B, 'B2');
  await B.sync();
  await addClass(A, 'A2');
  assert(await A.sync(async () => 'local') === 'gesichert', 'A uploads its state');
  assert(files(drive).filter((n) => n.startsWith('konflikt-')).length === 2, 'second conflict file');
  assert(await B.sync() === 'geladen' && classes(B).includes('A2') && !classes(B).includes('B2'), 'B now has A state');

  // Undecided conflict changes nothing.
  await addClass(A, 'x');
  await A.sync();
  await addClass(B, 'y');
  const before = classes(B);
  assert(await B.sync(async () => null) === 'konflikt' && classes(B) === before && B.dirty, 'undecided keeps local');
});

await test('edit during sync stays dirty', async () => {
  const drive = fakeDir();
  const A = await device(drive);
  await setup(A, 'A');
  // Make the edit land exactly while the upload writes its file.
  const backup = await drive.getDirectoryHandle('Backup', { create: true });
  const getFileHandle = backup.getFileHandle;
  let injected = false;
  backup.getFileHandle = async (n, o) => {
    if (!injected && o?.create) { injected = true; await addClass(A, 'late'); }
    return getFileHandle(n, o);
  };
  await A.sync();
  assert(injected && A.dirty, 'late edit not marked as synced');
  const uploaded = await C.open(A.vault, await D.read(drive, D.CURRENT));
  assert(!uploaded.state.classes.length, 'upload holds the state from before the edit');
  await A.sync();
  assert(!A.dirty, 'second sync uploads it');
});

await test('daily copies: only the last 14 days are kept', async () => {
  const drive = fakeDir();
  for (let d = 1; d <= 20; d++) await D.write(drive, `cockpit-2026-11-${String(d).padStart(2, '0')}.enc`, 'x');
  await D.write(drive, 'konflikt-2026-11-01_10-00-00-abcd-A.enc', 'x');
  await D.saveCurrent(drive, 'y', '2026-11-20');
  const daily = files(drive).filter((n) => /^cockpit-\d/.test(n)).sort();
  assert(daily.length === 14 && daily[0] === 'cockpit-2026-11-07.enc', `kept 07..20, got ${daily.join(',')}`);
  assert(files(drive).includes('konflikt-2026-11-01_10-00-00-abcd-A.enc'), 'conflict files are never pruned');
  const listed = await D.list(drive);
  assert(listed[0] === D.CURRENT && listed[1] === 'cockpit-2026-11-20.enc', 'list: current first, then newest');
});

await test('restoring an older daily copy becomes the new current state', async () => {
  const drive = fakeDir();
  const A = await device(drive);
  await setup(A, 'A');
  await addClass(A, 'alt');
  await A.sync();
  const old = await D.read(drive, D.CURRENT);
  await addClass(A, 'neu');
  await A.sync();
  await A.restore(old);
  assert(classes(A) === 'alt' && A.dirty, 'old state loaded and marked for upload');
  assert(files(drive).some((n) => n.startsWith('ersetzt-')), 'replaced data saved');
  assert(await A.sync() === 'gesichert', 'uploads without conflict');
});

await test('password change re-encrypts backups; other device must reload', async () => {
  const drive = fakeDir();
  const A = await device(drive);
  await setup(A, 'A');
  await addClass(A, '7b');
  await A.sync();
  const B = await device(drive);
  await B.restore(await D.read(drive, D.CURRENT), PW);

  await rejects(A.changePassword('falsches-passwort', PW2), 'wrong old password');
  await A.changePassword(PW, PW2);
  for (const n of files(drive)) await C.openWithPassword(PW2, await D.read(drive, n));
  A.lock();
  await rejects(A.unlock(PW), 'old password no longer works');
  await A.unlock(PW2);
  assert(classes(A) === '7b' && await A.sync() === 'aktuell', 'data intact, still in sync');

  await addClass(B, 'B-offline');
  await rejects(B.sync(), 'B cannot read backup with old password');
  await B.restore(await D.read(drive, D.CURRENT), PW2);
  assert(files(drive).some((n) => n.startsWith('ersetzt-')), 'B data saved before replace');
  assert(classes(B) === '7b' && !B.dirty, 'B now on new password');
});

// Seeded random numbers (mulberry32), so the simulation is repeatable.
function rng(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const { weights } = emptyState().settings;

await test('picker: edge cases', () => {
  const a = { id: 'a', activity: 0, picks: [5] };
  const b = { id: 'b', activity: 0, picks: [] };
  assert(pick([], { weights, since: 0 }) === null, 'empty class');
  assert(pick([a, b], { weights, since: 0, absent: new Set(['a', 'b']) }) === null, 'all absent');
  assert(pick([a], { weights, since: 0 }) === a, 'single student may repeat');
  for (let i = 0; i < 50; i++) assert(pick([a, b], { weights, since: 0, absent: new Set(['b']) }) === a, 'absent never picked');
  for (let i = 0; i < 50; i++) assert(pick([a, b], { weights, since: 0 }) === b, 'last picked is skipped');
});

await test('picker: old picks outside the window do not count', () => {
  const random = rng(7);
  const old = { id: 'old', activity: 0, picks: Array.from({ length: 20 }, (_, i) => i + 1) }; // long ago
  const fresh = { id: 'fresh', activity: 0, picks: [] };
  const other = { id: 'other', activity: 0, picks: [100] };
  let n = 0;
  for (let i = 0; i < 2000; i++) if (pick([old, fresh, other], { weights, since: 50, random }) === old) n++;
  assert(n > 800 && n < 1200, `old ≈ fresh while 'other' is skipped, got ${n}/2000`);
});

await test('picker: within a day nobody twice before everyone had a turn', () => {
  const random = rng(3);
  const students = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, activity: LEVELS[i], picks: [] }));
  const absent = new Set(['d']);
  for (let t = 1000; t < 1006; t++) pick(students, { weights, since: 0, dayStart: 1000, absent, random }).picks.push(t);
  assert(students.slice(0, 3).every((s) => s.picks.length === 2) && !students[3].picks.length, 'two full rounds among the present');
  students[0].picks.push(500); // yesterday's pick does not block today's round
  assert(pick(students, { weights, since: 0, dayStart: 2000, absent, random }) !== null, 'new day, new round');
});

await test('picker: a month in class evens out, quiet students a bit more often', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const random = rng(seed);
    const students = Array.from({ length: 28 }, (_, i) => ({ id: `s${i}`, activity: LEVELS[i % 5], picks: [] }));
    let prev = null;
    for (let lesson = 0; lesson < 16; lesson++) { // 4 lessons a week, 8 picks each
      const dayStart = lesson * 100;
      const seen = new Set();
      for (let k = 0; k < 8; k++) {
        const s = pick(students, { weights, since: 0, dayStart, random });
        assert(s !== prev && !seen.has(s), 'nobody twice in one lesson');
        s.picks.push(dayStart + k);
        seen.add(s);
        prev = s;
      }
    }
    const counts = students.map((s) => s.picks.length);
    const mean = (a) => { const g = students.filter((s) => s.activity === a); return g.reduce((n, s) => n + s.picks.length, 0) / g.length; };
    assert(Math.min(...counts) >= 2, `seed ${seed}: everyone at least twice: ${counts}`);
    // Pure chance would leave some students at 0–1 picks; fairness keeps everyone within a few picks.
    assert(Math.max(...counts) - Math.min(...counts) <= 5, `seed ${seed}: spread ≤ 5: ${counts}`);
    assert(mean(-2) > mean(2), `seed ${seed}: quiet ${mean(-2)} > active ${mean(2)}`);
  }
});

await test('classroom: seating, swapping, resizing, absences', () => {
  const cls = { ...K.newClass('7b'), rows: 2, cols: 2 };
  K.addStudents(cls, ['A', 'B', 'C', 'D', 'E']);
  const [a, b, , d, e] = cls.students;
  assert(a.seat.join() === '0,0' && b.seat.join() === '0,1' && d.seat.join() === '1,1' && e.seat === null, 'front rows first, rest unseated');
  K.moveStudent(cls, a.id, [1, 1]);
  assert(a.seat.join() === '1,1' && d.seat.join() === '0,0', 'swap');
  K.moveStudent(cls, e.id, [0, 1]);
  assert(e.seat.join() === '0,1' && b.seat === null, 'unseated student takes seat, other loses it');
  K.resize(cls, 1, 2);
  assert(a.seat === null && d.seat.join() === '0,0', 'resize unseats students outside');
  K.toggleAbsent(cls, a.id, '2026-12-07');
  assert(K.absentIds(cls, '2026-12-07').has(a.id) && !K.absentIds(cls, '2026-12-08').size, 'absent only that day');
  K.toggleAbsent(cls, a.id, '2026-12-07');
  assert(!K.absentIds(cls, '2026-12-07').size, 'toggle back');
});

await test('disruptions: record, seat kept after moving, remove, filter, count', () => {
  const cls = { ...K.newClass('7b'), rows: 2, cols: 2 };
  K.addStudents(cls, ['A', 'B']);
  const [a, b] = cls.students;
  K.addDisruption(cls, a.id, 'Reden', 100);
  K.addDisruption(cls, a.id, 'Handy', 200);
  K.moveStudent(cls, a.id, [1, 1]);
  K.addDisruption(cls, a.id, 'Reden', 300);
  K.addDisruption(cls, b.id, 'Reden', 50);
  assert(a.disruptions[0].seat.join() === '0,0' && a.disruptions[2].seat.join() === '1,1', 'seat at that moment');
  K.removeDisruption(cls, a.id, 200);
  assert(a.disruptions.length === 2, 'removed one');
  const recent = K.disruptionsSince(cls, 100);
  assert(recent.map((e) => e.ts).join() === '100,300' && recent[0].student === a, 'filtered, oldest first, with student');
  const bySeat = K.countBy(K.disruptionsSince(cls, 0), (e) => e.seat?.join());
  assert(bySeat.get('0,0') === 1 && bySeat.get('1,1') === 1 && bySeat.get('0,1') === 1, 'counted by seat');
});

await test('csv: quoting, umlauts, formula guard', () => {
  const csv = K.toCsv([['Name', 'Kategorie'], ['Jörg "J"; K.', '=HYPERLINK("x")'], ['-1', 'ok']]);
  assert(csv.startsWith('﻿Name;Kategorie\r\n'), 'BOM and header');
  assert(csv.includes('"Jörg ""J""; K."'), 'quotes and semicolon escaped');
  assert(csv.includes('"\'=HYPERLINK(""x"")"') && csv.includes("'-1;ok"), 'formulas neutralised');
});

await test('migrate: data from an older version gets the new fields', () => {
  const s = migrate({ classes: [{ id: 'k', name: '7b', students: [{ id: 'x', name: 'X' }] }], settings: { lockAfterMin: 5 } });
  const c = s.classes[0];
  assert(c.rows === 5 && c.cols === 6, 'class fields');
  assert(Array.isArray(c.students[0].picks) && Array.isArray(c.students[0].disruptions), 'student fields');
  assert(s.settings.lockAfterMin === 5 && s.settings.weights['-2'] === 4 && s.settings.fairnessDays === 30, 'settings kept and filled');
  assert(s.settings.categories.length === 5 && s.settings.discreet === false, 'Etappe 2 settings');
  assert(c.roomId === 'main' && c.rooms.length === 1 && Array.isArray(c.students[0].ratings) && s.settings.timetable.length === 0, 'Etappe 4 fields');
  assert(c.results.length === 0 && c.students[0].tags.length === 0 && c.students[0].nta === '' && s.settings.tags.length === 7, 'results, tags, accommodation');
  assert(c.students[0].praise.length === 0 && s.settings.praise.length === 4 && s.settings.bonusReasons.length === 4, 'praise, bonus reasons');
  assert(s.settings.keepMonths === 12, 'retention');
  assert(s.reminders.length === 0 && c.subjects.length === 0 && c.blocked.length === 0 && c.sideways === false, 'reminders, subjects, no-seat cells');
  assert(s.settings.subjects.includes('Physik'), 'subjects to choose from');
  const one = migrate({ classes: [{ id: 'k', name: '7b', subject: 'Physik', students: [] }], settings: {} }).classes[0];
  assert(one.subjects.join() === 'Physik' && !('subject' in one), 'the one subject of the version before becomes a list');
  assert(c.students[0].rules.length === 0 && c.students[0].observed.length === 0, 'accommodation rules, observations');
  assert(s.settings.observe === 3 && s.settings.noPlans.length === 0 && s.settings.dismissed.length === 0, 'observation count, plan subjects, notices');
  assert(c.reviews.length === 0 && c.students[0].perceived.length === 0, 'lesson reviews, perceptions');
  assert(c.students[0].bonus.length === 0 && s.settings.gradeWeights.ka === 2 && s.settings.gradeKey.join() === '93,80,60,45,25' && s.settings.wueAsLk.includes('Physik'), 'bonus points, grade weights, key, WÜ as LK');
  assert(Array.isArray(s.settings.periods) && c.students[0].entries.length === 0 && c.students[0].wueDraws.length === 0, 'periods, beste.schule entries, WÜ draws');
  assert(c.students[0].hands.length === 0 && s.settings.planDays === 0, 'hands up, plans are kept');
  assert(migrate({ classes: [], settings: { gradeWeights: { lk: 3 } } }).settings.gradeWeights.ka === 2, 'new kinds get their weight');
  const old = migrate({ classes: [{ id: 'k', name: '7b', absent: { date: '2026-12-01', ids: ['x'] }, students: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }] }], settings: {} });
  const [x, y] = old.classes[0].students;
  assert(x.absences.join() === '2026-12-01' && !y.absences.length && !('absent' in old.classes[0]), 'old absence of the day kept per student');
});

await test('rooms: each seat plan keeps its own seats, size and heatmap entries', () => {
  const cls = { ...K.newClass('7b'), rows: 2, cols: 2 };
  K.addStudents(cls, ['A', 'B', 'C']);
  const [a, b, c] = cls.students;
  K.addDisruption(cls, a.id, 'Reden', 1);
  const lab = K.addRoom(cls, 'Fachraum');
  assert(cls.roomId === lab && a.seat.join() === '0,0', 'new room starts as a copy');
  K.resize(cls, 3, 1);
  K.moveStudent(cls, a.id, [2, 0]);
  K.addDisruption(cls, a.id, 'Handy', 2);
  K.switchRoom(cls, 'main');
  assert(cls.rows === 2 && cls.cols === 2 && a.seat.join() === '0,0' && b.seat.join() === '0,1' && c.seat.join() === '1,0', 'classroom back');
  K.addStudents(cls, ['D']);
  K.switchRoom(cls, lab);
  const d = cls.students[3];
  assert(cls.rows === 3 && cls.cols === 1 && a.seat.join() === '2,0' && d.seat === null, 'lab back; new student without a seat there');
  assert(a.disruptions.map((x) => x.room).join() === `main,${lab}`, 'disruptions remember the room');
  K.deleteRoom(cls, lab);
  assert(cls.roomId === 'main' && cls.rooms.length === 1 && a.seat.join() === '0,0', 'deleting the active room goes back');
  K.deleteRoom(cls, 'main');
  assert(cls.rooms.length === 1, 'the last room stays');
});

await test('ratings: one per pick, replace and remove', () => {
  const cls = K.newClass('7b');
  K.addStudents(cls, ['A']);
  const a = cls.students[0];
  K.rate(cls, a.id, 10, 1);
  K.rate(cls, a.id, 10, -1);
  K.rate(cls, a.id, 20, 0);
  assert(a.ratings.map((r) => `${r.ts}:${r.v}`).join() === '10:-1,20:0', 'replaced');
  K.rate(cls, a.id, 20, null);
  assert(a.ratings.length === 1, 'removed');
});

await test('groups: balanced sizes, neighbours, mixed activity', () => {
  const cls = { ...K.newClass('7b'), rows: 3, cols: 4 };
  K.addStudents(cls, Array.from({ length: 11 }, (_, i) => `S${i}`));
  cls.students.forEach((s, i) => { s.activity = [2, 1, 0, -1, -2][i % 5]; });
  for (const mode of ['random', 'seats', 'mixed']) {
    const g = K.makeGroups(cls.students, 4, mode, rng(7));
    assert(g.length === 3 && g.map((x) => x.length).sort().join() === '3,4,4', `${mode}: 11 → 4,4,3`);
    assert(new Set(g.flat()).size === 11, `${mode}: everyone once`);
  }
  const seats = K.makeGroups(cls.students, 2, 'seats', rng(1));
  assert(seats.every((x) => Math.abs(x[0].seat[0] - x.at(-1).seat[0]) <= 1), 'neighbours sit in the same or the next row');
  const mixed = K.makeGroups(cls.students.slice(0, 10), 5, 'mixed', rng(3));
  assert(mixed.every((x) => x.some((s) => s.activity > 0) && x.some((s) => s.activity < 0)), 'active and quiet in every group');
  assert(K.makeGroups([], 4, 'random').length === 0, 'nobody there');
});

await test('timetable: lesson at a moment, from 5 minutes before', () => {
  const tt = [{ day: 1, from: '08:00', to: '08:45', cls: 'a' }, { day: 1, from: '08:50', to: '09:35', cls: 'b' }];
  const at = (d, h, m) => K.lessonAt(tt, new Date(2026, 11, d, h, m))?.cls ?? null; // 7.12.2026 is a Monday
  assert(at(7, 7, 54) === null && at(7, 7, 55) === 'a' && at(7, 8, 44) === 'a', 'first lesson');
  assert(at(7, 8, 45) === 'b' && at(7, 9, 35) === null, 'second from 5 minutes before');
  assert(at(8, 8, 10) === null, 'other weekday');
});

await test('noise light: thresholds follow the sensitivity', () => {
  assert(A.color(-60, 5) === 'green' && A.color(-35, 5) === 'yellow' && A.color(-25, 5) === 'red', 'default');
  assert(A.color(-40, 5) === 'green' && A.color(-40, 8) === 'yellow', 'more sensitive turns yellow sooner');
});

// ---------- lesson plans ----------

// Builds a ZIP archive (.docx, .xlsx) in memory; deflate = compressed like Office does it.
async function zip(files, deflate = false) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const data = deflate ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : raw;
    const n = enc.encode(name);
    const local = new DataView(new ArrayBuffer(30));
    const cd = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true); local.setUint16(8, deflate ? 8 : 0, true); local.setUint32(18, data.length, true); local.setUint16(26, n.length, true);
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(10, deflate ? 8 : 0, true); cd.setUint32(20, data.length, true); cd.setUint16(28, n.length, true); cd.setUint32(42, offset, true);
    parts.push(local, n, data);
    central.push(cd, n);
    offset += 30 + n.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(10, central.length / 2, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end]).arrayBuffer();
}
const docx = (bodyXml, deflate) => zip({
  '[Content_Types].xml': '<Types/>',
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`,
}, deflate);
const para = (t, pPr = '') => `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const tc = (t, tcPr = '') => `<w:tc>${tcPr && `<w:tcPr>${tcPr}</w:tcPr>`}${[t].flat().map((x) => (x.startsWith('<') ? x : para(x))).join('')}</w:tc>`;
const tr = (...cells) => `<w:tr>${cells.join('')}</w:tr>`;
const tbl = (...rows) => `<w:tbl>${rows.join('')}</w:tbl>`;
const BULLET = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>'
  + '<w:r><w:t>Aufgaben</w:t><w:tab/><w:t>1–4</w:t></w:r></w:p>';
const PLAN = para('Verlaufsplan')
  + tbl(tr(tc('Klasse'), tc('7b')), tr(tc('Thema'), tc('Brüche')))
  + tbl(
    tr(tc('Zeit'), tc('Phase'), tc('Unterrichtsgeschehen'), tc('Sozialform'), tc('Medien')),
    tr(tc("5'"), tc('Einstieg'), tc(['L zeigt Bild', '', '', '', 'S beschreiben']), tc('UG', '<w:vMerge w:val="restart"/>'), tc('Beamer')),
    `<w:sdt><w:sdtContent>${tr(tc('8:05 – 8:20'), tc('Erarbeitung'), tc(BULLET), tc('', '<w:vMerge/>'), tc('AB S. 3'))}</w:sdtContent></w:sdt>`,
    tr(tc('Hausaufgabe: S. 34 Nr. 5', '<w:gridSpan w:val="5"/>')),
    tr(tc(''), tc(''), tc(''), tc(''), tc('')),
    tr(tc('Zeit'), tc('Phase'), tc('Unterrichtsgeschehen'), tc('Sozialform'), tc('Medien')),
    tr(tc('ca. 10 Min.'), tc('Sicherung'), tc('Ergebnisse vergleichen'), tc('EA'), tc('')),
  );

await test('plans: time column formats', () => {
  const cases = [["5'", 5], ['ca. 10 Min.', 10], ['8:00 – 8:10', 10], ['7,5 min', 7.5], ['', null], ['10–15 min', 10]];
  for (const [t, want] of cases) assert(P.parseTime(t).minutes === want, `${t} → ${want}`);
  assert(P.parseTime('8.05').start === 485, 'single clock time is a start time');
});

await test('plans: docx table becomes phases', async () => {
  const { phases, note } = await P.parseDocx(await docx(PLAN));
  assert(note === '', 'columns recognised');
  assert(phases.map((p) => p.title).join('|') === 'Einstieg|Erarbeitung|Hausaufgabe: S. 34 Nr. 5|Sicherung', `titles: ${phases.map((p) => p.title)}`);
  assert(phases.map((p) => p.minutes).join() === '5,15,,10', `minutes: ${phases.map((p) => p.minutes)}`);
  const f = (i) => Object.fromEntries(phases[i].fields);
  assert(f(0).Unterrichtsgeschehen === 'L zeigt Bild\n\nS beschreiben' && f(0).Medien === 'Beamer', 'fields, blank lines collapsed');
  assert(f(1).Unterrichtsgeschehen === '• Aufgaben 1–4', `bullet, tab, no tab stops: ${JSON.stringify(f(1).Unterrichtsgeschehen)}`);
  assert(f(1).Sozialform === 'UG', 'vertically merged cell applies to both rows');
  assert(!('Medien' in f(3)) && phases[2].fields.length === 0, 'empty fields left out');
  const packed = await P.parseDocx(await docx(PLAN, true));
  assert(JSON.stringify(packed) === JSON.stringify({ phases, note }), 'compressed file reads the same');
});

await test('plans: start times only, headings, broken files', async () => {
  const times = await P.parseDocx(await docx(tbl(tr(tc('Uhrzeit'), tc('Phase')), tr(tc('8:00'), tc('A')), tr(tc('8:05'), tc('B')), tr(tc('8:20'), tc('C')))));
  assert(times.phases.map((p) => p.minutes).join() === '5,15,', 'minutes until the next start');
  const marks = await P.parseDocx(await docx(tbl(tr(tc('Zeit'), tc('Phase')), tr(tc('vorher'), tc('A')), tr(tc('0–13'), tc('B')), tr(tc('13–16'), tc('C')), tr(tc('16 - 18'), tc('D')))));
  assert(marks.phases.map((p) => p.minutes).join() === ',13,3,2' && !('from' in marks.phases[1]), `minutes of the lesson: ${marks.phases.map((p) => p.minutes)}`);
  const rough = await P.parseDocx(await docx(tbl(tr(tc('Zeit'), tc('Phase')), tr(tc('10–15 min'), tc('A')), tr(tc('5–8 min'), tc('B')))));
  assert(rough.phases.map((p) => p.minutes).join() === '10,5', 'ranges that do not follow on each other: rough lengths, the first number');
  const h = (t) => para(t, '<w:pStyle w:val="berschrift1"/>');
  const heads = await P.parseDocx(await docx(para('Vorab') + h('Einstieg') + para('a') + para('b') + h('Arbeit') + para('c')));
  assert(heads.phases.map((p) => p.title).join() === 'Verlaufsplan,Einstieg,Arbeit' && heads.note, 'phases from headings');
  assert(heads.phases[1].fields[0][1] === 'a\nb', 'text below a heading');
  await rejects(P.parseDocx(new TextEncoder().encode('kein zip').buffer), 'not a zip');
  const bad = await P.fromFile(new File(['kaputt'], 'x.docx'), 'datei');
  assert(bad.error && !bad.phases, 'unreadable file is kept with an error');
});

await test('plans: file names, classes, pdf pages', () => {
  const m = P.planMeta('2026-12-08_7b_Bruchrechnung_Teil_2.docx');
  assert(m.date === '2026-12-08' && m.cls === '7b' && m.title === 'Bruchrechnung Teil 2' && m.kind === 'docx', 'convention');
  const o = P.planMeta('Stunde.PDF');
  assert(o.kind === 'pdf' && o.date === null && o.cls === null && o.title === 'Stunde', 'other names');
  assert(P.sameClass('7 B', '7b') && !P.sameClass(null, '7b') && !P.sameClass('7a', '7b'), 'class match');
  assert(P.pdfPages(new TextEncoder().encode('<</Type /Pages /Count 2>> <</Type /Page>> <</Type/Page/Parent 2 0 R>>')) === 2, 'pages');
});

await test('plans: Drive refresh reads only new or changed files', async () => {
  const doc = await docx(PLAN);
  const a = new File([doc], '2026-12-08_7b_Brüche.docx', { lastModified: 1000 });
  const pdf = new File(['%PDF'], 'Extra.pdf', { lastModified: 5 });
  const first = await P.refresh([a, pdf], [{ id: 'x', name: 'lokal.docx', source: 'datei' }]);
  assert(first.length === 3 && first[0].phases.length === 4 && first[0].cls === '7b' && first[1].kind === 'pdf', 'imported');
  const same = await P.refresh([a, pdf], first);
  assert(same[0] === first[0] && same[1] === first[1], 'unchanged files are not read again');
  const changed = await P.refresh([new File([doc], a.name, { lastModified: 2000 })], same);
  assert(changed.length === 2 && changed[0] !== first[0] && changed[0].id === first[0].id, 'changed file re-read, id kept, removed file gone');
  assert(changed[1].source === 'datei', 'plans opened from a file stay');
});

await test('plans: encrypted local copy survives a password change', async () => {
  const c = new Core(memStore());
  await c.create(PW, IT);
  assert((await c.loadPlans()).length === 0, 'empty at first');
  await c.savePlans([{ id: 'p', title: 'Brüche' }]);
  assert(!(await c.store.get('plans')).includes('Brüche'), 'encrypted');
  await c.changePassword(PW, PW2);
  assert((await c.loadPlans())[0]?.title === 'Brüche', 're-encrypted with the new password');
});

// ---------- WÜs and tests from Excel ----------

// An .xlsx in the layout of the WÜ template: an instructions sheet, then one sheet per class.
// Cells: [ref, value]; strings go to the shared strings, {f, v} is a formula with its last result.
function sheetXml(cells, strings) {
  const c = ([r, v]) => {
    if (typeof v === 'number') return `<c r="${r}"><v>${v}</v></c>`;
    if (v?.f) return `<c r="${r}" t="str"><f>${v.f}</f><v>${v.v}</v></c>`;
    if (v?.inline) return `<c r="${r}" t="inlineStr"><is><t>${v.inline}</t></is></c>`;
    strings.push(v);
    return `<c r="${r}" t="s"><v>${strings.length - 1}</v></c>`;
  };
  const rows = Map.groupBy(cells, ([r]) => Number(r.replace(/[A-Z]+/, '')));
  return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${[...rows].map(([n, cs]) => `<row r="${n}">${cs.map(c).join('')}</row>`).join('')}</sheetData></worksheet>`;
}
async function xlsx(sheets, deflate = true) {
  const strings = [];
  const files = {};
  sheets.forEach(([, cells], i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(cells, strings); });
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  files['xl/workbook.xml'] = `<workbook ${ns}><sheets>${sheets.map(([n], i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`;
  files['xl/sharedStrings.xml'] = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((t) => `<si><t>${t}</t></si>`).join('')}</sst>`;
  return zip(files, deflate);
}
const WUE = [
  ['A1', 'Wöchentliche Übungen'], ['A2', 'Klasse:'], ['B2', '8a'], ['E2', 'Fach:'], ['F2', 'Physik'],
  ['A4', 'Nr.'], ['B4', 'Name'], ['C4', 'WÜ 1'], ['D4', 'WÜ 2'], ['E4', 'WÜ 3'], ['F4', 'WÜ 4'], ['S4', 'Beste WÜ'],
  ['B5', 'Datum'], ['C5', 46294],
  ['B6', 'Max. Punkte'], ['C6', 12], ['D6', 24], ['E6', 10],
  ['A7', 1], ['B7', 'Bauer, Anna'], ['C7', 11], ['D7', 12], ['F7', 3], ['S7', { f: 'INDEX(C4:Q4,1)', v: 'WÜ 1' }],
  ['A8', 2], ['B8', { inline: 'Kraus, Ben' }], ['C8', 4],
  ['A9', 3], ['B9', 'Neu, Clara'], ['D9', 20],
  ['A10', 4], ['B10', 'Ohne, Dana'],
  ['A11', 5],
  ['B13', 'Durchschnitt'], ['C13', { f: 'AVERAGE(C7:C11)', v: '7.5' }],
];

await test('excel: WÜ template sheets become results', async () => {
  const buf = await xlsx([['Anleitung', [['A1', 'So geht es']]], ['8a-Phy', WUE], ['8e-Phy', [['A2', 'Klasse:'], ...WUE.filter(([r]) => !/^[A-Z]2$/.test(r))]]]);
  const sheets = await G.readXlsx(buf);
  assert(sheets.map((x) => x.name).join() === 'Anleitung,8a-Phy,8e-Phy', 'sheet names in tab order');
  assert(G.parseSheet(sheets[0]) === null, 'instructions are no table');
  const s = G.parseSheet(sheets[1]);
  assert(s.cls === '8a' && s.subject === 'Physik' && s.kind === 'wue', 'class, subject, kind');
  assert(s.items.map((i) => `${i.title}/${i.max}/${i.date}`).join() === 'WÜ 1/12/2026-09-29,WÜ 2/24/null', 'only written columns with a maximum');
  assert(s.skipped.join() === 'WÜ 4', 'results without a maximum are reported');
  assert(s.students.map((x) => `${x.name}:${x.values.join('|')}`).join() === 'Bauer, Anna:11|12,Kraus, Ben:4|,Neu, Clara:|20,Ohne, Dana:|', 'students; summary rows left out');
  assert(G.parseSheet(sheets[2]).cls === '8e', 'class from the sheet name when the cell is empty');
  const below = G.parseSheet({ name: '8a', rows: [['Name', 'WÜ 1'], ['Max. Punkte', 12], ['Bauer, Anna', 11], ['Durchschnitt', 11], ['Bei allen gut', 9.8]] });
  assert(below.students.map((x) => x.name).join() === 'Bauer, Anna', 'notes below the average row are no students');
  await rejects(G.readXlsx(await docx(para('x'))), 'a .docx is no workbook');
});

await test('excel: names find their students', () => {
  const st = ['Anna B.', 'Ben', 'Annabelle', 'Lea-Marie Kraus', 'Tom S.', 'Tom S.'].map((name, i) => ({ id: i, name }));
  const m = (n) => G.matchStudent(n, st)?.name ?? null;
  assert(m('Bauer, Anna') === 'Anna B.' && m('Anna Bauer') === 'Anna B.', 'first name and initial');
  assert(m('Kraus, Ben') === 'Ben' && m('Kraus, Lea-Marie') === 'Lea-Marie Kraus', 'first name only, full name');
  assert(m('Xu, Anna') === null && m('Schulz, Tom') === null && m('Ann, Belle') === null, 'no guessing');
  assert(G.shortName('Bauer, Anna') === 'Anna B.' && G.shortName('Anna') === 'Anna', 'short form');
  const st2 = ['Karl Meier', 'Paula K.', 'Müller Lena', 'Kim Weber', 'Kai Weber'].map((name, i) => ({ id: i, name }));
  const m2 = (n) => G.matchStudent(n, st2)?.name ?? null;
  assert(m2('Meier, K') === 'Karl Meier' && m2('Paula, K ') === 'Paula K.' && m2('Müller, Lena') === 'Müller Lena', 'initials and both orders');
  assert(m2('Weber, K') === null && m2('Weber, Kim') === 'Kim Weber', 'two who fit: only word for word');
  const st3 = ['Bauer, Anna', 'Lea Sophie Kraus', 'Jonas', 'Mueller, Tim', 'Nguyen Van, Minh', 'José Ruiz'].map((name, i) => ({ id: i, name }));
  const m3 = (n) => G.matchStudent(n, st3)?.name ?? null;
  assert(m3('Anna Bauer') === 'Bauer, Anna' && m3('Kraus, Lea') === 'Lea Sophie Kraus' && m3('Kraus, Lea Sophie') === 'Lea Sophie Kraus', 'a comma in the app, a second first name');
  assert(m3('Schmidt, Jonas') === 'Jonas' && m3('Jonas') === 'Jonas' && m3('Müller, Tim') === 'Mueller, Tim' && m3('Ruiz, Jose') === 'José Ruiz', 'first name only, umlaut written out, accents');
  assert(m3('Minh, Van') === 'Nguyen Van, Minh' && m3('Lea') === 'Lea Sophie Kraus' && m3('Bauer, Ben') === null, 'part of a double name; no guess on another first name');
  st3[0].aliases = ['Baur, Anni'];
  assert(m3('Baur, Anni') === 'Bauer, Anna', 'a spelling assigned by hand before');
});

await test('excel: a sheet for "Klasse 8" goes to the class its names fit', () => {
  const sheet = { cls: '8', students: [{ name: 'Bauer, Anna' }, { name: 'Kraus, Ben' }, { name: 'Neu, Nina' }] };
  const [a, e, f] = ['8a', '8e', '8f'].map((n) => K.newClass(n));
  K.addStudents(a, ['Anna B.']);
  K.addStudents(e, ['Anna Bauer', 'Ben Kraus']);
  assert(G.guessClass([a, e, f], sheet, f) === e && G.guessClass([a, e, f], sheet) === e, 'most names fit, whichever class is open');
  assert(G.guessClass([a, f], { ...sheet, students: [{ name: 'Xu, Li' }] }, f) === f && G.guessClass([a, f], { ...sheet, students: [] }) === null, 'none fit: the open class or none');
  assert(G.guessClass([a, e, f], { ...sheet, cls: '8a' }) === a, 'a class the sheet names comes first');
});

await test('excel: import into a class, again, and with new students', async () => {
  const sheet = G.parseSheet((await G.readXlsx(await xlsx([['8a-Phy', WUE]])))[0]);
  const cls = K.newClass('8a');
  K.addStudents(cls, ['Anna B.', 'Ben K.', 'Dana']);
  const [a, b] = cls.students;
  let r = G.importSheet(cls, sheet);
  assert(r.matched === 3 && r.missing.join() === 'Neu, Clara' && cls.students.length === 3, 'matched, one missing');
  assert(cls.results.length === 2 && cls.results[0].points[a.id] === 11 && cls.results[1].points[b.id] === undefined, 'points stored');
  sheet.students[0].values[0] = 9;
  r = G.importSheet(cls, sheet, true);
  assert(cls.results.length === 2 && cls.results[0].points[a.id] === 9, 'same WÜ replaced, not added');
  assert(r.added === 1 && cls.students[3].name === 'Clara N.' && cls.results[1].points[cls.students[3].id] === 20, 'missing student added');
  const c2 = K.newClass('8a');
  K.addStudents(c2, ['Anna B.', 'Ben K.', 'Dana', 'Clara Neumann']);
  sheet.students.find((x) => x.name === 'Neu, Clara').pick = c2.students[3].id;
  r = G.importSheet(c2, sheet);
  assert(r.matched === 4 && c2.students[3].aliases.join() === 'Neu, Clara' && G.matchStudent('Neu, Clara', c2.students) === c2.students[3], 'assigned by hand, and remembered');
});

await test('excel: two best WÜs, compulsory next WÜ, tests', () => {
  const results = [
    { kind: 'wue', title: 'WÜ 1', max: 12, points: { a: 6, b: 12 } },
    { kind: 'wue', title: 'WÜ 2', max: 24, points: { a: 24, b: 12 } },
    { kind: 'wue', title: 'WÜ 3', max: 10, points: { a: 9, b: 5 } },
    { kind: 'test', title: 'LK 1', max: 20, points: { a: 10, c: 15 } },
    { kind: 'test', title: 'LK 2', max: 40, points: { a: 40 } },
  ];
  const a = G.wueSummary(results, 'a');
  assert(a.written === 3 && a.held === 3 && Math.abs(a.percent - 33 / 34) < 1e-9 && !a.must, 'best two by percentage: 24/24 and 9/10');
  const b = G.wueSummary(results, 'b');
  assert(Math.abs(b.percent - 24 / 36) < 1e-9, 'tie (50 % twice): the earlier one counts');
  assert(G.wueSummary(results, 'c').must && !G.wueSummary(results.slice(0, 1), 'c').must, 'nothing after two WÜs → must write');
  assert(G.testSummary(results, 'a').percent === 0.75 && G.testSummary(results, 'x').percent === null, 'tests: average');
});

await test('profile: focus and good signs, tags from the settings text', () => {
  const tags = G.parseTags('+ passt gut auf\n- unaufmerksam\nunterfordert\n\n+ passt gut auf');
  assert(tags.map((t) => `${t.tone}${t.name}`).join() === '1passt gut auf,-1unaufmerksam,0unterfordert', 'parsed, doubles removed');
  assert(G.tagsText(tags) === '+ passt gut auf\n- unaufmerksam\nunterfordert', 'written back');
  const cls = K.newClass('8a');
  K.addStudents(cls, ['A', 'B']);
  const [a, b] = cls.students;
  cls.results = [{ kind: 'wue', title: 'WÜ 1', max: 10, points: { [b.id]: 9 } }, { kind: 'wue', title: 'WÜ 2', max: 10, points: {} }];
  a.tags = ['unaufmerksam', 'unterfordert'];
  b.tags = ['passt gut auf'];
  for (const ts of [5, 6, 7]) K.addDisruption(cls, a.id, 'Reden', ts);
  K.rate(cls, b.id, 8, 1); K.rate(cls, b.id, 9, 1);
  const pa = G.profile(cls, a, { since: 0, tags });
  const pb = G.profile(cls, b, { since: 0, tags });
  assert(pa.status === 'focus' && pa.focus.join() === 'muss nächste WÜ abgeben,3 Störungen,unaufmerksam', `a: ${pa.focus}`);
  assert(pb.status === 'good' && pb.good.join() === 'WÜ 90 %,oft gute Antworten,passt gut auf' && !pb.focus.length, `b: ${pb.good}`);
  assert(G.profile(cls, a, { since: 10, tags }).disruptions === 0, 'period counts');
});

await test('absences: kept per day and student', () => {
  const cls = K.newClass('7b');
  K.addStudents(cls, ['A', 'B']);
  const [a, b] = cls.students;
  K.toggleAbsent(cls, a.id, '2026-12-08');
  K.toggleAbsent(cls, a.id, '2026-12-07');
  K.toggleAbsent(cls, b.id, '2026-12-08');
  assert(a.absences.join() === '2026-12-07,2026-12-08', 'history, sorted');
  assert([...K.absentIds(cls, '2026-12-08')].length === 2 && K.absentIds(cls, '2026-12-07').has(a.id) && !K.absentIds(cls, '2026-12-07').has(b.id), 'by day');
  K.toggleAbsent(cls, b.id, '2026-12-08');
  assert(!b.absences.length, 'toggle back');
});

await test('praise: record, remove, counts as a good sign', () => {
  const cls = K.newClass('7b');
  K.addStudents(cls, ['A']);
  const [a] = cls.students;
  K.addPraise(cls, a.id, 'Gute Idee', 100);
  assert(G.profile(cls, a, { since: 0, tags: [] }).status === 'ok', 'once is not yet a sign');
  K.addPraise(cls, a.id, 'Hat super erklärt', 200);
  const p = G.profile(cls, a, { since: 0, tags: [] });
  assert(p.praise === 2 && p.status === 'good' && p.good.join() === '2× Lob', `good: ${p.good}`);
  assert(G.profile(cls, a, { since: 150, tags: [] }).praise === 1, 'period counts');
  K.removePraise(cls, a.id, 100);
  assert(a.praise.length === 1 && a.praise[0].text === 'Hat super erklärt', 'removed');
});

await test('seat suggestion: disruptors apart, focus to the front, others stay', () => {
  const cls = { ...K.newClass('7b'), rows: 3, cols: 3 };
  K.addStudents(cls, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);
  const [a, b, , , , , , h] = cls.students; // A 0,0 and B 0,1 sit together; H sits in the back row
  const seats = () => new Map(cls.students.map((s) => [s.id, s.seat]));
  assert(!K.suggestSeats(cls, {}).size, 'nothing flagged: nobody moves');
  const trouble = new Map([[a.id, 3], [b.id, 2]]);
  const apart = K.suggestSeats(cls, { trouble });
  const after = new Map([...seats(), ...apart]);
  const [pa, pb] = [after.get(a.id), after.get(b.id)];
  assert(!(pa[0] === pb[0] && Math.abs(pa[1] - pb[1]) === 1) && !(pa[1] === pb[1] && Math.abs(pa[0] - pb[0]) === 1), `apart: ${pa} / ${pb}`);
  assert(apart.size === 2, `one swap is enough: ${apart.size} moved`);
  assert(new Set([...after.values()].map(String)).size === 9, 'every seat used once');
  const forward = K.suggestSeats(cls, { front: new Set([h.id]) });
  assert(forward.get(h.id)?.[0] === 0 && forward.size === 2, 'focus student swaps into the front row');
});

await test('retention: old dated entries go, newer ones and results stay', () => {
  const cls = K.newClass('7b');
  K.addStudents(cls, ['A']);
  const [a] = cls.students;
  a.picks = [5, 50];
  a.ratings = [{ ts: 5, v: 1 }, { ts: 50, v: -1 }];
  K.addDisruption(cls, a.id, 'Reden', 5);
  K.addPraise(cls, a.id, 'Gute Idee', 50);
  a.absences = ['2025-11-30', '2025-12-02'];
  cls.results = [{ kind: 'wue', title: 'WÜ 1', max: 10, points: { [a.id]: 7 } }];
  assert(K.prune(cls, 10, '2025-12-01', false) === 4 && a.picks.length === 2, 'counting changes nothing');
  assert(K.prune(cls, 10, '2025-12-01') === 4, 'four deleted');
  assert(a.picks.join() === '50' && a.ratings.length === 1 && !a.disruptions.length && a.praise.length === 1 && a.absences.join() === '2025-12-02', 'newer kept');
  assert(cls.results.length === 1 && K.prune(cls, 10, '2025-12-01') === 0, 'results stay; nothing left to delete');
});

await test('work timer: run, pause, add a minute, done', () => {
  let t = W.startTimer(5, 0);
  assert(W.timeLeft(t, 60e3) === 240e3, 'running');
  t = W.togglePause(t, 60e3);
  assert(W.timeLeft(t, 999e3) === 240e3, 'paused time stands still');
  t = W.togglePause(t, 100e3);
  assert(W.timeLeft(t, 160e3) === 180e3, 'resumed');
  t = W.addMinute(t, 160e3);
  assert(W.timeLeft(t, 160e3) === 240e3 && t.total === 360e3, 'one more minute');
  assert(W.timeLeft(t, 1e9) === 0 && W.timeLeft(W.addMinute(t, 1e9), 1e9) === 60e3, 'done; +1 after the end restarts from now');
  assert(W.mmss(65) === '1:05', 'format');
});

const apply = (cls, moves) => { for (const [id, seat] of moves) cls.students.find((x) => x.id === id).seat = seat; };

await test('no-seat cells: skipped when seating, moving and suggesting', () => {
  const cls = { ...K.newClass('7b'), rows: 2, cols: 3 };
  K.toggleBlocked(cls, [0, 1]);
  K.addStudents(cls, ['A', 'B', 'C']);
  const [a, b, c] = cls.students;
  assert(`${a.seat}|${b.seat}|${c.seat}` === '0,0|0,2|1,0', 'the aisle is skipped');
  K.moveStudent(cls, a.id, [0, 1]);
  assert(a.seat.join() === '0,0', 'nobody can be moved onto it');
  const forward = K.suggestSeats(cls, { front: new Set([c.id]) });
  assert(forward.get(c.id)?.[0] === 0 && [...forward.values()].every((p) => !K.isBlocked(cls, p)), 'the suggestion never uses it');
  K.toggleBlocked(cls, [1, 0]);
  assert(c.seat === null && K.isBlocked(cls, [1, 0]), 'blocking an occupied seat takes the student off it');
  K.toggleBlocked(cls, [0, 1]);
  assert(!K.isBlocked(cls, [0, 1]) && cls.blocked.join() === '1,0', 'switched back');
  K.resize(cls, 1, 3);
  assert(!cls.blocked.length, 'cells outside a smaller plan go');
});

await test('accommodations: rows 1–2 and sitting alone, also with desk rows from the board backwards', () => {
  const cls = { ...K.newClass('7b'), rows: 4, cols: 3 };
  K.addStudents(cls, ['A', 'B', 'C', 'D', 'E']); // rows 1 and 2, one seat left in row 2
  const [a, b, , , e] = cls.students;
  K.moveStudent(cls, e.id, [3, 1]);
  e.rules = ['front'];
  a.rules = ['alone'];
  assert(K.ruleProblems(cls, e).join() === 'sitzt nicht in Reihe 1–2' && K.ruleProblems(cls, a).join() === 'sitzt nicht allein', 'problems found');
  assert(!K.ruleProblems(cls, b).length, 'no rules, no problems');
  apply(cls, K.suggestSeats(cls, {}));
  assert(e.seat[0] <= 1 && !K.ruleProblems(cls, e).length && !K.ruleProblems(cls, a).length, `suggestion keeps both rules: ${e.seat} / ${a.seat}`);
  assert(new Set(cls.students.map((x) => String(x.seat))).size === 5, 'every student on an own seat');

  const side = { ...K.newClass('Info'), rows: 2, cols: 2, sideways: true };
  K.addStudents(side, ['A', 'B', 'C']); // 0,0 / 0,1 / 1,0
  const [x] = side.students;
  x.rules = ['alone'];
  assert(K.besides(side, [0, 0]).map(String).join('|') === '-1,0|1,0', 'beside = the seats in front and behind');
  assert(K.ruleProblems(side, x).join() === 'sitzt nicht allein', 'C sits beside A');
  apply(side, K.suggestSeats(side, {}));
  assert(!K.ruleProblems(side, x).length, 'moved apart along the desk row');
});

await test('picker: weak latest grade a bit more often; "not at random" never', () => {
  const a = { id: 'a', activity: 0, picks: [] };
  const b = { id: 'b', activity: 0, picks: [] };
  const boost = new Map([['a', G.GRADE_BOOST]]);
  assert(pick([a, b], { weights, since: 0, boost, random: () => 0.59 }) === a, 'weights 3 : 2, 0.59 falls on a');
  assert(pick([a, b], { weights, since: 0, boost, random: () => 0.61 }) === b, '0.61 falls on b');
  assert(pick([a, b], { weights, since: 0, random: () => 0.59 }) === b, 'without the boost 0.59 falls on b');
  const results = [
    { kind: 'note', title: 'HJ', date: '2026-02-01', points: { a: 2 } },
    { kind: 'note', title: 'Q3', date: '2026-04-01', points: { a: 4.3, b: 1 } },
    { kind: 'note', title: 'Alt', date: '2025-11-01', points: { a: 1 } },
  ];
  assert(G.latestGrade(results, 'a') === 4.3 && G.latestGrade(results, 'b') === 1 && G.latestGrade(results, 'c') === null, 'latest by date');
});

await test('excel: a test sheet with Summe, % and Note is one result', async () => {
  const sheet = G.parseSheet((await G.readXlsx(await xlsx([['8a-Phy', [
    ['B1', 'Name'], ['C1', 'A1'], ['D1', 'A2'], ['E1', 'Summe'], ['F1', '%'], ['G1', 'Note'],
    ['B2', 'Max. Punkte'], ['C2', 10], ['D2', 10], ['E2', 20],
    ['B3', 'Bauer, Anna'], ['C3', 5], ['D3', 3], ['E3', 8], ['F3', 0.4], ['G3', '4-'],
    ['B4', 'Kraus, Ben'], ['C4', 9], ['D4', 10], ['E4', 19], ['F4', 0.95], ['G4', 1],
    ['B5', 'Neu, Clara'], ['C5', 7], ['G5', 'krank'],
  ]]])))[0], { name: 'Test_Brüche.xlsx', modified: '2026-11-20' });
  assert(sheet.whole && sheet.kind === 'test' && sheet.items.length === 1 && sheet.items[0].max === 20 && sheet.items[0].date === '2026-11-20', 'one test, maximum from Summe, date of the file');
  assert(sheet.students.map((x) => `${x.values[0]}/${x.grade}`).join() === '8/4,19/1,7/null', 'sum (or the tasks added up), grade; text is no grade');
  const cls = K.newClass('8a');
  K.addStudents(cls, ['Anna B.', 'Ben K.']);
  const [a] = cls.students;
  G.importSheet(cls, sheet);
  G.importSheet(cls, sheet);
  assert(cls.results.length === 1 && cls.results[0].grades[a.id] === 4 && !cls.results.some((r) => r.kind === 'note'), 'importing again replaces it; the grades stay with the test');
  const prof = G.profile(cls, a, { since: 0, tags: [] });
  assert(prof.status === 'focus' && prof.focus.includes('Note 4'), 'standing at 4 counts as focus');
});

await test('excel: LK template with tasks, ZP column and statistics below', async () => {
  const buf = await xlsx([['Punkte', [
    ['A1', 'Leistungskontrolle Klasse 08b – Druck (14.11.2026)'],
    ['A4', 'Nr.'], ['B4', 'Name, Vorname'], ['C4', 'Aufgabe 1 Richtig/falsch'], ['E4', 'Aufgabe 2'], ['F4', 'Summe (BE)'], ['G4', 'Prozent'], ['H4', 'Note'],
    ['C5', 'a'], ['D5', 'b'],
    ['B6', 'Maximale Punkte (BE) →'], ['C6', 2], ['D6', 3], ['E6', 5], ['F6', 10], ['I6', 'ZP'],
    ['A7', 1], ['B7', 'Bauer, Anna'], ['C7', 2], ['D7', 1], ['E7', 1], ['F7', 4], ['G7', 0.4], ['H7', 5], ['I7', 1],
    ['A8', 2], ['B8', 'Kraus, Ben'], ['C8', 2], ['D8', 3], ['E8', 5], ['F8', 10], ['G8', 1], ['H8', 1],
    ['A9', 3],
    ['B11', 'Anzahl bewertet'], ['C11', 2], ['B12', 'Notendurchschnitt'], ['C12', 3], ['B13', 'Note 1'], ['C13', 1],
  ]], ['Notenschlüssel', [['A1', 'Notenschlüssel (anpassbar)'], ['B4', 'ab Prozent']]]]);
  const [lk, key] = (await G.readXlsx(buf)).map((x) => G.parseSheet(x, { name: 'Punkte_Leistungskontrolle.xlsx', modified: '2026-12-01' }));
  assert(key === null, 'the grading key is no table');
  assert(lk.kind === 'lk' && lk.cls === '8b' && lk.items[0].title === 'Leistungskontrolle – Druck' && lk.items[0].date === '2026-11-14' && lk.items[0].max === 10, 'kind, class, title and date from the heading');
  assert(lk.students.map((x) => `${x.values[0]}/${x.grade}/${x.zp}`).join() === '4/5/1,10/1/0', 'students only; statistics rows left out');
  assert(G.parseSheet({ name: 'Punkte', rows: [[], [], [], [null, 'Name, Vorname', 'Aufgabe 1', 'Summe']] }, { name: 'Leistungskontrolle_Kl8a.xlsx', modified: '2026-12-01' }).cls === '8a', 'class from the file name');
  const cls = K.newClass('8b');
  K.addStudents(cls, ['Anna B.', 'Ben K.']);
  const [a, b] = cls.students;
  G.importSheet(cls, lk);
  const [ra, rb] = [a, b].map((x) => G.standing(cls, x).items[0]);
  assert(ra.zp === 1 && ra.grade === 4 && rb.grade === 1, 'the ZP raise 4 to 5 of 10 points: grade 4 instead of 5; without ZP the grade from Excel');
});

await test('excel: bonus points (Zusatzpunkte) by week, used in a test', async () => {
  const rows = [['A1', 'Zusatzpunkte'], ['A2', 'Nr.'], ['B2', 'Name, Vorname'], ['B3', 'Woche'], ['C3', 46339], ['D3', 46353], ['E3', 46360],
    ['A4', 1], ['B4', 'Bauer, Anna'], ['C4', 1], ['E4', 1], ['A5', 2], ['B5', 'Kraus, Ben'], ['D5', 0.5]];
  const sheet = G.parseSheet((await G.readXlsx(await xlsx([['Tabellenblatt1', rows]])))[0], { name: 'Punkte_LK.xlsx', modified: '2026-12-01' });
  assert(sheet.kind === 'zp' && sheet.items.map((i) => i.title).join() === 'Woche ab 13.11.,Woche ab 27.11.,Woche ab 04.12.', 'one column per week');
  const cls = K.newClass('8e');
  K.addStudents(cls, ['Anna B.', 'Ben K.']);
  const [a, b] = cls.students;
  a.bonus.push({ date: '2026-12-02', pts: 1, reason: 'Vortrag' });
  G.importSheet(cls, sheet);
  G.importSheet(cls, sheet);
  assert(a.bonus.length === 3 && b.bonus.length === 1 && b.bonus[0].pts === 0.5 && b.bonus[0].reason === 'Woche ab 27.11.', 'imported once; the one added in the app stays');
  cls.results.push({ kind: 'lk', title: 'LK 1', date: '2026-12-03', max: 10, points: { [a.id]: 4 }, zp: { [a.id]: 2 } });
  const bo = G.bonus(cls, a);
  assert(bo.got === 3 && bo.used === 2 && bo.open === 1, 'collected, used, open');
});

await test('bonus points: reasons with their points', () => {
  const r = (t) => { const x = G.bonusReason(t); return `${x.reason}|${x.pts}`; };
  assert(r('Gute Mitarbeit') === 'Gute Mitarbeit|1' && r('Physik-Olympiade +3') === 'Physik-Olympiade|3', 'default 1, "+n" sets n');
  assert(r(' Referat +0,5 ZP ') === 'Referat|0.5' && r('Aufgabe 3 vorgerechnet') === 'Aufgabe 3 vorgerechnet|1', 'decimal comma, a number inside stays text');
  assert(r('Wettbewerb +0') === 'Wettbewerb|1' && r('Riesig +99') === 'Riesig|20', 'at least something, at most 20');
});

await test('grades: weighted standing, WÜ grade, bonus points', () => {
  assert([1, 0.93, 0.92, 0.8, 0.6, 0.45, 0.44, 0.25, 0.1].map((p) => G.gradeFor(p)).join('') === '112234556', 'grading key of the templates');
  assert([0.95, 0.9, 0.5, 0.49].map((p) => G.gradeFor(p, [90, 75, 60, 50, 30])).join('') === '1145', 'a key of your own');
  const cls = K.newClass('8a');
  K.addStudents(cls, ['Anna B.']);
  const [a] = cls.students;
  cls.results = [
    { kind: 'lk', title: 'LK 1', date: '2026-10-01', max: 20, points: { [a.id]: 9 }, grades: { [a.id]: 4 } },
    { kind: 'ka', title: 'KA 1', date: '2026-11-01', max: 40, points: { [a.id]: 32 } },
    { kind: 'wue', title: 'WÜ 1', max: 10, points: { [a.id]: 5 } }, { kind: 'wue', title: 'WÜ 2', max: 10, points: { [a.id]: 7 } },
    { kind: 'note', title: 'Mündlich', date: '2026-11-15', points: { [a.id]: 1 } },
  ];
  const w = { ...G.DEFAULT_WEIGHTS };
  const st = G.standing(cls, a, { gradeWeights: w });
  assert(st.items.map((it) => `${it.kind}:${it.grade}`).join() === 'lk:4,ka:2,note:1,wue:3', 'every grade by date: from Excel, by the key (80 %), grade column, WÜ grade (60 %) last');
  assert(Math.abs(st.avg - 12 / 5) < 1e-9, 'the Klassenarbeit counts twice');
  w.note = 0;
  assert(Math.abs(G.standing(cls, a, { gradeWeights: w }).avg - 11 / 4) < 1e-9, 'weight 0 leaves it out');
  cls.results[0].zp = { [a.id]: 3 };
  assert(G.standing(cls, a).items[0].grade === 3, '9 + 3 ZP of 20 = 60 %: grade 3');
  assert(G.standing(K.newClass('x'), { id: 'n' }).avg === null, 'no grades: no standing');
});

await test('grades per subject: WÜs as an LK in Physik, imports kept apart', async () => {
  const cls = K.newClass('8e', ['Informatik', 'Physik']);
  K.addStudents(cls, ['Anna B.', 'Ben K.']);
  const [a, b] = cls.students;
  const wue = (title, max, pts, subject) => ({ kind: 'wue', title, max, points: pts, subject });
  cls.results = [
    wue('WÜ 1', 12, { [a.id]: 10, [b.id]: 2 }, 'Physik'), wue('WÜ 2', 12, { [a.id]: 4 }, 'Physik'), wue('WÜ 3', 10, { [a.id]: 9 }, 'Physik'),
    wue('WÜ 1', 10, { [a.id]: 2, [b.id]: 10 }, 'Informatik'),
    { kind: 'test', title: 'Test 1', date: '2026-11-01', max: 20, points: { [a.id]: 19 }, subject: 'Informatik' },
  ];
  assert(G.gradeSubjects(cls).join() === 'Informatik,Physik', 'the subjects of the class');
  const sum = G.wueSummary(G.resultsIn(cls, 'Physik'), a.id);
  assert(sum.best.map((r) => r.title).join() === 'WÜ 3,WÜ 1' && sum.points === 19 && sum.max === 22, 'two best by percent, points and maximums added up');
  const ph = G.standing(cls, a, {}, 'Physik');
  assert(ph.items.length === 1 && ph.items[0].kind === 'lk' && ph.items[0].wue && ph.items[0].grade === 2, 'Physik: the two best WÜs are one LK grade (86 %)');
  const inf = G.standing(cls, a, { wueAsLk: [] }, 'Informatik');
  assert(inf.items.map((it) => `${it.kind}:${it.grade}`).join() === 'test:1,wue:6', 'Informatik: only its own results; WÜ grade of its own when not set as LK');
  assert(G.standing(cls, b, {}, 'Physik').items[0].grade === 6 && G.weakest(cls, b, {}).subject === 'Physik', 'the weakest subject counts for picking');
  const sheet = { sheet: 'WÜ', src: 'x|WÜ', kind: 'wue', items: [{ title: 'WÜ 1', date: null, max: 10 }], students: [{ name: 'Ben K.', values: [7], grade: null }], grades: false, skipped: [] };
  G.importSheet(cls, sheet, false, 'Informatik');
  assert(cls.results.filter((r) => r.title === 'WÜ 1').map((r) => `${r.subject}:${r.points[b.id]}`).join() === 'Physik:2,Informatik:7', 'the WÜ 1 of Physik stays');
  const other = K.newClass('9a', ['Physik']);
  K.moveToClass(cls, other, b.id);
  assert(other.results.length === 2 && other.results.every((r) => G.subjectOf(r, other) === r.subject), 'moved with the subjects of the results');
});

await test('rooms: a whole seat plan moves into another room', () => {
  const cls = { ...K.newClass('7b'), rows: 2, cols: 3 };
  K.addStudents(cls, ['A', 'B']);
  const [a, b] = cls.students;
  const lab = K.addRoom(cls, 'Fachraum');
  cls.rows = 5;
  a.seat = [4, 4]; // the lab has its own plan
  K.switchRoom(cls, 'main');
  a.seat = [1, 2];
  b.seat = [0, 0];
  cls.blocked = ['1,0'];
  K.copyRoom(cls, lab);
  assert(cls.roomId === lab && cls.rows === 2 && cls.cols === 3 && a.seat.join() === '1,2' && b.seat.join() === '0,0' && cls.blocked.join() === '1,0', 'the lab now has the plan of the classroom');
  K.switchRoom(cls, 'main');
  assert(a.seat.join() === '1,2' && cls.rows === 2 && cls.rooms.length === 2, 'the classroom keeps its plan');
});

await test('students move with their grades, bonus points and the ZP used', () => {
  const a = K.newClass('8a');
  const b = K.newClass('8b');
  K.addStudents(a, ['Anna B.']);
  const [x] = a.students;
  x.bonus.push({ date: '2026-12-01', pts: 1, reason: 'Vortrag' });
  a.results = [{ kind: 'lk', title: 'LK 1', date: '2026-12-01', max: 10, points: { [x.id]: 5 }, grades: { [x.id]: 4 }, zp: { [x.id]: 1 } }];
  K.moveToClass(a, b, x.id);
  const [r] = b.results;
  assert(r.points[x.id] === 5 && r.grades[x.id] === 4 && r.zp[x.id] === 1 && x.bonus.length === 1, 'all along');
  assert(!(x.id in a.results[0].grades) && !(x.id in a.results[0].zp), 'gone from the old class');
});

await test('observation: longest not watched first, focus preferred, absent never', () => {
  const now = 100 * 864e5;
  const st = ['a', 'b', 'c', 'd'].map((id) => ({ id, observed: [] }));
  st[0].observed = [now - 864e5]; // yesterday
  st[1].observed = [now - 40 * 864e5]; // long ago: counts like never
  const choose = (n, focus = []) => K.chooseObserved(st, n, { now, focus: new Set(focus), absent: new Set(['d']), random: () => 0 }).sort().join();
  assert(choose(2) === 'b,c', 'not watched for long');
  assert(choose(3) === 'a,b,c' && choose(9) === 'a,b,c', 'absent left out, never more than there are');
  st[0].observed = [now - 25 * 864e5];
  assert(choose(1, ['a']) === 'a', 'focus counts 10 days extra');
});

await test('week plans: old lesson plans expire after the set days', () => {
  const names = ['2026-12-01_7b_Physik_A.docx', '2026-12-04_7b_Physik_B.pdf', 'Notizen.docx'];
  assert(PL.expired(names, 7, '2026-12-08').join() === '2026-12-01_7b_Physik_A.docx', 'seven days after the lesson; files without a date stay');
  assert(PL.expired(names, 0, '2030-01-01').length === 0, '0 keeps everything');
});

await test('week plans: dates, file names, missing plans and slides, calendar link', () => {
  assert(PL.monday('2026-12-10') === '2026-12-07' && PL.monday('2026-12-07') === '2026-12-07' && PL.monday('2026-12-13') === '2026-12-07', 'monday of the week');
  assert(PL.addDays('2026-12-31', 1) === '2027-01-01' && PL.addDays('2027-03-29', -1) === '2027-03-28', 'across the year and summer time');
  assert(PL.fileName('2026-12-08', '7b', 'Physik', 'Brüche Einstieg.DOCX') === '2026-12-08_7b_Physik_Brüche Einstieg.docx', 'date, class, subject, title');
  assert(PL.fileName('2026-12-08', 'Ph_10', 'Physik', '2026-12-01_7b_Alt.pdf') === '2026-12-08_Ph-10_Physik_Alt.pdf', 'old prefix replaced, no underscore in the class');
  assert(PL.fileName('2026-12-08', '7b', 'Physik', '2026-12-01_7b_physik_Hebel_2.pptx') === '2026-12-08_7b_Physik_Hebel-2.pptx', 'old subject not doubled');
  const state = emptyState();
  const phy = K.newClass('7b', ['Physik']);
  const ma = K.newClass('8a', ['Mathematik']);
  const none = K.newClass('9c');
  const both = K.newClass('10a', ['Mathematik', 'Physik']);
  state.classes.push(phy, ma, none, both);
  state.settings.noPlans = ['Mathematik'];
  state.settings.timetable = [
    { day: 2, from: '08:50', to: '09:35', cls: phy.id }, { day: 2, from: '08:00', to: '08:45', cls: phy.id },
    { day: 2, from: '10:00', to: '10:45', cls: ma.id }, { day: 3, from: '08:00', to: '08:45', cls: none.id },
    { day: 4, from: '08:00', to: '08:45', cls: both.id, subject: 'Mathematik' }, { day: 4, from: '09:00', to: '09:45', cls: both.id },
    { day: 5, from: '10:00', to: '10:45', cls: both.id, subject: 'Physik' },
  ];
  const week = PL.lessons(state, '2026-12-07', 5);
  assert(week.map((l) => `${l.date} ${l.from} ${l.cls.name} ${l.subject}`).join() === '2026-12-08 08:00 7b Physik,2026-12-11 10:00 10a Physik',
    `one per class and day; only lessons in subjects with plans: ${week.map((l) => l.cls.name)}`);
  assert(PL.missing(week[0], { plan: ['2026-12-08_7B_Brüche.docx', '2026-12-09_7b_x.docx'], slides: ['2026-12-08_8a_y.pptx'] }).join() === 'slides', 'plan there, slides missing');
  assert(PL.missing(week[0], { plan: [], slides: [] }).join() === 'plan,slides', 'both missing');

  // A class with two subjects with plans on one day: each lesson needs its own files.
  state.settings.noPlans = [];
  state.settings.timetable = [
    { day: 4, from: '08:00', to: '08:45', cls: both.id, subject: 'Mathematik' }, { day: 4, from: '10:00', to: '10:45', cls: both.id, subject: 'Physik' },
    { day: 4, from: '10:50', to: '11:35', cls: both.id, subject: 'Physik' },
  ];
  const [ma4, ph4, more] = PL.lessons(state, '2026-12-10', 1);
  assert(ma4.subject === 'Mathematik' && ph4.subject === 'Physik' && !more, 'two lessons, the double Physik lesson counts once');
  assert(PL.noticeKey(ma4) !== PL.noticeKey(ph4), 'notices apart');
  const files = { plan: ['2026-12-10_10a_Physik_Hebel.docx', '2026-12-10_10a_Optik.docx'], slides: ['2026-12-10_10a_mathematik_Brüche.pptx'] };
  assert(PL.missing(ma4, files).join() === '' && PL.missing(ph4, files).join() === 'slides', 'files by subject; a name without subject counts for both');
  assert(PL.fileSubject('2026-12-10_10a_Physik_Hebel.docx', both) === 'Physik' && PL.fileSubject('2026-12-10_10a_Optik_1.docx', both) === '', 'subject only if the class has it');
  const plans = ['2026-12-10_10a_Mathematik_Brüche.docx', '2026-12-10_10a_Physik_Hebel.docx', '2026-12-09_10a_Physik_Alt.docx'].map(P.planMeta);
  const pick = (subject, list = plans) => PL.todaysPlan(list, both, subject, '2026-12-10')?.name ?? null;
  assert(pick('Physik') === '2026-12-10_10a_Physik_Hebel.docx' && pick('Mathematik') === '2026-12-10_10a_Mathematik_Brüche.docx', 'the plan of the lesson now');
  assert(pick('') === '2026-12-10_10a_Mathematik_Brüche.docx', 'no lesson now: any plan of today');
  assert(pick('Physik', plans.slice(0, 1)) === null && pick('Physik', [P.planMeta('2026-12-10_10a_Optik.docx')]) === '2026-12-10_10a_Optik.docx', 'never the other subject; old names still open');
  const url = new URL(PL.calendarUrl('iPad-Profile ausrollen', '2026-12-08T07:30'));
  assert(url.host === 'calendar.google.com' && url.searchParams.get('text') === 'iPad-Profile ausrollen', 'calendar page with the text');
  assert(url.searchParams.get('dates') === '20261208T073000/20261208T080000', `half an hour: ${url.searchParams.get('dates')}`);
});

await test('timetable: subject per lesson, its room comes along', () => {
  const cls = K.newClass('10a', ['Mathematik', 'Physik']);
  const single = K.newClass('7b', ['Physik']);
  const tt = [
    { day: 1, from: '08:00', to: '08:45', cls: cls.id, room: 'lab', subject: 'Physik' },
    { day: 2, from: '08:00', to: '08:45', cls: cls.id, room: null, subject: '' },
    { day: 3, from: '08:00', to: '08:45', cls: single.id, room: 'r2' },
  ];
  assert(K.lessonSubject(tt[0], cls) === 'Physik' && K.lessonSubject(tt[1], cls) === '' && K.lessonSubject(tt[2], single) === 'Physik', 'chosen, open, the only one');
  assert(K.roomFor(tt, tt[1], cls, 'Physik') === 'lab' && K.roomFor(tt, tt[1], cls, 'Mathematik') === null, 'the room of the other Physik lesson');
  assert(K.roomFor(tt, tt[0], cls, 'Physik') === null, 'not its own room');
});

await test('students move to another class with all their data', () => {
  const a = { ...K.newClass('7b'), rows: 1, cols: 2 };
  const b = { ...K.newClass('8a'), rows: 1, cols: 2 };
  K.addStudents(a, ['Anna', 'Ben']);
  K.addStudents(b, ['Cem']);
  const [anna, ben] = a.students;
  anna.picks = [1, 2];
  anna.rules = ['front'];
  K.addDisruption(a, anna.id, 'Reden', 3);
  a.results = [{ kind: 'wue', title: 'WÜ 1', max: 10, points: { [anna.id]: 7, [ben.id]: 5 } }, { kind: 'note', title: 'HJ', date: '2026-02-01', points: { [anna.id]: 4 } }];
  b.results = [{ kind: 'wue', title: 'WÜ 1', max: 12, points: {} }];
  a.rooms[0].seats = { [anna.id]: [0, 0] };
  a.observe = { day: '2026-12-07', ids: [anna.id, ben.id], done: [anna.id], hidden: false };
  K.moveToClass(a, b, anna.id);
  assert(a.students.length === 1 && b.students.at(-1) === anna, 'moved');
  assert(anna.picks.length === 2 && anna.rules.join() === 'front' && anna.disruptions.length === 1, 'picks, accommodation, disruptions along');
  assert(anna.seat?.join() === '0,1' && anna.disruptions[0].room === '', 'free seat in the new class; old seats out of the heatmap');
  assert(b.results[0].points[anna.id] === 7 && G.latestGrade(b.results, anna.id) === 4 && b.results.length === 2, 'results joined by title or added');
  assert(!(anna.id in a.results[0].points) && a.results[0].points[ben.id] === 5, 'gone from the old class, the others stay');
  assert(!(anna.id in a.rooms[0].seats) && a.observe.ids.join() === ben.id && !a.observe.done.length, 'old rooms and observation list cleaned');
  K.moveToClass(b, a, anna.id);
  assert(a.students.length === 2 && anna.seat?.join() === '0,0', 'and back');
});

await test('after the lesson: double lessons, who was called on, the next lesson', () => {
  const cls = K.newClass('10a', ['Mathematik', 'Physik']);
  const tt = [
    { day: 1, from: '08:00', to: '08:45', cls: cls.id, subject: 'Physik' }, { day: 1, from: '08:50', to: '09:35', cls: cls.id, subject: 'Physik' },
    { day: 1, from: '09:55', to: '10:40', cls: cls.id, subject: 'Mathematik' }, { day: 1, from: '11:00', to: '11:45', cls: cls.id, subject: 'Mathematik' },
    { day: 3, from: '10:00', to: '10:45', cls: cls.id, subject: 'Physik' },
  ];
  const [ph, ma1, ma2, more] = K.blocks(tt, 1, [cls]);
  assert(ph.from === '08:00' && ph.to === '09:35' && ph.subject === 'Physik', 'a double lesson is one block');
  assert(ma1.from === '09:55' && ma2.from === '11:00' && !more, 'other subject apart; 20 minutes between: two lessons');
  const mon = new Date(2026, 11, 7, 9, 40);
  assert(R.nextLesson(tt, cls, 'Mathematik', mon) === '2026-12-07T09:55' && R.nextLesson(tt, cls, 'Physik', mon) === '2026-12-09T10:00', 'later today, on Wednesday');
  assert(R.nextLesson(tt, cls, 'Mathematik', new Date(2026, 11, 7, 12, 0)) === '2026-12-14T09:55' && R.nextLesson(tt, cls, 'Deutsch', mon) === '', 'a week later; none');

  K.addStudents(cls, ['Anna B.', 'Ben K.', 'Cem D.']);
  const [a, b, c] = cls.students;
  a.picks = [50, 100, 150, 300];
  a.ratings = [{ ts: 100, v: 1 }, { ts: 150, v: -1 }, { ts: 300, v: 1 }];
  b.praise = [{ ts: 120 }];
  b.hands = [90, 110, 200];
  c.absences = ['2026-12-07'];
  const [ra, rb, rc] = R.lessonStats(cls, 100, 300, '2026-12-07');
  assert(ra.picks === 2 && ra.ratings.join() === '1,-1', 'only what happened in the lesson');
  assert(rb.hands === 2 && ra.hands === 0, 'hands up in the lesson');
  assert(rb.picks === 0 && rb.praise === 1 && !rb.absent && rc.absent, 'praise, absent');
});

await test('after the lesson: seen twice otherwise changes the tag', () => {
  const tags = [{ name: 'fleißig', tone: 1 }, { name: 'unaufmerksam', tone: -1 }];
  assert(K.attentionTag(tags) === 'unaufmerksam' && K.attentionTag([{ name: 'aufmerksam', tone: 1 }]) === null, 'the negative attention tag');
  const tag = 'unaufmerksam';
  const cls = K.newClass('7b');
  K.addStudents(cls, ['Anna B.', 'Ben K.', 'Cem D.', 'Dana E.']);
  const [a, b, c, d] = cls.students;
  a.tags = [tag];
  assert(K.perceive(a, 1, 1, tag) === null && a.tags.length === 1, 'once is not enough');
  assert(K.perceive(a, 1, 2, tag) === 'removed' && !a.tags.length, 'twice attentive removes it');
  K.perceive(b, -1, 1, tag);
  K.perceive(b, 0, 2, tag);
  assert(K.perceive(b, -1, 3, tag) === null && !b.tags.length, '"wie immer" breaks the row');
  assert(K.perceive(b, -1, 4, tag) === 'added' && b.tags.join() === tag, 'twice inattentive sets it');
  assert(K.perceive(b, -1, 5, tag) === null && b.tags.length === 1, 'not twice');
  assert(K.perceive(c, 1, 1, null) === null && c.perceived.length === 1, 'without such a tag only noted');

  cls.observe = { day: '2026-12-07', ids: [d.id, a.id], done: [], hidden: false };
  a.absences = ['2026-12-07'];
  assert(K.toAsk(cls, tag, '2026-12-07').map((s) => s.name).join() === 'Ben K.,Dana E.', 'tagged first, then observed; absent never');
  c.perceived.push({ ts: 6, v: -1 });
  assert(K.toAsk(cls, tag, '2026-12-08').map((s) => s.name).join() === 'Ben K.,Cem D.', 'last seen inattentive; the observation list only on its day');

  cls.reviews = [{ day: '2025-11-30', from: '08:00' }, { day: '2025-12-02', from: '08:00' }];
  b.perceived.push({ ts: 50, v: 1 });
  K.prune(cls, 10, '2025-12-01');
  assert(cls.reviews.length === 1 && b.perceived.length === 1 && !c.perceived.length, 'old reviews and perceptions go with the rest');
});

await test('school periods: parsed from lines, the period or break now, the lesson start', () => {
  const p = K.parsePeriods(['2. 8:20-9:05', '1. 07:30–08:15', 'quatsch', '3 09:25 – 10:10', '4. 11:00-10:00', 'Block 5 10:30-12:00'].join('\r\n'));
  assert(p.map((x) => `${x.name} ${x.from}-${x.to}`).join('|') === '1. 07:30-08:15|2. 08:20-09:05|3 09:25-10:10|Block 5 10:30-12:00', 'sorted, padded, invalid lines left out');
  assert(K.parsePeriods(K.periodsText(p)).length === 4 && K.parsePeriods('07:30-08:15')[0].name === '1.', 'text round trip; a number when unnamed');
  const mon = (hm) => new Date(`2026-12-07T${hm}:00`); // a Monday
  assert(K.periodAt(p, mon('07:40')).name === '1.' && !K.periodAt(p, mon('07:40')).pause, 'in a period');
  const br = K.periodAt(p, mon('08:16'));
  assert(br.pause && br.from === '08:15' && br.to === '08:20', 'the break before the next period');
  assert(K.periodAt(p, mon('07:00')) === null && K.periodAt(p, mon('12:30')) === null && K.periodAt(p, new Date('2026-12-06T08:00:00')) === null, 'not before, after or on a Sunday');
  const cls = K.newClass('7b', ['Physik']);
  const tt = [{ day: 1, from: '07:30', to: '08:15', cls: cls.id }, { day: 1, from: '08:20', to: '09:05', cls: cls.id }];
  const span = (settings) => { const x = K.lessonSpan(settings, cls, mon('08:50')); return [x.start, x.end]; };
  assert(span({ timetable: tt, periods: p }).join() === [mon('07:25'), mon('09:05')].map(Number).join(), 'a double lesson from the timetable is one lesson');
  assert(span({ timetable: [], periods: p }).join() === [mon('08:15'), mon('09:05')].map(Number).join(), 'else the current period, from 5 minutes before');
  assert(span({ timetable: [], periods: [] }).join() === `${+mon('00:00')},`, 'else the day');
});

await test('iPad and unrest: the second in a lesson is a beste.schule entry, from the third entry a talk', () => {
  const cls = K.newClass('8a');
  K.addStudents(cls, ['Anna', 'Ben']);
  const [a, b] = cls.students;
  assert(K.strike(cls, a.id, 'iPad', 100, 50).entries === 0 && !K.ipadLocked(a, 50), 'the first one is only noted');
  const r = K.strike(cls, a.id, 'iPad', 110, 50);
  assert(r.count === 2 && r.entries === 1 && K.ipadLocked(a, 50) && !K.ipadLocked(a, 105), 'the second: an entry, the iPad locked for this lesson');
  assert(K.strike(cls, a.id, 'iPad', 120, 50).entries === 0, 'a third in the same lesson adds no entry');
  assert(K.strike(cls, a.id, 'Unruhe', 130, 50).entries === 0 && K.strike(cls, a.id, 'Unruhe', 140, 50).entries === 2, 'warnings for unrest count on their own');
  K.strike(cls, a.id, 'Unruhe', 210, 200);
  assert(K.strike(cls, a.id, 'Unruhe', 220, 200).entries === K.TALK_AT && a.disruptions.length === 7 && !b.disruptions.length, 'next lesson: the third entry, time for a talk');
  assert(K.strike(cls, 'nobody', 'iPad', 1, 0).count === 0, 'unknown student');
  const [row] = R.lessonStats(cls, 50, 150, '2026-12-07');
  assert(row.ipad === 3 && row.unrest === 2 && row.disruptions === 5 && row.entries.map((e) => e.n).join() === '1,2', 'the review counts them and numbers the entries');
  K.prune(cls, 205, '2026-01-01');
  assert(a.entries.length === 1 && a.entries[0].ts === 220, 'old entries are deleted with the rest');
});

await test('WÜ draw: fewer chances first, then the weaker grade, then the lot', () => {
  const cls = K.newClass('9b', ['Physik']);
  K.addStudents(cls, ['Anna', 'Ben', 'Cem', 'Dana']);
  const [a, b, c, d] = cls.students;
  cls.results = [{ kind: 'test', title: 'T1', date: '2026-11-01', max: 10, points: { [a.id]: 9, [b.id]: 3, [c.id]: 6 }, subject: 'Physik' },
    { kind: 'wue', title: 'WÜ 1', max: 10, points: { [c.id]: 8 }, subject: 'Physik' }];
  const ids = [a.id, b.id, c.id, d.id];
  const order = (random = () => 0.5) => G.wueQueue(cls, ids, 'Physik', {}, random).map((s) => s.name).join();
  assert(order() === 'Ben,Dana,Anna,Cem', 'Cem wrote one already; then Ben (5) before Dana (no grade = 4) before Anna (2)');
  b.wueDraws.push({ ts: 1, subject: 'Physik' });
  d.wueDraws.push({ ts: 1, subject: 'Mathematik' });
  assert(order() === 'Dana,Anna,Ben,Cem', 'drawn before: to the back; a draw in another subject does not count');
  const lot = (...l) => G.wueQueue(cls, [c.id, b.id], 'Physik', { gradeWeights: { test: 0, lk: 0 } }, () => l.shift())[0].name;
  assert(lot(0.9, 0.1) === 'Ben' && lot(0.1, 0.9) === 'Cem', 'same chances and grade (none counted): the lot');
});

await test('drive: subfolders for plans and slides', async () => {
  const drive = fakeDir();
  await D.saveFile(drive, 'Folien', '2026-12-08_7b_A.pptx', 'x');
  drive.dirs.get('Folien').files.set('~$lock.pptx', '');
  assert((await D.names(drive, 'Folien')).join() === '2026-12-08_7b_A.pptx', 'saved; Office lock files left out');
  assert(await (await D.getFile(drive, 'Folien', '2026-12-08_7b_A.pptx')).text() === 'x', 'read back');
  assert(!(await D.names(drive, 'Verlaufspläne')).length && drive.dirs.has('Verlaufspläne'), 'empty folder created on first use');
  await D.removeFile(drive, 'Folien', '2026-12-08_7b_A.pptx');
  assert(!(await D.names(drive, 'Folien')).length, 'removed again');
});

document.getElementById('out').textContent =`${out.join('\n')}\n\n${failed ? `${failed} FEHLGESCHLAGEN` : 'ALLE TESTS OK'}`;
document.title = failed ? 'FAIL' : 'PASS';
