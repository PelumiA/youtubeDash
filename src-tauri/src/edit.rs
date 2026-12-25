//! Ad editor: local transcription (ffmpeg's built-in whisper filter), a loudness envelope for
//! finding pauses, and rendering. The frontend decides what to keep and lays out the captions;
//! this module only executes that plan. Source clips are only ever read. Renders are new,
//! versioned files in `<root>/_edits/<clip>/`, written under a temp name first.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::scan::EDITS_DIR;
use crate::tools;

/// Envelope resolution: one loudness value per 10 ms.
pub const ENVELOPE_STEP_S: f64 = 0.01;
/// Audio is held in memory while cutting; longer clips should be split into sections first.
pub const MAX_CLIP_S: f64 = 30.0 * 60.0;
const MIX_RATE: usize = 48_000;
const LOUDNESS_TARGET: f64 = -14.0;

const FONTS: &[(&str, &[u8])] = &[
    ("ArchivoCaption-Bold.ttf", include_bytes!("../../src/editor/fonts/ArchivoCaption-Bold.ttf")),
    ("ArchivoHeadline-Black.ttf", include_bytes!("../../src/editor/fonts/ArchivoHeadline-Black.ttf")),
];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClipProbe {
    pub duration_s: f64,
    pub fps: f64,
    pub has_video: bool,
    pub has_audio: bool,
    /// HLG or PQ footage (iPhone default). Rendered down to SDR.
    pub hdr: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HeardWord {
    pub start_s: f64,
    pub end_s: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub probe: ClipProbe,
    pub words: Vec<HeardWord>,
    /// dBFS per `ENVELOPE_STEP_S`.
    pub envelope: Vec<f32>,
}

/// A kept range in source frames at the render frame rate, end exclusive.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keep {
    pub start_f: u64,
    pub end_f: u64,
    #[serde(default)]
    pub zoom: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum OverlayMode {
    /// Fills the frame.
    Full,
    /// Whole picture visible, across the width of the frame.
    Fit,
    /// Covers the top half; the speaker stays visible below.
    Top,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayPlan {
    pub media_file_id: i64,
    /// Seconds in the finished video.
    pub start_s: f64,
    pub end_s: f64,
    pub mode: OverlayMode,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPlan {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub keep: Vec<Keep>,
    pub ass: String,
    pub srt: String,
    pub overlays: Vec<OverlayPlan>,
    pub focus_x: f64,
    pub focus_y: f64,
    pub normalize: bool,
    /// Goes into the file name, e.g. `9x16`.
    pub label: String,
}

/// An overlay with its file resolved from the library index.
pub struct OverlayFile {
    pub path: PathBuf,
    pub is_photo: bool,
    pub hdr: bool,
    pub plan: OverlayPlan,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderResult {
    pub path: String,
    pub srt_path: Option<String>,
    pub duration_s: f64,
    pub loudness_lufs: Option<f64>,
    /// Problems found when the finished file was checked.
    pub warnings: Vec<String>,
}

// ---------- storage ----------

pub fn load(conn: &Connection, media_file_id: i64) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT doc_json FROM clip_edits WHERE media_file_id = ?1", params![media_file_id], |r| r.get(0)).optional()
}

pub fn save(conn: &Connection, media_file_id: i64, doc_json: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO clip_edits (media_file_id, doc_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(media_file_id) DO UPDATE SET doc_json = excluded.doc_json, updated_at = excluded.updated_at",
        params![media_file_id, doc_json, crate::db::now()],
    )?;
    Ok(())
}

// ---------- ffmpeg helpers ----------

fn ffmpeg() -> Result<&'static Path, String> {
    tools::ffmpeg().ok_or_else(|| "ffmpeg was not found. Install it and restart the app.".into())
}

/// True if this ffmpeg build has a filter (whisper and ass are optional at build time).
pub fn has_filter(name: &str) -> bool {
    let Some(ff) = tools::ffmpeg() else { return false };
    tools::command(ff)
        .args(["-hide_banner", "-filters"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).lines().any(|l| l.split_whitespace().nth(1) == Some(name)))
        .unwrap_or(false)
}

fn need_filter(name: &str, what: &str) -> Result<(), String> {
    if has_filter(name) {
        return Ok(());
    }
    let hint = if cfg!(target_os = "macos") { "brew install ffmpeg-full" } else { "winget install Gyan.FFmpeg" };
    Err(format!("This ffmpeg build can't {what} (it has no \"{name}\" filter). Install a full build of ffmpeg 8 or newer ({hint}) and restart the app."))
}

fn last_error(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(3)..].join(" / ")
}

/// Escapes a value for use inside a filter option: once for the option parser, once for the
/// filtergraph parser. Handles Windows drive colons and apostrophes in folder names.
pub fn escape_filter_value(v: &str) -> String {
    let esc = |s: &str, special: &str| {
        let mut out = String::new();
        for c in s.chars() {
            if special.contains(c) {
                out.push('\\');
            }
            out.push(c);
        }
        out
    };
    esc(&esc(&v.replace('\\', "/"), "\\':"), "\\'[],;")
}

pub fn probe(path: &Path) -> Result<ClipProbe, String> {
    let ffprobe = tools::ffprobe().ok_or("ffprobe was not found. Install ffmpeg and restart the app.")?;
    let out = tools::command(ffprobe)
        .args(["-v", "error", "-show_entries", "format=duration:stream=codec_type,avg_frame_rate,color_transfer:stream_disposition=attached_pic", "-of", "json"])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|_| format!("Could not read {}: {}", path.display(), last_error(&out.stderr)))?;
    let streams = v["streams"].as_array().cloned().unwrap_or_default();
    let video = streams.iter().find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1);
    let fps = video
        .and_then(|s| s["avg_frame_rate"].as_str())
        .and_then(|r| r.split_once('/'))
        .and_then(|(n, d)| Some(n.parse::<f64>().ok()? / d.parse::<f64>().ok()?))
        .filter(|f| f.is_finite() && *f > 0.0)
        .unwrap_or(30.0);
    Ok(ClipProbe {
        duration_s: v["format"]["duration"].as_str().and_then(|d| d.parse().ok()).unwrap_or(0.0),
        fps,
        has_video: video.is_some(),
        has_audio: streams.iter().any(|s| s["codec_type"] == "audio"),
        hdr: video.and_then(|s| s["color_transfer"].as_str()).is_some_and(|t| t == "arib-std-b67" || t == "smpte2084"),
    })
}

