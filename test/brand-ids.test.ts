import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config/config.js";
import { renameBrandIds } from "../src/update/brand-ids.js";
import { dataVersion, migrate } from "../src/update/migrations.js";

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (file: string) => readFileSync(file, "utf8");

const STUDIO = `# studio settings
port: 7374
brands:
  # the game dev channel
  A:
    language: en
  B:
    preview:
      pass: auto # explainers pass by themselves
`;
const LOCAL = `brands:
  A:
    antro: Entro
  B:
    gates:
      review: continue
`;

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of readdirSync(dir)) {
    const f = path.join(dir, n);
    if (statSync(f).isDirectory()) Object.assign(out, snapshot(f));
    else out[f] = read(f);
  }
  return out;
}

function makeHome(): string {
  const h = mkdtempSync(path.join(tmpdir(), "studio-brand-ids-"));
  write(path.join(h, "studio.yaml"), STUDIO);
  write(path.join(h, "studio.local.yaml"), LOCAL);
  write(path.join(h, "niche", "B.yaml"), "name: Baseline\nbrand_file: brands/B/BRAND.md\n");
  write(path.join(h, "projects", "p1", "project.json"), JSON.stringify({ id: "p1", brand: "A" }, null, 2) + "\n");
  write(
    path.join(h, "projects", "p1", "review", "pack", "pack.json"),
    JSON.stringify({ project: { brand: "A" }, rubric: { name: "A-short", brand: "A" } }, null, 2) + "\n",
  );
  write(path.join(h, "projects", "p1", "review", "pack", "pack.md"), "# Pack\n\n## Rubric A-short\n\ntext\n");
  write(path.join(h, "ideas", "i1.md"), "---\ntitle: Hello\nbrand: B\n---\n\nBrand B, long. Source: research.\n");
  write(path.join(h, "library", "references", "r.meta.yaml"), "title: r\nbrands:\n  - A\nfit:\n  - brand-b\nbrand_notes:\n  brand-a: ok\nadapt_brand_b: yes\n");
  write(
    path.join(h, "library", "research", "a-2026-12-07.meta.yaml"),
    "kind: research\ntitle: What's working, Brand A, this week\ndata:\n  brand: A\n",
  );
  write(path.join(h, "library", "rubrics", "A-short.yaml"), "name: A-short\nbrand: A\ncriteria: []\n");
  write(
    path.join(h, "library", "lessons", "ideas.jsonl"),
    `{"brand":"B","note":"x"}\n{"brand":"A","note":"y"}\n`,
  );
  write(path.join(h, "library", "lessons", "a.md"), "lessons for a\n");
  write(path.join(h, "library", "taxonomy.yaml"), "fit: [brand-a, brand-b, either]\n");
  write(path.join(h, "library", ".index", "index.db"), "db");
  write(path.join(h, "backups", "x", "studio.yaml"), "brands:\n  A:\n");
  return h;
}

