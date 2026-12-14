// Password-based encryption: PBKDF2-SHA256 derives an AES-GCM-256 key.
// Every encrypted file is a small JSON "envelope" that carries its own salt,
// so any device that knows the password can open it.
const enc = new TextEncoder();
const dec = new TextDecoder();
const APP = 'unterrichts-cockpit';
export const ITERATIONS = 600_000; // OWASP recommendation for PBKDF2-SHA256

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function createVault(password, iterations = ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await deriveKey(password, salt, iterations), salt, iterations };
}

export async function seal(vault, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vault.key, enc.encode(JSON.stringify(obj)));
  return JSON.stringify({
    app: APP, v: 1, salt: toB64(vault.salt), iter: vault.iterations, iv: toB64(iv), data: toB64(new Uint8Array(data)),
  });
}

function parse(text) {
  let e = null;
  try { e = JSON.parse(text); } catch { /* not JSON */ }
  // The iteration bound stops a crafted file from freezing the app.
  if (e?.app !== APP || e.v !== 1 || !(Number.isInteger(e.iter) && e.iter >= 1000 && e.iter <= 10_000_000)) {
    throw new Error('Das ist keine Datei des Unterrichts-Cockpits.');
  }
  return e;
}

// AES-GCM checks integrity, so a wrong key (= wrong password) always fails here.
export async function open(vault, text) {
  const e = parse(text);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(e.iv) }, vault.key, fromB64(e.data));
    return JSON.parse(dec.decode(plain));
  } catch {
    throw Object.assign(new Error('Falsches Passwort (oder die Datei ist beschädigt).'), { name: 'WrongPasswordError' });
  }
}

export async function openWithPassword(password, text) {
  const e = parse(text);
  const salt = fromB64(e.salt);
  const vault = { key: await deriveKey(password, salt, e.iter), salt, iterations: e.iter };
  return { vault, obj: await open(vault, text) };
}

// ---------- access to the app ----------
// A door lock for strangers who know the link: asked once per device, then remembered in this browser.
// The public code holds only a slow hash of the access password, never the password itself.
// shortcut: anyone reading the code can skip this check; the class data stays safe through the vault password.
const ACCESS = { salt: 'cfwAa1qnfUHDKk7CmXex0w==', hash: '47AAyhzfPjSeQlYfLIsA35+LyKvtSiMqyoZNg/CNBsk=' };
const ACCESS_KEY = 'cockpit-access';

export async function accessHash(password, salt = ACCESS.salt, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return toB64(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations }, base, 256)));
}
export const accessGranted = () => localStorage.getItem(ACCESS_KEY) === ACCESS.hash;
// true and remembered if the password is right
export async function grantAccess(password) {
  if (await accessHash(password) !== ACCESS.hash) return false;
  localStorage.setItem(ACCESS_KEY, ACCESS.hash);
  return true;
}
