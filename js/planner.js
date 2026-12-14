// Reminders (a link puts them into Google Calendar, so they reach the phone), notices when a lesson
// plan or slides are missing, and the week view to upload and download them in the Drive folder.
import * as D from './drive.js';
import { localDate } from './core.js';
import { sameClass } from './plans.js';
import { lessonSubject } from './classroom.js';
import { $, el, toast, download, confirmed } from './dom.js';

export const FOLDERS = { plan: 'Verlaufspläne', slides: 'Folien' };
const WHAT = { plan: 'Verlaufsplan', slides: 'Folien' };
const ACCEPT = { plan: '.docx,.pdf', slides: '.pptx,.ppt,.pdf,.key,.odp' };
const NOTICE_DAYS = 7;

const noon = (date) => new Date(`${date}T12:00`);
export const addDays = (date, n) => { const d = noon(date); d.setDate(d.getDate() + n); return localDate(d); };
export const monday = (date) => addDays(date, -((noon(date).getDay() + 6) % 7));
const dayDe = (date) => noon(date).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
const nowLocal = () => `${localDate()}T${new Date().toTimeString().slice(0, 5)}`;

// Subjects with plans and slides (Einstellungen → Klassen; a subject is on until switched off).
export const planned = (subject, settings) => Boolean(subject) && !settings.noPlans.includes(subject);
const anyPlanned = (state) => state.classes.some((c) => c.subjects.some((x) => planned(x, state.settings)));

// "JJJJ-MM-TT_Klasse_Fach_Thema.ext" – with this name the lesson sidebar opens the plan in that lesson by itself.
// The subject tells two lessons of a class on one day apart; older names without it still count for the class.
const safe = (s) => s.replace(/[\\/:*?"<>|_]+/g, '-').replace(/\s+/g, ' ').trim();
const key = (s) => safe(s).toLowerCase().replace(/\s+/g, '');
export function fileName(date, className, subject, original) {
  const dot = original.lastIndexOf('.');
  const base = (dot > 0 ? original.slice(0, dot) : original).replace(/^\d{4}-\d{2}-\d{2}_[^_]*_?/, '');
  const parts = base.split('_');
  const title = (parts.length > 1 && key(parts[0]) === key(subject) ? parts.slice(1) : parts).join('_');
  return `${date}_${safe(className)}_${safe(subject)}_${safe(title) || 'Stunde'}${dot > 0 ? original.slice(dot).toLowerCase() : ''}`;
}
// The subject in a file name, if it is one of the class's subjects ('' for older names).
export function fileSubject(name, cls) {
  const part = /^\d{4}-\d{2}-\d{2}_[^_]+_([^_]+)_/.exec(name)?.[1];
  return (part && cls?.subjects.find((x) => key(x) === key(part))) || '';
}
const matches = (name, l) => {
  const m = /^(\d{4}-\d{2}-\d{2})_([^_]+)_/.exec(name);
  const subject = fileSubject(name, l.cls);
  return m?.[1] === l.date && sameClass(m[2], safe(l.cls.name)) && (!subject || subject === l.subject);
};

// Today's plan of a class for the lesson in `subject` ('' = no lesson now: any of today's plans).
// plans: as read by plans.js ({ name, date, cls }).
export function todaysPlan(plans, cls, subject, date) {
  const list = plans.filter((p) => p.date === date && sameClass(p.cls, cls?.name));
  if (!subject) return list[0] ?? null;
  return list.find((p) => fileSubject(p.name, cls) === subject) ?? list.find((p) => !fileSubject(p.name, cls)) ?? null;
}

// Lessons in subjects with plans from `from` on for `days` days, one per class, subject and day.
// shortcut: a double lesson (two lessons of one class in one subject on a day) shares one plan.
export function lessons(state, from, days) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const day = noon(date).getDay();
    const seen = new Set();
    for (const e of state.settings.timetable.filter((x) => x.day === day).sort((a, b) => a.from.localeCompare(b.from))) {
      const cls = state.classes.find((c) => c.id === e.cls);
      const subject = lessonSubject(e, cls);
      if (!cls || !planned(subject, state.settings) || seen.has(`${cls.id} ${subject}`)) continue;
      seen.add(`${cls.id} ${subject}`);
      out.push({ date, from: e.from, cls, subject });
    }
  }
  return out;
}