/// Decodes the first audio stream to interleaved s16le, aligned so sample 0 is time 0.
fn decode_audio(path: &Path, rate: usize, channels: usize) -> Result<Vec<i16>, String> {
    let out = tools::command(ffmpeg()?)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-vn", "-af", &format!("aresample={rate}:async=1:first_pts=0"), "-ac", &channels.to_string(), "-f", "s16le", "-"])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("Could not read the audio: {}", last_error(&out.stderr)));
    }
    Ok(out.stdout.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect())
}

/// RMS level in dBFS per 10 ms.
pub fn envelope(samples: &[i16], rate: usize) -> Vec<f32> {
    let step = (rate as f64 * ENVELOPE_STEP_S) as usize;
    samples
        .chunks(step.max(1))
        .map(|c| {
            let mean = c.iter().map(|&s| (s as f64 / 32768.0).powi(2)).sum::<f64>() / c.len() as f64;
            ((10.0 * mean.max(1e-9).log10() * 2.0).round() / 2.0) as f32
        })
        .collect()
}

/// Splits the clip into whisper-sized pieces (28 s or less), each cut at the quietest 300 ms
/// between 14 s and 27 s, so a fixed window never slices a word in half.
pub fn chunk_bounds(env: &[f32]) -> Vec<(f64, f64)> {
    let (min, max, win) = (1400usize, 2700usize, 30usize);
    let mut out = Vec::new();
    let mut start = 0usize;
    while env.len() - start > 2800 {
        let best = (start + min..start + max - win)
            .min_by(|&a, &b| {
                let sum = |i: usize| env[i..i + win].iter().sum::<f32>();
                sum(a).total_cmp(&sum(b))
            })
            .map(|i| i + win / 2)
            .unwrap_or(start + max);
        out.push((start as f64 * ENVELOPE_STEP_S, best as f64 * ENVELOPE_STEP_S));
        start = best;
    }
    out.push((start as f64 * ENVELOPE_STEP_S, env.len() as f64 * ENVELOPE_STEP_S));
    out
}

/// One line of the whisper filter's output. It writes JSON but doesn't escape quotes inside
/// the text, so a strict parser would drop lines like `"text":"like, "Come on.""}`.
pub fn parse_whisper_line(line: &str, offset_s: f64) -> Option<HeardWord> {
    let num = |key: &str| -> Option<f64> {
        let rest = &line[line.find(key)? + key.len()..];
        rest.chars().take_while(|c| c.is_ascii_digit() || *c == '-').collect::<String>().parse().ok()
    };
    let start = num("\"start\":")?;
    let end = num("\"end\":")?;
    let from = line.find("\"text\":\"")? + 8;
    let text = line[from..].trim_end().strip_suffix("\"}")?.trim();
    // Non-speech annotations: "[MUSIC]", "(birds chirping)".
    if text.is_empty() || text.starts_with(['[', '(', '*', '♪']) {
        return None;
    }
    Some(HeardWord { start_s: offset_s + start / 1000.0, end_s: offset_s + end.max(start) / 1000.0, text: text.to_string() })
}

/// Drops bracketed notes that whisper spread over several word entries.
fn drop_annotations(words: Vec<(HeardWord, bool)>) -> Vec<HeardWord> {
    words.into_iter().filter(|(_, note)| !note).map(|(w, _)| w).collect()
}

