// UI: setup, lock screen, settings, backup status. The seat plan lives in seating.js.
import * as store from './store.js';
import * as D from './drive.js';
import { Core, localDate } from './core.js';
import { accessGranted, grantAccess } from './crypto.js';
import { initSeating } from './seating.js';
import { initReport } from './report.js';
import { initLesson } from './lesson.js';
import { initGroups } from './groups.js';
import { initWueDraw } from './wuedraw.js';
import { initAmpel, WORDS } from './ampel.js';
import { initBeamer } from './beamer.js';
import { initSupport } from './support.js';
import { initGradebook } from './gradebook.js';
import { initWorkTimer } from './worktimer.js';
import { initPlanner } from './planner.js';
import { initReview } from './review.js';
import * as G from './grades.js';
import * as K from './classroom.js';
import { LEVELS, LABELS, TITLES } from './picker.js';
import { $, el, download, ask, confirmed, notify, toast, hideToast, promptText } from './dom.js';

const core = new Core(store);
let driveOk = false;
let syncing = false;
let syncError = '';
let lastSync = null;

// Offline cache only when published; locally it would serve stale files while developing.
if ('serviceWorker' in navigator && location.hostname !== 'localhost') navigator.serviceWorker.register('sw.js');

// ---------- helpers ----------

const button = (label, onclick) => Object.assign(document.createElement('button'), { type: 'button', textContent: label, onclick });

// Click handler wrapper: shows errors instead of failing silently.
const act = (fn) => async (e) => {
  try { await fn(e); } catch (err) { if (err.name !== 'AbortError') notify('Das hat nicht geklappt', err.message); }
};

// Runs a form action: shows its error inside the form and blocks the form meanwhile.
async function guarded(form, fn) {
  const err = form.querySelector('.error');
  err.textContent = '';
  form.inert = true;
  try { await fn(); } catch (e) { if (e.name !== 'AbortError') err.textContent = e.message; } finally { form.inert = false; }
}

const when = (iso) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });

// ---------- gate: setup / unlock ----------

async function showGate() {
  $('#app').hidden = true;
  $('#gate').hidden = false;
  // First the access password (once per device), then setup or unlock.
  const allowed = accessGranted();
  $('#access').hidden = allowed;
  if (!allowed) {
    $('#setup-wrap').hidden = $('#unlock').hidden = true;
    return $('#access-pw').focus();
  }
  const has = await core.hasData();
  $('#setup-wrap').hidden = has;
  $('#unlock').hidden = !has;
  $('#restore-drive').hidden = !D.supported;
  (has ? $('#unlock-pw') : $('#setup-pw1')).focus();
}

function showApp() {
  for (const input of document.querySelectorAll('#gate input')) input.value = '';
  $('#gate').hidden = true;
  $('#app').hidden = false;
  navigator.storage?.persist?.();
  render();
  status();
  followTimetable();
  clock();
  lesson.load();
  planner.update();
}

// Data protection: dated entries older than the set months go when unlocking, after the sync so it
// builds on the newest state from Drive. Saved only if something was deleted.
async function pruneOld(months = core.state?.settings.keepMonths, withQuestion = false) {
  if (!core.unlocked || !months) return true; // locked meanwhile: next time
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  const old = core.state.classes.reduce((n, c) => n + K.prune(c, d.getTime(), localDate(d), false), 0);
  if (!old) return true;
  if (withQuestion && !await confirmed(`${old} Einträge löschen?`, `Alles, was älter als ${months} Monate ist, wird jetzt und künftig beim Entsperren gelöscht.`, 'Löschen', true)) return false;
  await change((s) => { for (const c of s.classes) K.prune(c, d.getTime(), localDate(d)); });
  toast(`${old} Einträge gelöscht, die älter als ${months} Monate waren`);
  return true;
}

$('#setup').addEventListener('submit', (e) => {
  e.preventDefault();
  guarded(e.target, async () => {
    if ($('#setup-pw1').value !== $('#setup-pw2').value) throw new Error('Die Passwörter stimmen nicht überein.');
    await core.create($('#setup-pw1').value);
    showApp();
  });
});

$('#access').addEventListener('submit', (e) => {
  e.preventDefault();
  guarded(e.target, async () => {
    if (!await grantAccess($('#access-pw').value)) throw new Error('Falsches Zugangspasswort.');
    $('#access-pw').value = '';
    await showGate();
  });
});

