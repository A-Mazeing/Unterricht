// App data, encryption at rest and the Drive backup/sync logic, without any UI.
import * as C from './crypto.js';
import * as D from './drive.js';
import { DEFAULT_WEIGHTS, DEFAULT_KEY, WUE_AS_LK } from './grades.js';

export const MIN_PASSWORD = 12;
export const emptyState = () => ({
  classes: [],
  reminders: [], // { id, text, due: 'YYYY-MM-DDTHH:MM' or '', done }
  settings: {
    lockAfterMin: 15,
    keepMonths: 12, // dated entries older than this are deleted (0 = keep everything)
    weights: { 2: 1, 1: 1.5, 0: 2, '-1': 3, '-2': 4 }, // base weight per activity level
    gradeWeights: DEFAULT_WEIGHTS, // weight of each kind of grade in the standing (grades.js KINDS)
    gradeKey: DEFAULT_KEY, // percent from which a 1, 2, 3, 4, 5
    wueAsLk: WUE_AS_LK, // subjects in which the grade of the two best WÜs counts as an LK
    fairnessDays: 30,
    animation: true,
    view: 'teacher', // 'teacher': board at the bottom; 'student': board at the top
    discreet: false, // hides disruption marks, e.g. while the screen is projected
    categories: ['Reden', 'Handy', 'Material vergessen', 'Zu spät', 'Sonstiges'],
    praise: ['Gute Mitarbeit', 'Gute Idee', 'Hilfsbereit', 'Sorgfältig gearbeitet'],
    bonusReasons: ['Gute Mitarbeit', 'Aufgabe vorgerechnet', 'Physik-Olympiade', 'Physik im Advent'], // "+n" at the end: n points
    timetable: [], // { day, from, to, cls, room, subject }
    periods: [], // school periods (Stundenraster): { name, from, to }
    subjects: ['Biologie', 'Chemie', 'Deutsch', 'Englisch', 'Geschichte', 'Informatik', 'Mathematik', 'Physik'], // to choose from
    ampel: 5, // noise light sensitivity 1–10
    observe: 3, // students to watch closely per lesson (0 = off)
    noPlans: [], // subjects without lesson plans and slides (no week slots, no "missing" notices)
    planDays: 0, // lesson plans in the Drive folder are deleted this many days after their lesson (0 = kept)
    dismissed: [], // notices clicked away, e.g. 'plan:2026-12-08:<class id>'
    // tone 1 = good sign, -1 = needs attention
    tags: [{ name: 'passt gut auf', tone: 1 }, { name: 'arbeitet aktiv mit', tone: 1 }, { name: 'hilft anderen', tone: 1 },
      { name: 'unaufmerksam', tone: -1 }, { name: 'braucht Hilfe', tone: -1 }, { name: 'Hausaufgaben fehlen oft', tone: -1 },
      { name: 'unterfordert', tone: 0 }],
  },
});

// Fills in fields added by later versions, so older data and backups keep working.
export function migrate(s) {
  const d = emptyState().settings;
  s.settings = { ...d, ...s.settings, weights: { ...d.weights, ...s.settings?.weights }, gradeWeights: { ...d.gradeWeights, ...s.settings?.gradeWeights } };
  s.reminders ??= [];
  for (const c of s.classes) {
    c.subjects ??= c.subject ? [c.subject] : []; // Fächer; one text field in the version before
    delete c.subject;
    c.blocked ??= []; // cells without a seat
    c.sideways ??= false;
    c.rows ??= 5;
    c.cols ??= 6;
    c.students ??= [];
    c.roomId ??= 'main';
    c.rooms ??= [{ id: 'main', name: 'Klassenraum' }];
    c.results ??= []; // imported WÜs, tests and grades
    c.reviews ??= []; // after the lesson: { day, from, to, subject, text, at }
    for (const st of c.students) {
      st.activity ??= 0;
      st.seat ??= null;
      st.picks ??= [];
      st.disruptions ??= [];
      st.ratings ??= [];
      st.tags ??= [];
      st.nta ??= ''; // Nachteilsausgleich: shown to the teacher when the student is called on
      st.rules ??= []; // accommodation rules, see classroom.js RULES
      st.observed ??= []; // when the student was in the observation assignment
      st.perceived ??= []; // after the lesson: { ts, v } with v 1 attentive, 0 as usual, -1 inattentive
      st.praise ??= [];
      st.absences ??= [];
      st.bonus ??= []; // Zusatzpunkte collected: { date, pts, reason, src } (src: Excel file and sheet, none if added in the app)
      st.entries ??= []; // beste.schule entries due: { ts, cat } (cat: 'iPad' or 'Unruhe', the second in one lesson)
      st.wueDraws ??= []; // chosen in the WÜ draw: { ts, subject }
      st.hands ??= []; // put a hand up (Meldung), without being called on: timestamps
      for (const d of st.disruptions) d.room ??= c.roomId;
    }
    // Older versions kept only today's absences, in cls.absent.
    if (c.absent) {
      for (const st of c.students) if (c.absent.ids.includes(st.id) && !st.absences.includes(c.absent.date)) st.absences.push(c.absent.date);
      delete c.absent;
    }
  }
  return s;
}

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// Time stamp for file names; the random tail keeps two files from the same second apart.
const stamp = (d = new Date()) =>
  `${localDate(d)}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}-${crypto.randomUUID().slice(0, 4)}`;