pub fn transcribe(path: &Path, model: &Path, work: &Path, mut progress: impl FnMut(f64)) -> Result<Transcript, String> {
    need_filter("whisper", "transcribe speech")?;
    if !model.is_file() {
        return Err(format!("The speech model is missing: {}", model.display()));
    }
    let probe = probe(path)?;
    if !probe.has_audio {
        return Err("This clip has no audio to transcribe.".into());
    }
    if probe.duration_s > MAX_CLIP_S {
        return Err("Clips over 30 minutes are too long to edit in one piece. Split it into sections first, then edit a section.".into());
    }
    let pcm = decode_audio(path, 16_000, 1)?;
    let env = envelope(&pcm, 16_000);
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let chunks = chunk_bounds(&env);
    let mut words = Vec::new();
    for (i, (start, end)) in chunks.iter().enumerate() {
        let name = format!("chunk{i}");
        let (a, b) = ((start * 16_000.0) as usize, ((end * 16_000.0) as usize).min(pcm.len()));
        write_wav(&work.join(format!("{name}.wav")), &pcm[a..b], 16_000, 1)?;
        let filter = format!(
            "whisper=model={}:language=en:queue=30:max_len=1:use_gpu=false:destination={name}.json:format=json",
            escape_filter_value(&model.to_string_lossy())
        );
        let out = tools::command(ffmpeg()?)
            .current_dir(work)
            .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i", &format!("{name}.wav"), "-af", &filter, "-f", "null", "-"])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("Transcription failed: {}", last_error(&out.stderr)));
        }
        let text = std::fs::read(work.join(format!("{name}.json"))).unwrap_or_default();
        let mut in_note = false;
        let mut heard = Vec::new();
        for line in String::from_utf8_lossy(&text).lines() {
            let opens = line.contains("\"text\":\"[") || line.contains("\"text\":\"(") || line.contains("\"text\":\"*");
            let note = in_note || opens;
            in_note = note && !(line.contains("]") || line.contains(")") || line.trim_end().ends_with("*\"}"));
            if let Some(w) = parse_whisper_line(line, *start) {
                heard.push((w, note));
            }
        }
        words.extend(drop_annotations(heard));
        progress((i + 1) as f64 / chunks.len() as f64);
    }
    Ok(Transcript { probe, words, envelope: env })
}

// ---------- audio cut ----------

fn write_wav(path: &Path, samples: &[i16], rate: u32, channels: u16) -> Result<(), String> {
    let bytes = samples.len() as u32 * 2;
    let mut w = std::io::BufWriter::new(std::fs::File::create(path).map_err(|e| e.to_string())?);
    let mut put = |b: &[u8]| w.write_all(b).map_err(|e| e.to_string());
    put(b"RIFF")?;
    put(&(36 + bytes).to_le_bytes())?;
    put(b"WAVEfmt ")?;
    put(&16u32.to_le_bytes())?;
    put(&1u16.to_le_bytes())?;
    put(&channels.to_le_bytes())?;
    put(&rate.to_le_bytes())?;
    put(&(rate * channels as u32 * 2).to_le_bytes())?;
    put(&(channels * 2).to_le_bytes())?;
    put(&16u16.to_le_bytes())?;
    put(b"data")?;
    put(&bytes.to_le_bytes())?;
    for s in samples {
        put(&s.to_le_bytes())?;
    }
    Ok(())
}

/// Joins the kept ranges sample-accurately, with 5 ms fades at each join so cuts don't click.
/// The result is exactly as long as the kept video frames, so picture and voice can't drift.
pub fn cut_audio(pcm: &[i16], channels: usize, rate: usize, fps: u32, keep: &[Keep]) -> Vec<i16> {
    let at = |f: u64| (f as f64 * rate as f64 / fps as f64).round() as usize;
    let fade = rate / 200;
    let mut out = Vec::new();
    for (i, k) in keep.iter().enumerate() {
        let (a, b) = (at(k.start_f), at(k.end_f));
        let n = b - a;
        let joined_before = i > 0 && keep[i - 1].end_f == k.start_f;
        let joined_after = keep.get(i + 1).is_some_and(|x| x.start_f == k.end_f);
        for j in 0..n {
            let mut g = 1.0f32;
            if !joined_before && j < fade {
                g = j as f32 / fade as f32;
            }
            if !joined_after && n - j <= fade {
                g = g.min((n - j) as f32 / fade as f32);
            }
            for c in 0..channels {
                let s = pcm.get((a + j) * channels + c).copied().unwrap_or(0);
                out.push((s as f32 * g) as i16);
            }
        }
    }
    out
}

