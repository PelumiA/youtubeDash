import { Fragment, useEffect, useMemo, useState } from "react";
import { Badge, Button, formatDuration } from "../app/ui";
import { AUTO_KINDS, findSuggestions, type Suggestion, type SuggestionKind } from "./cleanup";
import { longPauses } from "./timeline";
import { patchWords, togglePause } from "./document";
import type { EditDoc, Word } from "./types";

const KINDS: Record<SuggestionKind, { label: string; hint: string }> = {
  filler: { label: "Ums and uhs", hint: "Cut automatically" },
  stutter: { label: "Stumbles", hint: "Doubled words, cut automatically" },
  retake: { label: "Repeated takes", hint: "The line is said again right after; cutting keeps the last take" },
  sound: { label: "Sounds with no words", hint: "Often an um the transcriber skipped, sometimes a breath. Listen first" },
  soft: { label: "Possible filler phrases", hint: "“like”, “you know”, “actually”… only you know if they matter" },
};

interface Props {
  doc: EditDoc;
  change: (fn: (d: EditDoc) => EditDoc) => void;
  srcTime: number;
  seek: (srcS: number, play?: boolean) => void;
  onVocab: (heard: string, write: string) => void;
  onBroll: (from: number, to: number) => void;
}

/** Edit the video by editing the words. */
export default function TranscriptPanel({ doc, change, srcTime, seek, onVocab, onBroll }: Props) {
  const [sel, setSel] = useState<[number, number] | null>(null); // word positions, inclusive
  const [editing, setEditing] = useState<{ id: number; text: string; always: boolean } | null>(null);
  const suggestions = useMemo(() => findSuggestions(doc.words), [doc.words]);
  const pauses = useMemo(() => new Map(longPauses(doc).map((p) => [p.after, p.seconds])), [doc]);
  const byId = useMemo(() => new Map(doc.words.map((w) => [w.id, w])), [doc.words]);
  const flagged = useMemo(() => new Set(suggestions.flatMap((s) => (AUTO_KINDS.has(s.kind) ? [] : s.ids))), [suggestions]);

  const [a, b] = sel ? [Math.min(...sel), Math.max(...sel)] : [-1, -2];
  const chosen = doc.words.slice(Math.max(0, a), b + 1);
  const allCut = chosen.length > 0 && chosen.every((w) => w.cut);
  const patch = (p: Partial<Word>) => change((d) => patchWords(d, chosen.map((w) => w.id), p));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (!sel || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); patch({ cut: !allCut }); }
      if (e.key === "Escape") setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function commitEdit() {
    if (!editing) return;
    const w = byId.get(editing.id)!;
    const text = editing.text.trim();
    if (text && text !== w.text) {
      change((d) => patchWords(d, [w.id], { text, sound: undefined }));
      if (editing.always) onVocab(w.text, text);
    }
    setEditing(null);
  }

  const pauseChip = (after: number) => {
    const s = pauses.get(after);
    if (s == null) return null;
    const cut = doc.look.tighten && !doc.keptPauses.includes(after);
    return (
      <button onClick={() => change((d) => togglePause(d, after))} disabled={!doc.look.tighten} title={cut ? "Pause is tightened. Click to keep it" : "Pause is kept. Click to tighten it"}
        className={`mx-1 rounded px-1 align-middle text-[10px] tabular-nums ${cut ? "bg-sunken text-muted line-through" : "bg-accent/15 text-accent"}`}>
        {s.toFixed(1)}s
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-xs text-muted">Click a word to jump there, Shift+click to select a range, Delete to cut or restore, double-click to fix the wording.</p>
        <div className="max-h-[38vh] overflow-auto rounded-md border border-line bg-sunken/40 p-3 text-[15px] leading-8" data-testid="transcript">
          {pauseChip(-1)}
          {doc.words.map((w, i) => (
            <Fragment key={w.id}>
              {editing?.id === w.id ? (
                <span className="mx-0.5 inline-flex items-center gap-1 rounded border border-accent bg-panel px-1 text-sm leading-6">
                  <input autoFocus className="w-32 bg-transparent outline-none" value={editing.text} aria-label="Word text" onChange={(e) => setEditing({ ...editing, text: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") commitEdit(); if (e.key === "Escape") setEditing(null); }} />
                  <label className="flex items-center gap-1 text-[11px] text-muted"><input type="checkbox" checked={editing.always} onChange={(e) => setEditing({ ...editing, always: e.target.checked })} />always</label>
                  <button className="text-xs text-accent" onClick={commitEdit}>Save</button>
                </span>
              ) : (
                <button
                  onClick={(e) => { setSel(e.shiftKey && sel ? [sel[0], i] : [i, i]); if (!e.shiftKey) seek(w.startS); }}
                  onDoubleClick={() => setEditing({ id: w.id, text: w.sound ? "" : w.text, always: false })}
                  className={`rounded px-0.5 ${i >= a && i <= b ? "bg-accent/25" : srcTime >= w.startS && srcTime < w.endS ? "bg-ink/15" : "hover:bg-sunken"} ${w.cut ? "text-muted line-through opacity-60" : w.sound ? "text-warn" : ""} ${w.star ? "font-bold text-accent" : ""} ${w.hide ? "italic opacity-70 [text-decoration:underline_dotted]" : ""} ${flagged.has(w.id) && !w.cut ? "border-b-2 border-dotted border-warn" : ""}`}
                  title={w.hide ? "Spoken, hidden from captions" : w.sound ? `Sound, ${(w.endS - w.startS).toFixed(1)}s` : undefined}
                >
                  {w.text}
                </button>
              )}{" "}
              {pauseChip(w.id)}
            </Fragment>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!chosen.length} onClick={() => patch({ cut: !allCut })}>{allCut ? "Restore" : "Cut"}</Button>
          <Button disabled={!chosen.length} onClick={() => patch({ star: !chosen.every((w) => w.star) })}>Emphasise</Button>
          <Button disabled={!chosen.length} onClick={() => patch({ hide: !chosen.every((w) => w.hide) })}>{chosen.length && chosen.every((w) => w.hide) ? "Show in captions" : "Hide from captions"}</Button>
          <Button disabled={!chosen.length} onClick={() => onBroll(chosen[0].id, chosen[chosen.length - 1].id)}>Add B-roll here…</Button>
          <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={doc.look.tighten} onChange={(e) => change((d) => ({ ...d, look: { ...d.look, tighten: e.target.checked } }))} />
            Tighten pauses over
            <input type="number" min={0.2} max={2} step={0.05} value={doc.look.maxPauseS} className="w-14 rounded border border-line bg-panel px-1 py-0.5 text-ink" aria-label="Longest pause in seconds"
              onChange={(e) => { const v = Number(e.target.value); if (v >= 0.2 && v <= 5) change((d) => ({ ...d, look: { ...d.look, maxPauseS: v } })); }} />s
          </label>
        </div>
      </div>

      {(Object.keys(KINDS) as SuggestionKind[]).map((kind) => {
        const items = suggestions.filter((s) => s.kind === kind);
        return items.length ? <Group key={kind} kind={kind} items={items} byId={byId} change={change} seek={seek} /> : null;
      })}
      {!suggestions.length && <p className="text-sm text-muted">No ums, stumbles or repeated takes found.</p>}
    </div>
  );
}

function Group({ kind, items, byId, change, seek }: { kind: SuggestionKind; items: Suggestion[]; byId: Map<number, Word>; change: Props["change"]; seek: Props["seek"] }) {
  const isCut = (s: Suggestion) => s.ids.every((id) => byId.get(id)?.cut);
  const all = items.every(isCut);
  return (
    <div className="rounded-md border border-line">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-sm">
        <span className="font-medium">{KINDS[kind].label}</span><Badge>{items.length}</Badge>
        <span className="min-w-0 flex-1 truncate text-xs text-muted" title={KINDS[kind].hint}>{KINDS[kind].hint}</span>
        <Button variant="ghost" className="!px-2 !py-0.5 text-xs" onClick={() => change((d) => patchWords(d, items.flatMap((s) => s.ids), { cut: !all }))}>{all ? "Restore all" : "Cut all"}</Button>
      </div>
      <ul className="max-h-40 divide-y divide-line overflow-auto">
        {items.map((s) => (
          <li key={s.ids[0]} className="flex items-center gap-2 px-3 py-1 text-sm">
            <button className="text-xs tabular-nums text-muted hover:text-ink" onClick={() => seek(Math.max(0, s.startS - 0.6), true)} aria-label={`Play from ${formatDuration(s.startS)}`}>▶ {formatDuration(s.startS)}</button>
            <span className={`min-w-0 flex-1 truncate ${isCut(s) ? "text-muted line-through" : ""}`} title={s.text}>{s.text}</span>
            <Button variant="ghost" className="!px-2 !py-0.5 text-xs" onClick={() => change((d) => patchWords(d, s.ids, { cut: !isCut(s) }))}>{isCut(s) ? "Restore" : "Cut"}</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
