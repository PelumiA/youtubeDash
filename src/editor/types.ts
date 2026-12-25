/** Shapes shared by the ad editor. Times are seconds in the source clip unless noted. */

export interface ClipProbe {
  durationS: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  hdr: boolean;
}

export interface HeardWord {
  startS: number;
  endS: number;
  text: string;
}

export interface Transcript {
  probe: ClipProbe;
  words: HeardWord[];
  /** Loudness in dBFS, one value per 10 ms. */
  envelope: number[];
}

export interface Word extends HeardWord {
  id: number;
  /** Removed from the video. */
  cut?: boolean;
  /** Spoken, but not shown in captions. */
  hide?: boolean;
  /** Emphasised: stays orange and larger. */
  star?: boolean;
  /** A voiced sound the transcriber gave no word for: often an "um", sometimes a breath. */
  sound?: boolean;
}

export type FormatId = "9x16" | "4x5" | "1x1" | "16x9";
export type CaptionMode = "phrase" | "lightup" | "single" | "off";
export type OverlayMode = "full" | "fit" | "top";

export interface Broll {
  id: number;
  mediaFileId: number;
  mode: OverlayMode;
  /** Word ids, so B-roll stays on its line when the cut changes. */
  fromWord: number;
  toWord: number;
}

export interface Look {
  format: FormatId;
  focusX: number;
  focusY: number;
  punch: boolean;
  tighten: boolean;
  maxPauseS: number;
  normalize: boolean;
  caption: { mode: CaptionMode; size: number; y: number; maxWords: number; box: boolean };
  hook: { text: string; seconds: number; y: number };
  cta: { text: string; seconds: number };
}

export interface EditDoc {
  v: 1;
  probe: ClipProbe;
  envelope: number[];
  words: Word[];
  /** Pauses the user wants to keep: the id of the word before each (-1 = clip start). */
  keptPauses: number[];
  look: Look;
  broll: Broll[];
}

export interface Keep {
  startF: number;
  endF: number;
  zoom: boolean;
}

export interface RenderPlan {
  width: number;
  height: number;
  fps: number;
  keep: Keep[];
  ass: string;
  srt: string;
  overlays: Array<{ mediaFileId: number; startS: number; endS: number; mode: OverlayMode }>;
  focusX: number;
  focusY: number;
  normalize: boolean;
  label: string;
}

export interface RenderResult {
  path: string;
  srtPath: string | null;
  durationS: number;
  loudnessLufs: number | null;
  warnings: string[];
}

export interface SpeechStatus {
  modelPath: string | null;
  canTranscribe: boolean;
  canCaption: boolean;
  downloads: Array<{ id: string; label: string; sizeMb: number; url: string }>;
}