$('#unlock').addEventListener('submit', (e) => {
  e.preventDefault();
  guarded(e.target, async () => {
    await core.unlock($('#unlock-pw').value);
    showApp();
    await connectDrive(true); // still inside the click, so Chrome may show the permission prompt
    await pruneOld().catch((err) => notify('Alte Einträge löschen', err.message));
  });
});

async function askBackupPassword() {
  const { value, password } = await ask({
    title: 'Backup wiederherstellen', text: 'Passwort, mit dem das Backup erstellt wurde:',
    password: true, buttons: [['Wiederherstellen', 'ok'], ['Abbrechen', '']],
  });
  return value ? password : null;
}

$('#restore-drive').addEventListener('click', () => guarded($('#restore'), async () => {
  const root = await D.pickFolder();
  const text = await D.read(root, D.CURRENT);
  if (!text) throw new Error('In diesem Ordner liegt kein Backup (Backup/cockpit-aktuell.enc).');
  const password = await askBackupPassword();
  if (password === null) return;
  await core.setFolder(root);
  await core.restore(text, password);
  driveOk = true;
  showApp();
}));

$('#restore-file-btn').onclick = () => $('#restore-file').click();
$('#restore-file').addEventListener('change', (e) => guarded($('#restore'), async () => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const password = await askBackupPassword();
  if (password === null) return;
  await core.restore(await file.text(), password);
  showApp();
}));

// ---------- main view ----------

async function change(fn) {
  try {
    await core.commit(fn);
  } catch (e) {
    notify('Speichern fehlgeschlagen', e.message);
  }
  render();
  status();
  planner.update();
}

const support = initSupport({ core, change, imported: () => report.refresh(), subject: () => gradebook.subject() });
const gradebook = initGradebook({ core, change });
const report = initReport({ core, change, support, gradebook });
const seating = initSeating({ core, change, openReport: report.open });
const render = () => seating.render();
const lesson = initLesson({ core, currentClass: () => seating.current(), driveReady: () => driveOk });
const groups = initGroups({ currentClass: () => seating.current() });
const wuedraw = initWueDraw({ core, change, currentClass: () => seating.current() });
const planner = initPlanner({ core, change, driveReady: () => driveOk, plansChanged: () => lesson.refresh() });
const review = initReview({ core, change, planner, currentClass: () => seating.current() });

const ampel = initAmpel({
  sensitivity: () => core.state?.settings.ampel ?? 5,
  onChange(c) {
    $('#btn-ampel').dataset.color = c ?? '';
    $('#btn-ampel .label').textContent = c ? WORDS[c] : 'Ampel'; // short, so the toolbar stays one row
    $('#btn-ampel').setAttribute('aria-pressed', Boolean(c));
  },
});
$('#btn-ampel').onclick = act(() => (ampel.on ? ampel.stop() : ampel.start()));

const timer = initWorkTimer({ phase: () => lesson.phase() });
// While locked the beamer shows only a running timer, no names.
const beamer = initBeamer(() => (core.unlocked
  ? { cls: seating.beamer(), phase: lesson.beamer(), groups: groups.beamer(), ampel: ampel.color, timer: timer.beamer() }
  : timer.beamer() && { timer: timer.beamer() }));
$('#btn-beamer').onclick = beamer.open;

// ---------- timetable ----------

// When a lesson from the timetable begins, its class (and room) is chosen by itself.
// Only once per lesson, so switching by hand during the lesson sticks.
let lastLesson = null;
function followTimetable() {
  if (!core.unlocked) return;
  const e = K.lessonAt(core.state.settings.timetable, new Date());
  const key = e && `${localDate()} ${e.day} ${e.from} ${e.cls}`;
  if (!e || key === lastLesson) return;
  lastLesson = key;
  const cls = core.state.classes.find((c) => c.id === e.cls);
  if (!cls) return;
  if (e.room && e.room !== cls.roomId) change((s) => { const c = s.classes.find((k) => k.id === e.cls); if (c) K.switchRoom(c, e.room); });
  if (seating.current()?.id !== cls.id) {
    $('#class-select').value = cls.id;
    $('#class-select').dispatchEvent(new Event('change')); // same path as choosing by hand
  } else lesson.follow();
}
setInterval(followTimetable, 30_000);

