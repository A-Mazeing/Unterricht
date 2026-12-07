// Reads and writes the "Backup", "Verlaufspläne" and "Folien" subfolders of the connected Drive folder through the
// File System Access API. Works with any directory handle, so tests can pass a fake.
export const supported = 'showDirectoryPicker' in globalThis;
export const CURRENT = 'cockpit-aktuell.enc';
export const KEEP_DAYS = 14;
const DAILY = /^cockpit-(\d{4}-\d{2}-\d{2})\.enc$/;

export const pickFolder = () => showDirectoryPicker({ id: 'cockpit', mode: 'readwrite' });

// True if we may read and write. Asking the user only works right after a click.
export async function permission(root, askUser = false) {
  const opts = { mode: 'readwrite' };
  if ((await root.queryPermission(opts)) === 'granted') return true;
  return askUser && (await root.requestPermission(opts)) === 'granted';
}

const notFound = (e) => e.name === 'NotFoundError';

async function backupDir(root, create) {
  try { return await root.getDirectoryHandle('Backup', { create }); } catch (e) {
    if (notFound(e)) return null;
    throw e;
  }
}

export async function read(root, name) {
  const dir = await backupDir(root, false);
  if (!dir) return null;
  try { return await (await (await dir.getFileHandle(name)).getFile()).text(); } catch (e) {
    if (notFound(e)) return null;
    throw e;
  }
}

// createWritable writes to a temp file and swaps on close, so an interrupted write
// never leaves a half-written backup behind.
export async function write(root, name, text) {
  const dir = await backupDir(root, true);
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(text);
  await w.close();
}

// All backup files: the current one first, then newest first by the date in the name.
export async function list(root) {
  const dir = await backupDir(root, false);
  const names = [];
  if (dir) for await (const [name, h] of dir.entries()) if (h.kind === 'file' && name.endsWith('.enc')) names.push(name);
  const date = (n) => n.slice(n.indexOf('-') + 1);
  return names.sort((a, b) => (a === CURRENT ? -1 : b === CURRENT ? 1 : date(b).localeCompare(date(a))));
}

// Subfolders such as "Verlaufspläne" and "Folien" are created on first use, so you see where files go.
const folder = (root, dir) => root.getDirectoryHandle(dir, { create: true });
const plansDir = (root) => folder(root, 'Verlaufspläne');

export async function planFiles(root) {
  const files = [];
  for await (const [name, h] of (await plansDir(root)).entries()) {
    if (h.kind === 'file' && /\.(docx|pdf)$/i.test(name) && !name.startsWith('~$')) files.push(await h.getFile());
  }
  return files;
}

export const planFile = (root, name) => getFile(root, 'Verlaufspläne', name);

// File names in a subfolder, without Office lock files ("~$…") and hidden files.
export async function names(root, dir) {
  const out = [];
  for await (const [name, h] of (await folder(root, dir)).entries()) if (h.kind === 'file' && !/^(~\$|\.)/.test(name)) out.push(name);
  return out;
}

export const getFile = async (root, dir, name) => (await (await folder(root, dir)).getFileHandle(name)).getFile();

export const removeFile = async (root, dir, name) => (await folder(root, dir)).removeEntry(name);

export async function saveFile(root, dir, name, data) {
  const w = await (await (await folder(root, dir)).getFileHandle(name, { create: true })).createWritable();
  await w.write(data);
  await w.close();
}

// Writes the current backup plus one copy per day and drops daily copies older than KEEP_DAYS.
export async function saveCurrent(root, text, today) {
  await write(root, CURRENT, text);
  await write(root, `cockpit-${today}.enc`, text);
  const cutoff = new Date(Date.parse(today) - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  const old = (await list(root)).filter((n) => DAILY.exec(n)?.[1] <= cutoff);
  const dir = await backupDir(root, true);
  for (const name of old) await dir.removeEntry(name);
}
