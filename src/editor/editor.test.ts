import { describe, expect, it } from "vitest";
import { alignWords, soundIslands } from "./align";
import { applyVocab, autoClean, DEFAULT_VOCAB, findSuggestions } from "./cleanup";
import { newDoc, patchWords, togglePause } from "./document";
import { defaultLook, layoutShapes, measure, phrases, SAFE, toAss, toSrt } from "./graphics";
import { checkText, weightMentions } from "./guardrails";
import { beats, planKey, renderPlan } from "./plan";
import { brollWindows, buildTimeline, FORMATS } from "./timeline";
import type { EditDoc, Word } from "./types";

/** `|` is a one-second pause; each word lasts 0.3 s, back to back. */
function take(line: string): { words: Word[]; envelope: number[] } {
  const words: Word[] = [];
  const envelope: number[] = Array(50).fill(-60);
  for (const tok of line.split(" ")) {
    if (tok === "|") { envelope.push(...Array(100).fill(-60)); continue; }
    const startS = envelope.length / 100;
    envelope.push(...Array(30).fill(-18));
    words.push({ id: words.length, text: tok, startS, endS: startS + 0.3 });
  }
  envelope.push(...Array(100).fill(-60));
  return { words, envelope };
}
function docOf(line: string, look = defaultLook()): EditDoc {
  const t = take(line);
  return { v: 1, probe: { durationS: t.envelope.length / 100, fps: 30, hasVideo: true, hasAudio: true, hdr: false }, envelope: t.envelope, words: t.words, keptPauses: [], look, broll: [] };
}
const said = (d: EditDoc) => buildTimeline(d).words.map((w) => w.text).join(" ");

describe("word timing", () => {
  it("ends words at the pause instead of running through it", () => {
    const t = take("one two. | three four.");
    // Whisper style: "two." stretches across the pause.
    const heard = t.words.map((w, i) => (i === 1 ? { ...w, endS: 2.1 } : w));
    const out = alignWords(heard, t.envelope);
    expect(out.map((w) => w.text)).toEqual(["one", "two.", "three", "four."]);
    expect(out[1].endS).toBeCloseTo(1.1, 1);
    expect(out[2].startS).toBeCloseTo(2.1, 1);
  });

  it("puts a word heard late back on the right side of a pause", () => {
    const t = take("one two. | three four.");
    const heard = t.words.map((w) => (w.text === "three" ? { ...w, startS: 1.75, endS: 2.2 } : w));
    expect(alignWords(heard, t.envelope).find((w) => w.text === "three")!.startS).toBeCloseTo(2.1, 1);
  });

  it("surfaces a sound the transcriber skipped, for review", () => {
    const t = take("one two. | um | three four.");
    const out = alignWords(t.words.filter((w) => w.text !== "um"), t.envelope);
    expect(out.map((w) => (w.sound ? "?" : w.text))).toEqual(["one", "two.", "?", "three", "four."]);
    expect(out.some((w) => w.cut)).toBe(false);
  });

  it("finds sound over background noise as well as in a quiet room", () => {
    const noisy = take("a b | c").envelope.map((x) => (x < -40 ? -34 : -14));
    expect(soundIslands(noisy)).toHaveLength(2);
    expect(alignWords([], noisy)).toEqual([]);
  });
});

describe("clean-up", () => {
  const kinds = (line: string) => findSuggestions(take(line).words).map((s) => `${s.kind}: ${s.text}`);

  it("cuts ums and stumbles, but only suggests the rest", () => {
    const words = autoClean(take("Um, I I think, uh, you know, it works.").words);
    expect(words.filter((w) => w.cut).map((w) => w.text)).toEqual(["Um,", "I", "uh,"]);
    expect(kinds("it was, you know, fine")).toEqual(["soft: you know,"]);
  });

  it("leaves emphasis, normal doubles and real words alone", () => {
    expect(kinds("Wake up. Wake up. I know that that is very very good. Her umbrella.")).toEqual([]);
    expect(kinds("I feel like myself")).toEqual([]);
  });

  it("keeps the last take of a line that was restarted (real raw take)", () => {
    const d = docOf("random work gives random results. You need to, I think random work gives random results. You need a plan.");
    const [r] = findSuggestions(d.words);
    expect(r.kind).toBe("retake");
    expect(said(patchWords(d, r.ids, { cut: true }))).toBe("random work gives random results. You need a plan.");
  });

  it("doesn't mistake a parallel list for retakes", () => {
    expect(kinds("Maybe you need to work out. Maybe you need to rest. Maybe you need to eat.")).toEqual([]);
  });

  it("fixes brand terms and keeps punctuation", () => {
    expect(applyVocab(take("Comment groovy, or ask Groovy games.").words, DEFAULT_VOCAB).map((w) => w.text).join(" ")).toBe("Comment GROOVY, or ask Groovy Gains.");
  });
});

