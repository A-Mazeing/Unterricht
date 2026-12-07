// Weighted random choice of the next student.
// - Within one day nobody gets a second turn before everyone present had one.
// - Quiet students get a higher base weight (they rarely raise their hand), and every pick
//   a student has more than the least-picked one halves their chance, so turns even out.
//   With the default weights (−− 4 vs ++ 1) a "−−" student ends up about 2 picks ahead
//   of a "++" student per counting window.
export const LEVELS = [2, 1, 0, -1, -2];
export const LABELS = { 2: '++', 1: '+', 0: '0', '-1': '−', '-2': '−−' };
export const TITLES = { 2: 'sehr aktiv, meldet sich oft', 1: 'aktiv', 0: 'mittel', '-1': 'meldet sich selten', '-2': 'meldet sich gar nicht' };

// picks are timestamps in ascending order
export const recentPicks = (s, since) => s.picks.filter((t) => t >= since).length;

function latest(students) {
  let best = null;
  for (const s of students) if (s.picks.length && (!best || s.picks.at(-1) > best.picks.at(-1))) best = s;
  return best;
}

// Returns the student to call on, or null if nobody is present. Never the same one twice in a row.
// since: start of the counting window; dayStart: start of today (omit to skip the daily round).
// absent: ids left out (also students who must not be called on at random); boost: Map id → factor.
export function pick(students, { weights, since, dayStart = Infinity, absent = new Set(), boost = new Map(), random = Math.random }) {
  const present = students.filter((s) => !absent.has(s.id));
  if (!present.length) return null;
  const today = (s) => recentPicks(s, dayStart);
  const minToday = Math.min(...present.map(today));
  const round = present.filter((s) => today(s) === minToday);
  const last = latest(students);
  const candidates = round.length > 1 ? round.filter((s) => s !== last) : round;
  const min = Math.min(...present.map((s) => recentPicks(s, since)));
  const w = candidates.map((s) => (weights[s.activity] ?? 1) * (boost.get(s.id) ?? 1) * 0.5 ** (recentPicks(s, since) - min));
  let r = random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < candidates.length; i++) if ((r -= w[i]) < 0) return candidates[i];
  return candidates.at(-1); // floating-point rest
}
