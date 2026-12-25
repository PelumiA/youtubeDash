/**
 * Finds what an editor would trim: ums, stutters, repeated takes. Clear-cut ones are marked
 * automatically; anything that could be intentional is only suggested.
 */
import type { Word } from "./types";

export type SuggestionKind = "filler" | "stutter" | "retake" | "sound" | "soft";

export interface Suggestion {
  kind: SuggestionKind;
  /** Word ids to cut. */
  ids: number[];
  text: string;
  startS: number;
}

export const norm = (t: string) => t.toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}']/gu, "");

const FILLER = /^(u+h+|u+m+|u+h+m+|e+r+m*|a+h+m+|h+m+|m+h+m+|m{2,})$/;
const SOFT = [["you", "know"], ["i", "mean"], ["sort", "of"], ["kind", "of"], ["basically"], ["literally"], ["actually"], ["honestly"], ["like"]];
/** Doubled words that are normal English. */
const DOUBLES = new Set(["that", "had", "very", "really", "so", "no", "bye", "ha", "many", "much", "far", "long", "is"]);
const stops = (w: Word) => /[.!?]["')\]]*$/.test(w.text);

/** Most words of overlap a repeated line must have before it counts as another take. */
const RETAKE_WORDS = 5;
const RETAKE_WINDOW = 45;

export function findSuggestions(all: Word[]): Suggestion[] {
  const out: Suggestion[] = [];
  const taken = new Set<number>();
  const add = (kind: SuggestionKind, ws: Word[]) => {
    if (ws.some((w) => taken.has(w.id))) return;
    ws.forEach((w) => taken.add(w.id));
    out.push({ kind, ids: ws.map((w) => w.id), text: ws.map((w) => w.text).join(" "), startS: ws[0].startS });
  };

  for (const w of all) {
    if (w.sound) add("sound", [w]);
    else if (FILLER.test(norm(w.text))) add("filler", [w]);
  }

  // Everything else looks at the line as if the ums were already gone.
  const words = all.filter((w) => !taken.has(w.id));
  const n = words.map((w) => norm(w.text));

  // Retakes: the same run of words said again shortly after. Keep the last take, so cut from
  // where the first one starts to where the next one starts.
  for (let i = 0; i < words.length; i++) {
    let best = 0, at = -1;
    for (let j = i + 1; j < Math.min(words.length, i + RETAKE_WINDOW); j++) {
      let k = 0;
      while (j + k < words.length && i + k < j && n[i + k] === n[j + k]) k++;
      if (k >= RETAKE_WORDS && k >= best) { best = k; at = j; }
    }
    if (at > 0) {
      add("retake", words.slice(i, at));
      i = at - 1;
    }
  }

  for (let i = 0; i + 1 < words.length; i++) {
    for (const len of [2, 1]) {
      if (i + 2 * len > words.length) continue;
      const same = Array.from({ length: len }, (_, k) => n[i + k] !== "" && n[i + k] === n[i + len + k]).every(Boolean);
      // "Wake up. Wake up." is emphasis; "I was I was" is a stumble.
      const broken = words.slice(i, i + len).some(stops);
      if (same && !broken && !(len === 1 && (DOUBLES.has(n[i]) || /\d/.test(n[i])))) { add("stutter", words.slice(i, i + len)); break; }
    }
  }

  for (let i = 0; i < words.length; i++) {
    for (const phrase of SOFT) {
      if (!phrase.every((p, k) => n[i + k] === p)) continue;
      const ws = words.slice(i, i + phrase.length);
      // "like" is only a filler when it's set off by a comma or a pause ("feel like" isn't).
      const before = words[i - 1], after = words[i + 1];
      if (phrase[0] === "like" && !(/,$/.test(ws[0].text) || (before && /,$/.test(before.text)) || (before && ws[0].startS - before.endS > 0.2) || (after && after.startS - ws[0].endS > 0.2))) continue;
      add("soft", ws);
    }
  }
  return out.sort((a, b) => a.startS - b.startS);
}

/** Cut without asking: real ums and stumbles. Everything stays visible and can be restored. */
export const AUTO_KINDS: ReadonlySet<SuggestionKind> = new Set(["filler", "stutter"]);

export function autoClean(words: Word[]): Word[] {
  const ids = new Set(findSuggestions(words).filter((s) => AUTO_KINDS.has(s.kind)).flatMap((s) => s.ids));
  return words.map((w) => (ids.has(w.id) ? { ...w, cut: true } : w));
}

export interface VocabRule {
  heard: string;
  write: string;
}

export const DEFAULT_VOCAB: VocabRule[] = [
  { heard: "groovy games", write: "Groovy Gains" },
  { heard: "groovy gains", write: "Groovy Gains" },
  { heard: "dm groovy", write: "DM GROOVY" },
  { heard: "comment groovy", write: "comment GROOVY" },
];

/** Fixes names and terms whisper gets wrong, keeping each word's timing and punctuation. */
export function applyVocab(words: Word[], rules: VocabRule[]): Word[] {
  const out = words.map((w) => ({ ...w }));
  const fixed = new Set<number>(); // one rule per word, so "Groovy Gains" isn't re-fixed by "comment groovy"
  for (const rule of rules) {
    const heard = rule.heard.split(/\s+/).map(norm).filter(Boolean);
    const write = rule.write.trim().split(/\s+/);
    if (!heard.length || !rule.write.trim()) continue;
    for (let i = 0; i + heard.length <= out.length; i++) {
      if (!heard.every((h, k) => !fixed.has(i + k) && !out[i + k].sound && norm(out[i + k].text) === h)) continue;
      const tail = out[i + heard.length - 1].text.match(/[.,!?;:…]+$/)?.[0] ?? "";
      heard.forEach((_, k) => {
        fixed.add(i + k);
        const last = k === heard.length - 1;
        const text = last ? write.slice(k).join(" ") : write[k] ?? "";
        // Keep a sentence's capital: "Comment groovy" → "Comment GROOVY".
        const capital = /^\p{Lu}/u.test(out[i + k].text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
        out[i + k].text = capital + (last ? tail : "");
      });
    }
  }
  return out;
}