describe("timeline", () => {
  it("tightens pauses, unless one is kept", () => {
    const d = docOf("one two. | three four.");
    const tl = buildTimeline(d);
    expect(tl.keep).toHaveLength(2);
    // 1.2 s of speech + head, tail and the breath left at the cut.
    expect(tl.durationS).toBeGreaterThan(1.6);
    expect(tl.durationS).toBeLessThan(1.95);
    expect(buildTimeline(togglePause(d, 1)).keep).toHaveLength(1);
    expect(buildTimeline({ ...d, look: { ...d.look, tighten: false } }).durationS).toBeCloseTo(d.probe.durationS, 1);
  });

  it("removes a cut word completely and keeps its neighbours whole", () => {
    const d = patchWords(docOf("one um two"), [1], { cut: true });
    const tl = buildTimeline(d);
    const [one, two] = [d.words[0], d.words[2]];
    expect(tl.keep).toHaveLength(2);
    expect(tl.keep[0].endF / 30).toBeCloseTo(one.endS, 1);
    expect(tl.keep[1].startF / 30).toBeLessThanOrEqual(two.startS + 0.001);
    expect(tl.words.map((w) => w.outEndS - w.outStartS).every((x) => x > 0.25)).toBe(true);
  });

  it("maps times both ways and never leaves one- or two-frame gaps", () => {
    const tl = buildTimeline(patchWords(docOf("a b | c d | e f g | h"), [2, 5], { cut: true }));
    for (let i = 1; i < tl.keep.length; i++) expect(tl.keep[i].startF - tl.keep[i - 1].endF).toBeGreaterThan(2);
    for (let t = 0; t < tl.durationS; t += 0.1) expect(tl.toOut(tl.toSrc(t))).toBeCloseTo(t, 1);
  });

  it("alternates punch-ins, but not on rapid cuts", () => {
    const tl = buildTimeline(docOf("a b c d e. | f. | g h i j k. | l m n o p."));
    expect(tl.keep.map((k) => k.zoom)).toEqual([false, true, true, false]);
    expect(buildTimeline({ ...docOf("a | b"), look: { ...defaultLook(), punch: false } }).keep.some((k) => k.zoom)).toBe(false);
  });

  it("survives everything being cut", () => {
    const d = patchWords(docOf("a b"), [0, 1], { cut: true });
    expect(buildTimeline(d)).toMatchObject({ keep: [], durationS: 0, words: [] });
    expect(renderPlan(d).keep).toEqual([]);
  });

  it("pins B-roll to its words when the cut changes", () => {
    const d = { ...docOf("one two three four five"), broll: [{ id: 1, mediaFileId: 9, mode: "fit" as const, fromWord: 2, toWord: 3 }] };
    const at = (x: EditDoc) => { const tl = buildTimeline(x); return [brollWindows(x, tl)[0]?.startS, tl.words.find((w) => w.text === "three")?.outStartS]; };
    expect(at(d)[0]).toBe(at(d)[1]);
    const cut = patchWords(d, [0], { cut: true });
    expect(at(cut)[0]).toBe(at(cut)[1]);
    expect(brollWindows(patchWords(d, [2, 3], { cut: true }), buildTimeline(patchWords(d, [2, 3], { cut: true })))).toEqual([]);
  });
});