// Clock in the header with the minutes left: of the school period (or break) from the Stundenraster,
// else of the lesson from the timetable.
function clock() {
  if (!core.unlocked) return;
  const now = new Date();
  const at = (hm) => new Date(now).setHours(...hm.split(':').map(Number), 0, 0);
  const left = (hm) => Math.ceil((at(hm) - now) / 60_000);
  const { periods, timetable } = core.state.settings;
  const p = K.periodAt(periods, now);
  const e = K.lessonAt(timetable, now);
  let text = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  let ending = false;
  if (p) {
    text += ` · ${p.pause ? 'Pause' : /^\d+\.?$/.test(p.name) ? `${parseInt(p.name, 10)}. Std.` : p.name} · noch ${left(p.to)} min`;
    ending = !p.pause && left(p.to) <= 5;
  } else if (e && now < at(e.from)) text += ` · Beginn in ${left(e.from)} min`;
  else if (e) {
    text += ` · noch ${left(e.to)} min`;
    ending = left(e.to) <= 5;
  }
  $('#clock').textContent = text;
  $('#clock').classList.toggle('ending', ending);
}
setInterval(clock, 10_000);

const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'];
const byTime = (a, b) => a.from.localeCompare(b.from);
const plus45 = (hm) => {
  const m = Math.min(23 * 60 + 59, Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) + 45);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

// One column per weekday. Times are saved only when the focus leaves a lesson, so typing
// (also on the number pad) is never cut off and nothing re-sorts while you type.
function renderTimetable(focus = null) {
  if (!core.unlocked) return; // e.g. a save that finished after locking
  const { classes, settings } = core.state;
  const opt = (value, textContent, selected) => el('option', { value, textContent, selected });
  // Entries are found by object, not index: the list may change (e.g. a sync) while the page is open.
  const save = (entry, patch) => act(async () => {
    await change((s) => { const e = s.settings.timetable.find((x) => x === entry); if (e) Object.assign(e, typeof patch === 'function' ? patch(s) : patch); });
    renderTimetable();
  })();

  function lesson(e) {
    const cls = classes.find((c) => c.id === e.cls);
    const rooms = cls?.rooms ?? [];
    const subjects = cls?.subjects ?? [];
    const subject = K.lessonSubject(e, cls);
    const from = el('input', { type: 'time', value: e.from, ariaLabel: 'Beginn', required: true });
    const to = el('input', { type: 'time', value: e.to, ariaLabel: 'Ende', required: true });
    const err = el('p', { className: 'error small', role: 'alert' });
    // The typed times go along with every save, so changing the class doesn't drop them.
    const times = () => (from.value && to.value && from.value < to.value ? { from: from.value, to: to.value } : {});
    const card = el('li', { className: 'tt-lesson' },
      el('div', { className: 'tt-row' }, from, el('span', { textContent: '–' }), to),
      el('div', { className: 'tt-row' },
        el('select', { ariaLabel: 'Klasse', onchange: (ev) => save(e, { ...times(), cls: ev.target.value, room: null, subject: '' }) },
          ...(cls ? [] : [opt('', '– Klasse gelöscht –', true)]),
          ...[...classes].sort(K.byName).map((c) => opt(c.id, c.name, c.id === e.cls))),
        el('button', { type: 'button', className: 'icon-only', title: 'Stunde entfernen', ariaLabel: 'Stunde entfernen', innerHTML: '<svg class="icon"><use href="#i-x"/></svg>',
          onclick: act(async () => {
            await change((s) => { s.settings.timetable = s.settings.timetable.filter((x) => x !== e); });
            renderTimetable();
          }) })),
      // Several subjects: chosen per lesson; the room (seat plan) of the last lesson in that subject comes along.
      el('select', {
        ariaLabel: 'Fach', hidden: !subjects.length && !e.subject,
        onchange: (ev) => save(e, (s) => ({ ...times(), subject: ev.target.value, room: K.roomFor(s.settings.timetable, e, cls, ev.target.value) ?? e.room })),
      },
      ...(subjects.length > 1 ? [opt('', 'Fach wählen …', !subject)] : []),
      ...subjects.map((x) => opt(x, x, x === subject)),
      ...(subject && !subjects.includes(subject) ? [opt(subject, `${subject} (nicht mehr bei der Klasse)`, true)] : [])),
      el('select', { ariaLabel: 'Raum', disabled: !cls, onchange: act(async (ev) => {
        if (ev.target.value !== 'new') return save(e, { ...times(), room: ev.target.value || null });
        const name = (await promptText('Neuer Raum', `Raum für ${cls.name}, z. B. Fachraum 2.13 – startet mit der jetzigen Sitzordnung`) ?? '').replace(/\s+/g, ' ').trim();
        if (!name) return renderTimetable();
        save(e, (s) => {
          const c = s.classes.find((k) => k.id === cls.id);
          const before = c.roomId;
          const id = K.addRoom(c, name);
          K.switchRoom(c, before); // the class stays in its current room until that lesson begins
          return { ...times(), room: id };
        });
      }) },
      ...(rooms.length > 1 ? [opt('', 'Raum wie zuletzt', !e.room)] : []),
      ...rooms.map((r) => opt(r.id, r.name, r.id === e.room)),
      opt('new', '+ Neuer Raum …', false)),
      err);
    card.addEventListener('focusout', (ev) => {
      // Still inside this lesson, or only the window lost focus: the user is not done yet.
      if (card.contains(ev.relatedTarget) || !document.hasFocus() || !core.unlocked) return;
      err.textContent = !from.value || !to.value ? 'Bitte Beginn und Ende vollständig eingeben.'
        : from.value >= to.value ? 'Der Beginn muss vor dem Ende liegen.' : '';
      card.classList.toggle('invalid', Boolean(err.textContent));
      if (!err.textContent && (from.value !== e.from || to.value !== e.to)) save(e, times());
    });
    if (e === focus) requestAnimationFrame(() => from.focus());
    return card;
  }

  const today = new Date().getDay();
  $('#timetable').replaceChildren(...DAYS.map((name, d) => {
    const day = d + 1;
    const lessons = settings.timetable.filter((e) => e.day === day).sort(byTime);
    return el('section', { className: `tt-day${day === today ? ' today' : ''}` },
      el('h4', { textContent: name }),
      el('ul', {}, ...lessons.map(lesson)),
      el('button', { type: 'button', textContent: '+ Stunde', onclick: act(async () => {
        const cls = seating.current() ?? classes[0];
        if (!cls) throw new Error('Lege zuerst eine Klasse an.');
        const last = lessons.at(-1);
        // The next period of the Stundenraster after the last lesson, else 45 minutes from its end.
        const next = settings.periods.find((p) => p.from >= (last?.to ?? '00:00'));
        const from = next?.from ?? last?.to ?? '08:00';
        const entry = { day, from, to: next?.to ?? plus45(from), cls: last?.cls ?? cls.id, room: null };
        await change((s) => { s.settings.timetable.push(entry); });
        renderTimetable(entry);
      }) }));
  }));
}

