import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deepMerge, loadConfig } from "../src/config/config.js";

describe("update source", () => {
  it("defaults to this repo with plain v tags", () => {
    const c = loadConfig(mkdtempSync(path.join(tmpdir(), "cfg-")));
    assert.equal(c.update.repo, "EntropicEquanimity/antro-studio");
    assert.equal(c.update.tagPrefix, "");
  });
  it("maps the retired antro-releases repo to this repo", () => {
    const home = mkdtempSync(path.join(tmpdir(), "cfg-"));
    writeFileSync(path.join(home, "studio.yaml"), "update: { repo: EntropicEquanimity/Antro-Releases, tagPrefix: studio- }\n");
    const c = loadConfig(home);
    assert.equal(c.update.repo, "EntropicEquanimity/antro-studio");
    assert.equal(c.update.tagPrefix, "");
  });
});

describe("studio.local.yaml", () => {
  it("overrides single settings without wiping the rest of a section", () => {
    const home = mkdtempSync(path.join(tmpdir(), "cfg-"));
    writeFileSync(path.join(home, "studio.yaml"), "brands:\n  EMG: { gates: { script: pause }, language: en }\n  BLS: { gates: {}, language: en }\nwhisper: { model: medium.en, language: en }\n");
    writeFileSync(path.join(home, "studio.local.yaml"), "brands:\n  EMG: { language: zh }\nwhisper: { model: small.en }\nantro: { url: http://127.0.0.1:9999 }\n");
    const c = loadConfig(home);
    assert.equal(c.brands.EMG.language, "zh-Hant");
    assert.equal(c.brands.EMG.gates.script, "pause");
    assert.ok(c.brands.BLS, "brand BLS survives");
    assert.equal(c.whisper.model, "small.en");
    assert.equal(c.whisper.language, "en");
    assert.ok(c.whisper.multilingualModel, "defaults inside the section survive");
    assert.equal(c.antro.url, "http://127.0.0.1:9999");
    assert.ok(c.antro.aiMusicNote !== undefined);
  });
  it("replaces lists and scalars, and ignores an empty override", () => {
    assert.deepEqual(deepMerge({ a: [1, 2], b: 1 }, { a: [3], b: 2 }), { a: [3], b: 2 });
    assert.deepEqual(deepMerge({ a: 1 }, undefined), { a: 1 });
    assert.deepEqual(deepMerge({ a: { b: 1 } }, { a: null }), { a: null });
  });
});
