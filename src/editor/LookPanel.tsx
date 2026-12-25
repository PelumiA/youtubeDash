import type { ReactNode } from "react";
import { SAFE } from "./graphics";
import { FORMATS } from "./timeline";
import { setFormat } from "./document";
import type { CaptionMode, FormatId, Look } from "./types";

const MODES: Array<{ id: CaptionMode; label: string; hint: string }> = [
  { id: "phrase", label: "Phrases", hint: "2–4 words, spoken word in orange (sit-down videos)" },
  { id: "lightup", label: "Light up", hint: "Words brighten as they're said (selfie videos)" },
  { id: "single", label: "One word", hint: "One large word at a time" },
  { id: "off", label: "Off", hint: "No captions" },
];
const field = "rounded-md border border-line bg-panel px-2 py-1.5 text-sm";

export default function LookPanel({ look, onLook }: { look: Look; onLook: (l: Look) => void }) {
  const cap = (p: Partial<Look["caption"]>) => onLook({ ...look, caption: { ...look.caption, ...p } });
  const safe = SAFE[look.format];
  const low = look.caption.mode !== "off" && look.caption.y > 1 - safe.bottom + 0.005;
  return (
    <div className="space-y-5 text-sm">
      <Section title="Captions">
        <div className="flex flex-wrap gap-1">
          {MODES.map((m) => <button key={m.id} onClick={() => cap({ mode: m.id })} title={m.hint} aria-pressed={look.caption.mode === m.id} className={`rounded px-2.5 py-1 ${look.caption.mode === m.id ? "bg-accent text-accent-ink" : "bg-sunken hover:text-accent"}`}>{m.label}</button>)}
        </div>
        <p className="text-xs text-muted">{MODES.find((m) => m.id === look.caption.mode)!.hint}</p>
        <Slider label="Size" min={40} max={120} step={2} value={look.caption.size} onChange={(size) => cap({ size })} />
        <Slider label="Height" min={0.2} max={0.92} step={0.01} value={look.caption.y} onChange={(y) => cap({ y })} />
        {low && <p className="text-xs text-warn">This low, Instagram's buttons and caption can cover the text.</p>}
        {look.caption.mode !== "single" && <Slider label="Words at once" min={2} max={6} step={1} value={look.caption.maxWords} onChange={(maxWords) => cap({ maxWords })} />}
        <Check label="Dark panel behind captions (for busy footage)" checked={look.caption.box} onChange={(box) => cap({ box })} />
      </Section>
      <Section title="Hook on the first frame">
        <input className={`${field} w-full`} value={look.hook.text} placeholder="You are *not the problem*" aria-label="Hook text" onChange={(e) => onLook({ ...look, hook: { ...look.hook, text: e.target.value } })} />
        <p className="text-xs text-muted">Put *stars* around the key phrase to make it orange.</p>
        <Slider label="Seconds" min={1} max={60} step={0.5} value={look.hook.seconds} onChange={(seconds) => onLook({ ...look, hook: { ...look.hook, seconds } })} />
        <Slider label="Height" min={0.03} max={0.6} step={0.01} value={look.hook.y} onChange={(y) => onLook({ ...look, hook: { ...look.hook, y } })} />
      </Section>
      <Section title="Call to action, held to the end">
        <input className={`${field} w-full`} value={look.cta.text} placeholder="No call to action" aria-label="Call to action text" onChange={(e) => onLook({ ...look, cta: { ...look.cta, text: e.target.value } })} />
        <Slider label="Seconds" min={1} max={15} step={0.5} value={look.cta.seconds} onChange={(seconds) => onLook({ ...look, cta: { ...look.cta, seconds } })} />
      </Section>
      <Section title="Picture and sound">
        <label className="flex items-center gap-3"><span className="w-24 text-xs text-muted">Shape</span>
          <select className={field} value={look.format} onChange={(e) => onLook(setFormat(look, e.target.value as FormatId))} aria-label="Shape">
            {(Object.keys(FORMATS) as FormatId[]).map((f) => <option key={f} value={f}>{FORMATS[f].label}</option>)}
          </select>
        </label>
        <Slider label="Crop left/right" min={0} max={1} step={0.01} value={look.focusX} onChange={(focusX) => onLook({ ...look, focusX })} />
        <Slider label="Crop up/down" min={0} max={1} step={0.01} value={look.focusY} onChange={(focusY) => onLook({ ...look, focusY })} />
        <Check label="Punch in on alternate cuts (hides jump cuts)" checked={look.punch} onChange={(punch) => onLook({ ...look, punch })} />
        <Check label="Even out loudness to −14 LUFS" checked={look.normalize} onChange={(normalize) => onLook({ ...look, normalize })} />
        <p className="text-xs text-muted">Music is left out on purpose: add a trending or licensed track when you post.</p>
      </Section>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-2"><h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>{children}</section>
);
const Slider = ({ label, value, onChange, ...r }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) => (
  <label className="flex items-center gap-3"><span className="w-24 text-xs text-muted">{label}</span>
    <input type="range" className="flex-1" value={value} onChange={(e) => onChange(Number(e.target.value))} {...r} />
    <span className="w-10 text-right text-xs tabular-nums text-muted">{r.max <= 1 ? `${Math.round(value * 100)}%` : value}</span>
  </label>
);
const Check = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) => (
  <label className="flex items-center gap-2"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);