/// Integrated loudness etc. as measured by the loudnorm filter; None for silence.
fn measure_loudness(path: &Path) -> Option<serde_json::Value> {
    let out = tools::command(tools::ffmpeg()?)
        .args(["-hide_banner", "-nostdin", "-nostats", "-i"])
        .arg(path)
        .args(["-vn", "-af", &format!("loudnorm=I={LOUDNESS_TARGET}:TP=-1.5:LRA=11:print_format=json"), "-f", "null", "-"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stderr).to_string();
    let v: serde_json::Value = serde_json::from_str(&text[text.rfind('{')?..=text.rfind('}')?]).ok()?;
    v["input_i"].as_str()?.parse::<f64>().ok().filter(|x| x.is_finite())?;
    Some(v)
}

// ---------- filter graph ----------

/// HLG/PQ → SDR BT.709. Without this, iPhone HDR footage renders grey and washed out.
const TO_SDR: &str = ",zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv";

fn cover(w: u32, h: u32, fx: f64, fy: f64) -> String {
    format!("scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos,crop={w}:{h}:(iw-{w})*{:.4}:(ih-{h})*{:.4}", fx.clamp(0.0, 1.0), fy.clamp(0.0, 1.0))
}

/// `between(n,a,b)+…` over output frame ranges.
fn ranges_expr(ranges: &[(u64, u64)]) -> String {
    ranges.iter().map(|(a, b)| format!("between(n,{a},{})", b - 1)).collect::<Vec<_>>().join("+")
}

/// The whole picture pipeline. `still_at` renders one frame of the finished video at that
/// time instead of the full cut; the main input must then already be seeked to it.
fn graph(plan: &RenderPlan, hdr: bool, overlays: &[OverlayFile], still_at: Option<(f64, bool)>) -> String {
    let (w, h, fps) = (plan.width, plan.height, plan.fps);
    let mut g = String::new();
    let sdr = if hdr { TO_SDR } else { "" };
    let framing = cover(w, h, plan.focus_x, plan.focus_y);
    match still_at {
        Some((t, _)) => g += &format!("[0:v:0]{framing}{sdr},format=yuv420p,setsar=1,setpts=PTS-STARTPTS+{t:.4}/TB[cut];\n"),
        None => {
            let keep: Vec<(u64, u64)> = plan.keep.iter().map(|k| (k.start_f, k.end_f)).collect();
            g += &format!("[0:v:0]fps={fps}:start_time=0,select='{}',setpts=N/({fps}*TB),{framing}{sdr},format=yuv420p,setsar=1[cut];\n", ranges_expr(&keep));
        }
    }
    // Punch-in: the same picture slightly larger, anchored above centre to keep the head in frame.
    let mut zoomed = Vec::new();
    let mut at = 0;
    for k in &plan.keep {
        let n = k.end_f - k.start_f;
        if k.zoom {
            zoomed.push((at, at + n));
        }
        at += n;
    }
    let mut last = "cut".to_string();
    let enable = match still_at {
        Some((_, zoom)) => zoom.then(|| "1".to_string()),
        None => (!zoomed.is_empty()).then(|| ranges_expr(&zoomed)),
    };
    if let Some(enable) = enable {
        let (zw, zh) = ((w as f64 * 1.12 / 2.0).round() as u32 * 2, (h as f64 * 1.12 / 2.0).round() as u32 * 2);
        g += &format!("[cut]split[wide][in];\n[in]scale={zw}:{zh}:flags=lanczos,crop={w}:{h}:(iw-{w})/2:(ih-{h})*0.3[close];\n[wide][close]overlay=0:0:enable='{enable}'[punched];\n");
        last = "punched".into();
    }
    for (i, o) in overlays.iter().enumerate() {
        let sdr = if o.hdr { TO_SDR } else { "" };
        let (fit, pos) = match o.plan.mode {
            OverlayMode::Full => (cover(w, h, 0.5, 0.5), "0:0".to_string()),
            OverlayMode::Top => (cover(w, h / 4 * 2, 0.5, 0.4), "0:0".to_string()),
            OverlayMode::Fit => (format!("scale={w}:{}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos", h / 10 * 6), format!("(W-w)/2:(H*0.4-h/2)")),
        };
        // A photo is one frame that overlay repeats; a video that runs out reveals the speaker.
        let rate = if o.is_photo { String::new() } else { format!("fps={fps},") };
        let eof = if o.is_photo { "repeat" } else { "pass" };
        let start = still_at.map_or(o.plan.start_s, |(t, _)| t);
        g += &format!("[{}:v:0]{rate}{fit}{sdr},format=yuv420p,setsar=1,setpts=PTS-STARTPTS+{start:.4}/TB[o{i}];\n", i + 1);
        g += &format!("[{last}][o{i}]overlay={pos}:eof_action={eof}:enable='gte(t,{:.4})*lt(t,{:.4})'[v{i}];\n", o.plan.start_s, o.plan.end_s);
        last = format!("v{i}");
    }
    g += &format!("[{last}]ass=captions.ass:fontsdir=fonts[out]");
    g
}

fn check_plan(plan: &RenderPlan) -> Result<(), String> {
    if plan.keep.is_empty() {
        return Err("Everything is cut. Keep at least one word.".into());
    }
    if !(24..=60).contains(&plan.fps) || plan.width % 2 != 0 || plan.height % 2 != 0 || !(240..=4096).contains(&plan.width) || !(240..=4096).contains(&plan.height) {
        return Err("Unsupported output size or frame rate.".into());
    }
    let mut end = 0;
    for k in &plan.keep {
        if k.end_f <= k.start_f || k.start_f < end {
            return Err("The cut list is out of order.".into());
        }
        end = k.end_f;
    }
    Ok(())
}

/// Writes captions, fonts and the filter graph into a scratch folder. ffmpeg then runs from
/// there, so none of those paths need escaping.
fn prepare(work: &Path, plan: &RenderPlan) -> Result<(), String> {
    std::fs::create_dir_all(work.join("fonts")).map_err(|e| e.to_string())?;
    for (name, bytes) in FONTS {
        std::fs::write(work.join("fonts").join(name), bytes).map_err(|e| e.to_string())?;
    }
    std::fs::write(work.join("captions.ass"), &plan.ass).map_err(|e| e.to_string())
}

const COLOR_TAGS: &[&str] = &["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"];

/// JPEGs of the finished video at the given times, through the same pipeline as the render.
pub fn stills(source: &Path, plan: &RenderPlan, overlays: &[OverlayFile], times: &[f64], work: &Path) -> Result<Vec<Vec<u8>>, String> {
    check_plan(plan)?;
    need_filter("ass", "draw captions")?;
    let info = probe(source)?;
    prepare(work, plan)?;
    let one = |i: usize, t: f64| -> Result<Vec<u8>, String> {
        let total: u64 = plan.keep.iter().map(|k| k.end_f - k.start_f).sum();
        let mut n = ((t * plan.fps as f64).floor().max(0.0) as u64).min(total - 1);
        let mut at = (plan.keep[0].start_f, plan.keep[0].zoom);
        for k in &plan.keep {
            if n < k.end_f - k.start_f {
                at = (k.start_f + n, k.zoom);
                break;
            }
            n -= k.end_f - k.start_f;
        }
        let live: Vec<OverlayFile> = overlays
            .iter()
            .filter(|o| t >= o.plan.start_s && t < o.plan.end_s)
            .map(|o| OverlayFile { path: o.path.clone(), is_photo: o.is_photo, hdr: o.hdr, plan: o.plan.clone() })
            .collect();
        let mut cmd = tools::command(ffmpeg()?);
        cmd.current_dir(work).args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y"]);
        cmd.args(["-ss", &format!("{:.4}", at.0 as f64 / plan.fps as f64)]).arg("-i").arg(source);
        for o in &live {
            if !o.is_photo {
                cmd.args(["-ss", &format!("{:.3}", t - o.plan.start_s)]);
            }
            cmd.arg("-i").arg(&o.path);
        }
        std::fs::write(work.join(format!("still{i}.txt")), graph(plan, info.hdr, &live, Some((t, at.1)))).map_err(|e| e.to_string())?;
        let name = format!("still{i}.jpg");
        let out = cmd
            .args(["-/filter_complex", &format!("still{i}.txt"), "-map", "[out]", "-frames:v", "1", "-q:v", "4", "-update", "1", &name])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("Preview frame failed: {}", last_error(&out.stderr)));
        }
        std::fs::read(work.join(&name)).map_err(|_| "Preview frame failed: no picture at that time.".to_string())
    };
    // A few at a time: 4K HEVC decoding is memory-hungry.
    let mut results = Vec::with_capacity(times.len());
    for (c, batch) in times.chunks(3).enumerate() {
        let got: Vec<_> = std::thread::scope(|s| {
            let hs: Vec<_> = batch.iter().enumerate().map(|(i, &t)| { let one = &one; s.spawn(move || one(c * 3 + i, t)) }).collect();
            hs.into_iter().map(|h| h.join().unwrap_or_else(|_| Err("Preview frame failed.".into()))).collect()
        });
        for r in got {
            results.push(r?);
        }
    }
    Ok(results)
}

