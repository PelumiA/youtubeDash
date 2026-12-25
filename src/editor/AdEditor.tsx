import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl, onEditProgress } from "../db/api";
import { Badge, Button, ConfirmDialog, Panel, formatDuration } from "../app/ui";
import { SETTINGS, getJson, setJson } from "../app/settings";
import type { MediaFile } from "../library/types";
import BrollPanel from "./BrollPanel";
import { applyVocab, DEFAULT_VOCAB, norm, type VocabRule } from "./cleanup";
import { newDoc, parseDoc } from "./document";
import { layoutShapes } from "./graphics";
import LookPanel from "./LookPanel";
import { renderPlan } from "./plan";
import Preview, { type PreviewHandle } from "./Preview";
import SpeechSetup, { Progress } from "./SpeechSetup";
import StoryboardPanel from "./StoryboardPanel";
import { brollWindows, buildTimeline } from "./timeline";
import TranscriptPanel from "./TranscriptPanel";
import type { EditDoc, Look, SpeechStatus } from "./types";

type Tab = "words" | "look" | "broll" | "board";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "words", label: "1. Words and cuts" }, { id: "look", label: "2. Captions and look" }, { id: "broll", label: "3. B-roll" }, { id: "board", label: "4. Storyboard and render" },
];

/** Turns one talking clip into a finished ad. The source file is only ever read. */
export default function AdEditor({ file, files, root, onBack }: { file: MediaFile; files: MediaFile[]; root: string; onBack: () => void }) {
  const [doc, setDoc] = useState<EditDoc | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [speech, setSpeech] = useState<SpeechStatus | null>(null);
  const [vocab, setVocab] = useState<VocabRule[]>(DEFAULT_VOCAB);
  const [tab, setTab] = useState<Tab>("words");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [redo, setRedo] = useState(false);
  const [srcTime, setSrcTime] = useState(0);
  const [src, setSrc] = useState<string | null>(() => mediaUrl(file.path));
  const triedProxy = useRef(false);
  const preview = useRef<PreviewHandle>(null);
  const past = useRef<EditDoc[]>([]);
  const unsaved = useRef<EditDoc | null>(null);

  useEffect(() => {
    (async () => {
      const [saved, status, rules] = await Promise.all([api.loadEdit(file.id), api.speechStatus(), getJson<VocabRule[]>(SETTINGS.editorVocab, DEFAULT_VOCAB)]);
      setDoc(parseDoc(saved));
      setSpeech(status);
      setVocab(rules);
      setLoaded(true);
    })().catch((e) => setError(String(e)));
  }, [file.id]);

  // Autosave shortly after each change, and on leaving.
  const flush = useCallback(() => {
    const d = unsaved.current;
    unsaved.current = null;
    if (d) api.saveEdit(file.id, JSON.stringify(d)).catch((e) => setError(`Your edit could not be saved: ${e}`));
  }, [file.id]);
  useEffect(() => {
    if (!unsaved.current) return;
    const id = setTimeout(flush, 500);
    return () => clearTimeout(id);
  }, [doc, flush]);
  useEffect(() => flush, [flush]);

  const put = useCallback((d: EditDoc) => { unsaved.current = d; setDoc(d); }, []);
  const latest = useRef(doc);
  latest.current = doc;
  const change = useCallback((fn: (d: EditDoc) => EditDoc) => {
    if (!latest.current) return;
    past.current = [...past.current.slice(-99), latest.current];
    latest.current = fn(latest.current);
    put(latest.current);
  }, [put]);
  const undo = useCallback(() => { const d = past.current.pop(); if (d) put(d); }, [put]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && tag !== "INPUT" && tag !== "TEXTAREA") { e.preventDefault(); undo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);

  async function transcribe() {
    setRedo(false);
    setError(null);
    setProgress(0);
    const stop = await onEditProgress(setProgress);
    try {
      const t = await api.transcribeClip(file.id);
      if (!t.words.length) throw new Error("No speech was found in this clip.");
      const look = latest.current?.look ?? (await getJson<Look | undefined>(SETTINGS.editorLook, undefined));
      past.current = [];
      put(newDoc(t, vocab, look));
      setTab("words");
    } catch (e) {
      setError(String(e));
    } finally {
      stop();
      setProgress(null);
    }
  }

  // iPhone HEVC/HDR often can't play in the app window: fall back to a small copy.
  async function useProxy() {
    if (triedProxy.current) return;
    triedProxy.current = true;
    setSrc(null);
    try {
      setSrc(mediaUrl(await api.clipProxy(file.id)));
    } catch (e) {
      setError(String(e));
    }
  }

  function addVocab(heard: string, write: string) {
    const rule = { heard: norm(heard), write: write.replace(/[.,!?;:…]+$/, "") };
    if (!rule.heard || !rule.write) return;
    const next = [...vocab.filter((v) => v.heard !== rule.heard), rule];
    setVocab(next);
    setJson(SETTINGS.editorVocab, next).catch((e) => setError(String(e)));
    change((d) => ({ ...d, words: applyVocab(d.words, [rule]) }));
  }

  const view = useMemo(() => {
    if (!doc) return null;
    const timeline = buildTimeline(doc);
    return { timeline, shapes: layoutShapes(timeline, doc.look), broll: brollWindows(doc, timeline), plan: renderPlan(doc, timeline) };
  }, [doc]);

  const setLook = (look: Look) => {
    change((d) => ({ ...d, look }));
    // The next ad starts from this look; its hook is its own.
    setJson(SETTINGS.editorLook, { ...look, hook: { ...look.hook, text: "" } }).catch(() => {});
  };

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <button onClick={onBack} className="text-xs text-muted hover:text-ink">← Back to library</button>
          <h1 className="truncate text-xl font-semibold" title={file.path}>{file.filename}</h1>
          <p className="text-xs text-muted">{view ? `${formatDuration(doc!.probe.durationS)} → ${formatDuration(view.timeline.durationS)}` : formatDuration(file.durationS)} · the original is never changed · edits save automatically</p>
        </div>
        {doc && (
          <div className="flex gap-2">
            <Button variant="ghost" onClick={undo} disabled={!past.current.length}>Undo</Button>
            <Button onClick={() => setRedo(true)} disabled={progress != null}>Transcribe again…</Button>
          </div>
        )}
      </div>
      {error && <div className="whitespace-pre-wrap rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}
      {progress != null && <Progress value={progress} label="Listening" />}

      {loaded && !doc && (
        <Panel title="Turn this clip into an ad">
          <div className="space-y-4 p-4 text-sm">
            <p>The clip is transcribed on this computer, then ums, stumbles and dead air are marked for cutting and captions are laid out in the Groovy Gains look. You check everything before it renders.</p>
            {speech?.modelPath && speech.canTranscribe
              ? <Button variant="primary" onClick={transcribe} disabled={progress != null}>{progress != null ? "Transcribing…" : "Transcribe and clean up"}</Button>
              : <SpeechSetup onReady={() => api.speechStatus().then(setSpeech)} />}
          </div>
        </Panel>
      )}

      {doc && view && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(260px,2fr)_3fr]">
          <div className="lg:sticky lg:top-4">
            <Preview ref={preview} src={src} onUnplayable={useProxy} timeline={view.timeline} shapes={view.shapes} look={doc.look} broll={view.broll} files={files} onTime={setSrcTime} />
          </div>
          <Panel>
            <div className="flex flex-wrap gap-1 border-b border-line px-2" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.id ? "border-accent font-medium" : "border-transparent text-muted hover:text-ink"}`}>
                  {t.label}{t.id === "broll" && doc.broll.length > 0 && <> <Badge>{doc.broll.length}</Badge></>}
                </button>
              ))}
            </div>
            <div className="p-4">
              {tab === "words" && (
                <TranscriptPanel
                  doc={doc} change={change} srcTime={srcTime} seek={(s, play) => preview.current?.seek(s, play)} onVocab={addVocab}
                  onBroll={(fromWord, toWord) => {
                    const first = files.find((f) => f.kind === "photo") ?? files.find((f) => f.kind === "video" && f.id !== file.id);
                    if (!first) return setError("Add photos or clips to this media folder first, then rescan.");
                    change((d) => ({ ...d, broll: [...d.broll, { id: Math.max(0, ...d.broll.map((b) => b.id)) + 1, mediaFileId: first.id, mode: "fit", fromWord, toWord }] }));
                    setTab("broll");
                  }}
                />
              )}
              {tab === "look" && <LookPanel look={doc.look} onLook={setLook} />}
              {tab === "broll" && <BrollPanel doc={doc} files={files} onChange={(broll) => change((d) => ({ ...d, broll }))} />}
              {/* Stays mounted so a render keeps its progress when you look at another tab. */}
              <div hidden={tab !== "board"}><StoryboardPanel doc={doc} timeline={view.timeline} plan={view.plan} file={file} root={root} change={change} onJump={(s) => { setTab("words"); preview.current?.seek(s); }} /></div>
            </div>
          </Panel>
        </div>
      )}

      {redo && (
        <ConfirmDialog title="Transcribe again?" confirmLabel="Start over" onConfirm={transcribe} onCancel={() => setRedo(false)}>
          <p>Your cuts, wording fixes and B-roll for this clip are replaced. The caption look is kept.</p>
          <p className="text-muted">The clip and finished renders aren't touched.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