describe("captions", () => {
  it("shows 2–4 words, breaking at sentences, with no stray single words", () => {
    const tl = buildTimeline(docOf("You are not the problem. The wellness industry is good at selling things"));
    const lens = phrases(tl.words, 4).map((p) => p.length);
    expect(phrases(tl.words, 4)[1].at(-1)!.text).toBe("problem.");
    expect(Math.max(...lens)).toBeLessThanOrEqual(4);
    expect(Math.min(...lens)).toBeGreaterThanOrEqual(2);
  });

  it("highlights the spoken word, never overlaps, and stays in the safe area in every shape", () => {
    for (const format of Object.keys(FORMATS) as Array<keyof typeof FORMATS>) {
      const look = { ...defaultLook(format), hook: { ...defaultLook(format).hook, text: "you are *not the problem* with your extraordinarily complicated routine" } };
      const tl = buildTimeline(docOf("Extraordinarily complicated transformations notwithstanding, 90 days is enough time. | Keep it simple and stay with it all year long my friend.", look));
      const shapes = layoutShapes(tl, look);
      const { w: W, h: H } = FORMATS[format];
      for (const s of shapes) {
        expect(s.endS).toBeGreaterThan(s.startS);
        if (s.kind === "pill") { expect(s.x).toBeGreaterThanOrEqual(W * SAFE[format].side - 1); expect(s.y).toBeGreaterThanOrEqual(H * SAFE[format].top); continue; }
        const w = s.runs.reduce((a, r) => a + measure(r.text, s.font, s.size * r.scale), 0);
        expect(w).toBeLessThanOrEqual(W * (1 - 2 * SAFE[format].side) + 2);
        expect(s.cy + s.size * 0.55).toBeLessThanOrEqual(H * (1 - SAFE[format].bottom) + 1);
      }
      const texts = shapes.filter((s) => s.kind === "text" && s.outline > 0);
      for (const a of texts) for (const b of texts) if (a !== b && a.kind === "text" && b.kind === "text" && a.cy === b.cy) expect(a.endS <= b.startS + 1e-9 || b.endS <= a.startS + 1e-9).toBe(true);
    }
  });

  it("writes text that can't break out into ASS commands", () => {
    const d = docOf("hi {\\b1}there");
    const ass = toAss(layoutShapes(buildTimeline(d), d.look), "9x16");
    expect(ass).not.toContain("{\\b1}");
    expect(ass).toContain("(/b1)there");
    expect(ass).toMatch(/Dialogue: 1,0:00:0\d\.\d\d,0:00:0\d\.\d\d,D/);
  });

  it("drops hidden words from captions and subtitles but keeps the voice", () => {
    const d = patchWords(docOf("lost 40 pounds fast"), [1, 2], { hide: true });
    expect(buildTimeline(d).words).toHaveLength(4);
    const srt = toSrt(buildTimeline(d), 4);
    expect(srt).toMatch(/lost[^]*fast/);
    expect(srt).not.toMatch(/\b40\b|pounds/);
  });
});

describe("brand rules", () => {
  it("catches weights however they're said, and not other numbers", () => {
    const hits = (s: string) => weightMentions(s.split(" ")).map((g) => g.map((i) => s.split(" ")[i]).join(" "));
    expect(hits("she lost 40 pounds and I weighed 210 then forty five lbs or 20kg, a 40-pound loss")).toEqual(["40 pounds", "210", "forty five lbs", "20kg,", "40-pound"]);
    expect(hits("60 days, 90-day program, 3 tips, 2027, pound for pound")).toEqual([]);
  });

  it("blocks on-screen weights until hidden, then only reminds", () => {
    const { words } = take("lost 40 pounds");
    const [issue] = checkText(words, true, "", "");
    expect(issue).toMatchObject({ level: "block", wordIds: [1, 2] });
    expect(checkText(words.map((w) => ({ ...w, hide: true })), true, "", "")[0].level).toBe("warn");
    expect(checkText([], true, "Down *30 lbs*", "")[0].level).toBe("block");
    expect(checkText([], true, "Get your summer body", "")[0]).toMatchObject({ level: "warn" });
  });
});

describe("storyboard", () => {
  it("has one beat per sentence with stills inside the video, and lapses on any change", () => {
    const d = docOf("You are not the problem. | Comment groovy and start today.");
    const tl = buildTimeline(d);
    const list = beats(d, tl);
    expect(list.map((b) => b.line)).toEqual(["You are not the problem.", "Comment groovy and start today."]);
    expect(list.every((b) => b.stillS >= b.startS && b.stillS < tl.durationS)).toBe(true);
    const key = planKey(renderPlan(d));
    expect(planKey(renderPlan(structuredClone(d)))).toBe(key);
    expect(planKey(renderPlan(patchWords(d, [3], { text: "problems." })))).not.toBe(key);
  });

  it("builds a cleaned edit straight from a transcript", () => {
    const t = take("Um, comment groovy games.");
    const d = newDoc({ probe: docOf("a").probe, words: t.words, envelope: t.envelope }, DEFAULT_VOCAB);
    expect(d.words[0].cut).toBe(true);
    expect(said(d)).toContain("Groovy Gains.");
  });
});
