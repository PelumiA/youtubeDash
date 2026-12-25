/**
 * Typed bridge to the Rust commands. Outside the desktop shell (plain `npm run dev` in a
 * browser) calls are routed to an in-memory demo backend so the UI can still be explored.
 */
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { BatchSummary, MediaFile, MoveOp, ScanResult } from "../library/types";
import type { ClipSection, CutAnalysis, ExportResult } from "../library/sections";
import type { AiCritique } from "../thumbnails/score";
import type { Suggestion } from "../ideas/taxonomy";
import type { RenderPlan, RenderResult, SpeechStatus, Transcript } from "../editor/types";
import { demoInvoke } from "./demoBackend";

export interface DashboardSummary {
  filesIndexed: number;
  batchesApplied: number;
  ideasInInbox: number;
  projectsActive: number;
  recentBatches: BatchSummary[];
}

export interface Project {
  id: number;
  title: string;
  slug: string;
  category: string | null;
  status: string;
  createdAt: string;
  folderPath: string | null;
  winnerThumbnailId: number | null;
  thumbnailCount: number;
  bestScore: number | null;
  lastTestedAt: string | null;
}

export interface ThumbnailRow {
  id: number;
  projectId: number;
  path: string;
  label: string;
  platform: "youtube" | "instagram";
  fileHash: string | null;
  scoreTotal: number | null;
  breakdownJson: string | null;
  createdAt: string;
}

export type IdeaStatus = "inbox" | "project" | "archived";

export interface Idea {
  id: number;
  title: string | null;
  rawText: string | null;
  ocrText: string | null;
  category: string | null;
  tags: string[];
  hasImage: boolean;
  source: "text" | "image" | "clipboard";
  status: IdeaStatus;
  projectId: number | null;
  projectFolder: string | null;
  suggestion: Suggestion | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface IdeaPatch {
  title?: string;
  rawText?: string;
  ocrText?: string;
  category?: string;
  tags?: string[];
  suggestion?: Suggestion;
}

export interface ScaffoldRequest {
  ideaId: number;
  projectsDir: string;
  title: string;
  category: string;
  tags: string[];
  date: string;
  footer: string;
}

export interface ScaffoldPlan {
  folder: string;
  /** Relative to `folder`; folders end in "/". */
  entries: string[];
  brief: string;
  script: string;
}

export interface SectionHit {
  id: number;
  mediaFileId: number;
  label: string;
  startS: number;
  endS: number;
  filePath: string;
}

export interface SearchResults {
  files: MediaFile[];
  sections: SectionHit[];
  projects: Project[];
  ideas: Idea[];
}

export interface StarterFolder {
  name: string;
  status: "missing" | "exists" | "created";
}

export type AiProviderId = "anthropic" | "openrouter";

export interface AiProviderStatus {
  id: AiProviderId;
  label: string;
  configured: boolean;
  source: "env" | "keychain" | null;
  /** Environment variable that overrides the stored key. */
  envVar: string;
}

export interface AiStatus {
  /** The provider in use and whether it has a key. */
  provider: AiProviderId;
  providerLabel: string;
  configured: boolean;
  source: "env" | "keychain" | null;
  model: string;
  providers: AiProviderStatus[];
}

export const inDesktopApp = isTauri();

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return inDesktopApp ? invoke<T>(cmd, args) : demoInvoke<T>(cmd, args ?? {});
}

