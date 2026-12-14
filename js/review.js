// After the lesson: who put a hand up, who was called on and how often, how the teacher saw some students (this may change
// their "unaufmerksam" tag), notes on the lesson and to-dos. Opens by itself when a lesson (or double
// lesson) from the timetable ends; the clock in the header opens it at any time.
import * as K from './classroom.js';
import { localDate } from './core.js';
import { $, el, toast } from './dom.js';

const SEEN = [[1, 'aufmerksam'], [0, 'wie immer'], [-1, 'unaufmerksam']];
const ASK_FOR = 60; // minutes after the end in which the question still comes by itself

// Per student what happened between start and end (timestamps); day: 'YYYY-MM-DD' for absences.
export function lessonStats(cls, start, end, day) {
  const within = (ts) => ts >= start && ts < end;
  return cls.students.map((s) => ({
    s,
    picks: s.picks.filter(within).length,
    hands: s.hands.filter(within).length,
    ratings: s.ratings.filter((r) => within(r.ts)).map((r) => r.v),
    disruptions: s.disruptions.filter((d) => within(d.ts)).length,
    ipad: s.disruptions.filter((d) => d.cat === 'iPad' && within(d.ts)).length,
    unrest: s.disruptions.filter((d) => d.cat === 'Unruhe' && within(d.ts)).length,
    entries: s.entries.filter((e) => within(e.ts)).map((e) => ({ ...e, n: s.entries.filter((x) => x.ts <= e.ts).length })),
    wue: s.wueDraws.filter((w) => within(w.ts)).length,
    praise: s.praise.filter((p) => within(p.ts)).length,
    absent: s.absences.includes(day),
  }));
}

// Start of the next lesson of the class in that subject after `after` (Date), as 'YYYY-MM-DDTHH:MM', or ''.
export function nextLesson(timetable, cls, subject, after) {
  const hm = after.toTimeString().slice(0, 5);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(after);
    d.setDate(d.getDate() + i);
    const e = K.blocks(timetable, d.getDay(), [cls]).find((b) => b.cls === cls.id && b.subject === subject && (i > 0 || b.from > hm));
    if (e) return `${localDate(d)}T${e.from}`;
  }
  return '';
}