const safe = (s) => String(s).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 30);
const guessDevice = () => (/CrOS/.test(navigator.userAgent) ? 'Chromebook' : 'PC');
// rev counts local changes; syncedRev is the rev that is in Drive; base is the Drive snapshot id we built on.
const newMeta = () => ({ base: null, rev: 1, syncedRev: 0, changedAt: new Date().toISOString(), device: guessDevice() });

// Words and patterns that are tried first when guessing; only new passwords are checked.
const GUESSABLE = /passw|kennwort|123|234|345|456|qwert|asdf|abc|cockpit|schule|unterricht|lehrer|klasse/i;
export function checkPassword(pw) {
  if (pw.length < MIN_PASSWORD) throw new Error(`Das Passwort braucht mindestens ${MIN_PASSWORD} Zeichen.`);
  if (GUESSABLE.test(pw) || new Set(pw.toLowerCase()).size < 6) {
    throw new Error('Das Passwort ist zu leicht zu erraten (Wörter wie „Passwort“ oder „Schule“, Folgen wie „123“ oder „qwert“, '
      + 'zu wenige verschiedene Zeichen). Tipp: drei, vier zufällige Wörter, z. B. „Tasse Wolke Fahrrad Mond“.');
  }
}

// What a sync must do. remoteId: snapshot in Drive (null = none),
// base: snapshot this device last synced with, dirty: unsynced local changes.
export function decide(remoteId, base, dirty) {
  if (remoteId === base) return dirty ? 'upload' : 'none';
  if (remoteId === null) return 'upload';
  return dirty || base === null ? 'conflict' : 'download';
}

export class Core {
  constructor(store) {
    this.store = store; // { get(key), put({key: value}) }
    this.vault = this.state = this.meta = this.root = null;
    this.queue = Promise.resolve();
  }

  get unlocked() { return this.vault !== null; }
  get dirty() { return this.meta.rev !== this.meta.syncedRev; }
  async hasData() { return Boolean(await this.store.get('vault')); }

  async create(password, iterations) {
    checkPassword(password);
    this.vault = await C.createVault(password, iterations);
    this.state = emptyState();
    this.meta = newMeta();
    await this.#persist();
  }

  async unlock(password) {
    const { vault, obj } = await C.openWithPassword(password, await this.store.get('vault'));
    this.vault = vault;
    this.state = migrate(obj);
    this.meta = await this.store.get('meta');
    this.root = (await this.store.get('dir')) ?? null;
  }

  lock() { this.vault = this.state = null; }

  // Every data change goes through here: saved encrypted at once and marked for the next backup.
  async commit(change) {
    change(this.state);
    this.meta.rev++;
    this.meta.changedAt = new Date().toISOString();
    await this.#persist();
  }

  async setDevice(name) {
    this.meta.device = name;
    await this.store.put({ meta: this.meta });
  }

  async setFolder(root) {
    this.root = root;
    await this.store.put({ dir: root });
  }

