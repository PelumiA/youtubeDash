/**
 * Whisper's word times are good to about a tenth of a second, but its words run straight
 * through pauses, so it doesn't say where a word really stops. Cuts need that. Words are
 * settled onto the islands of sound between pauses, which gives exact edges at every pause.
 */
import type { HeardWord, Word } from "./types";

export const STEP_S = 0.01;

export interface Island {
  startS: number;
  endS: number;
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? -90;

/** Level separating voice from background, relative to this clip (a gym floor isn't silent). */
export function speechThreshold(envelope: number[]): number {
  const sorted = [...envelope].sort((a, b) => a - b);
  const floor = percentile(sorted, 0.1);
  const loud = percentile(sorted, 0.9);
  return Math.min(loud - 8, Math.max(floor + (loud - floor) * 0.4, loud - 30));
}

/** Stretches of sound, joined across dips shorter than `minGapS` (closures inside words). */
export function soundIslands(envelope: number[], minGapS = 0.12, minLenS = 0.05): Island[] {
  const threshold = speechThreshold(envelope);
  const out: Island[] = [];
  let start = -1;
  for (let i = 0; i <= envelope.length; i++) {
    let sum = 0, n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(envelope.length - 1, i + 2); k++) { sum += envelope[k]; n++; }
    const on = i < envelope.length && sum / n > threshold;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      const last = out[out.length - 1];
      if (last && start * STEP_S - last.endS < minGapS) last.endS = i * STEP_S;
      else out.push({ startS: start * STEP_S, endS: i * STEP_S });
      start = -1;
    }
  }
  return out.filter((s) => s.endS - s.startS >= minLenS);
}

const endsPhrase = (text: string) => /[.,!?;:…]["')\]]*$/.test(text);

/**
 * Costs for the assignment below. Checked against four published reels whose burned-in captions
 * change word by word: 0.08–0.11 s mean error with whisper's smallest model, and flat around
 * these values, so they aren't tuned to one clip.
 */
const T = { drift: 25, noPunct: 0.25, skip: 5, squeeze: 6, minWord: 0.1 };

/**
 * Whisper's times are kept wherever they're plausible. Dynamic programming then decides, in
 * order, which sound island each word belongs to: close to whisper's time, with punctuation
 * at pauses, and without cramming more words into an island than can be said in it. Islands
 * left without words come back as `sound` words to review.
 */
export function alignWords(heard: HeardWord[], envelope: number[]): Word[] {
  const words = heard.filter((w) => w.text.trim());
  const islands = soundIslands(envelope);
  if (!words.length || !islands.length) return words.map((w, id) => ({ ...w, id }));

  const N = words.length, J = islands.length, MAX = 40;
  // How far a word must move to fit inside an island.
  const move = (w: HeardWord, s: Island) => {
    const mid = (w.startS + w.endS) / 2;
    return mid < s.startS ? s.startS - mid : mid > s.endS ? mid - s.endS : 0;
  };
  const cost = Array.from({ length: J + 1 }, () => new Float64Array(N + 1).fill(Infinity));
  const from = Array.from({ length: J + 1 }, () => new Int32Array(N + 1).fill(-1));
  cost[0][0] = 0;
  for (let j = 0; j < J; j++) {
    const s = islands[j], len = s.endS - s.startS;
    for (let i = 0; i <= N; i++) {
      const base = cost[j][i];
      if (base === Infinity) continue;
      const skip = base + Math.min(3, len * T.skip);
      if (skip < cost[j + 1][i]) { cost[j + 1][i] = skip; from[j + 1][i] = i; }
      let drift = 0;
      for (let k = i + 1; k <= Math.min(N, i + MAX); k++) {
        const off = move(words[k - 1], s);
        drift += Math.min(20, off * off * T.drift);
        if (off > 6) break;
        const crammed = Math.max(0, (k - i) * 0.12 - len);
        const c = base + drift + crammed * T.squeeze + (k < N && !endsPhrase(words[k - 1].text) ? T.noPunct : 0);
        if (c < cost[j + 1][k]) { cost[j + 1][k] = c; from[j + 1][k] = i; }
      }
    }
  }
  if (cost[J][N] === Infinity) return words.map((w, id) => ({ ...w, id }));

  const spans: Array<[number, number]> = new Array(J);
  for (let j = J, k = N; j > 0; j--) { const i = from[j][k]; spans[j - 1] = [i, k]; k = i; }
  const out: Word[] = [];
  spans.forEach(([i, k], j) => {
    const s = islands[j], len = s.endS - s.startS;
    if (i === k) {
      // Voiced and um-sized. Shorter is a click or lip noise; much longer is background.
      if (len >= 0.14 && len <= 1.5) out.push({ id: 0, text: "(sound)", startS: s.startS, endS: s.endS, sound: true });
      return;
    }
    // Words run edge to edge inside an island; boundaries stay where whisper heard them,
    // but every word gets some room.
    const n = k - i, room = Math.min(T.minWord, len / n);
    const edges = [s.startS];
    for (let w = 1; w < n; w++) edges.push(Math.min(Math.max(words[i + w].startS, edges[w - 1] + room), s.endS - room * (n - w)));
    edges.push(s.endS);
    for (let w = 0; w < n; w++) out.push({ ...words[i + w], id: 0, startS: edges[w], endS: edges[w + 1] });
  });
  return out.map((w, id) => ({ ...w, id }));
}