export function initReview({ core, change, planner, currentClass }) {
  let cur = null; // { key, b, start, end, answers: Map id → v, text, added: [] }; kept on "Später"
  const skipped = new Set(); // asked by itself once per lesson; after that only via the clock

  const st = () => core.state;
  const hm = (d = new Date()) => d.toTimeString().slice(0, 5);
  const at = (t) => new Date().setHours(...t.split(':').map(Number), 0, 0);
  const keyOf = (b) => `${localDate()} ${b.cls} ${b.from}`;
  const reviewed = (cls, b) => cls.reviews.some((r) => r.day === localDate() && r.from === b.from);
  const today = () => K.blocks(st().settings.timetable, new Date().getDay(), st().classes);

  // The lesson that ended last, within the hour, and was not looked back on yet.
  function due() {
    const now = hm();
    const end = hm(new Date(Date.now() - ASK_FOR * 60e3));
    return today().filter((b) => b.to <= now && b.to > end).reverse().find((b) => {
      const cls = st().classes.find((c) => c.id === b.cls);
      return cls && !reviewed(cls, b);
    }) ?? null;
  }

  function check() {
    if (!core.unlocked || $('#app').hidden) return;
    const b = due();
    $('#clock').classList.toggle('due', Boolean(b));
    $('#clock').title = b ? 'Die letzte Stunde ist noch nicht ausgewertet – klicken' : 'Stunde auswerten: wer drankam, Notizen, Aufgaben';
    if (!b || skipped.has(keyOf(b)) || document.querySelector('dialog[open]')) return;
    skipped.add(keyOf(b));
    // Names and tags on a projected screen: in discreet mode only a note to click.
    if (st().settings.discreet) toast('Stunde zu Ende', { label: 'Auswerten', run: () => open(b) });
    else open(b);
  }
  setInterval(check, 30_000);

  // b: a block from the timetable; null: the lesson of the current class now, else its whole day so far.
  function open(b = null) {
    const cls = b ? st().classes.find((c) => c.id === b.cls) : currentClass();
    if (!cls) return;
    if (!b) {
      const now = hm(new Date(Date.now() + 5 * 60e3)); // the app switches 5 minutes before the start
      b = today().filter((x) => x.cls === cls.id && x.from <= now).at(-1) ?? { cls: cls.id, subject: '', from: '', to: '' };
    }
    if (cur?.key !== keyOf(b)) cur = { key: keyOf(b), b, answers: new Map(), text: '', added: [] };
    cur.start = b.from ? at(b.from) - 5 * 60e3 : new Date().setHours(0, 0, 0, 0);
    cur.end = Date.now();
    render();
    if (!$('#review').open) $('#review').showModal();
    $('#review-todo-due').value = (b.subject && nextLesson(st().settings.timetable, cls, b.subject, new Date())) || '';
  }

  function render() {
    const cls = st().classes.find((c) => c.id === cur.b.cls);
    if (!cls) return $('#review').close();
    const { b } = cur;
    const day = localDate();
    $('#review-title').textContent = `Stunde auswerten – ${cls.name}${b.subject ? ` ${b.subject}` : ''}${b.from ? `, ${b.from}–${b.to}` : ', heute bisher'}`;

    const rows = lessonStats(cls, cur.start, cur.end, day);
    const present = rows.filter((r) => !r.absent);
    const called = rows.filter((r) => r.picks);
    const all = rows.flatMap((r) => r.ratings);
    const sum = (f) => rows.reduce((n, r) => n + f(r), 0);
    $('#review-summary').textContent = `${called.length} von ${present.length} Anwesenden drangekommen, zusammen ${sum((r) => r.picks)}-mal. Meldungen: ${sum((r) => r.hands)}.`
      + ` Antworten: ${all.filter((v) => v > 0).length} gut, ${all.filter((v) => v === 0).length} mittel, ${all.filter((v) => v < 0).length} schwach.`
      + ` Störungen: ${sum((r) => r.disruptions)}${sum((r) => r.ipad + r.unrest) ? ` (davon iPad ${sum((r) => r.ipad)}, Unruhe ${sum((r) => r.unrest)})` : ''}.`
      + ` Lob: ${sum((r) => r.praise)}. Gefehlt: ${rows.length - present.length}.`;
    // beste.schule entries and talks due from this lesson; the reminders for them are in the to-do list.
    const entries = rows.flatMap((r) => r.entries.map((e) => `${r.s.name}: ${e.n}. Eintrag (${K.STRIKES[e.cat]})${e.n >= K.TALK_AT ? ' – Gespräch, danach ggf. E-Mail an die Eltern' : ''}`));
    const wue = rows.filter((r) => r.wue).map((r) => r.s.name);
    $('#review-entries').replaceChildren(...entries.map((t) => el('li', { textContent: t })));
    $('#review-entries-wrap').hidden = !entries.length;
    $('#review-wue').textContent = wue.length ? `WÜ gezogen: ${wue.join(', ')}` : '';
    const shown = rows.filter((r) => r.picks || r.hands || r.disruptions || r.praise)
      .sort((x, y) => y.picks - x.picks || x.s.name.localeCompare(y.s.name, 'de'));
    const mark = (v) => (v > 0 ? '+' : v < 0 ? '−' : 'o');
    $('#review-table tbody').replaceChildren(...shown.map((r) => el('tr', {},
      el('td', { textContent: r.s.name }), el('td', { textContent: r.hands || '–' }), el('td', { textContent: r.picks || '–' }),
      el('td', { textContent: r.ratings.map(mark).join(' ') || '–' }),
      el('td', { textContent: r.disruptions || '–' }), el('td', { textContent: r.praise || '–' }))));
    $('#review-table').hidden = !shown.length;
    const missed = present.filter((r) => !r.picks).map((r) => r.s.name).sort((x, y) => x.localeCompare(y, 'de'));
    $('#review-missed').textContent = missed.length ? `Nicht drangekommen: ${missed.join(', ')}` : 'Alle Anwesenden waren dran.';

    const tag = K.attentionTag(st().settings.tags);
    const ask = K.toAsk(cls, tag, day);
    $('#review-perceive-wrap').hidden = !ask.length;
    $('#review-rule').textContent = tag ? `Zweimal hintereinander „aufmerksam“ entfernt den Tag „${tag}“, zweimal „unaufmerksam“ setzt ihn.` : '';
    $('#review-perceive').replaceChildren(...ask.map((s) => el('li', {},
      el('span', { className: 'name', textContent: s.name }),
      el('span', { className: 'muted small', textContent: [tag && s.tags.includes(tag) && `Tag „${tag}“`,
        s.perceived.length && `zuletzt ${SEEN.find(([v]) => v === s.perceived.at(-1).v)[1]}`].filter(Boolean).join(' · ') }),
      el('div', { className: 'seg', role: 'group', ariaLabel: `Wie war ${s.name}?` }, ...SEEN.map(([v, label]) => el('button', {
        type: 'button', textContent: label, className: cur.answers.get(s.id) === v ? 'on' : '', ariaPressed: String(cur.answers.get(s.id) === v),
        onclick: () => { if (cur.answers.get(s.id) === v) cur.answers.delete(s.id); else cur.answers.set(s.id, v); render(); },
      }))))));

    const last = cls.reviews.filter((r) => r.text && r.subject === b.subject && !(r.day === day && r.from === b.from)).at(-1);
    $('#review-last').textContent = last ? `Letzte Notiz (${new Date(`${last.day}T12:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}): ${last.text}` : '';
    if (document.activeElement !== $('#review-text')) $('#review-text').value = cur.text;
    $('#review-added').replaceChildren(...cur.added.map((t) => el('li', { textContent: `✓ ${t}` })));
  }

  $('#review-text').oninput = (e) => { if (cur) cur.text = e.target.value; };
  $('#review-todo').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('#review-todo-text').value.replace(/\s+/g, ' ').trim();
    if (!text || !cur) return;
    await planner.addReminder(text, $('#review-todo-due').value);
    cur.added.push(text);
    $('#review-todo-text').value = '';
    render();
    $('#review-todo-text').focus();
  };

  $('#review-save').onclick = async () => {
    if (!cur) return;
    const { b, answers, text } = cur;
    const tag = K.attentionTag(st().settings.tags);
    const now = Date.now();
    const notes = [];
    await change((s) => {
      notes.length = 0;
      const c = s.classes.find((k) => k.id === b.cls);
      if (!c) return;
      c.reviews.push({ day: localDate(), from: b.from, to: b.to, subject: b.subject, text: text.trim(), at: now });
      for (const [id, v] of answers) {
        const x = c.students.find((k) => k.id === id);
        const r = x && K.perceive(x, v, now, tag);
        if (r) notes.push(`${x.name}: „${tag}“ ${r === 'removed' ? 'entfernt' : 'gesetzt'}`);
      }
    });
    cur = null;
    $('#review').close();
    check();
    toast(notes.length ? notes.join(' · ') : 'Stunde gespeichert');
  };
  $('#review-later').onclick = () => $('#review').close();
  $('#clock').onclick = () => open(due());

  return {
    check,
    clear() {
      cur = null;
      $('#clock').classList.remove('due');
      for (const id of ['#review-table tbody', '#review-perceive', '#review-added', '#review-entries']) $(id).replaceChildren();
      for (const id of ['#review-summary', '#review-missed', '#review-last', '#review-title', '#review-wue']) $(id).textContent = '';
      $('#review-text').value = '';
    },
  };
}
