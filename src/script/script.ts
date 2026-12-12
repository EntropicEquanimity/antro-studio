import type { CheckResult } from "../checks/checks.js";
import type { FormatProfile } from "../styles/styles.js";
import { parseFrontMatter } from "../util/frontmatter.js";
import { countUnits, languageInfo, type Language } from "../i18n/language.js";

/**
 * script.md (stage 4). Front matter holds the decisions, the body holds beats:
 *
 *   ---
 *   hook: I broke wall jumps for three days
 *   hooks: [ "...", "...", "..." ]     # the variants considered
 *   targetSeconds: 45
 *   style: devlog-punchy
 *   ---
 *   ## Hook
 *   VO: I broke wall jumps for three days.
 *   TEXT: 3 DAYS. ONE BUG.
 *   SHOT: player sliding off the wall, slowed down
 *
 * Lines starting VO:, TEXT: and SHOT: are read; anything else is free notes.
 */
export interface Beat {
  title: string;
  vo: string[];
  text: string[];
  shots: string[];
}

export interface Script {
  hook?: string;
  hooks: string[];
  targetSeconds?: number;
  style?: string;
  beats: Beat[];
}


export function parseScript(md: string): Script {
  const { data, body } = parseFrontMatter<Record<string, any>>(md);
  const beats: Beat[] = [];
  let cur: Beat | undefined;
  const beat = (title: string) => {
    cur = { title, vo: [], text: [], shots: [] };
    beats.push(cur);
    return cur;
  };
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    const h = line.match(/^#{2,3}\s+(.*)$/);
    if (h) {
      beat(h[1].trim());
      continue;
    }
    const m = line.match(/^(?:[-*]\s*)?(VO|TEXT|SHOT)\s*:\s*(.+)$/i);
    if (!m) continue;
    const b = cur ?? beat("(untitled)");
    const key = m[1].toUpperCase();
    (key === "VO" ? b.vo : key === "TEXT" ? b.text : b.shots).push(m[2].trim());
  }
  return {
    hook: typeof data.hook === "string" ? data.hook.trim() : undefined,
    hooks: Array.isArray(data.hooks) ? data.hooks.map(String) : [],
    targetSeconds: data.targetSeconds != null ? Number(data.targetSeconds) : undefined,
    style: typeof data.style === "string" ? data.style : undefined,
    beats,
  };
}

/** Spoken units of the voiceover: words, or characters for Chinese. */
export function voWords(s: Script, language?: Language): number {
  return countUnits(s.beats.flatMap((b) => b.vo).join(" "), language);
}

/** Estimated spoken length, from the language's speaking rate (2.7 words/s in English, 4.5 characters/s in Chinese). */
export function estimateMs(s: Script, language?: Language): number {
  return Math.round((voWords(s, language) / languageInfo(language).unitsPerSecond) * 1000);
}

/** Hard checks on a script before it goes to the person and the recording stage. */
export function checkScript(s: Script, f: FormatProfile, language?: Language): CheckResult[] {
  const lang = languageInfo(language);
  const unit = lang.cjk ? "characters" : "words";
  const out: CheckResult[] = [];
  const add = (id: string, pass: boolean, severity: CheckResult["severity"], message: string) => out.push({ id, pass, severity, message });

  add("hook", !!s.hook, "block", s.hook ? `hook: "${s.hook}"` : "no hook in the front matter");
  if (s.hook) {
    const n = countUnits(s.hook, lang.code);
    add("hook-length", n <= lang.hookMaxUnits, "warn", `hook is ${n} ${unit} (aim for ${lang.hookMaxUnits} or fewer)`);
  }
  add("hook-variants", s.hooks.length >= 3, "warn", `${s.hooks.length} hook variants considered (aim for 3)`);
  add("beats", s.beats.length > 0 && voWords(s, lang.code) > 0, "block",
    s.beats.length ? `${s.beats.length} beats, ${voWords(s, lang.code)} voiceover ${unit}` : "no beats with VO: lines");
  const silent = s.beats.filter((b) => !b.vo.length && !b.shots.length).map((b) => b.title);
  if (silent.length) add("empty-beats", false, "warn", `beats with no VO or SHOT: ${silent.join(", ")}`);

  const est = estimateMs(s, lang.code);
  add("length", est <= f.maxMs, "block", `about ${(est / 1000).toFixed(0)} s spoken (limit ${f.maxMs / 1000} s)`);
  if (est > f.targetMs) add("length-target", false, "warn", `longer than the ${f.targetMs / 1000} s target for ${f.name}`);
  if (f.minMs && est < f.minMs) add("length-min", false, "warn", `about ${(est / 1000).toFixed(0)} s spoken, under the ${f.minMs / 1000} s minimum for ${f.name}`);
  if (s.targetSeconds) {
    const off = Math.abs(est / 1000 - s.targetSeconds) / s.targetSeconds;
    if (off > 0.25) add("length-vs-target", false, "warn", `about ${(est / 1000).toFixed(0)} s spoken vs ${s.targetSeconds} s planned`);
  }
  return out;
}

