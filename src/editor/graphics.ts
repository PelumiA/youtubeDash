/**
 * Captions, hook and call to action in the Groovy Gains look. Layout produces simple shapes;
 * the same shapes are drawn as SVG over the live preview and written as ASS for the render,
 * so what you see is what gets burned in.
 */
import type { Timeline, TimedWord } from "./timeline";
import { FORMATS } from "./timeline";
import type { FormatId, Look } from "./types";
import widths from "./fonts/widths.json";

/** From groovy-gains-brand-kit/DESIGN.md. */
export const BRAND = {
  orange: "#F0641E",
  cream: "#F2E9D8",
  dark: "#14110D",
  buttonText: "#1C130B",
  dim: "#C9C2B4",
};

export type FontId = "caption" | "headline";
/** Family names inside the bundled font files. Headline stands in for Anton: Archivo at its narrowest and heaviest. */
export const FONTS: Record<FontId, string> = { caption: "Archivo Caption", headline: "Archivo Headline" };
/** ASS sizes a font by its full line box, not its em: (winAscent + winDescent) / unitsPerEm. */
const ASS_SIZE = 1.51;
/** Baseline below the middle of that box, in em. Puts the middle of capitals on the anchor. */
export const BASELINE = 0.345;

export interface Run {
  text: string;
  color: string;
  scale: number;
}
export type Shape = { startS: number; endS: number } & (
  | { kind: "pill"; x: number; y: number; w: number; h: number; r: number; color: string; opacity: number }
  | { kind: "text"; cx: number; cy: number; size: number; font: FontId; runs: Run[]; outline: number }
);

export function measure(text: string, font: FontId, size: number): number {
  const table = widths[font] as Record<string, number>;
  let w = 0;
  for (const c of text) w += table[c] ?? 600;
  return (w / 1000) * size;
}

/** Fractions of the frame that platform buttons and text cover. 9:16 uses Instagram Reels ads. */
export const SAFE: Record<FormatId, { top: number; bottom: number; side: number }> = {
  "9x16": { top: 0.14, bottom: 0.35, side: 0.12 },
  "4x5": { top: 0.05, bottom: 0.05, side: 0.06 },
  "1x1": { top: 0.05, bottom: 0.05, side: 0.06 },
  "16x9": { top: 0.05, bottom: 0.1, side: 0.06 },
};

export const defaultLook = (format: FormatId = "9x16"): Look => ({
  format, focusX: 0.5, focusY: 0.4, punch: true, tighten: true, maxPauseS: 0.35, normalize: true,
  caption: { mode: "phrase", size: 68, maxWords: 4, box: false, y: captionY(format) },
  hook: { text: "", seconds: 3, y: SAFE[format].top + 0.01 },
  cta: { text: "Comment GROOVY for the free 4-week starter plan", seconds: 4 },
});
export const captionY = (format: FormatId) => (format === "9x16" ? 0.6 : 0.85);

// ---------- phrases ----------