pub fn export_dir(root: &Path, source: &Path) -> PathBuf {
    let stem = source.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "clip".into());
    root.join(EDITS_DIR).join(stem)
}

/// Next unused version, so every render sits beside the earlier ones.
fn next_version(dir: &Path, stem: &str, label: &str) -> PathBuf {
    (1..).map(|n| dir.join(format!("{stem}_ad_{label}_v{n:02}.mp4"))).find(|p| !p.exists() && !p.with_extension("srt").exists()).expect("unbounded")
}

pub fn render(source: &Path, root: &Path, plan: &RenderPlan, overlays: &[OverlayFile], work: &Path, mut progress: impl FnMut(f64)) -> Result<RenderResult, String> {
    check_plan(plan)?;
    need_filter("ass", "draw captions")?;
    let info = probe(source)?;
    if !info.has_video || !info.has_audio {
        return Err("The clip needs both picture and sound.".into());
    }
    if info.duration_s > MAX_CLIP_S {
        return Err("Clips over 30 minutes are too long to edit in one piece.".into());
    }
    if !plan.label.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Bad format label.".into());
    }
    prepare(work, plan)?;
    let frames: u64 = plan.keep.iter().map(|k| k.end_f - k.start_f).sum();
    let expected_s = frames as f64 / plan.fps as f64;

    let pcm = decode_audio(source, MIX_RATE, 2)?;
    let voice = work.join("voice.wav");
    write_wav(&voice, &cut_audio(&pcm, 2, MIX_RATE, plan.fps, &plan.keep), MIX_RATE as u32, 2)?;
    drop(pcm);
    let mut audio_filter = "anull".to_string();
    if plan.normalize {
        if let Some(m) = measure_loudness(&voice) {
            let v = |k: &str| m[k].as_str().unwrap_or("0").to_string();
            audio_filter = format!(
                "loudnorm=I={LOUDNESS_TARGET}:TP=-1.5:LRA=11:linear=true:measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:offset={},aresample={MIX_RATE}",
                v("input_i"), v("input_tp"), v("input_lra"), v("input_thresh"), v("target_offset")
            );
        }
    }
    std::fs::write(work.join("graph.txt"), graph(plan, info.hdr, overlays, None)).map_err(|e| e.to_string())?;

    let out_dir = export_dir(root, source);
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let tmp = out_dir.join(format!(".cdtmp-render-{nanos:x}.mp4"));
    let voice_index = (overlays.len() + 1).to_string();
    let mut cmd = tools::command(ffmpeg()?);
    cmd.current_dir(work).args(["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-n", "-i"]).arg(source);
    for o in overlays {
        if !o.is_photo {
            cmd.args(["-t", &format!("{:.3}", o.plan.end_s - o.plan.start_s)]);
        }
        cmd.arg("-i").arg(&o.path);
    }
    cmd.args(["-i", "voice.wav", "-/filter_complex", "graph.txt", "-map", "[out]", "-map", &format!("{voice_index}:a:0"), "-af", &audio_filter]);
    // No source metadata: phone clips carry GPS location, which shouldn't travel with an ad.
    // The cap matters: grainy gym footage otherwise lands near 45 Mb/s. At the cap, slower presets
    // measured no better (SSIM 0.885 against 0.886) and took four times as long.
    cmd.args(["-map_metadata", "-1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-maxrate", "16M", "-bufsize", "32M", "-pix_fmt", "yuv420p"]).args(COLOR_TAGS);
    cmd.args(["-c:a", "aac", "-b:a", "192k", "-frames:v", &frames.to_string(), "-movflags", "+faststart"]).arg(&tmp);
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let mut stderr = child.stderr.take().expect("piped");
    let errors = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = stderr.read_to_end(&mut b);
        b
    });
    for line in BufReader::new(child.stdout.take().expect("piped")).lines().map_while(Result::ok) {
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) {
            progress((us / 1e6 / expected_s).clamp(0.0, 1.0));
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let errors = errors.join().unwrap_or_default();
    if !status.success() || !tmp.is_file() {
        let _ = std::fs::remove_file(&tmp); // our own partial temp file
        return Err(format!("Render failed: {}", last_error(&errors)));
    }

    // Check the finished file before presenting it.
    let done = probe(&tmp)?;
    let mut warnings = Vec::new();
    if (done.duration_s - expected_s).abs() > 0.15 {
        warnings.push(format!("The file is {:.2}s long but the cut is {expected_s:.2}s. Check lip sync before posting.", done.duration_s));
    }
    let loudness = measure_loudness(&tmp).and_then(|m| m["input_i"].as_str()?.parse::<f64>().ok());
    match loudness {
        None => warnings.push("The voice track is silent.".into()),
        Some(l) if plan.normalize && (l - LOUDNESS_TARGET).abs() > 2.0 => warnings.push(format!("Loudness is {l:.1} LUFS instead of about {LOUDNESS_TARGET:.0}. Peaks may have limited how far it could be raised.")),
        _ => {}
    }

    let stem = source.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "clip".into());
    let final_path = next_version(&out_dir, &stem, &plan.label);
    std::fs::rename(&tmp, &final_path).map_err(|e| e.to_string())?;
    let srt_path = (!plan.srt.trim().is_empty()).then(|| final_path.with_extension("srt"));
    if let Some(p) = &srt_path {
        std::fs::write(p, &plan.srt).map_err(|e| e.to_string())?;
    }
    Ok(RenderResult {
        path: final_path.to_string_lossy().to_string(),
        srt_path: srt_path.map(|p| p.to_string_lossy().to_string()),
        duration_s: done.duration_s,
        loudness_lufs: loudness,
        warnings,
    })
}

