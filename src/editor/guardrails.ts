/** Groovy Gains owner rules for anything shown on screen. */
import { norm } from "./cleanup";
import type { Word } from "./types";

const NUMBER = /^(\d[\d.,]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)$/;
const UNIT = /^(lbs?|pounds?|kgs?|kilos?|kilograms?|stones?)$/;
const GLUED = /^\d[\d.,]*(lbs?|pounds?|kgs?|kilos?)$/;
const WEIGH = /^(weigh|weighs|weighed|weighing|scale)$/;
const BANNED = ["grind", "beast mode", "no excuses", "cheat meal", "detox", "shred", "summer body"];

/** Groups of word indexes that state a weight ("lost 40 pounds", "I weighed 210"). */
export function weightMentions(texts: string[]): number[][] {
  const t = texts.map((x) => norm(x.replace(/-/g, " ").trim().split(/\s+/).join("")));
  const parts = texts.map((x) => x.toLowerCase().split(/[\s-]+/).map(norm).filter(Boolean));
  const isNum = (i: number) => parts[i]?.length > 0 && parts[i].every((p) => NUMBER.test(p));
  const groups: number[][] = [];
  for (let i = 0; i < t.length; i++) {
    const p = parts[i];
    if (GLUED.test(t[i]) || (p.length > 1 && NUMBER.test(p[0]) && UNIT.test(p[p.length - 1]))) { groups.push([i]); continue; }
    if (UNIT.test(t[i])) {
      let a = i;
      while (a > 0 && isNum(a - 1) && !/[,.;:!?]$/.test(texts[a - 1])) a--;
      if (a < i) groups.push(Array.from({ length: i - a + 1 }, (_, k) => a + k));
    }
    if (WEIGH.test(t[i])) {
      for (let k = i + 1; k <= Math.min(t.length - 1, i + 4); k++) if (isNum(k) && !UNIT.test(t[k + 1] ?? "")) { groups.push([k]); break; }
    }
  }
  return groups;
}

export interface Issue {
  /** `block`: must be fixed or explicitly allowed before rendering. */
  level: "block" | "warn";
  text: string;
  /** Caption words to hide to fix it. */
  wordIds?: number[];
}

/** `spoken` are the words that will be heard; hidden ones are already off screen. */
export function checkText(spoken: Word[], captionsOn: boolean, hook: string, cta: string): Issue[] {
  const issues: Issue[] = [];
  const words = spoken.filter((w) => !w.sound);
  for (const g of weightMentions(words.map((w) => w.text))) {
    const ws = g.map((i) => words[i]);
    const said = ws.map((w) => w.text).join(" ");
    if (captionsOn && ws.some((w) => !w.hide)) issues.push({ level: "block", text: `Weight number in the captions: “${said}”`, wordIds: ws.map((w) => w.id) });
    else issues.push({ level: "warn", text: `“${said}” is still spoken. It's off screen, but consider cutting the line.` });
  }
  for (const [where, text] of [["hook", hook], ["call to action", cta]] as const) {
    if (weightMentions(text.replace(/\*/g, "").split(/\s+/)).length) issues.push({ level: "block", text: `Weight number in the ${where}` });
  }
  const shown = ` ${[...(captionsOn ? words.filter((w) => !w.hide).map((w) => w.text) : []), "|", hook, "|", cta].join(" ").toLowerCase().replace(/[^\p{L}\p{N}|]+/gu, " ")} `;
  for (const b of BANNED) if (shown.includes(` ${b} `)) issues.push({ level: "warn", text: `“${b}” is on the brand's avoid list` });
  return issues;
}