// What is missing for a lesson ('plan', 'slides'), given the file names per folder.
export const missing = (l, files) => Object.keys(FOLDERS).filter((k) => !files[k].some((n) => matches(n, l)));
export const noticeKey = (l) => `plan:${l.date}:${l.cls.id}:${l.subject}`;

// Plan files whose lesson (the date in the name) was `days` or more days before `today`; days 0: none.
export const expired = (names, days, today) => (days > 0
  ? names.filter((n) => { const d = /^(\d{4}-\d{2}-\d{2})_/.exec(n)?.[1]; return d && addDays(d, days) <= today; }) : []);

// Google Calendar's "new event" page, filled in; it is saved in the calendar of whoever is signed in there.
export function calendarUrl(text, due) {
  const end = new Date(due);
  end.setMinutes(end.getMinutes() + 30);
  const stamp = (d) => `${localDate(d).replaceAll('-', '')}T${d.toTimeString().slice(0, 5).replace(':', '')}00`;
  const q = new URLSearchParams({
    action: 'TEMPLATE', text, dates: `${stamp(new Date(due))}/${stamp(end)}`,
    ctz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function initPlanner({ core, change, driveReady, plansChanged }) {
  let files = null; // { plan: [names], slides: [names] }, null = Drive not read (yet)
  let reading = null;
  let weekStart = monday(localDate());
  let target = null; // { lesson, kind } waiting for the file input
  const told = new Set(); // reminders already announced in this session

  const st = () => core.state;
  const open = () => st().reminders.filter((r) => !r.done);
  const due = () => open().filter((r) => r.due && r.due <= nowLocal());
  const notices = () => (files ? lessons(st(), localDate(), NOTICE_DAYS) : [])
    .filter((l) => !st().settings.dismissed.includes(noticeKey(l)))
    .map((l) => ({ l, miss: missing(l, files) })).filter((n) => n.miss.length);

  // Reads the file names of both folders; quietly does nothing without Drive.
  function refresh() {
    if (reading || !core.unlocked || !core.root || !driveReady()) return reading;
    reading = (async () => {
      const next = {};
      for (const [k, dir] of Object.entries(FOLDERS)) next[k] = await D.names(core.root, dir);
      // Old lesson plans go (Einstellungen → Klassen); slides stay.
      const old = core.unlocked ? expired(next.plan, st().settings.planDays, localDate()) : [];
      for (const name of old) await D.removeFile(core.root, FOLDERS.plan, name);
      if (old.length) {
        next.plan = next.plan.filter((n) => !old.includes(n));
        toast(`${old.length > 1 ? `${old.length} alte Verlaufspläne` : 'Ein alter Verlaufsplan'} gelöscht (Stunde vor ${st().settings.planDays} Tagen oder früher)`);
        plansChanged();
      }
      if (core.unlocked) files = next;
    })().catch(() => {}).finally(() => { reading = null; update(); });
    return reading;
  }

  // The count on the header button; announces reminders that just became due.
  function update() {
    if (!core.unlocked) return;
    const fresh = due().filter((r) => !told.has(r.id));
    for (const r of fresh) told.add(r.id);
    if (fresh.length) {
      // Reminders may name students: on a projected screen (discreet mode) only the count.
      toast(fresh.length === 1 && !st().settings.discreet ? `Erinnerung: ${fresh[0].text}` : `${fresh.length} Erinnerung${fresh.length > 1 ? 'en' : ''} fällig`, { label: 'Ansehen', run: openTodo });
      // Only while the app is in the background; the text is the teacher's own, no student data.
      if (document.hidden && globalThis.Notification?.permission === 'granted') {
        for (const r of fresh) new Notification('Erinnerung', { body: r.text, tag: r.id });
      }
    }
    const n = due().length + notices().length;
    $('#todo-count').hidden = !n;
    $('#todo-count').textContent = n;
    if ($('#todo').open) renderTodo();
    if ($('#week').open) renderWeek();
  }
  setInterval(update, 30_000);
  setInterval(refresh, 10 * 60_000);

  // ---------- reminders and notices ----------

  function renderTodo() {
    const nowAt = nowLocal();
    $('#notices').replaceChildren(
      ...(!files && anyPlanned(st()) ? [el('li', { className: 'muted', textContent: 'Ob Verlaufspläne oder Folien fehlen, prüft die App, sobald der Drive-Ordner verbunden ist.' })] : []),
      ...notices().map(({ l, miss }) => el('li', { className: 'notice' },
        el('span', { textContent: `${dayDe(l.date)} ${l.from} · ${l.cls.name} ${l.subject}: ${miss.map((k) => WHAT[k]).join(' und ')} fehl${miss.length > 1 ? 'en' : 't'}` }),
        el('button', { type: 'button', textContent: 'Hochladen …', onclick: () => { $('#todo').close(); openWeek(l.date); } }),
        el('button', {
          type: 'button', className: 'icon-only', title: 'Hinweis ausblenden', ariaLabel: 'Hinweis ausblenden', innerHTML: '<svg class="icon"><use href="#i-x"/></svg>',
          onclick: () => change((s) => {
            const today = localDate();
            s.settings.dismissed = [...s.settings.dismissed.filter((k) => k.split(':')[1] >= today), noticeKey(l)];
          }).then(update),
        }))));
    const order = (r) => [r.done ? 1 : 0, r.due || '9999'];
    const list = [...st().reminders].sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1].localeCompare(order(b)[1]));
    $('#todo-list').replaceChildren(...(list.length ? list.map((r) => el('li', { className: `${r.done ? 'done' : ''}${!r.done && r.due && r.due <= nowAt ? ' due' : ''}` },
      el('label', { className: 'check' },
        el('input', { type: 'checkbox', checked: r.done, onchange: (e) => change((s) => { const x = s.reminders.find((k) => k.id === r.id); if (x) x.done = e.target.checked; }).then(update) }),
        el('span', { textContent: r.text })),
      el('span', { className: 'muted small', textContent: r.due ? new Date(r.due).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '' }),
      // names: made by the app with student names, which must not go to Google
      ...(r.due && !r.done && !r.names ? [el('a', { href: calendarUrl(r.text, r.due), target: '_blank', rel: 'noopener noreferrer', textContent: 'In Google Kalender' })] : []),
      el('button', {
        type: 'button', className: 'icon-only', title: 'Löschen', ariaLabel: `„${r.text}“ löschen`, innerHTML: '<svg class="icon"><use href="#i-x"/></svg>',
        onclick: () => change((s) => { s.reminders = s.reminders.filter((k) => k.id !== r.id); }).then(update),
      })))
      : [el('li', { className: 'muted', textContent: 'Keine Erinnerungen.' })]));
  }

  function openTodo() {
    renderTodo();
    $('#todo').showModal();
    refresh();
  }
  $('#btn-todo').onclick = openTodo;
  $('#todo-close').onclick = () => $('#todo').close();
  // Call inside a click: browsers ask for the notification permission only then.
  async function addReminder(text, due) {
    if (due && globalThis.Notification?.permission === 'default') Notification.requestPermission();
    await change((s) => { s.reminders.push({ id: crypto.randomUUID(), text, due, done: false }); });
    update();
  }
  $('#todo-form').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('#todo-text').value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const when = $('#todo-due').value;
    e.target.reset();
    await addReminder(text, when);
    renderTodo();
    $('#todo-text').focus();
  };

  // ---------- week: plans and slides per lesson ----------

  function renderWeek() {
    const end = addDays(weekStart, 4);
    $('#week-range').textContent = `${noon(weekStart).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} – ${noon(end).toLocaleDateString('de-DE')}`;
    const week = lessons(st(), weekStart, 5);
    const ready = Boolean(files);
    $('#week-msg').textContent = !anyPlanned(st())
      ? 'Wähle in Einstellungen → Klassen die Fächer der Klassen; für die Fächer mit Häkchen bei „Verlaufspläne und Folien“ erscheinen hier die Stunden aus dem Stundenplan.'
      : !core.root ? 'Verbinde zuerst einen Drive-Ordner (Einstellungen → Drive und Backup): dort liegen die Dateien in „Verlaufspläne“ und „Folien“.'
        : !driveReady() ? 'Erlaube zuerst oben den Drive-Zugriff.'
          : !ready ? 'Lese den Drive-Ordner …'
            : 'Hochgeladene Dateien liegen im Drive-Ordner in „Verlaufspläne“ und „Folien“ und heißen z. B. „2026-12-08_7b_Physik_Thema.docx“; der Verlaufsplan öffnet sich in der Stunde von selbst. × neben einer Datei löscht sie.';
    $('#week-days').replaceChildren(...[0, 1, 2, 3, 4].map((i) => {
      const date = addDays(weekStart, i);
      return el('section', { className: `tt-day${date === localDate() ? ' today' : ''}` },
        el('h4', { textContent: dayDe(date) }),
        el('ul', {}, ...week.filter((l) => l.date === date).map((l) => el('li', { className: 'tt-lesson' },
          el('strong', { textContent: `${l.from} · ${l.cls.name} · ${l.subject}` }),
          ...Object.keys(FOLDERS).map((kind) => {
            const have = ready ? files[kind].filter((n) => matches(n, l)) : [];
            return el('div', { className: `wk-kind${ready && !have.length ? ' missing' : ''}` },
              el('span', { className: 'muted small', textContent: `${WHAT[kind]}${ready && !have.length ? ' fehlt' : ''}` }),
              ...have.map((name) => el('div', { className: 'wk-file' },
                el('button', { type: 'button', className: 'link', textContent: name.replace(/^[^_]*_[^_]*_/, ''), title: `${name} herunterladen`, onclick: () => fetchFile(kind, name) }),
                el('button', { type: 'button', className: 'icon-only wk-del', title: `${name} löschen`, ariaLabel: `${name} löschen`, innerHTML: '<svg class="icon"><use href="#i-x"/></svg>', onclick: () => removeFile(kind, name) }))),
              el('button', { type: 'button', textContent: have.length ? 'Ersetzen / weitere …' : 'Hochladen …', disabled: !ready, onclick: () => pick(l, kind) }));
          })))));
    }));
  }

  function openWeek(date = localDate()) {
    weekStart = monday(date);
    renderWeek();
    if (!$('#week').open) $('#week').showModal();
    refresh();
  }
  $('#btn-week').onclick = () => openWeek();
  $('#week-close').onclick = () => $('#week').close();
  $('#week-prev').onclick = () => { weekStart = addDays(weekStart, -7); renderWeek(); };
  $('#week-next').onclick = () => { weekStart = addDays(weekStart, 7); renderWeek(); };

  function pick(lesson, kind) {
    target = { lesson, kind };
    $('#week-input').accept = ACCEPT[kind];
    $('#week-input').click();
  }

  $('#week-input').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !target || !core.unlocked) return;
    const { lesson, kind } = target;
    const name = fileName(lesson.date, lesson.cls.name, lesson.subject, file.name);
    try {
      if (files[kind].includes(name) && !await confirmed(`„${name}“ ersetzen?`, 'Im Drive-Ordner liegt schon eine Datei mit diesem Namen.', 'Ersetzen')) return;
      await D.saveFile(core.root, FOLDERS[kind], name, file);
      toast(`Gespeichert: ${FOLDERS[kind]}/${name}`);
      await refresh();
      if (kind === 'plan') plansChanged();
    } catch (err) {
      $('#week-msg').textContent = `Speichern im Drive-Ordner fehlgeschlagen: ${err.message}`;
    }
  };

  async function removeFile(kind, name) {
    if (!await confirmed(`„${name}“ löschen?`, `Die Datei wird aus dem Drive-Ordner „${FOLDERS[kind]}“ gelöscht.`, 'Löschen', true)) return;
    try {
      await D.removeFile(core.root, FOLDERS[kind], name);
      toast(`Gelöscht: ${FOLDERS[kind]}/${name}`);
      await refresh();
      if (kind === 'plan') plansChanged();
    } catch (err) {
      $('#week-msg').textContent = `Löschen im Drive-Ordner fehlgeschlagen: ${err.message}`;
    }
  }

  async function fetchFile(kind, name) {
    try {
      download(name, await D.getFile(core.root, FOLDERS[kind], name));
    } catch (err) {
      $('#week-msg').textContent = `„${name}“ ist gerade nicht erreichbar: ${err.message}`;
    }
  }

  return {
    refresh,
    update,
    addReminder,
    clear() {
      files = null;
      target = null;
      told.clear();
      $('#todo-count').hidden = true;
      for (const id of ['#notices', '#todo-list', '#week-days']) $(id).replaceChildren();
    },
  };
}