/// A small H.264 copy for previewing footage the webview can't decode (iPhone HEVC/HDR).
/// Cached by content fingerprint in the app's own data folder.
pub fn proxy(source: &Path, fingerprint: &str, dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let key: String = fingerprint.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let path = dir.join(format!("{key}.mp4"));
    if path.is_file() {
        return Ok(path);
    }
    let info = probe(source)?;
    let sdr = if info.hdr { TO_SDR } else { "" };
    let tmp = dir.join(format!("{key}.part.mp4"));
    let out = tools::command(ffmpeg()?)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i"])
        .arg(source)
        .args(["-map", "0:v:0", "-map", "0:a:0?", "-vf", &format!("fps=30:start_time=0,scale=540:540:force_original_aspect_ratio=increase:force_divisible_by=2{sdr},format=yuv420p")])
        .args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-g", "15"])
        .args(COLOR_TAGS)
        .args(["-af", "aresample=async=1:first_pts=0", "-c:a", "aac", "-b:a", "128k", "-map_metadata", "-1", "-movflags", "+faststart"])
        .arg(&tmp)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not prepare a preview: {}", last_error(&out.stderr)));
    }
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(path)
}

// ---------- speech model ----------

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModel {
    pub id: &'static str,
    pub label: &'static str,
    pub size_mb: u32,
    pub url: &'static str,
}