const endsSentence = (t: string) => /[.!?…]["')\]]*$/.test(t);
const endsClause = (t: string) => /[,;:]["')\]]*$/.test(t);

/** 2–4 word phrases that break at punctuation and pauses, split evenly so no word is left alone. */
export function phrases(words: TimedWord[], maxWords: number, maxChars = 30): TimedWord[][] {
  const shown = words.filter((w) => !w.hide && !w.sound && w.text.trim());
  const lines: TimedWord[][] = [];
  let line: TimedWord[] = [];
  shown.forEach((w, i) => {
    line.push(w);
    const next = shown[i + 1];
    if (!next || endsSentence(w.text) || (endsClause(w.text) && line.length > 1) || next.outStartS - w.outEndS > 0.35) { lines.push(line); line = []; }
  });
  return lines.flatMap((l) => {
    const chars = l.reduce((n, w) => n + w.text.length + 1, 0);
    const parts = Math.min(l.length, Math.max(Math.ceil(l.length / maxWords), Math.ceil(chars / maxChars)));
    return Array.from({ length: parts }, (_, p) => l.slice(Math.round((p * l.length) / parts), Math.round(((p + 1) * l.length) / parts))).filter((x) => x.length);
  });
}

// ---------- layout ----------

interface Piece { text: string; scale: number; w: number }

/** Breaks pieces into centred lines no wider than `max`, evening out a two-line split. */
function wrap(pieces: Piece[], space: number, max: number): number[][] {
  const width = (ix: number[]) => ix.reduce((a, i) => a + pieces[i].w, 0) + space * (ix.length - 1);
  const lines: number[][] = [];
  pieces.forEach((_, i) => {
    const cur = lines[lines.length - 1];
    if (cur && width([...cur, i]) <= max) cur.push(i);
    else lines.push([i]);
  });
  if (lines.length === 2) {
    const all = lines.flat();
    let best = lines, spread = Infinity;
    for (let k = 1; k < all.length; k++) {
      const [a, b] = [all.slice(0, k), all.slice(k)];
      const d = Math.abs(width(a) - width(b));
      if (Math.max(width(a), width(b)) <= max && d < spread) { spread = d; best = [a, b]; }
    }
    return best;
  }
  return lines;
}

const isBig = (w: TimedWord) => !!w.star || /\d/.test(w.text);

function captionShapes(tl: Timeline, look: Look, W: number, H: number, side: number): Shape[] {
  const { mode, size: base, y, box } = look.caption;
  if (mode === "off") return [];
  const max = W * (1 - 2 * side);
  const groups = phrases(tl.words, mode === "single" ? 1 : look.caption.maxWords);
  const out: Shape[] = [];
  groups.forEach((g, gi) => {
    const next = groups[gi + 1]?.[0].outStartS ?? tl.durationS;
    const last = g[g.length - 1];
    // Hold through short gaps so captions don't flicker; clear on real pauses.
    const until = next - last.outEndS < 0.5 ? next : last.outEndS + 0.25;
    let size = mode === "single" ? base * 1.45 : base;
    let pieces: Piece[] = [], lines: number[][] = [];
    for (let tries = 0; tries < 8; tries++) {
      pieces = g.map((w) => { const scale = isBig(w) ? 1.25 : 1; return { text: w.text, scale, w: measure(w.text, "caption", size * scale) }; });
      lines = wrap(pieces, measure(" ", "caption", size), max);
      if (lines.length <= 2 && Math.max(...pieces.map((p) => p.w)) <= max) break;
      size *= 0.9;
    }
    const space = measure(" ", "caption", size);
    const lh = size * (g.some(isBig) ? 1.35 : 1.2);
    const top = y * H - ((lines.length - 1) * lh) / 2;
    if (box) {
      const w = Math.max(...lines.map((l) => l.reduce((a, i) => a + pieces[i].w, 0) + space * (l.length - 1))) + size * 0.8;
      const h = lines.length * lh + size * 0.35;
      out.push({ kind: "pill", x: W / 2 - w / 2, y: y * H - h / 2, w, h, r: size * 0.35, color: BRAND.dark, opacity: 0.62, startS: g[0].outStartS, endS: until });
    }
    g.forEach((w, active) => {
      const startS = w.outStartS;
      const endS = active + 1 < g.length ? g[active + 1].outStartS : until;
      if (endS <= startS) return;
      lines.forEach((l, li) => {
        const runs = l.map((i, k): Run => {
          const orange = i === active || !!g[i].star || isBig(g[i]);
          const color = mode === "lightup" && i > active ? BRAND.dim : orange && mode !== "single" ? BRAND.orange : mode === "single" && isBig(g[i]) ? BRAND.orange : BRAND.cream;
          return { text: (k ? " " : "") + pieces[i].text, color, scale: pieces[i].scale };
        });
        out.push({ kind: "text", cx: W / 2, cy: top + li * lh, size, font: "caption", runs, outline: size * 0.075, startS, endS });
      });
    });
  });
  return out;
}

/** Hook text: Anton-style capitals, `*key phrase*` in orange, on a dark panel. */
function hookShapes(text: string, startS: number, endS: number, y: number, W: number, H: number, side: number): Shape[] {
  if (!text.trim() || endS <= startS) return [];
  let on = false;
  const words = text.trim().toUpperCase().split(/\s+/).map((raw) => {
    const opens = raw.startsWith("*"), closes = /\*[^\p{L}\p{N}]*$/u.test(raw) && raw.length > 1;
    if (opens) on = true;
    const orange = on;
    if (closes) on = false;
    return { text: raw.replace(/\*/g, ""), orange };
  }).filter((w) => w.text);
  if (!words.length) return [];
  const max = W * (1 - 2 * side) - W * 0.06;
  let size = Math.min(W, H) * 0.1;
  let lines: number[][] = [], pieces: Piece[] = [];
  for (let tries = 0; tries < 12; tries++) {
    pieces = words.map((w) => ({ text: w.text, scale: 1, w: measure(w.text, "headline", size) }));
    lines = wrap(pieces, measure(" ", "headline", size), max);
    if (lines.length <= 2 && Math.max(...pieces.map((p) => p.w)) <= max) break;
    size *= 0.92;
  }
  const space = measure(" ", "headline", size);
  const lh = size * 1.02;
  const w = Math.max(...lines.map((l) => l.reduce((a, i) => a + pieces[i].w, 0) + space * (l.length - 1))) + W * 0.06;
  const h = lines.length * lh + size * 0.5;
  return [
    { kind: "pill", x: W / 2 - w / 2, y: y * H, w, h, r: 24, color: BRAND.dark, opacity: 0.86, startS, endS },
    ...lines.map((l, li): Shape => ({
      kind: "text", cx: W / 2, cy: y * H + size * 0.25 + lh * (li + 0.5), size, font: "headline", outline: 0, startS, endS,
      runs: l.map((i, k) => ({ text: (k ? " " : "") + words[i].text, color: words[i].orange ? BRAND.orange : BRAND.cream, scale: 1 })),
    })),
  ];
}

/** Call to action: dark bold text on an orange pill, held to the end. */
function ctaShapes(text: string, startS: number, endS: number, y: number, W: number, H: number, side: number): Shape[] {
  if (!text.trim() || endS <= startS) return [];
  const words = text.trim().split(/\s+/);
  const max = W * (1 - 2 * side) - W * 0.1;
  let size = Math.min(W, H) * 0.052;
  let lines: number[][] = [], pieces: Piece[] = [];
  for (let tries = 0; tries < 12; tries++) {
    pieces = words.map((t) => ({ text: t, scale: 1, w: measure(t, "caption", size) }));
    lines = wrap(pieces, measure(" ", "caption", size), max);
    if (lines.length <= 2 && Math.max(...pieces.map((p) => p.w)) <= max) break;
    size *= 0.92;
  }
  const space = measure(" ", "caption", size);
  const lh = size * 1.25;
  const h = lines.length * lh + size * 0.9;
  const w = Math.max(...lines.map((l) => l.reduce((a, i) => a + pieces[i].w, 0) + space * (l.length - 1))) + size * 2;
  return [
    { kind: "pill", x: W / 2 - w / 2, y: y * H, w, h, r: h / 2, color: BRAND.orange, opacity: 1, startS, endS },
    ...lines.map((l, li): Shape => ({
      kind: "text", cx: W / 2, cy: y * H + size * 0.45 + lh * (li + 0.5), size, font: "caption", outline: 0, startS, endS,
      runs: [{ text: l.map((i) => words[i]).join(" "), color: BRAND.buttonText, scale: 1 }],
    })),
  ];
}

export function layoutShapes(tl: Timeline, look: Look): Shape[] {
  const { w: W, h: H } = FORMATS[look.format];
  const { side } = SAFE[look.format];
  const ctaAt = look.cta.text.trim() ? Math.max(0, tl.durationS - look.cta.seconds) : tl.durationS;
  return [
    ...captionShapes(tl, look, W, H, side),
    ...hookShapes(look.hook.text, 0, Math.min(look.hook.seconds, ctaAt), look.hook.y, W, H, side),
    ...ctaShapes(look.cta.text, ctaAt, tl.durationS, look.hook.y, W, H, side),
  ];
}

// ---------- output ----------

const stamp = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
const bgr = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`;
const n1 = (x: number) => String(Math.round(x * 10) / 10);
/** Braces and backslashes would start ASS commands; swap them for lookalikes. */
const safe = (t: string) => t.replace(/\\/g, "/").replace(/\{/g, "(").replace(/\}/g, ")").replace(/[\r\n]+/g, " ");

function pillPath(w: number, h: number, r0: number): string {
  const r = Math.min(r0, w / 2, h / 2), k = r * 0.4477;
  const p = (...xs: number[]) => xs.map(n1).join(" ");
  return `m ${p(r, 0)} l ${p(w - r, 0)} b ${p(w - k, 0, w, k, w, r)} l ${p(w, h - r)} b ${p(w, h - k, w - k, h, w - r, h)} l ${p(r, h)} b ${p(k, h, 0, h - k, 0, h - r)} l ${p(0, r)} b ${p(0, k, k, 0, r, 0)}`;
}

export function toAss(shapes: Shape[], format: FormatId): string {
  const { w, h } = FORMATS[format];
  const events = shapes.filter((s) => stamp(s.startS) !== stamp(s.endS)).map((s) => {
    const head = `Dialogue: ${s.kind === "pill" ? 0 : 1},${stamp(s.startS)},${stamp(s.endS)},D,,0,0,0,,`;
    if (s.kind === "pill") {
      const a = Math.round((1 - s.opacity) * 255).toString(16).toUpperCase().padStart(2, "0");
      return `${head}{\\an7\\pos(${n1(s.x)},${n1(s.y)})\\bord0\\shad0\\1c${bgr(s.color)}\\1a&H${a}&\\p1}${pillPath(s.w, s.h, s.r)}`;
    }
    const runs = s.runs.map((r) => `{\\1c${bgr(r.color)}\\fscx${Math.round(r.scale * 100)}\\fscy${Math.round(r.scale * 100)}}${safe(r.text)}`).join("");
    return `${head}{\\an5\\pos(${n1(s.cx)},${n1(s.cy)})\\fn${FONTS[s.font]}\\fs${n1(s.size * ASS_SIZE)}\\bord${n1(s.outline)}\\shad0\\3c${bgr(BRAND.dark)}}${runs}`;
  });
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${w}`, `PlayResY: ${h}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "YCbCr Matrix: TV.709", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: D,${FONTS.caption},90,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`, "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events, "",
  ].join("\n");
}

export function toSrt(tl: Timeline, maxWords: number): string {
  const t = (s: number) => { const ms = Math.round(s * 1000); const p = (n: number, l = 2) => String(n).padStart(l, "0"); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  return phrases(tl.words, Math.max(maxWords, 7), 42).map((g, i) => `${i + 1}\n${t(g[0].outStartS)} --> ${t(g[g.length - 1].outEndS)}\n${g.map((w) => w.text).join(" ")}\n`).join("\n");
}
