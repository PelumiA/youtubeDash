/** Creating and changing an edit. Pure: every function returns a new document. */
import { alignWords } from "./align";
import { applyVocab, autoClean, type VocabRule } from "./cleanup";
import { captionY, defaultLook, SAFE } from "./graphics";
import type { EditDoc, FormatId, Look, Transcript, Word } from "./types";

export function newDoc(t: Transcript, vocab: VocabRule[], look?: Look): EditDoc {
  return {
    v: 1,
    probe: t.probe,
    envelope: t.envelope,
    words: autoClean(applyVocab(alignWords(t.words, t.envelope), vocab)),
    keptPauses: [],
    look: look ?? defaultLook(),
    broll: [],
  };
}

export function parseDoc(json: string | null): EditDoc | null {
  if (!json) return null;
  try {
    const d = JSON.parse(json) as EditDoc;
    return d.v === 1 && Array.isArray(d.words) ? d : null;
  } catch {
    return null;
  }
}

export const patchWords = (doc: EditDoc, ids: Iterable<number>, patch: Partial<Word>): EditDoc => {
  const set = new Set(ids);
  return { ...doc, words: doc.words.map((w) => (set.has(w.id) ? { ...w, ...patch } : w)) };
};

export const togglePause = (doc: EditDoc, after: number): EditDoc => ({
  ...doc,
  keptPauses: doc.keptPauses.includes(after) ? doc.keptPauses.filter((x) => x !== after) : [...doc.keptPauses, after],
});

/** Changing shape moves text to that shape's safe area. */
export const setFormat = (look: Look, format: FormatId): Look => ({
  ...look, format,
  caption: { ...look.caption, y: captionY(format) },
  hook: { ...look.hook, y: SAFE[format].top + 0.01 },
});