pub const SPEECH_MODELS: &[SpeechModel] = &[
    SpeechModel { id: "small.en", label: "Accurate", size_mb: 488, url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin" },
    SpeechModel { id: "base.en", label: "Faster", size_mb: 148, url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin" },
];

/// whisper.cpp model files start with this magic number ("ggml", little-endian).
pub fn check_model(path: &Path) -> Result<(), String> {
    let mut head = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    if &head == b"lmgg" {
        Ok(())
    } else {
        Err("That isn't a whisper.cpp speech model (a ggml-*.bin file).".into())
    }
}

/// Downloads a model to `dest` via a temp file; a cut-off or wrong download is discarded.
pub fn download_model(url: &str, dest: &Path, mut progress: impl FnMut(f64)) -> Result<(), String> {
    let dir = dest.parent().ok_or("Bad model folder.")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let res = ureq::get(url).call().map_err(|e| format!("Could not download the speech model: {e}"))?;
    let total: u64 = res.header("Content-Length").and_then(|l| l.parse().ok()).unwrap_or(0);
    let tmp = dest.with_extension("part");
    let result = (|| -> Result<(), String> {
        let mut file = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        let mut body = res.into_reader();
        let mut buf = vec![0u8; 1 << 20];
        let mut done = 0u64;
        loop {
            let n = body.read(&mut buf).map_err(|e| format!("The download was interrupted: {e}"))?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            done += n as u64;
            if total > 0 {
                progress(done as f64 / total as f64);
            }
        }
        if total > 0 && done != total {
            return Err("The download was cut off. Try again.".into());
        }
        drop(file);
        check_model(&tmp)?;
        std::fs::rename(&tmp, dest).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, scan};

    #[test]
    fn whisper_lines_with_unescaped_quotes_and_notes() {
        let w = parse_whisper_line(r#"{"start":12640,"end":15000,"text":"like, "Come on.""}"#, 20.0).unwrap();
        assert_eq!(w, HeardWord { start_s: 32.64, end_s: 35.0, text: "like, \"Come on.\"".into() });
        assert!(parse_whisper_line(r#"{"start":0,"end":100,"text":"[MUSIC]"}"#, 0.0).is_none());
        assert!(parse_whisper_line(r#"{"start":0,"end":100,"text":"  "}"#, 0.0).is_none());
        assert!(parse_whisper_line("garbage", 0.0).is_none());
    }

    #[test]
    fn filter_values_survive_two_rounds_of_parsing() {
        assert_eq!(escape_filter_value(r"C:\Users\me\ggml.bin"), r"C\\:/Users/me/ggml.bin");
        assert_eq!(escape_filter_value("/a/it's [x], y"), r"/a/it\\\'s \[x\]\, y");
    }

    #[test]
    fn chunks_break_at_the_quietest_moment_and_cover_everything() {
        let mut env = vec![-20.0f32; 6000];
        env[2000..2060].fill(-70.0);
        env[4300..4360].fill(-70.0);
        let c = chunk_bounds(&env);
        assert_eq!(c.len(), 3);
        assert!((20.0..20.6).contains(&c[0].1), "{c:?}");
        assert!((43.0..43.6).contains(&c[1].1), "{c:?}");
        assert_eq!((c[0].0, c[2].1), (0.0, 60.0));
        assert!(c.windows(2).all(|w| w[0].1 == w[1].0) && c.iter().all(|(a, b)| b - a <= 28.0));
        assert_eq!(chunk_bounds(&[-20.0; 500]), vec![(0.0, 5.0)]);
    }

    #[test]
    fn cut_audio_matches_the_frame_count_and_fades_at_joins() {
        let pcm = vec![10_000i16; 48_000 * 2 * 2];
        let k = |start_f, end_f| Keep { start_f, end_f, zoom: false };
        let out = cut_audio(&pcm, 2, 48_000, 30, &[k(0, 10), k(20, 25)]);
        assert_eq!(out.len(), 48_000 * 15 / 30 * 2);
        let join = 48_000 * 10 / 30 * 2;
        assert!(out[join - 2].abs() < 200 && out[join] == 0, "silent at the join");
        assert_eq!(out[join / 2], 10_000);
        // Ranges that touch (only the zoom changes) play straight through.
        let joined = cut_audio(&pcm, 2, 48_000, 30, &[k(0, 10), k(10, 15)]);
        assert_eq!(joined[join], 10_000);
    }

    #[test]
    fn edits_are_saved_per_clip() {
        let c = Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        c.execute_batch("PRAGMA foreign_keys = OFF").unwrap();
        assert_eq!(load(&c, 1).unwrap(), None);
        save(&c, 1, "{\"v\":1}").unwrap();
        save(&c, 1, "{\"v\":2}").unwrap();
        assert_eq!(load(&c, 1).unwrap().as_deref(), Some("{\"v\":2}"));
    }

    #[test]
    fn model_downloads_are_checked() {
        use std::net::TcpListener;
        let serve = |body: &'static [u8], claimed: usize| {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/m.bin", l.local_addr().unwrap());
            std::thread::spawn(move || {
                let (mut s, _) = l.accept().unwrap();
                let _ = s.read(&mut [0u8; 2048]);
                let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {claimed}\r\nConnection: close\r\n\r\n").as_bytes());
                let _ = s.write_all(body);
            });
            url
        };
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("models").join("m.bin");
        assert!(download_model(&serve(b"<html>not a model", 17), &dest, |_| {}).is_err());
        assert!(download_model(&serve(b"lmgg1234", 5000), &dest, |_| {}).is_err());
        assert!(!dest.exists() && !dest.with_extension("part").exists(), "bad downloads leave nothing behind");
        let mut seen = 0.0;
        download_model(&serve(b"lmgg1234", 8), &dest, |p| seen = p).unwrap();
        assert_eq!((std::fs::read(&dest).unwrap(), seen), (b"lmgg1234".to_vec(), 1.0));
    }

    const ASS: &str = "[Script Info]\nScriptType: v4.00+\nPlayResX: 360\nPlayResY: 640\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: D,Archivo Caption,90,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:09.00,D,,0,0,0,,HELLO\n";

    /// Generated clip: every source second has its own colour and tone, so the finished file
    /// shows exactly which parts were kept.
    #[test]
    fn renders_a_cut_with_captions_broll_and_loudness_without_touching_the_source() {
        let Some(ff) = tools::ffmpeg() else { return eprintln!("SKIPPED: ffmpeg not found") };
        if !has_filter("ass") {
            return eprintln!("SKIPPED: this ffmpeg can't draw captions");
        }
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("it's a [shoot]");
        std::fs::create_dir_all(&root).unwrap();
        let clip = root.join("take 1.mp4");
        let run = |args: &[&str], out: &Path| assert!(tools::command(ff).args(["-hide_banner", "-loglevel", "error"]).args(args).arg(out).status().unwrap().success());
        run(&["-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=2,format=yuv420p[a];color=green:s=640x360:r=30:d=2,format=yuv420p[b];color=blue:s=640x360:r=30:d=2,format=yuv420p[c];[a][b][c]concat=3", "-f", "lavfi", "-i", "sine=440:d=6,volume=0.3", "-c:v", "libx264", "-c:a", "aac"], &clip);
        let photo = root.join("before.png");
        run(&["-f", "lavfi", "-i", "color=white:s=300x200", "-frames:v", "1"], &photo);
        let before = scan::full_hash(&clip).unwrap();

        let plan = RenderPlan {
            width: 360, height: 640, fps: 30,
            keep: vec![Keep { start_f: 0, end_f: 45, zoom: false }, Keep { start_f: 120, end_f: 165, zoom: true }],
            ass: ASS.into(), srt: "1\n00:00:00,000 --> 00:00:01,000\nHello\n".into(),
            overlays: vec![], focus_x: 0.5, focus_y: 0.4, normalize: true, label: "9x16".into(),
        };
        let overlay = OverlayFile { path: photo, is_photo: true, hdr: false, plan: OverlayPlan { media_file_id: 2, start_s: 2.0, end_s: 2.5, mode: OverlayMode::Top } };
        let work = tmp.path().join("work");
        let mut seen = 0.0;
        let r = render(&clip, &root, &plan, std::slice::from_ref(&overlay), &work, |p| seen = p).unwrap();
        assert_eq!(r.warnings, Vec::<String>::new());
        assert!((r.duration_s - 3.0).abs() < 0.1, "{}", r.duration_s);
        assert!((r.loudness_lufs.unwrap() + 14.0).abs() < 1.5, "{:?}", r.loudness_lufs);
        assert!(seen > 0.9);
        assert!(r.path.ends_with("take 1_ad_9x16_v01.mp4") && Path::new(r.srt_path.as_deref().unwrap()).is_file());

        // Average colour of a strip of the finished video.
        let pixel = |t: &str, y: u32| {
            let o = tools::command(ff).args(["-hide_banner", "-loglevel", "error", "-ss", t, "-i"]).arg(&r.path)
                .args(["-frames:v", "1", "-vf", &format!("crop=360:40:0:{y},scale=1:1:flags=area,format=rgb24"), "-f", "rawvideo", "-"]).output().unwrap().stdout;
            (o[0], o[1], o[2])
        };
        let (red, blue, white) = (pixel("0.5", 60), pixel("1.7", 60), pixel("2.2", 60));
        assert!(red.0 > 180 && red.2 < 80, "{red:?}");
        assert!(blue.2 > 180 && blue.0 < 80, "the green part is gone: {blue:?}");
        assert!(white.1 > 180, "B-roll covers the top: {white:?}");
        assert!(pixel("2.2", 560).2 > 180, "speaker still visible below");
        assert!(pixel("0.5", 300).1 > red.1 + 8, "caption drawn over the picture");

        // Storyboard stills come from the same pipeline.
        let stills = stills(&clip, &plan, &[overlay], &[0.5, 1.7, 2.2, 99.0], &work).unwrap();
        assert!(stills.len() == 4 && stills.iter().all(|s| s.starts_with(&[0xFF, 0xD8])));

        // Rendering again makes a new version, and nothing here touched the source or shows up as footage.
        let again = render(&clip, &root, &plan, &[], &work, |_| {}).unwrap();
        assert!(again.path.ends_with("_v02.mp4"));
        assert_eq!(scan::full_hash(&clip).unwrap(), before);
        assert_eq!(scan::scan_dir(&root, 100).unwrap().files.len(), 2);
        let bad = RenderPlan { keep: vec![], ..plan };
        assert!(render(&clip, &root, &bad, &[], &work, |_| {}).is_err());
    }

    /// Opt-in check on real footage (always point it at a copy):
    /// `EDIT_CLIP=… EDIT_MODEL=… EDIT_OUT=… cargo test real_clip -- --ignored`
    #[test]
    #[ignore]
    fn real_clip() {
        let var = |k: &str| PathBuf::from(std::env::var(k).unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let t = transcribe(&var("EDIT_CLIP"), &var("EDIT_MODEL"), &tmp.path().join("it's work"), |_| {}).unwrap();
        std::fs::write(var("EDIT_OUT"), serde_json::to_string(&t).unwrap()).unwrap();
    }
}