// ---------- backup / sync ----------

function status() {
  const el = $('#sync-status');
  let text = 'In Drive gesichert';
  let cls = 'ok';
  if (!core.root) [text, cls] = ['Kein Drive-Ordner', 'warn']; // short, so the header stays one row; details in the title
  else if (!driveOk) [text, cls] = ['Drive-Zugriff nötig', 'warn'];
  else if (syncing) [text, cls] = ['Sichere …', ''];
  else if (syncError) [text, cls] = ['Backup-Problem', 'bad'];
  else if (core.dirty) [text, cls] = ['Noch nicht in Drive gesichert', ''];
  else if (lastSync) text += ` ${lastSync.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  el.textContent = text;
  el.className = cls;
  el.title = core.root ? 'Backup-Details' : 'Daten nur auf diesem Gerät – klicken, um einen Drive-Ordner zu verbinden';
  $('#btn-allow').hidden = !core.root || driveOk;
}

async function resolveConflict(remote) {
  const { value } = await ask({
    title: 'Zwei unterschiedliche Stände',
    text: 'Seit dem letzten Abgleich wurde hier und an einem anderen Gerät geändert.\n\n'
      + `Drive: gespeichert ${when(remote.savedAt)} von „${remote.device}“\n`
      + `Dieses Gerät: zuletzt geändert ${when(core.meta.changedAt)}\n\n`
      + 'Der Stand, den du nicht wählst, bleibt als „konflikt-…“-Datei im Backup-Ordner erhalten.',
    buttons: [['Stand von diesem Gerät behalten', 'local'], ['Stand aus Drive übernehmen', 'remote']],
  });
  return value || null;
}

async function runSync() {
  if (!core.unlocked || !core.root || !driveOk) return;
  syncing = true;
  status();
  try {
    const result = await core.sync(resolveConflict);
    syncError = result === 'konflikt' ? 'Konflikt noch nicht entschieden – beim nächsten Sichern wird erneut gefragt.' : '';
    if (result === 'geladen') render();
    if (result !== 'konflikt') lastSync = new Date();
  } catch (e) {
    syncError = e.message;
  } finally {
    syncing = false;
    if (core.unlocked) status();
  }
}

async function connectDrive(askUser) {
  if (!core.root) return status();
  driveOk = await D.permission(core.root, askUser).catch(() => false);
  status();
  await runSync();
  await lesson.refresh();
  await planner.refresh();
}

$('#btn-allow').onclick = act(() => connectDrive(true));
setInterval(() => { if (core.unlocked && core.dirty) runSync(); }, 10 * 60_000);
document.addEventListener('visibilitychange', () => { if (document.hidden && core.unlocked && core.dirty) runSync(); });

// ---------- lock ----------

async function lock() {
  if (!core.unlocked) return;
  $('#app').hidden = true; // hide names at once; the last backup may take a moment
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  hideToast();
  for (const id of ['#ask-title', '#ask-text']) $(id).textContent = ''; // e.g. a name in „… löschen?“
  if (core.dirty) await Promise.race([runSync(), new Promise((r) => setTimeout(r, 5000))]);
  core.lock();
  seating.clear();
  report.clear();
  lesson.clear();
  planner.clear();
  review.clear();
  groups.clear();
  wuedraw.clear();
  if (ampel.on) ampel.stop(); // the microphone is never left on while locked
  await showGate();
}

$('#btn-lock').onclick = act(lock);
addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'l' && !e.ctrlKey && !e.metaKey && !e.altKey && core.unlocked
    && !e.target.closest?.('input, textarea, select, dialog')) lock();
});

let lastActivity = Date.now();
for (const type of ['pointerdown', 'keydown', 'wheel']) {
  addEventListener(type, () => { lastActivity = Date.now(); }, { capture: true, passive: true });
}
function lockIfIdle() {
  const min = core.state?.settings.lockAfterMin;
  if (core.unlocked && min > 0 && Date.now() - lastActivity > min * 60_000) lock();
}
setInterval(lockIfIdle, 15_000);
// After standby (lid closed) the interval runs late: check as soon as the page is shown again.
document.addEventListener('visibilitychange', () => { if (!document.hidden) lockIfIdle(); });

// ---------- settings ----------

async function renderDrive() {
  $('#drive-info').textContent = !D.supported
    ? 'Dieser Browser kann keine Ordner verbinden – nutze Export/Import.'
    : core.root
      ? `Verbunden: „${core.root.name}“${driveOk ? '' : ' (Zugriff muss erlaubt werden)'}`
      : 'Noch kein Ordner verbunden. Wähle in Google Drive einen Ordner, z. B. „Unterrichts-Cockpit“.';
  $('#drive-error').textContent = syncError;
  $('#drive-pick').hidden = !D.supported;
  $('#drive-sync').hidden = !core.root;
  $('#drive-sync').textContent = driveOk ? 'Jetzt sichern' : 'Zugriff erlauben';
  const names = core.root && driveOk ? await D.list(core.root).catch(() => []) : [];
  $('#backup-list').replaceChildren(...names.map((name) => {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('span'), { textContent: name }), button('Laden', act(() => loadBackup(name))));
    return li;
  }));
  if (!names.length) $('#backup-list').append(Object.assign(document.createElement('li'), { textContent: '–' }));
}

// Loads a backup or export; asks for the password if it was made with another one.
async function restoreText(text) {
  try {
    await core.restore(text);
  } catch (e) {
    if (e.name !== 'WrongPasswordError') throw e;
    const { value, password } = await ask({
      title: 'Anderes Passwort',
      text: 'Diese Datei wurde mit einem anderen Passwort verschlüsselt. Nach dem Laden gilt auf diesem Gerät dieses Passwort.',
      password: true, buttons: [['Laden', 'ok'], ['Abbrechen', '']],
    });
    if (!value) return;
    await core.restore(text, password);
  }
  syncError = '';
  render();
  await runSync();
  await renderDrive();
}

async function loadBackup(name) {
  if (!await confirmed(`Stand „${name}“ laden?`, 'Die jetzigen Daten dieses Geräts werden vorher als „ersetzt-…“ im Backup-Ordner gesichert.', 'Laden')) return;
  await restoreText(await D.read(core.root, name));
}

function renderPickSettings() {
  const st = core.state.settings;
  $('#weights').replaceChildren(...LEVELS.map((a) => {
    const input = Object.assign(document.createElement('input'), { type: 'number', min: 0.1, max: 10, step: 'any', value: st.weights[a], title: TITLES[a] });
    input.onchange = act(async () => {
      const v = Math.min(10, Math.max(0.1, Number(input.value) || 1));
      input.value = v;
      await change((s) => { s.settings.weights[a] = v; });
    });
    const label = document.createElement('label');
    label.append(LABELS[a], input);
    return label;
  }));
  $('#fair-days').value = st.fairnessDays;
  $('#anim').checked = st.animation;
  $('#ampel-sens').value = st.ampel;
  $('#observe-n').value = st.observe;
  $('#plan-days').value = st.planDays;
  $('#tags-text').value = G.tagsText(st.tags);
  $('#categories').value = st.categories.join('\n');
  $('#praise-cats').value = st.praise.join('\n');
  $('#bonus-cats').value = st.bonusReasons.join('\n');
}

// One menu entry per line, at most 8; key: 'categories' (disruptions), 'praise' or 'bonusReasons'.
const menuList = (key, fallback) => act(async (e) => {
  const items = [...new Set(e.target.value.split(/\r?\n/).map((c) => c.replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 8);
  if (!items.length) items.push(fallback);
  e.target.value = items.join('\n');
  await change((s) => { s.settings[key] = items; });
});
$('#categories').onchange = menuList('categories', 'Störung');
$('#praise-cats').onchange = menuList('praise', 'Gut gemacht');
$('#bonus-cats').onchange = menuList('bonusReasons', 'Gute Mitarbeit');

$('#tags-text').onchange = act(async (e) => {
  const tags = G.parseTags(e.target.value);
  e.target.value = G.tagsText(tags);
  await change((s) => { s.settings.tags = tags; });
});

$('#ampel-sens').onchange = act((e) => change((s) => { s.settings.ampel = Number(e.target.value); }));

$('#fair-days').onchange = act(async (e) => {
  const days = Math.max(1, Math.min(365, Math.round(Number(e.target.value)) || 30));
  e.target.value = days;
  await change((s) => { s.settings.fairnessDays = days; });
});
$('#anim').onchange = act((e) => change((s) => { s.settings.animation = e.target.checked; }));
$('#observe-n').onchange = act(async (e) => {
  const n = Math.max(0, Math.min(10, Math.round(Number(e.target.value)) || 0));
  e.target.value = n;
  await change((s) => { s.settings.observe = n; });
});
$('#plan-days').onchange = act(async (e) => {
  const n = Math.max(0, Math.min(365, Math.round(Number(e.target.value)) || 0));
  e.target.value = n;
  await change((s) => { s.settings.planDays = n; });
});

// ---------- classes (settings) ----------

const clean = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40);
const byText = (a, b) => a.localeCompare(b, 'de');

function renderClasses() {
  if (!core.unlocked) return;
  const { classes, settings } = core.state;
  // The list from the settings plus subjects a class still has after they were taken off the list.
  const subjects = [...new Set([...settings.subjects, ...classes.flatMap((c) => c.subjects)])].sort(byText);
  if (document.activeElement !== $('#subjects-text')) $('#subjects-text').value = settings.subjects.join('\n');
  const save = (id, fn) => act(async () => {
    await change((s) => { const c = s.classes.find((k) => k.id === id); if (c) fn(c); });
    renderClasses();
  })();
  $('#class-list').replaceChildren(...[...classes].sort(K.byName).map((c) => {
    const chips = el('div', { className: 'chips', role: 'group', ariaLabel: `Fächer der Klasse ${c.name}` },
      ...subjects.filter((x) => settings.subjects.includes(x) || c.subjects.includes(x)).map((x) => el('button', {
        type: 'button', className: 'chip tone0', textContent: x, ariaPressed: String(c.subjects.includes(x)),
        onclick: () => save(c.id, (k) => { k.subjects = k.subjects.includes(x) ? k.subjects.filter((y) => y !== x) : [...k.subjects, x].sort(byText); }),
      })));
    return el('li', {},
      el('input', {
        value: c.name, maxLength: 40, ariaLabel: 'Name der Klasse',
        onchange: (e) => (clean(e.target.value) ? save(c.id, (k) => { k.name = clean(e.target.value); }) : renderClasses()),
      }),
      chips,
      el('span', { className: 'muted small', textContent: `${c.students.length} Schüler` }),
      el('button', {
        type: 'button', className: 'danger', textContent: 'Löschen', onclick: act(async () => {
          if (!await confirmed(`Klasse „${c.name}“ löschen?`, 'Alle Schüler, Ziehungen, Störungen und Ergebnisse dieser Klasse werden gelöscht. Ältere Stände bleiben im Drive-Backup.', 'Löschen', true)) return;
          await change((s) => { s.classes = s.classes.filter((k) => k.id !== c.id); });
          renderClasses();
        }),
      }));
  }));
  if (!classes.length) $('#class-list').append(el('li', { className: 'muted', textContent: 'Noch keine Klassen.' }));
  // Only subjects some class has; a subject has plans until it is switched off here.
  const used = [...new Set(classes.flatMap((c) => c.subjects))].sort(byText);
  $('#plan-subjects').replaceChildren(...(used.length
    ? used.map((sub) => el('label', { className: 'check' },
      el('input', {
        type: 'checkbox', checked: !settings.noPlans.includes(sub),
        onchange: act((e) => change((s) => { s.settings.noPlans = e.target.checked ? s.settings.noPlans.filter((x) => x !== sub) : [...new Set([...s.settings.noPlans, sub])]; })),
      }), sub))
    : [el('p', { className: 'muted', textContent: 'Wähle zuerst oben bei den Klassen ihre Fächer.' })]));
}

$('#subjects-text').onchange = act(async (e) => {
  const list = [...new Set(e.target.value.split(/\r?\n/).map(clean).filter(Boolean))].slice(0, 30);
  await change((s) => { s.settings.subjects = list; });
  e.target.value = list.join('\n');
  renderClasses();
});

$('#class-add').onclick = act(async () => {
  const name = clean(await promptText('Neue Klasse', 'Name der Klasse, z. B. 7b') ?? '');
  if (!name) return;
  await seating.addClass(name);
  renderClasses();
  toast(`„${name}“ angelegt – nach „Fertig“ kannst du die Namen eintragen.`);
});

// A full page with one area at a time; the backup status in the header opens "Drive und Backup".
let settingsPage = 'classes';
function showSettingsPage(page) {
  settingsPage = page;
  for (const b of document.querySelectorAll('#settings-nav button')) b.setAttribute('aria-current', b.dataset.page === page ? 'page' : 'false');
  for (const s of document.querySelectorAll('#settings section[data-page]')) s.hidden = s.dataset.page !== page;
  $('.settings-panels').scrollTop = 0;
}
$('#settings-nav').onclick = (e) => { const b = e.target.closest('button'); if (b) showSettingsPage(b.dataset.page); };

$('#btn-settings').onclick = $('#sync-status').onclick = act(async (e) => {
  showSettingsPage(e.currentTarget.id === 'sync-status' ? 'drive' : settingsPage);
  $('#device-name').value = core.meta.device;
  $('#theme').value = localStorage.getItem('cockpit-theme') || 'auto';
  $('#lock-min').value = core.state.settings.lockAfterMin;
  $('#keep-months').value = core.state.settings.keepMonths;
  renderPickSettings();
  renderClasses();
  renderTimetable();
  $('#periods').value = K.periodsText(core.state.settings.periods);
  await renderDrive();
  $('#settings').showModal();
});
$('#settings-close').onclick = () => $('#settings').close();
$('#periods').onchange = act(async (e) => {
  const periods = K.parsePeriods(e.target.value);
  e.target.value = K.periodsText(periods);
  await change((s) => { s.settings.periods = periods; });
  clock();
});

$('#drive-pick').onclick = act(async () => {
  let root;
  try {
    root = await D.pickFolder();
  } catch (e) {
    // Chrome rejects with AbortError both on "Abbrechen" and when it refuses the folder or the
    // "edit files" question is declined, so say what to do instead of staying silent.
    if (e.name !== 'AbortError') throw e;
    $('#drive-error').textContent = 'Es wurde kein Ordner verbunden. Wähle einen Unterordner in Google Drive (z. B. „Meine Ablage › Unterrichts-Cockpit“, '
      + 'nicht das ganze Laufwerk) und beantworte danach Chromes Frage, ob die Website Dateien bearbeiten darf, mit „Bearbeiten“/„Zulassen“.';
    return;
  }
  await core.setFolder(root);
  driveOk = await D.permission(root).catch(() => false);
  syncError = '';
  status();
  await renderDrive(); // shows "Verbunden" at once; the first backup may take a moment
  await runSync();
  await renderDrive();
  lesson.refresh();
  planner.refresh();
});

$('#drive-sync').onclick = act(async () => {
  if (driveOk) await runSync();
  else await connectDrive(true);
  await renderDrive();
});

$('#device-name').onchange = act((e) => core.setDevice(e.target.value.trim() || 'Gerät'));
// Per device and readable before unlocking, so it lives in localStorage; applyTheme() is in index.html.
$('#theme').onchange = (e) => {
  localStorage.setItem('cockpit-theme', e.target.value);
  window.applyTheme();
};

$('#lock-min').onchange = act(async (e) => {
  const min = Math.max(0, Math.min(240, Math.round(Number(e.target.value)) || 0));
  e.target.value = min;
  await change((s) => { s.settings.lockAfterMin = min; });
});

$('#keep-months').onchange = act(async (e) => {
  const months = Math.max(0, Math.min(60, Math.round(Number(e.target.value)) || 0));
  if (!await pruneOld(months, true)) {
    e.target.value = core.state.settings.keepMonths;
    return;
  }
  e.target.value = months;
  await change((s) => { s.settings.keepMonths = months; });
});

$('#pw-form').addEventListener('submit', (e) => {
  e.preventDefault();
  guarded(e.target, async () => {
    if ($('#pw-new1').value !== $('#pw-new2').value) throw new Error('Die neuen Passwörter stimmen nicht überein.');
    if (core.root && !driveOk) throw new Error('Erlaube zuerst den Drive-Zugriff, damit die Backups mit umgeschlüsselt werden.');
    await core.changePassword($('#pw-old').value, $('#pw-new1').value);
    e.target.reset();
    await notify('Passwort geändert', 'Alle Backups im Drive-Ordner nutzen jetzt das neue Passwort.');
  });
});

$('#export').onclick = act(async () => download(`cockpit-export-${localDate()}.enc`, await core.exportText()));

$('#import-btn').onclick = () => $('#import').click();
$('#import').onchange = act(async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const where = core.root ? 'als „ersetzt-…“ im Backup-Ordner gesichert' : 'als Datei heruntergeladen';
  if (!await confirmed(`Daten aus „${file.name}“ laden?`, `Die jetzigen Daten dieses Geräts werden vorher ${where}.`, 'Laden')) return;
  if (!core.root) download(`cockpit-ersetzt-${localDate()}.enc`, await core.exportText());
  await restoreText(await file.text());
});

// ---------- help, full screen, dialogs ----------

const help = () => $('#keys').showModal();
const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
$('#btn-help').onclick = help;
$('#keys-close').onclick = () => $('#keys').close();
$('#btn-full').onclick = act(fullscreen);
document.addEventListener('fullscreenchange', () => $('#btn-full').setAttribute('aria-pressed', Boolean(document.fullscreenElement)));
addEventListener('keydown', (e) => {
  if (!core.unlocked || $('#app').hidden || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey
    || e.target.closest?.('input, textarea, select')) return;
  if (e.key === '?') help();
  else if (e.key.toLowerCase() === 't' && !e.repeat) timer.open();
  else if (e.key.toLowerCase() === 'f' && !e.repeat) act(fullscreen)();
});

// A click on the dark area around a dialog closes it (not for questions that need an answer).
for (const d of document.querySelectorAll('dialog.closable')) {
  let down = false;
  const outside = (e) => {
    const r = d.getBoundingClientRect();
    return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  d.addEventListener('pointerdown', (e) => { down = outside(e); });
  d.addEventListener('click', (e) => { if (down && outside(e)) d.close(); });
}

showGate();
