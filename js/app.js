// UI: setup, lock screen, settings, backup status. The seat plan lives in seating.js.
import * as store from './store.js';
import * as D from './drive.js';
import { Core, localDate } from './core.js';
import { initSeating } from './seating.js';
import { initReport } from './report.js';
import { initLesson } from './lesson.js';
import { initGroups } from './groups.js';
import { initAmpel, WORDS } from './ampel.js';
import { initBeamer } from './beamer.js';
import { initSupport } from './support.js';
import { initWorkTimer } from './worktimer.js';
import * as G from './grades.js';
import * as K from './classroom.js';
import { LEVELS, LABELS, TITLES } from './picker.js';
import { $, el, download, ask, confirmed, notify, toast, hideToast } from './dom.js';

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
}

const support = initSupport({ core, change });
const report = initReport({ core, change, support });
const seating = initSeating({ core, change, openReport: report.open });
const render = () => seating.render();
const lesson = initLesson({ core, currentClass: () => seating.current(), driveReady: () => driveOk });
const groups = initGroups({ currentClass: () => seating.current() });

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
  }
}
setInterval(followTimetable, 30_000);

// Clock in the header; during a lesson from the timetable also the minutes left.
function clock() {
  if (!core.unlocked) return;
  const now = new Date();
  const at = (hm) => new Date(now).setHours(...hm.split(':').map(Number), 0, 0);
  const e = K.lessonAt(core.state.settings.timetable, now);
  let text = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (e && now < at(e.from)) text += ` · Beginn in ${Math.ceil((at(e.from) - now) / 60_000)} min`;
  else if (e) text += ` · noch ${Math.ceil((at(e.to) - now) / 60_000)} min`;
  $('#clock').textContent = text;
}
setInterval(clock, 10_000);

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr'];
const byTime = (a, b) => a.day - b.day || a.from.localeCompare(b.from);

function renderTimetable() {
  const { classes, settings } = core.state;
  const opt = (value, textContent, selected) => el('option', { value, textContent, selected });
  $('#timetable').replaceChildren(...settings.timetable.map((e, i) => {
    const update = (patch) => act(async () => {
      await change((s) => { Object.assign(s.settings.timetable[i], patch); s.settings.timetable.sort(byTime); });
      renderTimetable();
    });
    const rooms = classes.find((c) => c.id === e.cls)?.rooms ?? [];
    return el('li', { className: 'row' },
      el('select', { ariaLabel: 'Wochentag', onchange: (ev) => update({ day: Number(ev.target.value) })() },
        ...DAYS.map((d, j) => opt(j + 1, d, e.day === j + 1))),
      el('input', { type: 'time', value: e.from, ariaLabel: 'Beginn', required: true, onchange: (ev) => ev.target.value && update({ from: ev.target.value })() }),
      el('input', { type: 'time', value: e.to, ariaLabel: 'Ende', required: true, onchange: (ev) => ev.target.value && update({ to: ev.target.value })() }),
      el('select', { ariaLabel: 'Klasse', onchange: (ev) => update({ cls: ev.target.value, room: null })() },
        ...(classes.some((c) => c.id === e.cls) ? [] : [opt('', '– Klasse gelöscht –', true)]),
        ...classes.map((c) => opt(c.id, c.name, c.id === e.cls))),
      rooms.length > 1 ? el('select', { ariaLabel: 'Raum', onchange: (ev) => update({ room: ev.target.value || null })() },
        opt('', 'Raum wie zuletzt', !e.room), ...rooms.map((r) => opt(r.id, r.name, r.id === e.room))) : '',
      button('Entfernen', act(async () => {
        await change((s) => { s.settings.timetable.splice(i, 1); });
        renderTimetable();
      })));
  }));
}

$('#tt-add').onclick = act(async () => {
  const cls = seating.current();
  if (!cls) throw new Error('Lege zuerst eine Klasse an.');
  const day = Math.min(5, Math.max(1, new Date().getDay()));
  await change((s) => { s.settings.timetable.push({ day, from: '08:00', to: '08:45', cls: cls.id, room: null }); s.settings.timetable.sort(byTime); });
  renderTimetable();
});

// ---------- backup / sync ----------

function status() {
  const el = $('#sync-status');
  let text = 'In Drive gesichert';
  let cls = 'ok';
  if (!core.root) [text, cls] = ['Kein Drive-Ordner – Daten nur auf diesem Gerät', 'warn'];
  else if (!driveOk) [text, cls] = ['Drive-Zugriff nötig', 'warn'];
  else if (syncing) [text, cls] = ['Sichere …', ''];
  else if (syncError) [text, cls] = ['Backup-Problem', 'bad'];
  else if (core.dirty) [text, cls] = ['Noch nicht in Drive gesichert', ''];
  else if (lastSync) text += ` ${lastSync.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  el.textContent = text;
  el.className = cls;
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
  groups.clear();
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
  $('#tags-text').value = G.tagsText(st.tags);
  $('#categories').value = st.categories.join('\n');
  $('#praise-cats').value = st.praise.join('\n');
}

// One menu entry per line, at most 8; key: 'categories' (disruptions) or 'praise'.
const menuList = (key, fallback) => act(async (e) => {
  const items = [...new Set(e.target.value.split(/\r?\n/).map((c) => c.replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean))].slice(0, 8);
  if (!items.length) items.push(fallback);
  e.target.value = items.join('\n');
  await change((s) => { s.settings[key] = items; });
});
$('#categories').onchange = menuList('categories', 'Störung');
$('#praise-cats').onchange = menuList('praise', 'Gut gemacht');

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

$('#btn-settings').onclick = $('#sync-status').onclick = act(async () => {
  $('#device-name').value = core.meta.device;
  $('#theme').value = localStorage.getItem('cockpit-theme') || 'auto';
  $('#lock-min').value = core.state.settings.lockAfterMin;
  $('#keep-months').value = core.state.settings.keepMonths;
  renderPickSettings();
  renderTimetable();
  await renderDrive();
  $('#settings').showModal();
});
$('#settings-close').onclick = () => $('#settings').close();

$('#drive-pick').onclick = act(async () => {
  await core.setFolder(await D.pickFolder());
  driveOk = true;
  await runSync();
  await renderDrive();
  lesson.refresh();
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
