/** Assembles the render plan and the storyboard from an edit. */
import { layoutShapes, toAss, toSrt } from "./graphics";
import { brollWindows, buildTimeline, FORMATS, type Timeline, type TimedWord } from "./timeline";
import type { EditDoc, RenderPlan } from "./types";

export function renderPlan(doc: EditDoc, tl: Timeline = buildTimeline(doc)): RenderPlan {
  const { look } = doc;
  const { w, h } = FORMATS[look.format];
  return {
    width: w, height: h, fps: tl.fps, keep: tl.keep,
    ass: toAss(layoutShapes(tl, look), look.format),
    srt: toSrt(tl, look.caption.maxWords),
    overlays: brollWindows(doc, tl).map(({ mediaFileId, startS, endS, mode }) => ({ mediaFileId, startS, endS, mode })),
    focusX: look.focusX, focusY: look.focusY, normalize: look.normalize, label: look.format,
  };
}

/** Identifies an exact version of the edit, so approval lapses when anything changes. */
export const planKey = (plan: RenderPlan) => JSON.stringify(plan);

export interface Beat {
  startS: number;
  endS: number;
  /** Moment to show: inside the first few words, once captions are up. */
  stillS: number;
  line: string;
  notes: string[];
}

/** One beat per spoken sentence, with what's on screen during it. */
export function beats(doc: EditDoc, tl: Timeline): Beat[] {
  const groups: TimedWord[][] = [];
  let cur: TimedWord[] = [];
  for (const w of tl.words.filter((x) => !x.sound)) {
    cur.push(w);
    if (/[.!?…]["')\]]*$/.test(w.text) || cur.length >= 22) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur);
  const rolls = brollWindows(doc, tl);
  const ctaAt = tl.durationS - doc.look.cta.seconds;
  return groups.map((g) => {
    const startS = g[0].outStartS, endS = g[g.length - 1].outEndS;
    const roll = rolls.find((r) => r.startS < endS && r.endS > startS);
    const mid = roll ? (Math.max(roll.startS, startS) + Math.min(roll.endS, endS)) / 2 : (g[Math.min(2, g.length - 1)].outStartS + g[Math.min(2, g.length - 1)].outEndS) / 2;
    const notes: string[] = [];
    if (startS < doc.look.hook.seconds && doc.look.hook.text.trim()) notes.push("hook");
    if (roll) notes.push("B-roll");
    if (endS > ctaAt && doc.look.cta.text.trim()) notes.push("call to action");
    return { startS, endS, stillS: Math.min(mid, tl.durationS - 0.05), line: g.map((w) => w.text).join(" "), notes };
  });
}