test("renameBrandIds renames ids across config, niche, projects, ideas and library", async () => {
  const h = makeHome();
  const backups = snapshot(path.join(h, "backups"));
  const changes = await renameBrandIds(h);
  assert.ok(changes.length > 5);

  const studio = read(path.join(h, "studio.yaml"));
  assert.match(studio, /# studio settings/);
  assert.match(studio, /# the game dev channel/);
  assert.match(studio, /# explainers pass by themselves/);
  assert.match(studio, /^ {2}EMG:$/m);
  assert.match(studio, /^ {2}BLS:$/m);
  assert.doesNotMatch(studio, /^ {2}[AB]:$/m);
  assert.doesNotMatch(studio, /antro:/); // local has it for EMG, and BLS got it in local

  const local = read(path.join(h, "studio.local.yaml"));
  assert.match(local, /EMG:\n {4}antro: Entro/);
  assert.match(local, /BLS:\n {4}gates:\n {6}review: continue\n {4}antro: B/);
  assert.doesNotMatch(local, /antro: A/);

  assert.deepEqual(Object.keys(loadConfig(h).brands).sort(), ["BLS", "EMG"]);
  assert.equal(loadConfig(h).brands.BLS.antro, "B");
  assert.equal(loadConfig(h).brands.EMG.antro, "Entro");

  assert.ok(!existsSync(path.join(h, "niche", "B.yaml")));
  assert.match(read(path.join(h, "niche", "BLS.yaml")), /brands\/BLS\/BRAND\.md/);

  assert.equal(JSON.parse(read(path.join(h, "projects", "p1", "project.json"))).brand, "EMG");
  const pack = JSON.parse(read(path.join(h, "projects", "p1", "review", "pack", "pack.json")));
  assert.equal(pack.project.brand, "EMG");
  assert.deepEqual(pack.rubric, { name: "EMG-short", brand: "EMG" });
  assert.match(read(path.join(h, "projects", "p1", "review", "pack", "pack.md")), /^## Rubric EMG-short$/m);

  const idea = read(path.join(h, "ideas", "i1.md"));
  assert.match(idea, /^brand: BLS$/m);
  assert.match(idea, /^BLS, long\. Source: research\.$/m);

  const meta = read(path.join(h, "library", "references", "r.meta.yaml"));
  assert.match(meta, /brands:\n {2}- EMG\n/);
  assert.match(meta, /- brand-bls/);
  assert.match(meta, /brand-emg: ok/);
  assert.match(meta, /adapt_brand_bls: yes/);
  const research = read(path.join(h, "library", "research", "a-2026-12-07.meta.yaml"));
  assert.match(research, /What's working, EMG, this week/);
  assert.match(research, /^ {2}brand: EMG$/m);

  assert.ok(!existsSync(path.join(h, "library", "rubrics", "A-short.yaml")));
  assert.equal(read(path.join(h, "library", "rubrics", "EMG-short.yaml")), "name: EMG-short\nbrand: EMG\ncriteria: []\n");

  assert.equal(read(path.join(h, "library", "lessons", "ideas.jsonl")), `{"brand":"BLS","note":"x"}\n{"brand":"EMG","note":"y"}\n`);
  assert.ok(!existsSync(path.join(h, "library", "lessons", "a.md")));
  assert.ok(existsSync(path.join(h, "library", "lessons", "emg.md")));
  assert.equal(read(path.join(h, "library", "taxonomy.yaml")), "fit: [brand-emg, brand-bls, either]\n");
  assert.ok(!existsSync(path.join(h, "library", ".index", "index.db")));

  assert.deepEqual(snapshot(path.join(h, "backups")), backups);

  // idempotent
  const before = snapshot(h);
  assert.deepEqual(await renameBrandIds(h), []);
  assert.deepEqual(snapshot(h), before);
});

test("a null brand entry and an old plus new key in one file are handled", async () => {
  const h = mkdtempSync(path.join(tmpdir(), "studio-brand-ids-"));
  write(path.join(h, "studio.yaml"), "brands:\n  A:\n  EMG:\n    language: zh\n  B:\n    language: en\n  BLS:\n");
  await renameBrandIds(h);
  const b = loadConfig(h).brands;
  assert.deepEqual(Object.keys(b).sort(), ["BLS", "EMG"]);
  assert.equal(b.EMG.language, "zh-Hant");
  assert.equal(b.EMG.antro, "A");
  assert.equal(b.BLS.language, "en"); // copied over from the old entry
  assert.equal(b.BLS.antro, "B");
  assert.deepEqual(await renameBrandIds(h), []);
});

test("a shipped EMG-short rubric is replaced by the person's edited A-short", async () => {
  const h = makeHome();
  write(path.join(h, "library", "rubrics", "A-short.yaml"), "name: A-short\nbrand: A\ncriteria:\n  - mine\n");
  write(path.join(h, "library", "rubrics", "EMG-short.yaml"), "name: EMG-short\nbrand: EMG\ncriteria: []\n");
  await renameBrandIds(h);
  assert.equal(read(path.join(h, "library", "rubrics", "EMG-short.yaml")), "name: EMG-short\nbrand: EMG\ncriteria:\n  - mine\n");
  assert.ok(!existsSync(path.join(h, "library", "rubrics", "A-short.yaml")));
});

test("migrate runs the rename once", async () => {
  const h = makeHome();
  const first = await migrate(h);
  assert.equal(first.to, 2);
  assert.deepEqual(first.ran, ["Rename brands A and B to EMG and BLS"]);
  assert.equal(dataVersion(h), 2);
  assert.match(read(path.join(h, "studio.yaml")), /^ {2}EMG:$/m);
  assert.deepEqual((await migrate(h)).ran, []);
});

test("hand-written config keeps its comments, columns and CRLF line endings", async () => {
  const h = mkdtempSync(path.join(tmpdir(), "studio-brand-ids-"));
  const crlf = (lines: string[]) => lines.join("\r\n") + "\r\n";
  write(path.join(h, "studio.yaml"), crlf([
    "port: 7374                 # web UI",
    "brands:",
    "  A:                       # game dev",
    "    gates: { preview: pause, review: pause }",
    "    # antro: Entro",
    "  B:                       # topics",
    "    language: en           # default",
    "",
    "whisper:                   # speech to text",
    "  model: medium.en",
  ]));
  await renameBrandIds(h);
  assert.equal(read(path.join(h, "studio.yaml")), crlf([
    "port: 7374                 # web UI",
    "brands:",
    "  EMG:                     # game dev",
    "    gates: { preview: pause, review: pause }",
    "    antro: A",
    "    # antro: Entro",
    "  BLS:                     # topics",
    "    language: en           # default",
    "    antro: B",
    "",
    "whisper:                   # speech to text",
    "  model: medium.en",
  ]));
});

test("mixed line endings stay as they were", async () => {
  const h = mkdtempSync(path.join(tmpdir(), "studio-brand-ids-"));
  write(path.join(h, "studio.yaml"), "brands:\r\n  A:   # game dev\r\n    antro: Entro\r\n  B:\r\n    language: en\r\n\n# note\n");
  await renameBrandIds(h);
  assert.equal(read(path.join(h, "studio.yaml")), "brands:\r\n  EMG: # game dev\r\n    antro: Entro\r\n  BLS:\r\n    language: en\r\n    antro: B\r\n\n# note\n");
});

test("release copies waiting in .studio/merge and their pending list follow the rename", async () => {
  const h = makeHome();
  write(path.join(h, ".studio", "merge", "library", "rubrics", "A-short.yaml"), "# Rubric v1: Brand A (game dev) shorts.\nname: A-short\nbrand: A\n");
  write(path.join(h, ".studio", "merge", "library", "hooks", "x.meta.yaml"), "adapt_brand_a: wobble\nfit:\n  - brand-b\n");
  write(path.join(h, ".studio", "update-state.json"), JSON.stringify({ skipped: [], installs: [], pending: [{ path: "library/rubrics/A-short.yaml", copy: ".studio/merge/library/rubrics/A-short.yaml", version: "0.2.9" }] }, null, 2) + "\n");
  await renameBrandIds(h);
  assert.equal(read(path.join(h, ".studio", "merge", "library", "rubrics", "EMG-short.yaml")), "# Rubric v1: EMG (game dev) shorts.\nname: EMG-short\nbrand: EMG\n");
  assert.equal(read(path.join(h, ".studio", "merge", "library", "hooks", "x.meta.yaml")), "adapt_brand_emg: wobble\nfit:\n  - brand-bls\n");
  const state = JSON.parse(read(path.join(h, ".studio", "update-state.json")));
  assert.deepEqual(state.pending, [{ path: "library/rubrics/EMG-short.yaml", copy: ".studio/merge/library/rubrics/EMG-short.yaml", version: "0.2.9" }]);
  assert.deepEqual(await renameBrandIds(h), []);
});
