import { Button, formatDuration } from "../app/ui";
import type { MediaFile } from "../library/types";
import type { Broll, EditDoc, OverlayMode } from "./types";

const MODES: Record<OverlayMode, string> = { fit: "Whole picture, over you", top: "Top half, you below", full: "Full screen" };

/** Photos and clips from the same media folder, pinned to spoken words. */
export default function BrollPanel({ doc, files, onChange }: { doc: EditDoc; files: MediaFile[]; onChange: (b: Broll[]) => void }) {
  const usable = files.filter((f) => f.kind !== "audio");
  const pos = new Map(doc.words.map((w, i) => [w.id, i]));
  const set = (id: number, p: Partial<Broll>) => onChange(doc.broll.map((b) => (b.id === id ? { ...b, ...p } : b)));
  const cls = "min-w-0 rounded-md border border-line bg-panel px-2 py-1 text-sm";
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted">To add one, select words in the transcript and choose “Add B-roll here”. It appears on the first word and leaves after the last, even when you change the cut. Your voice keeps playing; B-roll sound is muted.</p>
      {!usable.length && <p className="text-warn">This media folder has no photos or videos to use.</p>}
      {doc.broll.map((b) => {
        const words = doc.words.slice(pos.get(b.fromWord), (pos.get(b.toWord) ?? 0) + 1);
        const file = files.find((f) => f.id === b.mediaFileId);
        return (
          <div key={b.id} className="space-y-2 rounded-md border border-line p-3">
            <p className="line-clamp-2"><span className="text-xs tabular-nums text-muted">{formatDuration(words[0]?.startS ?? 0)}</span> “{words.map((w) => w.text).join(" ")}”</p>
            <div className="flex flex-wrap gap-2">
              <select className={`${cls} flex-1`} value={b.mediaFileId} onChange={(e) => set(b.id, { mediaFileId: Number(e.target.value) })} aria-label="B-roll file">
                {!file && <option value={b.mediaFileId}>Missing file</option>}
                {usable.map((f) => <option key={f.id} value={f.id}>{f.filename}</option>)}
              </select>
              <select className={cls} value={b.mode} onChange={(e) => set(b.id, { mode: e.target.value as OverlayMode })} aria-label="B-roll placement">
                {(Object.keys(MODES) as OverlayMode[]).map((m) => <option key={m} value={m}>{MODES[m]}</option>)}
              </select>
              <Button variant="ghost" onClick={() => onChange(doc.broll.filter((x) => x.id !== b.id))}>Remove</Button>
            </div>
            {!file && <p className="text-xs text-danger">This file is no longer in the folder.</p>}
          </div>
        );
      })}
    </div>
  );
}
