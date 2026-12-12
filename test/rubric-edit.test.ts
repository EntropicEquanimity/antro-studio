import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { dismissProposal, listProposals, saveRubric } from "../src/taste/rubric-edit.js";
import { loadRubric } from "../src/taste/rubric.js";

const YAML_TEXT = `# keep this comment
name: EMG-short
brand: EMG
format: short
version: 1
passScore: 3.6
criteria:
  - id: hook
    title: Hook
    weight: 3
    minScore: 3
    question: Q?
    anchors:
      1: bad
      3: ok
      5: great
  - id: pacing
    title: Pacing
    weight: 2
    question: Q2?
    anchors:
      1: slow
      3: ok
      5: fast
`;

function lib() {
  const d = mkdtempSync(path.join(tmpdir(), "rubric-"));
  mkdirSync(path.join(d, "rubrics"), { recursive: true });
  writeFileSync(path.join(d, "rubrics", "EMG-short.yaml"), YAML_TEXT);
  return d;
}

describe("saveRubric", () => {
  it("changes numbers and wording, bumps the version, keeps comments and the old file", () => {
    const d = lib();
    const r = saveRubric(d, "EMG-short", { passScore: 3.8, criteria: [{ id: "hook", weight: 4, minScore: null }, { id: "pacing", minScore: 2, anchors: { 5: "very fast" } }] });
    assert.equal(r.version, 2);
    const now = loadRubric(d, "EMG", "short");
    assert.equal(now.passScore, 3.8);
    assert.equal(now.criteria[0].weight, 4);
    assert.equal(now.criteria[0].minScore, undefined);
    assert.equal(now.criteria[1].minScore, 2);
    assert.equal(now.criteria[1].anchors[5], "very fast");
    assert.match(readFileSync(path.join(d, "rubrics", "EMG-short.yaml"), "utf8"), /# keep this comment/);
    assert.equal(readFileSync(path.join(d, "rubrics", "history", "EMG-short-v1.yaml"), "utf8"), YAML_TEXT);
  });
  it("replaces an anchor in place instead of adding a twin key", () => {
    const d = lib();
    saveRubric(d, "EMG-short", { criteria: [{ id: "pacing", anchors: { 5: "very fast" } }] });
    const file = path.join(d, "rubrics", "EMG-short.yaml");
    let text = readFileSync(file, "utf8");
    assert.equal((text.match(/very fast/g) ?? []).length, 1);
    assert.equal((text.match(/^\s+5:/gm) ?? []).length, 2); // hook and pacing, one each
    // a file that spells the keys as strings
    writeFileSync(file, text.replace(/^(\s+)5: very fast/m, '$1"5": very fast'));
    saveRubric(d, "EMG-short", { criteria: [{ id: "pacing", anchors: { 5: "lightning" } }] });
    text = readFileSync(file, "utf8");
    assert.equal((text.match(/lightning/g) ?? []).length, 1);
    assert.doesNotMatch(text, /very fast/);
    assert.equal(loadRubric(d, "EMG", "short").criteria[1].anchors[5], "lightning");
  });
  it("does nothing when nothing changes", () => {
    const d = lib();
    assert.equal(saveRubric(d, "EMG-short", { passScore: 3.6, criteria: [{ id: "hook", weight: 3, minScore: 3 }] }).version, 1);
    assert.equal(existsSync(path.join(d, "rubrics", "history")), false);
  });
  it("rejects bad input without changing the file", () => {
    const d = lib();
    for (const bad of [{ passScore: 9 }, { criteria: [{ id: "nope" }] }, { criteria: [{ id: "hook", weight: 0 }] }, { criteria: [{ id: "hook", weight: 5, minScore: 2.5 }] }, { criteria: [{ id: "hook", weight: 5, question: "  " }] }]) {
      assert.throws(() => saveRubric(d, "EMG-short", bad as any));
    }
    assert.equal(readFileSync(path.join(d, "rubrics", "EMG-short.yaml"), "utf8"), YAML_TEXT);
    assert.throws(() => saveRubric(d, "../x", {}), /bad rubric name/);
  });
});

describe("rubric proposals", () => {
  it("lists newest first and removes one", () => {
    const d = lib();
    const dir = path.join(d, "rubrics", "proposals");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "2026-12-01-a.md"), "# Proposal one\n\nbody");
    writeFileSync(path.join(dir, "2026-12-03-b.md"), "# Proposal two\n\nbody");
    assert.deepEqual(listProposals(d).map((p) => p.title), ["Proposal two", "Proposal one"]);
    assert.throws(() => dismissProposal(d, "../EMG-short.yaml"), /no such proposal/);
    dismissProposal(d, "2026-12-03-b.md");
    assert.equal(listProposals(d).length, 1);
  });
});
