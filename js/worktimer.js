// Countdown for a work phase ("5 Minuten Stillarbeit"): large on the laptop and in the beamer window,
// ends with three beeps and a red display. Not stored: a reload ends it. It keeps running while locked.
import { $, el } from './dom.js';

export const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

// A timer is { total, end } while running or { total, left } while paused (milliseconds).
export const timeLeft = (t, now) => Math.max(0, t.left ?? t.end - now);
export const startTimer = (min, now) => ({ total: min * 60e3, end: now + min * 60e3 });
export const togglePause = (t, now) => (t.left === undefined ? { total: t.total, left: timeLeft(t, now) } : { total: t.total, end: now + t.left });
export const addMinute = (t, now) => (t.left === undefined
  ? { total: t.total + 60e3, end: Math.max(t.end, now) + 60e3 }
  : { total: t.total + 60e3, left: t.left + 60e3 });

const PRESETS = [1, 2, 3, 5, 10, 15, 20];
const SOUND = 'cockpit-timer-sound';

// phase() returns the current lesson plan phase { title, minutes } or null.
export function initWorkTimer({ phase }) {
  let t = null;
  let rang = false;
  let audio = null;
  let shown = '';

  function start(min) {
    t = startTimer(min, Date.now());
    rang = false;
    audio ??= new AudioContext(); // made inside a click, so Chrome lets it play when the time is up
    $('#timer').close();
    render();
  }

  function beep() {
    if (localStorage.getItem(SOUND) === '0' || !audio) return;
    audio.resume();
    for (let i = 0; i < 3; i++) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.3;
      osc.connect(gain).connect(audio.destination);
      const at = audio.currentTime + i * 0.4;
      osc.start(at);
      osc.stop(at + 0.25);
    }
  }

  // What both screens show; null when no timer is set.
  function state() {
    if (!t) return null;
    const left = timeLeft(t, Date.now());
    return { text: left ? mmss(Math.ceil(left / 1000)) : 'Zeit ist um!', done: !left, paused: t.left !== undefined && left > 0, frac: left / t.total };
  }

  function render() {
    const s = state();
    if (s?.done && !rang) { rang = true; beep(); }
    const key = JSON.stringify(s);
    if (key === shown) return;
    shown = key;
    $('#worktimer').hidden = !s;
    $('#btn-timer').setAttribute('aria-pressed', Boolean(s));
    if (!s) return;
    $('#worktimer').classList.toggle('done', s.done);
    $('#worktimer').classList.toggle('paused', s.paused);
    $('#wt-time').textContent = s.text;
    $('#wt-fill').style.width = `${s.frac * 100}%`;
    $('#wt-pause').textContent = s.paused ? 'Weiter' : 'Pause';
    $('#wt-pause').disabled = s.done;
  }
  setInterval(render, 250);

  function openDialog() {
    const ph = phase();
    $('#timer-presets').replaceChildren(
      ...PRESETS.map((m) => el('button', { type: 'button', textContent: `${m} min`, onclick: () => start(m) })),
      ...(ph?.minutes ? [el('button', { type: 'button', className: 'primary', textContent: `Phase „${ph.title}“: ${ph.minutes} min`, onclick: () => start(ph.minutes) })] : []));
    $('#timer-sound').checked = localStorage.getItem(SOUND) !== '0';
    $('#timer').showModal();
  }

  $('#btn-timer').onclick = openDialog;
  $('#timer-close').onclick = () => $('#timer').close();
  $('#timer-sound').onchange = (e) => localStorage.setItem(SOUND, e.target.checked ? '1' : '0');
  $('#timer-form').onsubmit = (e) => {
    e.preventDefault();
    start(Math.max(1, Math.min(120, Math.round(Number($('#timer-min').value)) || 5)));
  };
  $('#wt-pause').onclick = () => { t = togglePause(t, Date.now()); render(); };
  $('#wt-plus').onclick = () => { t = addMinute(t, Date.now()); rang = false; render(); };
  $('#wt-stop').onclick = () => { t = null; render(); };

  return { open: openDialog, beamer: state };
}