  // One sync at a time. resolveConflict(remoteSnapshot) returns 'local', 'remote' or null (= ask again later).
  sync(resolveConflict) {
    const run = this.queue.then(() => this.#sync(resolveConflict));
    this.queue = run.catch(() => {});
    return run;
  }

  async #sync(resolveConflict) {
    if (!this.root || !this.vault) return 'aus';
    const text = await D.read(this.root, D.CURRENT);
    const remote = text && await this.#openOwn(text);
    const rev = this.meta.rev;
    switch (decide(remote?.id ?? null, this.meta.base, this.dirty)) {
      case 'none': return 'aktuell';
      case 'upload': return this.#upload();
      case 'download': return this.#adopt(remote, rev);
    }
    // Conflict: whichever state loses is kept as a file, so nothing is lost silently.
    const keep = await resolveConflict(remote);
    if (keep === 'remote') {
      await D.write(this.root, `konflikt-${stamp()}-${safe(this.meta.device)}.enc`, await this.#seal());
      return this.#adopt(remote, rev);
    }
    if (keep === 'local') {
      await D.write(this.root, `konflikt-${stamp()}-${safe(remote.device)}.enc`, text);
      return this.#upload();
    }
    return 'konflikt';
  }

  async #openOwn(text) {
    try { return await C.open(this.vault, text); } catch {
      throw new Error('Das Backup im Drive-Ordner ist mit einem anderen Passwort verschlüsselt. '
        + 'Lade es unter Einstellungen → „Gespeicherte Stände“ mit dem Passwort, mit dem es erstellt wurde '
        + '(die Daten dieses Geräts werden vorher gesichert), oder wähle einen anderen Ordner.');
    }
  }

  #seal(id = crypto.randomUUID()) {
    return C.seal(this.vault, { id, savedAt: new Date().toISOString(), device: this.meta.device, state: this.state });
  }

  async #upload() {
    if (!this.vault) return 'aus';
    const rev = this.meta.rev;
    const id = crypto.randomUUID();
    await D.saveCurrent(this.root, await this.#seal(id), localDate());
    this.meta.base = id;
    this.meta.syncedRev = rev; // edits made during the upload stay dirty
    await this.store.put({ meta: this.meta });
    return 'gesichert';
  }

  async #adopt(snap, rev) {
    if (!this.vault || this.meta.rev !== rev) return 'später'; // edited meanwhile: the next sync sees a conflict
    this.state = migrate(snap.state);
    this.meta.base = snap.id;
    this.meta.syncedRev = this.meta.rev;
    await this.#persist();
    return 'geladen';
  }

  // Replaces this device's data with a backup or export file. Data it replaces is first
  // written to the Backup folder (without a folder the caller must export it first).
  // Pass the password if the file was made with another one; it then becomes this device's password.
  async restore(text, password) {
    const { vault, obj } = password
      ? await C.openWithPassword(password, text)
      : { vault: this.vault, obj: await C.open(this.vault ?? {}, text) };
    if (!Array.isArray(obj?.state?.classes)) throw new Error('Die Datei enthält keine Cockpit-Daten.');
    if (this.vault && this.root) await D.write(this.root, `ersetzt-${stamp()}.enc`, await this.#seal());
    const current = this.root && await D.read(this.root, D.CURRENT);
    const currentId = current ? (await C.open(vault, current).catch(() => null))?.id ?? null : null;
    this.meta ??= newMeta();
    this.vault = vault;
    this.state = migrate(obj.state);
    this.meta.base = currentId;
    this.meta.rev++;
    if (obj.id === currentId) this.meta.syncedRev = this.meta.rev; // restoring an older state makes it dirty
    await this.#persist();
  }

  exportText() { return this.#seal(); }

  // Lesson plans are a local, encrypted copy of the Drive folder "Verlaufspläne". They stay out of
  // the synced data: two devices importing the same file would otherwise cause a sync conflict.
  // If they can't be opened (e.g. after restoring with another password), they are simply read again.
  async loadPlans() {
    const text = await this.store.get('plans');
    return (text && await C.open(this.vault, text).catch(() => null)) ?? [];
  }

  async savePlans(plans) { await this.store.put({ plans: await C.seal(this.vault, plans) }); }

  // Re-encrypts local data and every backup file the old password opens.
  async changePassword(oldPassword, newPassword) {
    checkPassword(newPassword);
    const { vault: old } = await C.openWithPassword(oldPassword, await this.store.get('vault'));
    const vault = await C.createVault(newPassword, old.iterations);
    if (this.root) {
      for (const name of (await D.list(this.root)).reverse()) { // current file last
        const obj = await C.open(old, await D.read(this.root, name)).catch(() => null);
        if (obj) await D.write(this.root, name, await C.seal(vault, obj));
      }
    }
    const plans = await this.loadPlans();
    this.vault = vault;
    await this.#persist();
    await this.savePlans(plans);
  }

  async #persist() {
    await this.store.put({ vault: await C.seal(this.vault, this.state), meta: this.meta });
  }
}