/** Stage 5 handout: what to say (teleprompter) and what to capture (shot list). */
export function recordingSheet(title: string, s: Script, language?: Language): { markdown: string; html: string } {
  const lines: string[] = [`# Recording: ${title}`, ""];
  lines.push(`About ${Math.round(estimateMs(s, language) / 1000)} s of voiceover. Record it all into one voice file. Leave a short breath between lines: silences are cut automatically. Fluffed lines are not removed yet, so if you stumble, record that part again.`, "");
  lines.push("## Voiceover", "");
  for (const b of s.beats) {
    if (!b.vo.length) continue;
    lines.push(`**${b.title}**`, "", ...b.vo.map((v) => `> ${v}`), "");
  }
  lines.push("## Shot list", "");
  let n = 0;
  for (const b of s.beats) {
    for (const shot of b.shots) lines.push(`${++n}. [ ] ${shot}  _(${b.title})_`);
  }
  if (!n) lines.push("(no SHOT: lines in the script)");
  lines.push("", "When done: `studio media add <id> <voice file> --role voice`, `studio media add <id> <clips...> --role capture`, then `studio project advance <id>`.", "");

  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const prompter = s.beats
    .filter((b) => b.vo.length)
    .map((b) => `<section><h2>${esc(b.title)}</h2>${b.vo.map((v) => `<p>${esc(v)}</p>`).join("")}</section>`)
    .join("\n");
  const html = `<!doctype html>
<html lang="${language ?? "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Teleprompter: ${esc(title)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0b10; color: #f4f4f6; font: 600 clamp(28px, 4.2vw, 56px)/1.45 system-ui, "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }
  main { max-width: 22em; margin: 0 auto; padding: 40vh 24px 60vh; }
  h2 { font-size: .45em; color: #ffd23f; text-transform: uppercase; letter-spacing: .08em; margin: 2.2em 0 .4em; }
  p { margin: 0 0 .7em; }
  .bar { position: fixed; inset: auto 0 0 0; padding: 10px 16px; background: #000c; font: 14px system-ui; color: #aaa; }
  .guide { position: fixed; top: 38vh; left: 0; right: 0; border-top: 2px solid #ffd23f55; pointer-events: none; }
</style></head>
<body><div class="guide"></div><main>${prompter}</main>
<div class="bar">Space: start or pause scrolling · Up/Down: speed · speed <span id="v">3</span></div>
<script>
  let speed = 3, on = false, acc = 0;
  const v = document.getElementById("v");
  addEventListener("keydown", (e) => {
    if (e.code === "Space") { on = !on; e.preventDefault(); }
    if (e.code === "ArrowUp") { speed = Math.min(12, speed + 1); e.preventDefault(); }
    if (e.code === "ArrowDown") { speed = Math.max(1, speed - 1); e.preventDefault(); }
    v.textContent = speed;
  });
  (function tick() { if (on) { acc += speed * 0.35; const px = Math.floor(acc); acc -= px; scrollBy(0, px); } requestAnimationFrame(tick); })();
</script></body></html>
`;
  return { markdown: lines.join("\n"), html };
}
