import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { mediaUrl } from "../db/api";
import { Button, formatDuration } from "../app/ui";
import type { MediaFile } from "../library/types";
import { BASELINE, BRAND, FONTS, type Shape } from "./graphics";
import { FORMATS, type Timeline, type brollWindows } from "./timeline";
import type { Look } from "./types";
import "./fonts.css";

export interface PreviewHandle {
  /** Seek to a time in the source clip. */
  seek: (srcS: number, play?: boolean) => void;
}

interface Props {
  src: string | null;
  onUnplayable: () => void;
  timeline: Timeline;
  shapes: Shape[];
  look: Look;
  broll: ReturnType<typeof brollWindows>;
  files: MediaFile[];
  onTime: (srcS: number) => void;
}

/** Plays the source clip but skips everything that's cut, with captions drawn on top. */
const Preview = forwardRef<PreviewHandle, Props>(function Preview({ src, onUnplayable, timeline: tl, shapes, look, broll, files, onTime }, ref) {
  const video = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const live = useRef({ tl, onTime });
  live.current = { tl, onTime };
  const { w: W, h: H } = FORMATS[look.format];

  const seek = (srcS: number, play = false) => {
    setT(srcS);
    onTime(srcS);
    if (!video.current) return;
    video.current.currentTime = srcS;
    if (play) video.current.play().catch(() => {});
  };
  useImperativeHandle(ref, () => ({ seek }));

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v && !v.seeking) {
        const { tl, onTime } = live.current;
        const f = v.currentTime * tl.fps;
        const i = tl.keep.findIndex((k) => f < k.endF - 0.5);
        if (i < 0) { v.pause(); }
        else if (f < tl.keep[i].startF - 1) v.currentTime = tl.keep[i].startF / tl.fps;
        setT(v.currentTime);
        onTime(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const out = tl.toOut(t);
  const zoom = tl.keep.find((k) => t * tl.fps < k.endF)?.zoom ?? false;
  const roll = [...broll].reverse().find((b) => out >= b.startS && out < b.endS);
  const rollFile = roll && files.find((f) => f.id === roll.mediaFileId);

  function toggle() {
    const v = video.current;
    if (!v) return;
    if (!v.paused) return v.pause();
    if (out >= tl.durationS - 0.1) seek(tl.toSrc(0));
    v.play().catch(() => {});
  }

  return (
    <div className="space-y-2">
      <div className="relative mx-auto overflow-hidden rounded-lg bg-black" style={{ aspectRatio: `${W}/${H}`, maxHeight: "62vh" }}>
        {src ? (
          <video
            ref={video} src={src} className="absolute inset-0 h-full w-full object-cover" playsInline onClick={toggle}
            style={{ objectPosition: `${look.focusX * 100}% ${look.focusY * 100}%`, transform: zoom ? "scale(1.12)" : undefined, transformOrigin: "50% 30%" }}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={onUnplayable}
            onLoadedMetadata={(e) => { if (!e.currentTarget.videoWidth) onUnplayable(); else e.currentTarget.currentTime = t || tl.toSrc(0); }}
          />
        ) : (
          <div className="absolute inset-0 flex items-end justify-center p-4 text-center text-xs text-white/60">Preparing preview…</div>
        )}
        {roll && rollFile && <BrollView file={rollFile} mode={roll.mode} at={out - roll.startS} />}
        <svg viewBox={`0 0 ${W} ${H}`} className="pointer-events-none absolute inset-0 h-full w-full">
          {shapes.filter((s) => out >= s.startS && out < s.endS).sort((a, b) => Number(a.kind === "text") - Number(b.kind === "text")).map((s, i) =>
            s.kind === "pill" ? (
              <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} rx={Math.min(s.r, s.h / 2)} fill={s.color} fillOpacity={s.opacity} />
            ) : (
              <text key={i} x={s.cx} y={s.cy + BASELINE * s.size * Math.max(...s.runs.map((r) => r.scale))} textAnchor="middle" fontFamily={FONTS[s.font]} fontSize={s.size} stroke={BRAND.dark} strokeWidth={s.outline * 2} strokeLinejoin="round" style={{ whiteSpace: "pre", paintOrder: "stroke" }}>
                {s.runs.map((r, k) => <tspan key={k} fill={r.color} fontSize={s.size * r.scale}>{r.text}</tspan>)}
              </text>
            ),
          )}
        </svg>
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={toggle} disabled={!src} aria-label={playing ? "Pause" : "Play"}>{playing ? "❚❚" : "▶"}</Button>
        <input type="range" className="min-w-0 flex-1" min={0} max={tl.durationS || 1} step={0.01} value={Math.min(out, tl.durationS)} onChange={(e) => seek(tl.toSrc(Number(e.target.value)))} aria-label="Position in the finished ad" />
        <span className="text-xs tabular-nums text-muted">{formatDuration(out)} / {formatDuration(tl.durationS)}</span>
      </div>
    </div>
  );
});
export default Preview;

function BrollView({ file, mode, at }: { file: MediaFile; mode: string; at: number }) {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (v.current && Math.abs(v.current.currentTime - at) > 0.3) v.current.currentTime = at;
  }, [at]);
  const url = mediaUrl(file.path);
  const cls = mode === "full" ? "inset-0 h-full w-full object-cover" : mode === "top" ? "inset-x-0 top-0 h-1/2 w-full object-cover" : "inset-x-0 top-[40%] max-h-[60%] w-full -translate-y-1/2 object-contain";
  if (!url) return <div className={`absolute flex items-center justify-center bg-sunken text-xs text-muted ${cls} min-h-24`}>{file.filename}</div>;
  return file.kind === "video" ? <video ref={v} src={url} muted playsInline className={`absolute ${cls}`} /> : <img src={url} alt="" className={`absolute ${cls}`} />;
}
