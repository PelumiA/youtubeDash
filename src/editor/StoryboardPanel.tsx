import { useEffect, useMemo, useState } from "react";
import { api, inDesktopApp, mediaUrl, onEditProgress } from "../db/api";
import { Badge, Button, ConfirmDialog, formatDuration } from "../app/ui";
import { basename } from "../library/paths";
import type { MediaFile } from "../library/types";
import { patchWords } from "./document";
import { checkText } from "./guardrails";
import { beats, planKey, type Beat } from "./plan";
import { Progress } from "./SpeechSetup";
import type { Timeline } from "./timeline";
import { FORMATS } from "./timeline";
import type { EditDoc, RenderPlan, RenderResult } from "./types";

interface Props {
  doc: EditDoc;
  timeline: Timeline;
  plan: RenderPlan;
  file: MediaFile;
  root: string;
  change: (fn: (d: EditDoc) => EditDoc) => void;
  onJump: (srcS: number) => void;
}
interface Board { key: string; beats: Beat[]; stills: string[] }

/** The approval gate: nothing renders until this exact version of the edit has been looked at. */
export default function StoryboardPanel({ doc, timeline, plan, file, root, change, onJump }: Props) {
  const [board, setBoard] = useState<Board | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [real, setReal] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<null | "board" | "render">(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<RenderResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const key = useMemo(() => planKey(plan), [plan]);
  const issues = useMemo(() => checkText(timeline.words, doc.look.caption.mode !== "off", doc.look.hook.text, doc.look.cta.text), [timeline, doc.look]);
  const blocks = issues.filter((i) => i.level === "block");
  useEffect(() => setAllowed(false), [blocks.map((b) => b.text).join("|")]);
  useEffect(() => setReal(false), [plan.overlays.map((o) => o.mediaFileId).join()]);

  const current = board?.key === key;
  const ready = current && (!blocks.length || allowed) && (!plan.overlays.length || real);

  async function build() {
    setBusy("board");
    setError(null);
    try {
      const list = beats(doc, timeline);
      setBoard({ key, beats: list, stills: await api.editStills(file.id, plan, list.map((b) => b.stillS)) });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function render() {
    setConfirm(false);
    setBusy("render");
    setProgress(0);
    setError(null);
    setResult(null);
    const stop = await onEditProgress(setProgress);
    try {
      setResult(await api.renderEdit(root, file.id, plan));
    } catch (e) {
      setError(String(e));
    } finally {
      stop();
      setBusy(null);
    }
  }

  const stem = file.filename.replace(/\.[^.]+$/, "");
  return (
    <div className="space-y-4 text-sm">
      {issues.length > 0 && (
        <ul className="space-y-1.5">
          {issues.map((i, n) => (
            <li key={n} className={`flex items-center gap-2 rounded-md px-3 py-2 ${i.level === "block" ? "bg-danger/10 text-danger" : "bg-warn/10 text-warn"}`}>
              <span className="flex-1">{i.text}</span>
              {i.wordIds && <Button className="!px-2 !py-0.5 text-xs" onClick={() => change((d) => patchWords(d, i.wordIds!, { hide: true }))}>Hide from captions</Button>}
            </li>
          ))}
        </ul>
      )}
      {blocks.length > 0 && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={allowed} onChange={(e) => setAllowed(e.target.checked)} />This isn't a body or scale weight, so leave it on screen</label>}
      {plan.overlays.length > 0 && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={real} onChange={(e) => setReal(e.target.checked)} />The B-roll is real: genuine clients and results, shown with permission</label>}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant={current ? "secondary" : "primary"} onClick={build} disabled={!!busy || !timeline.words.length}>{busy === "board" ? "Drawing frames…" : board ? "Redraw storyboard" : "Build storyboard"}</Button>
        <Button variant="primary" onClick={() => setConfirm(true)} disabled={!ready || !!busy}>Approve and render…</Button>
        {board && !current && <Badge tone="warn">Edit changed: redraw to approve</Badge>}
      </div>
      {!board && <p className="text-muted">See a real frame for every line before anything is rendered. Check names, spelling, the hook and the call to action.</p>}
      {busy === "render" && <Progress value={progress} label="Rendering" />}
      {error && <p className="whitespace-pre-wrap rounded-md bg-danger/10 px-3 py-2 text-danger">{error}</p>}

      {result && (
        <div className="space-y-2 rounded-md border border-ok/40 bg-ok/10 p-3" data-testid="render-result">
          <p className="font-medium text-ok">Rendered {basename(result.path)}</p>
          <p className="break-all font-mono text-xs">{result.path}</p>
          <p className="text-xs text-muted">{formatDuration(result.durationS)}{result.loudnessLufs != null && ` · ${result.loudnessLufs.toFixed(1)} LUFS`}{result.srtPath && " · subtitles saved next to it (.srt)"} · watch it through before posting</p>
          {result.warnings.map((w) => <p key={w} className="text-xs text-warn">{w}</p>)}
          {inDesktopApp && <video src={mediaUrl(result.path)!} controls className="max-h-80 rounded" />}
        </div>
      )}

      {board && (
        <ol className={`grid grid-cols-2 gap-3 xl:grid-cols-3 ${current ? "" : "opacity-50"}`}>
          {board.beats.map((b, i) => (
            <li key={i}>
              <button className="block w-full rounded-md border border-line p-2 text-left hover:border-accent" onClick={() => onJump(timeline.toSrc(b.startS))} title="Go to this line">
                {board.stills[i] && <img src={`data:image/jpeg;base64,${board.stills[i]}`} alt="" className="mb-2 w-full rounded" />}
                <span className="flex flex-wrap items-center gap-1 text-xs text-muted">{formatDuration(b.startS)}{b.notes.map((n) => <Badge key={n} tone="accent">{n}</Badge>)}</span>
                <span className="mt-1 block text-xs">{b.line}</span>
              </button>
            </li>
          ))}
        </ol>
      )}

      {confirm && (
        <ConfirmDialog title="Render this edit?" confirmLabel="Render" onConfirm={render} onCancel={() => setConfirm(false)}>
          <p>Makes a new {FORMATS[doc.look.format].label} video, {formatDuration(timeline.durationS)} long, in <code className="font-mono text-xs">{basename(root)}/_edits/{stem}/</code>.</p>
          <p className="text-muted">The original clip is only read, and earlier renders are kept.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
