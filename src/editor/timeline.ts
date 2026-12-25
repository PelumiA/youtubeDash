/** Turns the edited transcript into the list of frames to keep, and maps times onto the cut. */
import type { EditDoc, FormatId, Keep, Word } from "./types";

export const FORMATS: Record<FormatId, { label: string; w: number; h: number }> = {
  "9x16": { label: "Reel 9:16", w: 1080, h: 1920 },
  "4x5": { label: "Feed 4:5", w: 1080, h: 1350 },
  "1x1": { label: "Square 1:1", w: 1080, h: 1080 },
  "16x9": { label: "Wide 16:9", w: 1920, h: 1080 },
};

/** Breath left around a cut so words aren't clipped. */
const PAD_IN = 0.08;
const PAD_OUT = 0.12;
const HEAD = 0.1;
const TAIL = 0.3;
/** Shortest time between zoom changes; faster looks frantic. */
const MIN_ZOOM_S = 1.2;

export interface TimedWord extends Word {
  outStartS: number;
  outEndS: number;
}

export interface Timeline {
  fps: number;
  keep: Keep[];
  durationS: number;
  /** Kept words with their times in the finished video. */
  words: TimedWord[];
  /** Source time → finished time; times inside a cut land on the join. */
  toOut: (srcS: number) => number;
  toSrc: (outS: number) => number;
}

export const renderFps = (srcFps: number) => (Math.abs(srcFps - 24) < 0.1 ? 24 : Math.abs(srcFps - 25) < 0.1 ? 25 : 30);

export function buildTimeline(doc: EditDoc): Timeline {
  const fps = renderFps(doc.probe.fps);
  const totalF = Math.floor(doc.probe.durationS * fps + 1e-6);
  const { tighten, maxPauseS, punch } = doc.look;
  const kept = new Set(doc.keptPauses);
  const words = doc.words;
  const spans: Array<[number, number]> = [];
  let open: number | null = null;
  let prev = -1; // index of the last kept word

  words.forEach((w, i) => {
    if (w.cut) return;
    if (prev < 0) {
      const cutBefore = i > 0 ? words[i - 1].endS : 0;
      open = tighten && !kept.has(-1) ? Math.max(cutBefore, w.startS - HEAD, 0) : cutBefore;
    } else {
      const p = words[prev];
      const cutBetween = i - prev > 1;
      if (cutBetween) {
        spans.push([open!, Math.min(p.endS + PAD_OUT, words[prev + 1].startS)]);
        open = Math.max(w.startS - PAD_IN, words[i - 1].endS);
      } else if (tighten && w.startS - p.endS > maxPauseS && !kept.has(p.id)) {
        spans.push([open!, p.endS + PAD_OUT]);
        open = w.startS - PAD_IN;
      }
    }
    prev = i;
  });
  if (open != null) {
    const p = words[prev];
    const limit = prev + 1 < words.length ? words[prev + 1].startS : doc.probe.durationS;
    spans.push([open, tighten && !kept.has(p.id) ? Math.min(limit, p.endS + TAIL) : limit]);
  }

  // Snap to whole frames, so audio and picture are cut at exactly the same instants. Gaps of a
  // frame or two are closed: they'd show as a flash.
  const keep: Keep[] = [];
  for (const [a, b] of spans) {
    const startF = Math.max(0, Math.floor(a * fps + 1e-6));
    const endF = Math.min(totalF, Math.ceil(b * fps - 1e-6));
    const last = keep[keep.length - 1];
    if (last && startF - last.endF <= 2) last.endF = Math.max(last.endF, endF);
    else if (endF > startF) keep.push({ startF, endF, zoom: false });
  }
  if (punch) {
    let zoom = false, since = 0;
    keep.forEach((k, i) => {
      if (i > 0 && since >= MIN_ZOOM_S) { zoom = !zoom; since = 0; }
      k.zoom = zoom;
      since += (k.endF - k.startF) / fps;
    });
  }

  const starts: number[] = [];
  let at = 0;
  for (const k of keep) { starts.push(at); at += k.endF - k.startF; }
  const toOut = (s: number) => {
    const f = s * fps;
    let out = 0;
    for (let i = 0; i < keep.length; i++) {
      if (f < keep[i].startF) break;
      out = starts[i] + Math.min(f, keep[i].endF) - keep[i].startF;
    }
    return out / fps;
  };
  const toSrc = (s: number) => {
    const f = s * fps;
    for (let i = 0; i < keep.length; i++) if (f < starts[i] + keep[i].endF - keep[i].startF) return (keep[i].startF + Math.max(0, f - starts[i])) / fps;
    return keep.length ? keep[keep.length - 1].endF / fps : 0;
  };
  return {
    fps, keep, durationS: at / fps, toOut, toSrc,
    words: words.filter((w) => !w.cut).map((w) => ({ ...w, outStartS: toOut(w.startS), outEndS: toOut(w.endS) })),
  };
}

/** Pauses longer than the limit, for showing in the transcript. `after` is a word id or -1. */
export function longPauses(doc: EditDoc): Array<{ after: number; seconds: number }> {
  const out: Array<{ after: number; seconds: number }> = [];
  let prev: Word | null = null;
  for (const w of doc.words) {
    const gap = w.startS - (prev?.endS ?? 0);
    if (gap > doc.look.maxPauseS) out.push({ after: prev?.id ?? -1, seconds: gap });
    prev = w;
  }
  if (prev && doc.probe.durationS - prev.endS > Math.max(TAIL, doc.look.maxPauseS)) out.push({ after: prev.id, seconds: doc.probe.durationS - prev.endS });
  return out;
}

/** B-roll windows in finished time. Items whose words were all cut disappear. */
export function brollWindows(doc: EditDoc, tl: Timeline) {
  const order = new Map(doc.words.map((w, i) => [w.id, i]));
  return doc.broll.flatMap((b) => {
    const [a, z] = [order.get(b.fromWord) ?? 0, order.get(b.toWord) ?? 0].sort((x, y) => x - y);
    const inside = tl.words.filter((w) => { const i = order.get(w.id)!; return i >= a && i <= z; });
    if (!inside.length) return [];
    return [{ ...b, startS: inside[0].outStartS, endS: Math.min(tl.durationS, inside[inside.length - 1].outEndS + 0.1) }];
  });
}