export const api = {
  scanFolder: (root: string) => call<ScanResult>("scan_folder", { root }),
  listInventory: (root: string) => call<MediaFile[]>("list_inventory", { root }),
  listDirNames: (dirs: string[]) => call<Record<string, string[]>>("list_dir_names", { dirs }),
  applyMoves: (ops: MoveOp[]) => call<string>("apply_moves", { ops }),
  undoBatch: (batchId: string) => call<number>("undo_batch", { batchId }),
  listBatches: () => call<BatchSummary[]>("list_batches"),
  setTags: (fileId: number, tags: string[]) => call<void>("set_tags", { fileId, tags }),
  previewArchive: (root: string, paths: string[]) => call<string[]>("preview_archive", { root, paths }),
  archiveFiles: (root: string, fileIds: number[]) => call<string>("archive_files", { root, fileIds }),
  findDuplicates: (root: string) => call<MediaFile[][]>("find_duplicates", { root }),
  dashboardSummary: () => call<DashboardSummary>("dashboard_summary"),
  toolStatus: () => call<{ ffmpeg: string | null; ffprobe: string | null }>("tool_status"),
  listSections: (mediaFileId: number) => call<ClipSection[]>("list_sections", { mediaFileId }),
  sectionCounts: (root: string) => call<Record<string, number>>("section_counts", { root }),
  saveSection: (section: ClipSection) => call<ClipSection>("save_section", { section }),
  /** Returns the archive batch id when an export was moved to `_archive/`. */
  deleteSection: (root: string, sectionId: number) => call<string | null>("delete_section", { root, sectionId }),
  analyzeClip: (path: string, opts: { noiseDb: number; minSilenceS: number; scenes: boolean; sceneThreshold: number }) =>
    call<CutAnalysis>("analyze_clip", { path, ...opts }),
  clipKeyframes: (path: string) => call<number[]>("clip_keyframes", { path }),
  exportSections: (root: string, mediaFileId: number, sectionIds: number[]) =>
    call<ExportResult[]>("export_sections", { root, mediaFileId, sectionIds }),
  listProjects: () => call<Project[]>("list_projects"),
  createProject: (title: string) => call<Project>("create_project", { title }),
  listThumbnails: (projectId: number) => call<ThumbnailRow[]>("list_thumbnails", { projectId }),
  addThumbnails: (projectId: number, paths: string[], platform: string) => call<ThumbnailRow[]>("add_thumbnails", { projectId, paths, platform }),
  readThumbnail: (thumbnailId: number) => call<ArrayBuffer>("read_thumbnail", { thumbnailId }),
  saveThumbnailScore: (thumbnailId: number, platform: string, scoreTotal: number, breakdownJson: string) =>
    call<void>("save_thumbnail_score", { thumbnailId, platform, scoreTotal, breakdownJson }),
  renameThumbnail: (thumbnailId: number, label: string) => call<void>("rename_thumbnail", { thumbnailId, label }),
  removeThumbnail: (thumbnailId: number) => call<void>("remove_thumbnail", { thumbnailId }),
  setWinner: (projectId: number, thumbnailId: number | null) => call<void>("set_winner", { projectId, thumbnailId }),
  getSetting: (key: string) => call<string | null>("get_setting", { key }),
  setSetting: (key: string, value: string) => call<void>("set_setting", { key, value }),
  aiStatus: () => call<AiStatus>("ai_status"),
  /** `model` is the OpenRouter model id; pass null to keep the saved one. */
  setAiProvider: (provider: AiProviderId, model: string | null) => call<AiStatus>("set_ai_provider", { provider, model }),
  setApiKey: (provider: AiProviderId, key: string) => call<AiStatus>("set_api_key", { provider, key }),
  clearApiKey: (provider: AiProviderId) => call<AiStatus>("clear_api_key", { provider }),
  critiqueThumbnail: (thumbnailId: number, imageBase64: string, platform: string, title: string) =>
    call<AiCritique>("critique_thumbnail", { thumbnailId, imageBase64, platform, title }),
  captureIdea: (rawText: string, ocrText: string | null, imageBase64: string | null, source: Idea["source"]) =>
    call<Idea>("capture_idea", { rawText, ocrText, imageBase64, source }),
  listIdeas: (query: string, status: IdeaStatus | null = null) => call<Idea[]>("list_ideas", { query, status }),
  updateIdea: (ideaId: number, patch: IdeaPatch) => call<Idea>("update_idea", { ideaId, patch }),
  setIdeaStatus: (ideaId: number, status: "inbox" | "archived") => call<Idea>("set_idea_status", { ideaId, status }),
  readIdeaImage: (ideaId: number) => call<ArrayBuffer>("read_idea_image", { ideaId }),
  categorizeIdea: (ideaId: number, taxonomy: string[]) => call<Idea>("categorize_idea", { ideaId, taxonomy }),
  previewScaffold: (request: ScaffoldRequest) => call<ScaffoldPlan>("preview_scaffold", { request }),
  scaffoldIdea: (request: ScaffoldRequest) => call<Project>("scaffold_idea", { request }),
  searchAll: (query: string) => call<SearchResults>("search_all", { query }),
  planStarterFolders: (root: string, names: string[]) => call<StarterFolder[]>("plan_starter_folders", { root, names }),
  createStarterFolders: (root: string, names: string[]) => call<StarterFolder[]>("create_starter_folders", { root, names }),
  speechStatus: () => call<SpeechStatus>("speech_status"),
  setSpeechModel: (path: string) => call<void>("set_speech_model", { path }),
  downloadSpeechModel: (id: string) => call<void>("download_speech_model", { id }),
  loadEdit: (mediaFileId: number) => call<string | null>("load_edit", { mediaFileId }),
  saveEdit: (mediaFileId: number, docJson: string) => call<void>("save_edit", { mediaFileId, docJson }),
  transcribeClip: (mediaFileId: number) => call<Transcript>("transcribe_clip", { mediaFileId }),
  /** Path of a small preview copy the webview can play. */
  clipProxy: (mediaFileId: number) => call<string>("clip_proxy", { mediaFileId }),
  /** Base64 JPEGs of the finished video at `times` (seconds in the finished video). */
  editStills: (mediaFileId: number, plan: RenderPlan, times: number[]) => call<string[]>("edit_stills", { mediaFileId, plan, times }),
  renderEdit: (root: string, mediaFileId: number, plan: RenderPlan) => call<RenderResult>("render_edit", { root, mediaFileId, plan }),
  /** Opens the system save dialog; resolves to the saved path, or null if cancelled. */
  saveProjectSummary: (projectId: number, markdown: string) => call<string | null>("save_project_summary", { projectId, markdown }),
};

export async function pickImages(defaultPath?: string): Promise<string[]> {
  if (!inDesktopApp) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    multiple: true,
    defaultPath,
    title: "Choose thumbnail candidates",
    filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }],
  });
  return Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
}

export async function pickModelFile(): Promise<string | null> {
  if (!inDesktopApp) return "C:\\Demo\\ggml-small.en.bin";
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ multiple: false, title: "Choose a whisper.cpp model", filters: [{ name: "Speech model", extensions: ["bin"] }] });
  return typeof picked === "string" ? picked : null;
}

/** Progress (0–1) of the running transcription, download or render. Returns a stop function. */
export async function onEditProgress(fn: (p: number) => void): Promise<() => void> {
  if (!inDesktopApp) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<number>("edit-progress", (e) => fn(e.payload));
}

/** Playable URL for a local file (desktop only; the folder must have been scanned). */
export function mediaUrl(path: string): string | null {
  return inDesktopApp ? convertFileSrc(path) : null;
}

export async function pickFolder(title = "Choose a media folder", demoPath = "C:\\Demo\\Leg Day Shoot"): Promise<string | null> {
  if (!inDesktopApp) return demoPath;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}
