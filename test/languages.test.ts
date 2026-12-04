import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_STAGES } from "../src/config/config.js";
import { countUnits, languageInfo, parseLanguage } from "../src/i18n/language.js";
import { Projects } from "../src/projects/projects.js";
import { checkScript, estimateMs, parseScript } from "../src/script/script.js";
import { loadFormat, loadStyle, renderStyle } from "../src/styles/styles.js";
import { fontStack } from "../src/timeline/types.js";
import { normalizeWords, toScript } from "../src/transcribe/transcriber.js";
import { fixedClock } from "../src/util/clock.js";

const lib = path.resolve(import.meta.dirname, "..", "library");
const w = (text: string, startMs: number) => ({ text, startMs, endMs: startMs + 200, confidence: 1 });

test("languages: codes, zh means Traditional, unknown refused", () => {
  assert.equal(parseLanguage(undefined), "en");
  assert.equal(parseLanguage("zh"), "zh-Hant");
  assert.equal(parseLanguage("zh-CN"), "zh-Hans");
  assert.equal(parseLanguage("Español"), "es");
  assert.throws(() => parseLanguage("fr"), /unknown language fr/);
  assert.equal(languageInfo("zh-Hans").whisper, "zh");
});

test("countUnits: words, or Chinese characters plus Latin words", () => {
  assert.equal(countUnits("I added wall jumps today", "en"), 5);
  assert.equal(countUnits("今天我加了蹬牆跳", "zh-Hant"), 8);
  assert.equal(countUnits("我在 Unity 裡加了蹬牆跳。", "zh-Hant"), 8 + 1);
});

test("transcripts: no spaces in Chinese, converted to the project's script", async () => {
  const en = normalizeWords([w("Today", 0), w("I", 300), w("[MUSIC]", 600)], "en");
  assert.deepEqual(en.map((x) => x.text), ["Today", " I"]);
  const zh = normalizeWords([w(" 今天", 0), w(" 我们", 300), w("（音乐）", 600)], "zh-Hant");
  assert.deepEqual(zh.map((x) => x.text), ["今天", "我们"]);
  assert.deepEqual((await toScript(zh, "zh-Hant")).map((x) => x.text), ["今天", "我們"]);
  assert.deepEqual((await toScript([w("軟體", 0)], "zh-Hans")).map((x) => x.text), ["软体"]);
  assert.equal((await toScript(en, "en"))[1].text, " I");
});

test("script checks use the language's speaking rate and hook length", () => {
  const md = `---\nhook: 我花了三天只為了一個跳躍\nhooks: [a, b, c]\n---\n## Hook\nVO: 我花了三天只為了一個跳躍。\nSHOT: 角色從牆上滑下來\n`;
  const s = parseScript(md);
  assert.equal(estimateMs(s, "zh-Hant"), Math.round((12 / 4.5) * 1000));
  const short = loadFormat(lib, "short");
  const hook = checkScript(s, short, "zh-Hant").find((r) => r.id === "hook-length")!;
  assert.equal(hook.pass, true);
  assert.match(hook.message, /12 characters \(aim for 20/);
  assert.match(checkScript(s, short, "en").find((r) => r.id === "hook-length")!.message, /1 words/);
});

test("Chinese projects get a CJK fallback font behind the style's font", () => {
  const style = loadStyle(lib, "devlog-punchy");
  const short = loadFormat(lib, "short");
  const tc = renderStyle(style, short, "zh-Hant");
  assert.deepEqual(tc.fontFallbacks, ["Noto Sans TC"]);
  assert.match(fontStack(tc), /^Montserrat, "Noto Sans TC", "Arial Black", Impact, "Microsoft JhengHei"/);
  assert.equal(renderStyle(style, short, "zh-Hans").fontFallbacks![0], "Noto Sans SC");
  assert.equal(renderStyle(style, short, "es").fontFallbacks, undefined);
});

test("projects take the brand's language unless they say otherwise", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-lang-"));
  const ps = new Projects(dir, DEFAULT_STAGES, { A: { gates: {}, language: "en" }, B: { gates: {}, language: "zh-Hant" } }, fixedClock("2026-12-04T13:00:00Z"));
  assert.equal((await ps.create({ title: "a", brand: "A", format: "short", actor: "person" })).language, "en");
  assert.equal((await ps.create({ title: "b", brand: "B", format: "short", actor: "person" })).language, "zh-Hant");
  assert.equal((await ps.create({ title: "c", brand: "B", format: "short", language: "zh-Hans", actor: "person" })).language, "zh-Hans");
});
