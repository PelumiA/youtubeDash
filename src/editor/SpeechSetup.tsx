import { useEffect, useState } from "react";
import { api, onEditProgress, pickModelFile } from "../db/api";
import { Button, ConfirmDialog } from "../app/ui";
import type { SpeechStatus } from "./types";
import { basename } from "../library/paths";

/** Chooses the on-device speech model. Used in the editor (first run) and in Settings. */
export default function SpeechSetup({ onReady }: { onReady?: () => void }) {
  const [status, setStatus] = useState<SpeechStatus | null>(null);
  const [asking, setAsking] = useState<SpeechStatus["downloads"][number] | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => api.speechStatus().then(setStatus, (e) => setError(String(e)));
  useEffect(() => { refresh(); }, []);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await refresh();
      onReady?.();
    } catch (e) {
      setError(String(e));
    }
  }

  async function download(id: string) {
    setAsking(null);
    setProgress(0);
    const stop = await onEditProgress(setProgress);
    await run(() => api.downloadSpeechModel(id));
    stop();
    setProgress(null);
  }

  if (!status) return <p className="text-sm text-muted">{error ?? "Checking…"}</p>;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted">Speech is turned into text on this computer. Your footage is never uploaded.</p>
      {status.modelPath && <p>Using <code className="font-mono text-xs" title={status.modelPath}>{basename(status.modelPath)}</code></p>}
      {(!status.canTranscribe || !status.canCaption) && (
        <p className="text-warn">This ffmpeg build can't {[!status.canTranscribe && "transcribe speech", !status.canCaption && "draw captions"].filter(Boolean).join(" or ")}. Install a full build of ffmpeg 8 or newer and restart the app.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {status.downloads.map((d) => (
          <Button key={d.id} onClick={() => setAsking(d)} disabled={progress != null}>Download {d.label.toLowerCase()} model ({d.sizeMb} MB)</Button>
        ))}
        <Button onClick={async () => { const p = await pickModelFile(); if (p) await run(() => api.setSpeechModel(p)); }} disabled={progress != null}>Choose a model file…</Button>
      </div>
      {progress != null && <Progress value={progress} label="Downloading" />}
      {error && <p className="text-danger">{error}</p>}
      {asking && (
        <ConfirmDialog title="Download the speech model?" confirmLabel="Download" onConfirm={() => download(asking.id)} onCancel={() => setAsking(null)}>
          <p>{asking.sizeMb} MB from <span className="break-all font-mono text-xs">{asking.url}</span></p>
          <p className="text-muted">It's saved in the app's data folder and used offline from then on. Nothing is sent.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

export function Progress({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex items-center gap-3 text-xs text-muted" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-label={label}>
      <span className="h-1.5 min-w-24 flex-1 overflow-hidden rounded bg-sunken"><span className="block h-full bg-accent transition-all" style={{ width: `${value * 100}%` }} /></span>
      {label} {Math.round(value * 100)}%
    </div>
  );
}
