// Lesson plan sidebar: the current phase large, the next one small, a timer per phase.
// → / PageDown (also a presenter clicker) moves on, ← / PageUp goes back, P shows or hides it.
// A PDF is shown by the browser's own viewer, one page per step.
import * as D from './drive.js';
import * as P from './plans.js';
import * as K from './classroom.js';
import { todaysPlan } from './planner.js';
import { localDate } from './core.js';
import { $, el, confirmed } from './dom.js';

const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const dateDe = (d) => d.split('-').reverse().join('.');
// Short organisational columns go in one line under the title, the rest as blocks.
const META = /sozialform|aktionsform|methode|medien|material|folie/i;
const label = (p) => [p.date && dateDe(p.date), p.cls, p.title].filter(Boolean).join(' · ')
  + (p.kind === 'pdf' ? ' (PDF)' : '') + (p.error ? ' ⚠' : '');

export function initLesson({ core, currentClass, driveReady }) {
  let plans = [];
  let open = null; // { plan, pos, url?, pages?, error? }
  let lastId = null; // kept while locked, so the lesson goes on after unlocking
  const positions = new Map(); // plan id → { index, started }; kept while locked
  let msg = '';
  let busy = null;
  let listOpen = false;
  let visible = localStorage.getItem('cockpit-plan') !== '0';
  let sheet = localStorage.getItem('cockpit-plan-sheet') === '1'; // the whole table at once, like a page

  const mine = (p) => P.sameClass(p.cls, currentClass()?.name);
  // Today's plan for the class; with plans in two subjects, the one of the lesson now (timetable).
  const todays = () => {
    const cls = currentClass();
    const e = K.lessonAt(core.state?.settings.timetable ?? [], new Date());
    return todaysPlan(plans, cls, e && e.cls === cls?.id ? K.lessonSubject(e, cls) : '', localDate());
  };
  const save = () => core.savePlans(plans.filter((p) => !p.blob));

  async function show(plan) {
    if (open?.url) URL.revokeObjectURL(open.url);
    open = null;
    lastId = plan?.id ?? null;
    if (!plan) return render();
    if (!positions.has(plan.id)) positions.set(plan.id, { index: 0, started: Date.now() });
    const o = { plan, pos: positions.get(plan.id) };
    if (plan.kind === 'pdf') {
      try {
        const bytes = new Uint8Array(await (plan.blob ?? await D.planFile(core.root, plan.name)).arrayBuffer());
        o.pages = P.pdfPages(bytes);
        o.url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      } catch {
        o.error = 'Die PDF-Datei ist gerade nicht erreichbar. Erlaube oben den Drive-Zugriff oder öffne sie mit „Öffnen …“.';
      }
      if (lastId !== plan.id) return o.url && URL.revokeObjectURL(o.url); // another plan was chosen meanwhile
    }
    open = o;
    render();
  }

  function go(delta) {
    if (!open || open.error) return;
    const count = open.plan.kind === 'pdf' ? open.pages || Infinity : open.plan.phases?.length ?? 0;
    const index = Math.max(0, Math.min(count - 1, open.pos.index + delta));
    if (index === open.pos.index) return;
    open.pos.index = index;
    open.pos.started = Date.now();
    render();
  }

  // Reads new or changed files from the Drive folder "Verlaufspläne".
  function refresh() {
    if (busy || !core.unlocked || !core.root || !driveReady()) return busy;
    busy = (async () => {
      const next = await P.refresh(await D.planFiles(core.root), plans);
      if (!core.unlocked) return;
      const changed = next.length !== plans.length || next.some((p) => !plans.includes(p));
      plans = next;
      msg = '';
      if (changed) await save();
      const now = open && plans.find((p) => p.id === open.plan.id);
      if (open && now !== open.plan) await show(now ?? null); // file changed or deleted in Drive
      if (!open && todays()) await show(todays());
      render();
    })().catch((e) => {
      msg = `Drive-Ordner „Verlaufspläne“: ${e.message}`;
      if (core.unlocked) render();
    }).finally(() => { busy = null; });
    return busy;
  }

  // ---------- rendering ----------

  function render() {
    $('#btn-plan').setAttribute('aria-pressed', visible);
    $('#plan').hidden = !visible || !core.unlocked;
    if ($('#plan').hidden) return;
    const sorted = [...plans].sort((a, b) => mine(b) - mine(a) || (b.date ?? '').localeCompare(a.date ?? '') || a.title.localeCompare(b.title));
    $('#plan-select').replaceChildren(
      el('option', { value: '', textContent: plans.length ? 'Verlaufsplan wählen …' : 'Noch keine Verlaufspläne' }),
      ...sorted.map((p) => el('option', { value: p.id, textContent: label(p), selected: p === open?.plan })));
    $('#plan-remove').hidden = !open || open.plan.source === 'drive';
    $('#plan-msg').textContent = msg || open?.error || open?.plan.error || open?.plan.note || '';
    $('#plan-view').replaceChildren(...(!open ? help() : open.plan.kind === 'pdf' ? pdfView() : phaseView()));
    $('#plan').classList.toggle('wide', Boolean(sheet && open?.plan.phases?.length));
    document.querySelector('.plan-sheet tr.on')?.scrollIntoView({ block: 'nearest' });
    tick();
  }

  const help = () => [el('p', { className: 'muted', textContent: core.root
    ? 'Lege Verlaufspläne (.docx oder .pdf) in den Drive-Ordner „Verlaufspläne“. Heißt die Datei z. B. '
      + '„2026-12-08_7b_Physik_Brüche.docx“, öffnet sie sich am 08.12. in der Physikstunde der 7b von selbst (ohne Fach: in jeder Stunde der 7b).'
    : 'Öffne einen Verlaufsplan (.docx oder .pdf) mit „Öffnen …“. Mit einem Drive-Ordner (Einstellungen) kommen neue Pläne von selbst.' })];

  const nav = () => el('div', { className: 'row' },
    el('button', { type: 'button', textContent: '‹ Zurück', title: 'Taste ← oder Bild↑', onclick: () => go(-1) }),
    el('button', { type: 'button', className: 'primary', textContent: 'Weiter ›', title: 'Taste → oder Bild↓', onclick: () => go(1) }));

  function phaseView() {
    const { plan, pos } = open;
    const phases = plan.phases ?? [];
    if (!phases.length) return [el('p', { textContent: 'In dieser Datei wurden keine Phasen gefunden.' })];
    const ph = phases[pos.index];
    const next = phases[pos.index + 1];
    const short = ph.fields.filter(([l]) => META.test(l));
    const long = ph.fields.filter((f) => !short.includes(f));
    const min = (p) => (p.minutes ? ` (${p.minutes} min)` : '');
    const top = el('div', { className: 'plan-top' },
      el('strong', { textContent: `Phase ${pos.index + 1}/${phases.length}` }),
      el('button', {
        type: 'button', className: 'link', textContent: sheet ? 'Phase für Phase' : 'Ganze Tabelle',
        onclick: () => { sheet = !sheet; localStorage.setItem('cockpit-plan-sheet', sheet ? '1' : '0'); render(); },
      }),
      el('button', { type: 'button', id: 'plan-timer', className: 'timer', title: 'Klick: Zeit neu starten', onclick: () => { pos.started = Date.now(); tick(); } }));
    if (sheet) return [top, sheetView(phases, pos.index), nav()];
    return [
      top,
      el('h2', { className: 'phase-title', textContent: ph.title }),
      short.length ? el('p', { className: 'phase-meta', textContent: short.map(([l, t]) => (l ? `${l}: ${t}` : t)).join(' · ') }) : '',
      ...long.map(([l, t]) => el('section', { className: 'phase-field' }, l ? el('h3', { textContent: l }) : '', el('p', { textContent: t }))),
      el('p', { className: 'phase-next', textContent: next ? `danach: ${next.title}${min(next)}` : 'Letzte Phase' }),
      nav(),
      el('details', { open: listOpen, ontoggle: (e) => { listOpen = e.target.open; } },
        el('summary', { textContent: 'Alle Phasen' }),
        el('ol', {}, ...phases.map((p, i) => el('li', { className: i === pos.index ? 'on' : '' },
          el('button', { type: 'button', className: 'link', textContent: p.title + min(p), onclick: () => go(i - pos.index) }))))),
    ];
  }

  // The plan table as in the document, on white; the current phase is marked, a click on a row goes there.
  function sheetView(phases, index) {
    const labels = [...new Set(phases.flatMap((p) => p.fields.map(([l]) => l)))];
    return el('div', { className: 'plan-sheet' }, el('table', {},
      el('thead', {}, el('tr', {}, ...['Zeit', 'Phase', ...labels].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...phases.map((p, i) => el('tr', { className: i === index ? 'on' : '', onclick: () => go(i - index) },
        el('td', { textContent: p.time || (p.minutes ? `${p.minutes} min` : '') }),
        el('td', { textContent: p.title }),
        ...labels.map((l) => el('td', { textContent: p.fields.find(([k]) => k === l)?.[1] ?? '' })))))));
  }

  function pdfView() {
    if (open.error) return [];
    const page = open.pos.index + 1;
    return [
      el('div', { className: 'plan-top' }, el('strong', { textContent: `Seite ${page}${open.pages ? `/${open.pages}` : ''}` }), nav()),
      // A new frame per page: the viewer ignores a changed #page on the same frame.
      el('iframe', { id: 'plan-pdf', title: 'Verlaufsplan (PDF)', src: `${open.url}#page=${page}&view=FitH` }),
    ];
  }

  function tick() {
    const t = document.getElementById('plan-timer');
    if (!t || !open) return;
    const ph = open.plan.phases?.[open.pos.index];
    const sec = (Date.now() - open.pos.started) / 1000;
    t.textContent = ph?.minutes ? `⏱ ${mmss(sec)} / ${mmss(ph.minutes * 60)}` : `⏱ ${mmss(sec)}`;
    t.classList.toggle('over', Boolean(ph?.minutes) && sec > ph.minutes * 60);
  }
  setInterval(tick, 1000);
  setInterval(refresh, 10 * 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  // ---------- controls ----------

  function toggle() {
    visible = !visible;
    localStorage.setItem('cockpit-plan', visible ? '1' : '0');
    render();
  }
  $('#btn-plan').onclick = toggle;

  // Blur the selects after a choice: a focused select would take the arrow keys meant for the plan.
  $('#plan-select').onchange = (e) => {
    e.target.blur();
    show(plans.find((p) => p.id === e.target.value) ?? null);
  };
  $('#class-select').addEventListener('change', (e) => {
    e.target.blur();
    if (todays()) show(todays());
    else if (open?.plan.cls && !mine(open.plan)) show(null);
    else render();
  });

  $('#plan-file').onclick = () => $('#plan-input').click();
  $('#plan-input').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !core.unlocked) return;
    const plan = await P.fromFile(file, 'datei');
    if (plan.kind === 'pdf') plan.blob = file; // PDFs opened this way are not stored, only shown
    plans = [plan, ...plans.filter((p) => !(p.source === 'datei' && p.name === plan.name))];
    await save();
    await show(plan);
  };

  $('#plan-remove').onclick = async () => {
    if (!open || !await confirmed(`„${open.plan.title}“ entfernen?`, 'Der Plan wird aus der App entfernt; die Datei selbst bleibt.', 'Entfernen', true)) return;
    plans = plans.filter((p) => p !== open.plan);
    await save();
    await show(null);
  };

  $('#plan-refresh').onclick = async () => {
    if (!core.root) msg = 'Kein Drive-Ordner verbunden (Einstellungen → Ordner wählen).';
    else if (!driveReady()) msg = 'Erlaube zuerst oben den Drive-Zugriff.';
    else {
      msg = 'Lese den Drive-Ordner …';
      render();
      await refresh();
      if (!msg) msg = `${plans.filter((p) => p.source === 'drive').length} Datei(en) im Drive-Ordner „Verlaufspläne“.`;
    }
    render();
    setTimeout(() => { msg = ''; if (core.unlocked) render(); }, 5000);
  };

  // A click into the PDF would keep the keyboard there; hand it back so Space and the clicker work.
  addEventListener('blur', () => setTimeout(() => { if (document.activeElement?.id === 'plan-pdf') document.activeElement.blur(); }));

  const typing = (e) => e.target.closest?.('input, textarea, select');
  addEventListener('keydown', (e) => {
    if (!core.unlocked || $('#app').hidden || document.querySelector('dialog[open]') || !$('#seat-menu').hidden
      || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
    if (e.key.toLowerCase() === 'p' && !e.repeat) toggle();
    else if (visible && (e.key === 'ArrowRight' || e.key === 'PageDown')) { e.preventDefault(); go(1); }
    else if (visible && (e.key === 'ArrowLeft' || e.key === 'PageUp')) { e.preventDefault(); go(-1); }
  });

  return {
    refresh,
    // A new lesson began (timetable): its plan, if the class stays the same but the subject changes.
    follow() {
      const t = todays();
      if (t && t !== open?.plan) show(t);
    },
    // For the beamer window: the phase title and the time left (or over).
    beamer() {
      const ph = open?.plan.phases?.[open.pos.index];
      if (!ph) return null;
      const left = ph.minutes ? ph.minutes * 60 - (Date.now() - open.pos.started) / 1000 : null;
      return { title: ph.title, time: left === null ? '' : left >= 0 ? `noch ${mmss(left)}` : `+${mmss(-left)}`, over: left < 0 };
    },
    // For the work timer: the current phase and its planned minutes.
    phase() {
      const ph = open?.plan.phases?.[open.pos.index];
      return ph ? { title: ph.title, minutes: ph.minutes } : null;
    },
    // After unlocking: the plan from before the lock, else today's plan for the class.
    async load() {
      plans = await core.loadPlans();
      const last = plans.find((p) => p.id === lastId) ?? todays();
      if (last) await show(last); else render();
      refresh();
    },
    // When locking: nothing of the plan stays on the page.
    clear() {
      if (open?.url) URL.revokeObjectURL(open.url);
      open = null;
      plans = [];
      msg = '';
      $('#plan').hidden = true;
      for (const id of ['#plan-view', '#plan-select']) $(id).replaceChildren();
    },
  };
}
