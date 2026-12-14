// Seat plan view. Lesson mode: Space picks a student, a click records a hand up, an answer, praise, a
// disruption or bonus points, right-click / long press marks absent.
// Edit mode (teacher only): classes, students, seats, activity, statistics.
import { localDate } from './core.js';
import * as K from './classroom.js';
import { pick, recentPicks, LEVELS, LABELS, TITLES } from './picker.js';
import { $, el, toast, ask, confirmed, promptText } from './dom.js';
import { profileEditor } from './support.js';
import { profile, weakest, bonusReason, WEAK_GRADE, GRADE_BOOST } from './grades.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pts = (n) => String(n).replace('.', ',');
const clean = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v)) || lo));
const roomName = (cls) => cls.rooms.find((r) => r.id === cls.roomId)?.name ?? '';
const RATE = { '+': 1, o: 0, 0: 0, '-': -1 }; // keys for the quick rating

export function initSeating({ core, change, openReport }) {
  let editing = false;
  let selectedId = null; // edit mode: selected student
  let moving = false; // edit mode: next seat click moves the selected student
  let pickedId = null; // lesson mode: highlighted student
  let lastAction = null; // { type: 'pick' | 'disruption' | 'praise' | 'hand' | 'bonus' | 'strike', classId, studentId, ts, what, reminders } for undo
  let lastPick = null; // { classId, studentId, ts } of the last call, for the quick rating
  let animating = false;
  let classId = localStorage.getItem('cockpit-class');

  const settings = () => core.state.settings;
  const current = () => core.state.classes.find((c) => c.id === classId) ?? core.state.classes[0] ?? null;
  const since = () => Date.now() - settings().fairnessDays * 864e5;
  const dayStart = () => new Date().setHours(0, 0, 0, 0);

  // Looks the class up again inside the change: a sync may have replaced the state meanwhile.
  const changeClass = (fn, id = current()?.id) => change((s) => {
    const c = s.classes.find((k) => k.id === id);
    if (c) fn(c);
  });
  const changeSelected = (fn) => {
    const id = selectedId;
    return changeClass((c) => { const x = c.students.find((k) => k.id === id); if (x) fn(x); });
  };

  function showResult(text) {
    $('#pick-result').textContent = text;
    $('#pick-result').hidden = !text;
    $('#pick-hint').hidden = Boolean(text);
  }

  // ---------- rendering ----------

  function render() {
    const cls = current();
    classId = cls?.id ?? null;
    $('#class-select').replaceChildren(...[...core.state.classes].sort(K.byName).map((c) => el('option', { value: c.id, textContent: c.name, selected: c === cls })));
    $('#class-select').hidden = !cls;
    $('#room-select').hidden = !cls || cls.rooms.length < 2;
    $('#room-select').replaceChildren(...(cls?.rooms ?? []).map((r) => el('option', { value: r.id, textContent: r.name, selected: r.id === cls.roomId })));
    $('#no-class').hidden = Boolean(cls);
    $('#toolbar').hidden = $('#workspace').hidden = !cls;
    if (!cls) return;
    $('#editor').hidden = !editing;
    document.body.classList.toggle('editing', editing);
    $('#btn-edit .label').textContent = editing ? 'Fertig' : 'Bearbeiten';
    $('#btn-edit').setAttribute('aria-pressed', editing);
    $('#btn-view .label').textContent = settings().view === 'teacher' ? 'Lehrersicht' : 'Klassensicht';
    $('#pick-hint').replaceChildren(...(editing
      ? ['Ziehen: Platz tauschen · Anklicken: Name, Aktivität, Tags · Leeren Platz anklicken: kein Sitzplatz (Gang)']
      : [el('kbd', { textContent: 'Leertaste' }), ' ziehen · Klick: Meldung, Lob, Störung, iPad, Zusatzpunkte · Rechtsklick: fehlt heute']));
    // The accommodation of the picked student, for the teacher only: hidden while the screen may be projected.
    const picked = pickedId && cls.students.find((k) => k.id === pickedId);
    $('#pick-note').textContent = picked?.nta ? `ⓘ ${picked.nta}` : '';
    $('#pick-note').hidden = !picked?.nta || editing || settings().discreet;
    $('#btn-pick').disabled = editing;
    $('#btn-undo').disabled = editing || !lastAction;
    const rated = lastPick && cls.students.find((k) => k.id === lastPick.studentId)?.ratings.find((r) => r.ts === lastPick.ts)?.v;
    $('#rate').hidden = !lastPick || editing || settings().discreet;
    for (const b of $('#rate').querySelectorAll('button')) b.setAttribute('aria-pressed', Number(b.dataset.v) === rated);
    $('#btn-discreet').setAttribute('aria-pressed', settings().discreet);
    renderGrid(cls);
    renderObserve(cls);
    if (editing) renderEditor(cls);
  }

  function renderGrid(cls) {
    const teacher = settings().view === 'teacher'; // rotated by 180°: front row at the bottom
    const absent = K.absentIds(cls, localDate());
    const bySeat = new Map(cls.students.filter((s) => s.seat).map((s) => [s.seat.join(), s]));
    const { start } = K.lessonSpan(settings(), cls);
    const cells = [];
    for (let i = 0; i < cls.rows; i++) {
      for (let j = 0; j < cls.cols; j++) {
        const seat = teacher ? [cls.rows - 1 - i, cls.cols - 1 - j] : [i, j];
        cells.push(seatCell(cls, seat, bySeat.get(seat.join()), absent, start));
      }
    }
    $('#room').classList.toggle('teacher', teacher);
    $('#room').classList.toggle('editing', editing);
    $('#grid').style.gridTemplateColumns = `repeat(${cls.cols}, minmax(0, 1fr))`;
    $('#grid').replaceChildren(...cells);
  }

  function seatCell(cls, seat, s, absent, start) {
    const where = `Reihe ${seat[0] + 1}, Platz ${seat[1] + 1}`;
    if (!s) {
      const blocked = K.isBlocked(cls, seat);
      const className = `seat empty${blocked ? ' blocked' : ''}`;
      if (!editing) return el('div', { className });
      const b = el('button', {
        type: 'button', className, textContent: blocked ? '×' : '',
        title: blocked ? 'Kein Sitzplatz – klicken: wieder ein Platz' : 'Freier Platz – klicken: kein Sitzplatz (z. B. Gang)',
        ariaLabel: `${blocked ? 'Kein Sitzplatz' : 'Freier Platz'}, ${where}`,
      });
      if (!blocked) dropTarget(b, seat);
      b.onclick = () => {
        if (moving && selectedId) { if (!blocked) move(selectedId, seat); } else changeClass((c) => K.toggleBlocked(c, seat));
      };
      return b;
    }
    const b = el('button', { type: 'button', className: 'seat occupied' }, el('span', { className: 'name', textContent: s.name }));
    b.dataset.id = s.id;
    if (editing) {
      b.append(el('span', { className: `badge a${s.activity}`, textContent: LABELS[s.activity], title: TITLES[s.activity] }));
      const problems = K.ruleProblems(cls, s);
      if (s.nta || s.rules.length) {
        b.append(el('span', {
          className: `nta-mark${problems.length ? ' bad' : ''}`, textContent: problems.length ? '⚠' : 'ⓘ',
          title: [s.nta && `Nachteilsausgleich: ${s.nta}`, ...s.rules.map((r) => K.RULES[r]), ...problems.map((x) => `Achtung: ${x}`)].filter(Boolean).join('\n'),
        }));
      }
      b.classList.toggle('selected', s.id === selectedId);
      b.ariaLabel = `${s.name}, ${where}, Aktivität ${LABELS[s.activity]}`;
      b.draggable = true;
      b.ondragstart = (e) => e.dataTransfer.setData('text/plain', s.id);
      dropTarget(b, seat);
      b.onclick = () => (moving && selectedId && selectedId !== s.id ? move(selectedId, seat) : select(s.id));
    } else {
      const isAbsent = absent.has(s.id);
      const todayCount = (list) => (settings().discreet ? 0 : list.filter((d) => d.ts >= dayStart()).length);
      const today = todayCount(s.disruptions);
      const praised = todayCount(s.praise);
      const locked = !settings().discreet && K.ipadLocked(s, start);
      b.classList.toggle('absent', isAbsent);
      b.classList.toggle('picked', s.id === pickedId);
      if (today) b.append(el('span', { className: 'dbadge', textContent: today, title: 'Störungen heute' }));
      if (praised) b.append(el('span', { className: 'pbadge', textContent: `★${praised > 1 ? praised : ''}`, title: 'Lob heute' }));
      if (locked) b.append(el('span', { className: 'lbadge', textContent: '🔒', title: 'iPad vorne, gesperrt bis Stundenende' }));
      b.title = `Klicken: Meldung, Lob, Störung, iPad oder Zusatzpunkte · Rechtsklick: ${isAbsent ? 'doch da (fehlt heute)' : 'fehlt heute'}`;
      b.ariaLabel = `${s.name}${isAbsent ? ', fehlt heute' : ''}${praised ? `, ${praised}-mal gelobt` : ''}${today ? `, ${today} Störungen heute` : ''}${locked ? ', iPad gesperrt' : ''}`;
      b.onclick = () => openMenu(b, s.id);
      // contextmenu also fires on a long press on touch screens and on Shift+F10.
      b.oncontextmenu = (e) => { e.preventDefault(); changeClass((c) => K.toggleAbsent(c, s.id, localDate())); };
    }
    return b;
  }

  // ---------- lesson mode: praise and disruptions ----------

  // Small menu next to the seat. It deliberately shows no name, since the class may see the screen.
  function openMenu(anchor, studentId) {
    const menu = $('#seat-menu');
    const item = (text, run) => el('button', { type: 'button', role: 'menuitem', textContent: text, onclick: () => { closeMenu(); run(); } });
    // iPad and unrest count per lesson: the menu shows how many there were, so the next step is clear.
    const { start } = K.lessonSpan(settings(), current());
    const st = current().students.find((k) => k.id === studentId);
    const sofar = (cat) => { const n = st?.disruptions.filter((d) => d.cat === cat && d.ts >= start).length; return n ? ` (bisher ${n})` : ''; };
    const fixed = Object.keys(K.STRIKES).map((c) => c.toLowerCase());
    menu.replaceChildren(
      el('div', { className: 'menu-col' },
        el('p', { className: 'menu-title', textContent: 'Mitarbeit' }),
        item('✋ Hat sich gemeldet', () => record('hand', studentId)),
        // counts as being called on; then + o − rate the answer
        item('💬 Hat meine Frage beantwortet', () => callOn(studentId))),
      el('div', { className: 'menu-col' },
        el('p', { className: 'menu-title', textContent: 'Lob notieren' }),
        ...settings().praise.map((text) => item(text, () => record('praise', studentId, text))),
        item('Eigene Notiz …', async () => {
          const text = (await promptText('Lob oder positive Notiz', 'Was war gut?', '', 120))?.replace(/\s+/g, ' ').trim();
          if (text) record('praise', studentId, text);
        })),
      el('div', { className: 'menu-col' },
        el('p', { className: 'menu-title', textContent: 'Störung notieren' }),
        item(`📱 iPad-Verstoß${sofar('iPad')}`, () => record('strike', studentId, 'iPad')),
        item(`⚠ Ermahnung: Unruhe${sofar('Unruhe')}`, () => record('strike', studentId, 'Unruhe')),
        ...settings().categories.filter((cat) => !fixed.includes(cat.toLowerCase()))
          .map((cat) => item(cat, () => record('disruption', studentId, cat)))),
      el('div', { className: 'menu-col' },
        el('p', { className: 'menu-title', textContent: 'Zusatzpunkte' }),
        ...settings().bonusReasons.map(bonusReason).map((b) => item(`+${pts(b.pts)} ${b.reason}`, () => record('bonus', studentId, b))),
        item('Andere …', async () => {
          const text = (await promptText('Zusatzpunkte', 'Wofür? Mehr als 1 Punkt mit + am Ende, z. B. „Referat +2“', '', 80))?.replace(/\s+/g, ' ').trim();
          if (text) record('bonus', studentId, bonusReason(text));
        })),
    );
    menu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.width - 8))}px`;
    menu.style.top = `${r.bottom + 4 + m.height > innerHeight ? Math.max(8, r.top - m.height - 4) : r.bottom + 4}px`;
    menu.querySelector('button')?.focus();
  }
  const closeMenu = () => { $('#seat-menu').hidden = true; };
  addEventListener('pointerdown', (e) => { if (!e.target.closest('#seat-menu')) closeMenu(); }, true);
  addEventListener('resize', closeMenu);

  // Reminders from the lesson are due at its end (then the bell counts them); shortcut: 45 minutes without timetable or periods.
  function endOfLesson(cls, ts) {
    const at = new Date(Math.max(K.lessonSpan(settings(), cls, new Date(ts)).end ?? ts + 45 * 60e3, ts));
    return `${localDate(at)}T${at.toTimeString().slice(0, 5)}`;
  }

  // An iPad violation or a warning for unrest (cat): from the second in the lesson on, reminders for the teacher.
  async function strike(cls, studentId, cat, action) {
    const { ts } = action;
    const { start } = K.lessonSpan(settings(), cls);
    const day = new Date(ts).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
    const due = endOfLesson(cls, ts);
    let res = null;
    await change((s) => {
      action.reminders = [];
      const c = s.classes.find((k) => k.id === cls.id);
      if (!c) return;
      res = K.strike(c, studentId, cat, ts, start);
      const x = c.students.find((k) => k.id === studentId);
      const who = `${x?.name} (${c.name})`;
      const texts = !res.entries ? [] : [`beste.schule-Eintrag für ${who}: 2. ${K.STRIKES[cat]} in der Stunde am ${day}`,
        ...(res.entries >= K.TALK_AT ? [`Gespräch mit ${who} führen – ${res.entries}. beste.schule-Eintrag`,
          `Nach dem Gespräch: E-Mail an die Eltern von ${who}? – nach deinem Ermessen`] : [])];
      for (const text of texts) {
        const id = crypto.randomUUID();
        action.reminders.push(id);
        s.reminders.push({ id, text, due, done: false, names: true });
      }
    });
    if (!res?.count) return;
    // No name in the toast: the class may see the screen. The names are in the reminders.
    const label = cat === 'iPad' ? 'iPad-Verstoß' : 'Ermahnung';
    const first = res.count === 1 ? `${label} notiert` : `${res.count}. ${label} in dieser Stunde notiert`;
    const text = !res.entries ? first
      : `${cat === 'iPad' ? '2. iPad-Verstoß: iPad nach vorne, gesperrt bis Stundenende' : '2. Ermahnung'} · beste.schule-Eintrag in den Erinnerungen`
        + (res.entries >= K.TALK_AT ? ` · ${res.entries}. Eintrag: Gespräch und Eltern-E-Mail vorgemerkt` : '');
    toast(text, { label: 'Rückgängig', run: () => undo(action) });
  }

  // what: the text, for bonus points { reason, pts }, for a strike its category.
  async function record(type, studentId, what) {
    const cls = current();
    const ts = Date.now();
    const action = { type, classId: cls.id, studentId, ts, what };
    lastAction = action;
    if (type === 'strike') return strike(cls, studentId, what, action);
    await changeClass((c) => {
      const s = c.students.find((k) => k.id === studentId);
      if (type === 'bonus') s?.bonus.push({ date: localDate(), pts: what.pts, reason: what.reason, ts });
      else if (type === 'hand') s?.hands.push(ts);
      else (type === 'praise' ? K.addPraise : K.addDisruption)(c, studentId, what, ts);
    }, cls.id);
    toast(type === 'bonus' ? `+${pts(what.pts)} ${what.pts === 1 ? 'Zusatzpunkt' : 'Zusatzpunkte'} notiert`
      : { praise: 'Lob notiert', hand: 'Meldung notiert', disruption: 'Störung notiert' }[type], { label: 'Rückgängig', run: () => undo(action) });
  }

  function renderEditor(cls) {
    $('#grid-rows').value = cls.rows;
    $('#grid-cols').value = cls.cols;
    $('#grid-sideways').checked = cls.sideways;
    $('#room-info').textContent = `Sitzplan für: ${roomName(cls)}${cls.rooms.length > 1 ? ' (oben umschalten)' : ''}`;
    $('#room-delete').disabled = cls.rooms.length < 2;
    $('#room-copy').hidden = cls.rooms.length < 2;
    $('#room-copy').replaceChildren(el('option', { value: '', textContent: 'Sitzplan übertragen nach …' }),
      ...cls.rooms.filter((r) => r.id !== cls.roomId).map((r) => el('option', { value: r.id, textContent: r.name })));

    const s = cls.students.find((x) => x.id === selectedId);
    $('#student-panel').hidden = !s;
    if (s) {
      if (document.activeElement !== $('#st-name')) $('#st-name').value = s.name;
      $('#st-activity').replaceChildren(...LEVELS.map((a) => el('button', {
        type: 'button', textContent: LABELS[a], title: TITLES[a], className: a === s.activity ? 'on' : '',
        onclick: () => changeSelected((x) => { x.activity = a; }),
      })));
      $('#st-move').textContent = moving ? 'Ziel-Platz anklicken … (Esc)' : 'Verschieben';
      if (!$('#st-profile textarea:focus')) $('#st-profile').replaceChildren(...profileEditor(s, settings().tags, changeSelected));
      $('#st-unseat').disabled = !s.seat;
      $('#st-problems').textContent = K.ruleProblems(cls, s).map((x) => `⚠ ${x}`).join(' · ');
      const others = core.state.classes.filter((c) => c !== cls).sort(K.byName);
      $('#st-class').disabled = !others.length;
      $('#st-class').replaceChildren(el('option', { value: '', textContent: others.length ? 'Klasse wählen …' : 'Keine andere Klasse' }),
        ...others.map((c) => el('option', { value: c.id, textContent: c.name })));
    }

    const loose = cls.students.filter((x) => !x.seat);
    $('#unseated').replaceChildren(...loose.map((x) => el('li', {}, el('button', {
      type: 'button', textContent: x.name, className: x.id === selectedId ? 'selected' : '', draggable: true,
      onclick: () => select(x.id), ondragstart: (e) => e.dataTransfer.setData('text/plain', x.id),
    }))));
    if (!loose.length) $('#unseated').append(el('li', { className: 'muted', textContent: 'Alle haben einen Platz.' }));

    const from = since();
    $('#stats-days').textContent = settings().fairnessDays;
    $('#stats tbody').replaceChildren(...[...cls.students].sort((a, b) => a.name.localeCompare(b.name, 'de')).map((x) => el('tr', {},
      el('td', { textContent: x.name }), el('td', { textContent: LABELS[x.activity] }),
      el('td', { textContent: recentPicks(x, from) }), el('td', { textContent: x.picks.length }))));
  }

  // ---------- edit mode ----------

  function dropTarget(node, seat) {
    node.ondragover = (e) => e.preventDefault();
    node.ondrop = (e) => { e.preventDefault(); move(e.dataTransfer.getData('text/plain'), seat); };
  }
  function move(id, seat) {
    moving = false;
    selectedId = id;
    return changeClass((c) => K.moveStudent(c, id, seat));
  }
  function select(id) {
    selectedId = selectedId === id ? null : id;
    moving = false;
    render();
  }

  $('#unseated-wrap').ondragover = (e) => e.preventDefault();
  $('#unseated-wrap').ondrop = (e) => { e.preventDefault(); move(e.dataTransfer.getData('text/plain'), null); };

  $('#btn-edit').onclick = () => {
    editing = !editing;
    selectedId = pickedId = lastPick = null;
    moving = false;
    showResult('');
    render();
  };
  // The class view is for the projector, so it switches discreet mode on (and the teacher view off again).
  $('#btn-view').onclick = () => change((s) => {
    s.settings.view = s.settings.view === 'teacher' ? 'student' : 'teacher';
    s.settings.discreet = s.settings.view === 'student';
  });
  const toggleDiscreet = () => change((s) => { s.settings.discreet = !s.settings.discreet; });
  $('#btn-discreet').onclick = toggleDiscreet;
  $('#btn-report').onclick = () => openReport(current());
  $('#class-select').onchange = (e) => {
    classId = e.target.value;
    localStorage.setItem('cockpit-class', classId);
    selectedId = pickedId = lastAction = lastPick = null;
    showResult('');
    render();
  };

  // Classes are managed in the settings (Klassen); this button is only for the very first one.
  // A new class becomes the current one, in edit mode, so the names can go in right away.
  function addClass(name) {
    const cls = K.newClass(name);
    classId = cls.id;
    localStorage.setItem('cockpit-class', classId);
    editing = true;
    selectedId = pickedId = lastAction = lastPick = null;
    return change((s) => s.classes.push(cls));
  }
  $('#no-class-new').onclick = async () => {
    const name = clean(await promptText('Neue Klasse', 'Name der Klasse, z. B. 7b') ?? '');
    if (name) addClass(name);
  };
  $('#room-select').onchange = (e) => {
    e.target.blur(); // a focused select would take the arrow keys meant for the lesson plan
    selectedId = pickedId = lastPick = null;
    showResult('');
    changeClass((c) => K.switchRoom(c, e.target.value));
  };
  $('#room-new').onclick = async () => {
    const name = clean(await promptText('Neuer Raum', 'Name des Raums, z. B. Fachraum 2.13') ?? '');
    if (name) changeClass((c) => K.addRoom(c, name));
  };
  $('#room-copy').onchange = async (e) => {
    const target = current()?.rooms.find((r) => r.id === e.target.value);
    e.target.value = '';
    if (!target || !await confirmed(`Sitzplan nach „${target.name}“ übertragen?`,
      `Größe, Felder ohne Sitzplatz und die Plätze aller Schüler aus „${roomName(current())}“ kommen mit; die bisherige Sitzordnung in „${target.name}“ wird ersetzt.`, 'Übertragen')) return;
    changeClass((c) => K.copyRoom(c, target.id));
  };
  $('#room-rename').onclick = async () => {
    const name = clean(await promptText('Raum umbenennen', 'Neuer Name', roomName(current())) ?? '');
    if (name) changeClass((c) => { c.rooms.find((r) => r.id === c.roomId).name = name; });
  };
  $('#room-delete').onclick = async () => {
    if (!await confirmed(`Raum „${roomName(current())}“ löschen?`, 'Seine Sitzordnung geht verloren, Störungen und Ziehungen bleiben.', 'Löschen', true)) return;
    changeClass((c) => K.deleteRoom(c, c.roomId));
  };
  $('#btn-print').onclick = () => {
    const cls = current();
    $('#print-title').textContent = `${cls.name} · ${roomName(cls)} · Sitzplan, Stand ${new Date().toLocaleDateString('de-DE')}`;
    print();
  };
  $('#grid-sideways').onchange = (e) => changeClass((c) => { c.sideways = e.target.checked; });

  $('#btn-suggest').onclick = async () => {
    const cls = current();
    const ruled = (r) => cls.students.filter((s) => s.seat && s.rules.includes(r)).length;
    const from = Date.now() - 30 * 864e5;
    const trouble = new Map(cls.students.map((s) => [s.id, Math.min(3, s.disruptions.filter((d) => d.ts >= from).length)]));
    const front = new Set(cls.students.filter((s) => profile(cls, s, { since: from, tags: settings().tags, settings: settings() }).status === 'focus').map((s) => s.id));
    const { value } = await ask({
      title: 'Sitzplan-Vorschlag',
      text: 'Die Schüler werden auf die Plätze des Raums verteilt, auch auf freie (nie auf Felder ohne Sitzplatz); wer nicht betroffen ist, bleibt möglichst sitzen.\n\n'
        + `• Störer trennen: ${[...trouble.values()].filter(Boolean).length} Schüler mit Störungen in den letzten 30 Tagen sitzen nicht neben- oder hintereinander.\n`
        + `• Fokus nach vorne: ${front.size} Schüler mit Fokus (Auswertung → Förderung) kommen nach vorne.\n`
        + `• Nachteilsausgleich (gilt immer): ${ruled('front')} sitzen in Reihe 1–2, ${ruled('alone')} sitzen allein.\n\n`
        + 'Danach kannst du von Hand umsetzen oder alles rückgängig machen.',
      buttons: [['Beides', 'both'], ['Nur Störer trennen', 'apart'], ['Nur Fokus nach vorne', 'front'], ['Abbrechen', '']],
    });
    if (!value) return;
    const moves = K.suggestSeats(cls, { trouble: value === 'front' ? new Map() : trouble, front: value === 'apart' ? new Set() : front });
    if (!moves.size) return toast('Nichts zu verbessern – der Sitzplan bleibt.');
    const before = new Map(cls.students.filter((s) => moves.has(s.id)).map((s) => [s.id, s.seat]));
    const { id, roomId } = cls;
    const apply = (seats) => changeClass((c) => {
      if (c.roomId === roomId) for (const s of c.students) if (seats.has(s.id)) s.seat = seats.get(s.id);
    }, id);
    await apply(moves);
    toast(`${moves.size} Schüler umgesetzt`, { label: 'Rückgängig', run: () => apply(before) });
  };
  $('#grid-rows').onchange = $('#grid-cols').onchange = () =>
    changeClass((c) => K.resize(c, clamp($('#grid-rows').value, 1, 12), clamp($('#grid-cols').value, 1, 14)));

  $('#names-add').onclick = () => {
    const names = $('#names').value.split(/\r?\n/).map(clean).filter(Boolean);
    if (!names.length) return;
    $('#names').value = '';
    changeClass((c) => K.addStudents(c, names));
  };

  $('#st-name').onchange = (e) => { const name = clean(e.target.value); if (name) changeSelected((x) => { x.name = name; }); };
  $('#st-move').onclick = () => { moving = !moving; render(); };
  $('#st-unseat').onclick = () => changeSelected((x) => { x.seat = null; });
  $('#st-class').onchange = async (e) => {
    const from = current();
    const s = from?.students.find((x) => x.id === selectedId);
    const to = core.state.classes.find((c) => c.id === e.target.value);
    if (!s || !to) return;
    selectedId = null;
    moving = false;
    await change((st) => {
      const [a, b] = [from.id, to.id].map((id) => st.classes.find((c) => c.id === id));
      if (a && b) K.moveToClass(a, b, s.id);
    });
    const seated = core.state.classes.find((c) => c.id === to.id)?.students.find((x) => x.id === s.id)?.seat;
    toast(`${s.name} ist jetzt in der ${to.name}${seated ? '' : ' (noch ohne Platz)'}.`);
  };
  $('#st-delete').onclick = async () => {
    const s = current().students.find((x) => x.id === selectedId);
    if (!s || !await confirmed(`„${s.name}“ löschen?`, 'Ziehungen, Störungen, Lob, Fehltage, Bewertungen, Ergebnisse und Tags dieser Person werden mitgelöscht.', 'Löschen', true)) return;
    selectedId = null;
    changeClass((c) => { c.students = c.students.filter((k) => k.id !== s.id); });
  };

  // ---------- lesson mode: picking ----------

  async function roulette() {
    if (!settings().animation || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const seats = [...document.querySelectorAll('#grid .seat.occupied:not(.absent)')];
    if (seats.length < 2) return;
    let lit = null;
    for (let i = 0, delay = 40; i < 10; i++, delay *= 1.15) { // ~0.8 s, slowing down
      lit?.classList.remove('flash');
      lit = seats[Math.floor(Math.random() * seats.length)];
      lit.classList.add('flash');
      await sleep(delay);
    }
    lit.classList.remove('flash');
  }

  // A pick, drawn or volunteered, counts the same for evening out the turns.
  async function markPicked(cls, s) {
    const ts = Date.now();
    pickedId = s.id;
    lastAction = lastPick = { type: 'pick', classId: cls.id, studentId: s.id, ts };
    await changeClass((c) => { c.students.find((k) => k.id === s.id)?.picks.push(ts); }, cls.id);
    showResult(s.name);
  }

  function callOn(studentId) {
    const cls = current();
    const s = cls?.students.find((k) => k.id === studentId);
    if (s && !animating) markPicked(cls, s);
  }

  async function rateLast(v) {
    if (!lastPick) return;
    const { classId: id, studentId, ts } = lastPick;
    await changeClass((c) => K.rate(c, studentId, ts, v), id);
    // no value shown: the class may see the screen
    toast('Bewertung notiert', { label: 'Rückgängig', run: () => changeClass((c) => K.rate(c, studentId, ts, null), id) });
  }
  $('#rate').onclick = (e) => {
    const v = e.target.closest('button')?.dataset.v;
    if (v !== undefined) rateLast(Number(v));
  };

  async function doPick() {
    const cls = current();
    if (!cls || editing || animating) return;
    // Left out: absent today, and accommodations that say "not at random".
    const skip = K.absentIds(cls, localDate());
    for (const x of cls.students) if (x.rules.includes('noPick')) skip.add(x.id);
    // Students who stand at 4 or worse (weighted average of their grades) come up a bit more often, so they stay in view.
    const boost = new Map(cls.students.filter((x) => Math.round(weakest(cls, x, settings()).avg ?? 0) >= WEAK_GRADE).map((x) => [x.id, GRADE_BOOST]));
    const s = pick(cls.students, { weights: settings().weights, since: since(), dayStart: dayStart(), absent: skip, boost });
    if (!s) return showResult('Niemand da, der gezogen werden kann');
    animating = true;
    pickedId = null;
    showResult('');
    document.querySelector('#grid .picked')?.classList.remove('picked');
    try {
      await roulette();
      await markPicked(cls, s);
    } finally {
      animating = false;
    }
  }

  // Undoes the last pick, praise or disruption, whichever came last, or the given one (toast button).
  async function undo(action = lastAction) {
    if (!action || animating) return;
    const { type, classId: id, studentId, ts } = action;
    if (action === lastAction) lastAction = null;
    if (type === 'pick' && lastPick?.ts === ts) {
      pickedId = lastPick = null;
      showResult('');
    }
    await change((st) => {
      const c = st.classes.find((k) => k.id === id);
      const s = c?.students.find((k) => k.id === studentId);
      if (s && type === 'pick') {
        s.picks = s.picks.filter((t) => t !== ts);
        s.ratings = s.ratings.filter((r) => r.ts !== ts);
      }
      if (s && type === 'disruption') K.removeDisruption(c, studentId, ts);
      if (s && type === 'praise') K.removePraise(c, studentId, ts);
      if (s && type === 'bonus') s.bonus = s.bonus.filter((b) => b.ts !== ts);
      if (s && type === 'hand') s.hands = s.hands.filter((t) => t !== ts);
      if (s && type === 'strike') {
        K.removeDisruption(c, studentId, ts);
        s.entries = s.entries.filter((e) => e.ts !== ts);
      }
      if (action.reminders?.length) st.reminders = st.reminders.filter((r) => !action.reminders.includes(r.id));
    });
    const label = { pick: 'Ziehung', disruption: 'Störung', praise: 'Lob', hand: 'Meldung', bonus: 'Zusatzpunkte', strike: action.what === 'iPad' ? 'iPad-Verstoß' : 'Ermahnung' }[type];
    toast(`${label} zurückgenommen${action.reminders?.length ? ', Erinnerungen entfernt' : ''}`);
  }

  // ---------- observation assignment ----------
  // The first time a class is shown on a day, a few students are chosen to watch closely (Einstellungen →
  // Unterricht). The list is stored with the class, so it stays the same all day and on other devices.
  let observing = null; // class whose list is being made, so render() starts it only once
  // The list is also a reminder, due at the end of the lesson: whoever is not ticked off yet is in it.
  function observeReminder(s, c) {
    const o = c.observe;
    const r = o && s.reminders.find((k) => k.id === o.reminder);
    if (!r) return;
    const left = o.ids.filter((id) => !o.done.includes(id)).map((id) => c.students.find((x) => x.id === id)?.name).filter(Boolean);
    r.done = !left.length;
    if (left.length) r.text = `Beobachtungsauftrag ${c.name} vom ${o.day.slice(8)}.${o.day.slice(5, 7)}.: ${left.join(', ')} noch nicht beobachtet`;
  }
  function renderObserve(cls) {
    const today = localDate();
    const o = cls.observe?.day === today ? cls.observe : null;
    const n = settings().observe;
    if (!o && n > 0 && !editing && observing !== cls.id && cls.students.length) {
      observing = cls.id;
      const now = Date.now();
      const from = now - 30 * 864e5;
      const focus = new Set(cls.students.filter((x) => profile(cls, x, { since: from, tags: settings().tags, settings: settings() }).status === 'focus').map((x) => x.id));
      const ids = K.chooseObserved(cls.students, n, { now, focus, absent: K.absentIds(cls, today) });
      const due = endOfLesson(cls, now);
      change((s) => {
        const c = s.classes.find((k) => k.id === cls.id);
        if (!c) return;
        const reminder = ids.length ? crypto.randomUUID() : null;
        c.observe = { day: today, ids, done: [], hidden: false, reminder };
        for (const x of c.students) if (ids.includes(x.id)) x.observed.push(now);
        if (reminder) s.reminders.push({ id: reminder, text: '', due, done: false, names: true });
        observeReminder(s, c);
      }).finally(() => { observing = null; });
    }
    // Names only for the teacher: hidden in discreet mode, since the class may see the screen.
    $('#observe').hidden = !o || !n || o.hidden || !o.ids.length || editing || settings().discreet;
    if ($('#observe').hidden) return;
    $('#observe-list').replaceChildren(...o.ids.map((id) => cls.students.find((x) => x.id === id)).filter(Boolean).map((x) => el('li', {},
      el('label', { className: 'check' }, el('input', {
        type: 'checkbox', checked: o.done.includes(x.id),
        onchange: (e) => change((s) => {
          const c = s.classes.find((k) => k.id === cls.id);
          if (!c?.observe) return;
          c.observe.done = e.target.checked ? [...c.observe.done, x.id] : c.observe.done.filter((k) => k !== x.id);
          observeReminder(s, c);
        }),
      }), x.name))));
  }
  // Hidden for today: no observing today, so no reminder either.
  $('#observe-hide').onclick = () => change((s) => {
    const c = s.classes.find((k) => k.id === current()?.id);
    if (!c?.observe) return;
    c.observe.hidden = true;
    s.reminders = s.reminders.filter((r) => r.id !== c.observe.reminder);
  });
  $('#observe-open').onclick = () => openReport(current());

  $('#btn-pick').onclick = doPick;
  $('#btn-undo').onclick = () => undo();

  const typing = (e) => e.target.closest?.('input, textarea, select');
  addEventListener('keydown', (e) => {
    if (!core.unlocked || $('#app').hidden || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
    if (!$('#seat-menu').hidden) { // menu open: let its buttons work normally, arrows move between them
      if (e.key === 'Escape') closeMenu();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = [...$('#seat-menu').querySelectorAll('button')];
        const i = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
        items[(i + items.length) % items.length].focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (moving || selectedId) { moving = false; selectedId = null; render(); }
      return;
    }
    if (editing) return;
    if (e.key.toLowerCase() === 'd') toggleDiscreet();
    if (e.key === ' ') {
      e.preventDefault(); // no scrolling, and a focused seat must not toggle "absent"
      if (!e.repeat) doPick();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      undo();
    } else if (lastPick && e.key.toLowerCase() in RATE) {
      e.preventDefault();
      rateLast(RATE[e.key.toLowerCase()]);
    }
  });
  // Buttons fire their click on Space *up*; stop that in lesson mode.
  addEventListener('keyup', (e) => {
    if (e.key === ' ' && core.unlocked && !editing && !typing(e) && $('#seat-menu').hidden) e.preventDefault();
  });

  return {
    render,
    current,
    addClass,
    // What the beamer window shows: seats in class view, the picked name, absences.
    beamer() {
      const cls = current();
      if (!cls) return null;
      const absent = K.absentIds(cls, localDate());
      return {
        title: cls.name, rows: cls.rows, cols: cls.cols, picked: cls.students.find((s) => s.id === pickedId)?.name ?? '',
        seats: cls.students.filter((s) => s.seat).map((s) => [...s.seat, s.name, s.id === pickedId, absent.has(s.id)]),
      };
    },
    // Removes all names from the page (used when locking).
    clear() {
      editing = moving = false;
      selectedId = pickedId = lastAction = lastPick = null;
      document.body.classList.remove('editing');
      closeMenu();
      showResult('');
      $('#pick-note').textContent = '';
      $('#observe').hidden = true;
      for (const id of ['#grid', '#unseated', '#stats tbody', '#class-select', '#st-activity', '#st-profile', '#observe-list']) $(id).replaceChildren();
      $('#st-name').value = $('#names').value = '';
    },
  };
}
