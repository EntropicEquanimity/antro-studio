import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { busyJobs, withBusy } from "../src/update/busy.js";
import { StudioHome } from "../src/update/home.js";
import { migrate } from "../src/update/migrations.js";
import { systemRunner, tarCommand, type Runner } from "../src/update/runner.js";
import { compareVersions } from "../src/update/semver.js";
import { applyShipped, buildManifest, pendingCopyName, sha256File } from "../src/update/shipped.js";
import { generateKey, signMessage, verifySignature } from "../src/update/sign.js";
import { GitHubReleases, type Asset, type Release, type ReleaseSource } from "../src/update/source.js";
import { setupHome, Updater, type UpdateMode } from "../src/update/updater.js";
import { fixedClock } from "../src/util/clock.js";

const tmp = (p: string) => mkdtempSync(path.join(tmpdir(), `studio-upd-${p}-`));
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (file: string) => readFileSync(file, "utf8");
const KEY = generateKey();

test("versions: semver order, pre-releases before their release", () => {
  const sorted = ["0.10.0", "0.2.0", "0.2.0-beta.2", "0.2.0-beta.10", "1.0.0", "0.2.1"].sort(compareVersions);
  assert.deepEqual(sorted, ["0.2.0-beta.2", "0.2.0-beta.10", "0.2.0", "0.2.1", "0.10.0", "1.0.0"]);
  assert.ok(compareVersions("v0.3.0", "0.2.9") > 0);
});

test("signatures: antro's scheme (ed25519 over SHA256SUMS, base64), tampering refused", () => {
  const msg = Buffer.from("abc  antro-studio.tar.gz\n");
  const sig = signMessage(KEY.seed, msg);
  verifySignature(KEY.publicKey, msg, sig);
  assert.throws(() => verifySignature(KEY.publicKey, Buffer.from("abd  antro-studio.tar.gz\n"), sig), /signature doesn't match/);
  assert.throws(() => verifySignature(generateKey().publicKey, msg, sig), /signature doesn't match/);
  assert.throws(() => signMessage("not a seed", msg), /SIGNING_KEY/);
});

test("GitHub releases: only this app's tags in the shared repo, newest first, no drafts or unasked pre-releases", async () => {
  const seen: { url: string; auth?: string }[] = [];
  const fake = (async (url: string, init: any) => {
    seen.push({ url, auth: init.headers.Authorization });
    return new Response(JSON.stringify([
      { tag_name: "antro-v0.9.0", assets: [] },
      { tag_name: "studio-v0.2.0", assets: [{ name: "antro-studio.tar.gz", size: 1, browser_download_url: "https://dl/x", url: "https://api/x" }] },
      { tag_name: "studio-v0.3.0-beta.1", prerelease: true, assets: [] },
      { tag_name: "studio-v0.4.0", draft: true, assets: [] },
      { tag_name: "studio-v0.10.0", assets: [] },
      { tag_name: "studio-nightly", assets: [] },
    ]), { status: 200 });
  }) as typeof fetch;
  const src = new GitHubReleases({ repo: "o/antro-releases", tagPrefix: "studio-", fetch: fake });
  assert.deepEqual((await src.list({ prerelease: false })).map((r) => r.version), ["0.10.0", "0.2.0"]);
  assert.deepEqual((await src.list({ prerelease: true })).map((r) => r.version), ["0.10.0", "0.3.0-beta.1", "0.2.0"]);
  assert.match(seen[0].url, /repos\/o\/antro-releases\/releases\?per_page=100$/);
  assert.equal(seen[0].auth, undefined); // public repo: no token needed
  const withToken = new GitHubReleases({ repo: "o/r", tagPrefix: "studio-", token: "t", fetch: (async (_u: string, i: any) => {
    assert.equal(i.headers.Authorization, "Bearer t");
    return new Response("{}", { status: 401 });
  }) as typeof fetch });
  await assert.rejects(withToken.list({ prerelease: false }), /did not accept the update token/);
});

test("shipped files: new copied, untouched updated, edited kept with the new copy beside it, deleted stays deleted", () => {
  const home = tmp("home");
  const v1 = tmp("v1");
  const v2 = tmp("v2");
  write(path.join(v1, "library/styles/a.meta.yaml"), "a1");
  write(path.join(v1, "library/styles/b.meta.yaml"), "b1");
  write(path.join(v1, "library/rubrics/EMG-short.yaml"), "r1");
  write(path.join(v1, "studio.yaml"), "s1");
  const m1 = buildManifest(v1);
  const first = applyShipped({ home, from: v1, next: m1, version: "0.1.0" });
  assert.equal(first.written.length, 4);
  assert.ok(first.written.every((w) => w.created));

  write(path.join(home, "library/rubrics/EMG-short.yaml"), "r1 edited by the person"); // edited here
  rmSync(path.join(home, "studio.yaml")); // removed here
  write(path.join(home, "library/my-own.yaml"), "mine"); // the person's own file

  write(path.join(v2, "library/styles/a.meta.yaml"), "a2");
  write(path.join(v2, "library/styles/b.meta.yaml"), "b1");
  write(path.join(v2, "library/rubrics/EMG-short.yaml"), "r2");
  write(path.join(v2, "studio.yaml"), "s2");
  write(path.join(v2, ".claude/skills/new/SKILL.md"), "new skill");
  const replaced: string[] = [];
  const res = applyShipped({ home, from: v2, next: buildManifest(v2), previous: m1, version: "0.2.0", beforeReplace: (r) => replaced.push(r) });
  assert.equal(read(path.join(home, "library/styles/a.meta.yaml")), "a2");
  assert.deepEqual(replaced, ["library/styles/a.meta.yaml"]);
  assert.equal(read(path.join(home, "library/rubrics/EMG-short.yaml")), "r1 edited by the person");
  assert.equal(read(path.join(home, ".studio/merge/library/rubrics/EMG-short.yaml")), "r2");
  assert.deepEqual(res.pending, [{ path: "library/rubrics/EMG-short.yaml", copy: ".studio/merge/library/rubrics/EMG-short.yaml", version: "0.2.0" }]);
  assert.equal(existsSync(path.join(home, "studio.yaml")), false);
  assert.equal(read(path.join(home, ".claude/skills/new/SKILL.md")), "new skill");
  assert.equal(read(path.join(home, "library/my-own.yaml")), "mine");

  // A later release replaces the older copy instead of piling them up.
  write(path.join(v2, "library/rubrics/EMG-short.yaml"), "r3");
  applyShipped({ home, from: v2, next: buildManifest(v2), previous: buildManifest(v2), version: "0.3.0" });
  assert.equal(read(path.join(home, ".studio/merge/library/rubrics/EMG-short.yaml")), "r3");
  assert.equal(pendingCopyName("library/x.meta.yaml"), ".studio/merge/library/x.meta.yaml");
});

// ---------------------------------------------------------------- full updater against a fake GitHub

/** Build a release folder like tools/release.ts does: tarball, SHA256SUMS, signature. */
function makeRelease(root: string, version: string, shipped: Record<string, string>, o: { sign?: "good" | "bad" | "none"; corrupt?: boolean; reports?: string; lock?: unknown } = {}): Release {
  const stage = path.join(root, `stage-${version}`);
  write(path.join(stage, "release.json"), JSON.stringify({ app: "antro-studio", version: o.reports ?? version, publicKey: KEY.publicKey }));
  write(path.join(stage, "dist/cli/main.js"), "// fake build\n");
  if (o.lock) write(path.join(stage, "package-lock.json"), JSON.stringify({ version, ...(o.lock as object) }));
  for (const [rel, text] of Object.entries(shipped)) write(path.join(stage, "shipped", rel), text);
  write(path.join(stage, "shipped-manifest.json"), JSON.stringify(buildManifest(path.join(stage, "shipped"))));
  const out = path.join(root, `out-${version}`);
  mkdirSync(out, { recursive: true });
  const tarball = path.join(out, "antro-studio.tar.gz");
  execFileSync(tarCommand(), ["-czf", tarball, "-C", stage, "."]);
  const sums = `${sha256File(tarball)}  antro-studio.tar.gz\n`;
  write(path.join(out, "SHA256SUMS"), sums);
  if (o.corrupt) write(tarball, "corrupted");
  if ((o.sign ?? "good") !== "none") write(path.join(out, "SHA256SUMS.sig"), o.sign === "bad" ? signMessage(generateKey().seed, Buffer.from(sums)) : signMessage(KEY.seed, Buffer.from(sums)));
  const assets: Asset[] = ["antro-studio.tar.gz", "SHA256SUMS", "SHA256SUMS.sig"]
    .filter((n) => existsSync(path.join(out, n)))
    .map((n) => ({ name: n, size: 0, url: path.join(out, n), apiUrl: path.join(out, n) }));
  return { version, tag: `studio-v${version}`, notes: `notes ${version}`, url: `https://example/${version}`, published: "2026-12-04T00:00:00Z", prerelease: false, assets };
}

class FakeSource implements ReleaseSource {
  releases: Release[] = [];
  async list() {
    return [...this.releases].sort((a, b) => compareVersions(b.version, a.version));
  }
  async download(a: Asset, file: string) {
    writeFileSync(file, readFileSync(a.url));
  }
}

/** Real tar; npm ci is skipped; the new version's "node main.js version|update migrate" is answered from its release.json. */
function fakeRunner(log: string[], o: { npmFails?: boolean; migrations?: string[] } = {}): Runner {
  return async (cmd, args, opt) => {
    log.push([path.basename(cmd), ...args.slice(0, 3)].join(" "));
    if (cmd === "npm") return o.npmFails ? { code: 1, stdout: "", stderr: "npm ERR! network" } : { code: 0, stdout: "", stderr: "" };
    if (args.includes("version")) {
      const rel = JSON.parse(read(path.join(path.dirname(path.dirname(path.dirname(args[0]))), "release.json")));
      return { code: 0, stdout: JSON.stringify({ version: rel.version }), stderr: "" };
    }
    if (args.includes("migrate")) return { code: 0, stdout: JSON.stringify({ ran: o.migrations ?? [] }), stderr: "" };
    return systemRunner(cmd, args, opt);
  };
}

function setup(o: { mode?: UpdateMode; runner?: Runner; publicKey?: string } = {}) {
  const root = tmp("e2e");
  const homeDir = path.join(root, "home");
  const home = new StudioHome(homeDir);
  // Pretend 0.1.0 was installed with one style, one rubric and studio.yaml.
  const v1 = makeRelease(root, "0.1.0", { "library/styles/a.meta.yaml": "a1", "library/rubrics/EMG-short.yaml": "r1", "studio.yaml": "s1" });
  mkdirSync(home.appDir("0.1.0"), { recursive: true });
  execFileSync(tarCommand(), ["-xzf", v1.assets[0].url, "-C", home.appDir("0.1.0")]);
  setupHome({ home, version: "0.1.0", publicKey: "", appRoot: home.appDir("0.1.0"), asset: "antro-studio.tar.gz", clock: fixedClock("2026-12-04T10:00:00Z") });
  write(path.join(homeDir, "projects/p1/project.yaml"), "title: my project\n");
  const source = new FakeSource();
  const log: string[] = [];
  const make = (version: string) => new Updater({
    home, source, version, publicKey: o.publicKey ?? KEY.publicKey,
    config: { mode: o.mode ?? "tell", checkHours: 6, prerelease: false, asset: "antro-studio.tar.gz" },
    run: o.runner ?? fakeRunner(log),
    clock: fixedClock("2026-12-04T12:00:00Z"),
    backup: { sources: [{ name: "projects", dir: path.join(homeDir, "projects") }, { name: "library", dir: path.join(homeDir, "library") }], files: [{ name: "studio.yaml", file: path.join(homeDir, "studio.yaml") }] },
  });
  return { root, homeDir, home, source, log, make };
}

test("update flow: check prepares and tells, install switches and merges, rollback undoes and isn't offered again", async () => {
  const t = setup();
  assert.equal(read(path.join(t.homeDir, "studio.mjs")).includes("current.json"), true);
  assert.deepEqual(JSON.parse(read(path.join(t.homeDir, ".mcp.json"))).mcpServers.studio.args.at(-1), "mcp");
  const u = t.make("0.1.0");
  assert.equal(u.due(), true);
  assert.equal(u.notice(), undefined);

  t.source.releases.push(makeRelease(t.root, "0.2.0", { "library/styles/a.meta.yaml": "a2", "library/rubrics/EMG-short.yaml": "r2", "studio.yaml": "s2", "library/hooks/new.meta.yaml": "h" }));
  write(path.join(t.homeDir, "library/rubrics/EMG-short.yaml"), "r1 + my lesson"); // the person tuned the rubric
  const st = await u.check();
  assert.equal(st.ready?.version, "0.2.0");
  assert.ok(existsSync(path.join(t.home.appDir("0.2.0"), "dist/cli/main.js")));
  assert.equal(t.home.current()?.version, "0.1.0", "tell mode doesn't install");
  assert.match(u.notice()!, /Update ready: antro-studio 0\.2\.0 \(you have 0\.1\.0\)\. Install it with: studio update install/);
  assert.deepEqual(t.log.filter((l) => l.startsWith("npm")), ["npm ci --omit=dev --no-audit"]);
  assert.equal(u.due(), false, "checked just now");

  const after = await u.install();
  assert.deepEqual(t.home.current(), { version: "0.2.0", previous: "0.1.0" });
  assert.equal(after.ready, undefined);
  assert.equal(read(path.join(t.homeDir, "library/styles/a.meta.yaml")), "a2");
  assert.equal(read(path.join(t.homeDir, "library/hooks/new.meta.yaml")), "h");
  assert.equal(read(path.join(t.homeDir, "library/rubrics/EMG-short.yaml")), "r1 + my lesson");
  assert.deepEqual(after.pending.map((p) => p.copy), [".studio/merge/library/rubrics/EMG-short.yaml"]);
  assert.equal(after.version, "0.2.0");
  assert.equal(after.running, "0.1.0");
  assert.deepEqual(after.rollback, { from: "0.2.0", to: "0.1.0" });
  const backup = u.state().installs.at(-1)!.backup;
  assert.equal(read(path.join(backup, "data/projects/p1/project.yaml")), "title: my project\n");
  assert.equal(read(path.join(backup, "shipped/library/styles/a.meta.yaml")), "a1");

  // The new version confirms on its first start.
  t.make("0.2.0").confirm();
  assert.ok(u.state().installs.at(-1)!.confirmedAt);

  const back = await t.make("0.2.0").rollback();
  assert.equal(t.home.current()?.version, "0.1.0");
  assert.equal(read(path.join(t.homeDir, "library/styles/a.meta.yaml")), "a1");
  assert.equal(existsSync(path.join(t.homeDir, "library/hooks/new.meta.yaml")), false);
  assert.equal(read(path.join(t.homeDir, "library/rubrics/EMG-short.yaml")), "r1 + my lesson");
  assert.equal(back.pending.length, 0);
  assert.equal(existsSync(path.join(t.homeDir, ".studio/merge/library/rubrics/EMG-short.yaml")), false);
  assert.deepEqual(u.state().skipped, ["0.2.0"]);

  const again = await u.check();
  assert.equal(again.ready, undefined, "a rolled-back version isn't offered again");
  assert.equal((await u.check({ force: true })).ready?.version, "0.2.0", "unless asked");
});

test("update refuses a bad checksum, a bad or missing signature, a smoke-test mismatch, and a failed npm ci", async () => {
  const cases: [string, Partial<Parameters<typeof makeRelease>[3]>, RegExp][] = [
    ["0.2.0", { corrupt: true }, /doesn't match its checksum/],
    ["0.2.1", { sign: "bad" }, /signature doesn't match/],
    ["0.2.2", { sign: "none" }, /not signed/],
    ["0.2.3", { reports: "0.0.9" }, /smoke test reported version "0\.0\.9"/],
  ];
  for (const [v, o, err] of cases) {
    const t = setup();
    t.source.releases = [makeRelease(t.root, v, { "studio.yaml": "s" }, o)];
    await assert.rejects(t.make("0.1.0").check(), err);
    assert.equal(t.make("0.1.0").status().ready, undefined);
    assert.match(t.make("0.1.0").status().lastError!, err);
    assert.equal(existsSync(t.home.appDir(v)), false);
  }
  const t = setup({ runner: fakeRunner([], { npmFails: true }) });
  t.source.releases = [makeRelease(t.root, "0.2.0", { "studio.yaml": "s" })];
  await assert.rejects(t.make("0.1.0").check(), /npm ci\) failed: npm ERR! network/);
});

test("update waits for running work; auto mode installs when idle", async () => {
  const t = setup({ mode: "auto" });
  t.source.releases = [makeRelease(t.root, "0.2.0", { "studio.yaml": "s1" })];
  const u = t.make("0.1.0");
  await withBusy(t.home.busyDir, "render p1", async () => {
    assert.deepEqual(busyJobs(t.home.busyDir).map((b) => b.label), ["render p1"]);
    const st = await u.check();
    assert.equal(st.ready?.version, "0.2.0");
    assert.equal(t.home.current()?.version, "0.1.0", "auto waits while a render runs");
    await assert.rejects(u.install(), /waiting for running work to finish \(render p1\)/);
  });
  assert.deepEqual(busyJobs(t.home.busyDir), []);
  await u.check();
  assert.equal(t.home.current()?.version, "0.2.0", "auto installs once idle");
});

test("update: a migration makes rollback restore the whole text backup", async () => {
  const t = setup({ runner: fakeRunner([], { migrations: ["rename brand field"] }) });
  t.source.releases = [makeRelease(t.root, "0.2.0", { "studio.yaml": "s1" })];
  const u = t.make("0.1.0");
  await u.install();
  assert.equal(u.state().installs.at(-1)!.migrated, true);
  write(path.join(t.homeDir, "projects/p1/project.yaml"), "brandName: A\n"); // what a migration might have done
  await t.make("0.2.0").rollback();
  assert.equal(read(path.join(t.homeDir, "projects/p1/project.yaml")), "title: my project\n");
});

test("updates are off for a git clone, and mode off skips background checks", async () => {
  const t = setup();
  const dev = t.make("dev");
  assert.match(dev.status().note!, /development copy/);
  assert.equal(dev.due(), false);
  await assert.rejects(dev.check(), /development copy/);
  const u = t.make("0.1.0");
  u.setMode("off");
  assert.equal(u.due(), false);
  assert.equal(u.status().mode, "off");
  assert.throws(() => u.setMode("sometimes" as any), /tell, auto or off/);
});

test("setup: verifies the download and copies data from a clone without overwriting", () => {
  const root = tmp("setup");
  const home = new StudioHome(path.join(root, "home"));
  const rel = makeRelease(root, "0.3.0", { "library/rubrics/EMG-short.yaml": "r", "studio.yaml": "s" });
  mkdirSync(home.appDir("0.3.0"), { recursive: true });
  mkdirSync(path.join(home.downloadsDir, "0.3.0"), { recursive: true });
  execFileSync(tarCommand(), ["-xzf", rel.assets[0].url, "-C", home.appDir("0.3.0")]);
  for (const a of rel.assets) writeFileSync(path.join(home.downloadsDir, "0.3.0", a.name), readFileSync(a.url));
  const clone = path.join(root, "clone");
  write(path.join(clone, "projects/p/project.yaml"), "x");
  write(path.join(clone, "library/rubrics/EMG-short.yaml"), "my rubric");
  const r = setupHome({ home, version: "0.3.0", publicKey: KEY.publicKey, appRoot: home.appDir("0.3.0"), asset: "antro-studio.tar.gz", adopt: clone, clock: fixedClock("2026-12-04T10:00:00Z") });
  assert.deepEqual(r.adopted, ["projects", "library"]);
  assert.equal(r.pending, 1);
  assert.equal(read(path.join(home.dir, "library/rubrics/EMG-short.yaml")), "my rubric");
  assert.equal(home.current()?.version, "0.3.0");
  assert.throws(() => setupHome({ home, version: "0.3.0", publicKey: KEY.publicKey, appRoot: root, asset: "antro-studio.tar.gz", clock: fixedClock("2026-12-04T10:00:00Z") }), /setup expects/);
});

test("migrations run in order once", async () => {
  const home = tmp("mig");
  const ran: number[] = [];
  const steps = [3, 2].map((to) => ({ to, title: `to ${to}`, run: () => void ran.push(to) }));
  assert.deepEqual(await migrate(home, steps), { from: 1, to: 3, ran: ["to 2", "to 3"] });
  assert.deepEqual(await migrate(home, steps), { from: 3, to: 3, ran: [] });
  assert.deepEqual(ran, [2, 3]);
});

test("CLI: agents can read update status but not install, roll back or change the mode", () => {
  const cli = path.resolve(import.meta.dirname, "..", "src/cli/main.ts");
  const run = (args: string[]) => {
    try {
      return { out: execFileSync(process.execPath, ["--import", "tsx", cli, ...args], { encoding: "utf8", env: { ...process.env, CLAUDECODE: "1" }, stdio: ["ignore", "pipe", "pipe"] }), code: 0 };
    } catch (e: any) {
      return { out: String(e.stderr), code: e.status };
    }
  };
  assert.equal(JSON.parse(run(["--json", "update", "status"]).out).version, "dev");
  for (const args of [["update", "install"], ["update", "rollback"], ["update", "mode", "auto"]]) {
    const r = run(args);
    assert.equal(r.code, 1);
    assert.match(r.out, /only the person can/);
  }
});

test("launchers use the installer's private Node when it is there", () => {
  const dir = tmp("launch");
  const home = new StudioHome(dir);
  home.writeLaunchers();
  assert.match(read(path.join(dir, "studio-ui.cmd")), /runtime\\node\.exe/);
  assert.equal(JSON.parse(read(path.join(dir, ".mcp.json"))).mcpServers.studio.command, "node");
  write(path.join(dir, "runtime", "node.exe"), "");
  home.writeLaunchers();
  assert.equal(JSON.parse(read(path.join(dir, ".mcp.json"))).mcpServers.studio.command, path.join(dir, "runtime", "node.exe"));
});

test("running an older installer does not roll an install back", () => {
  const dir = tmp("older");
  const home = new StudioHome(dir);
  write(path.join(home.appDir("0.1.0"), "shipped-manifest.json"), "{}");
  write(path.join(home.appDir("0.3.0"), "shipped-manifest.json"), "{}");
  const o = { home, publicKey: "", asset: "antro-studio.tar.gz", clock: fixedClock("2026-12-04T10:00:00Z") };
  setupHome({ ...o, version: "0.3.0", appRoot: home.appDir("0.3.0") });
  setupHome({ ...o, version: "0.1.0", appRoot: home.appDir("0.1.0") });
  assert.equal(home.current()?.version, "0.3.0");
});

test("an update with the same package list reuses the installed packages instead of running npm ci", async () => {
  const t = setup();
  const lock = { packages: { "": { version: "x", dependencies: { zod: "1" } }, "node_modules/zod": { version: "1.0.0" } } };
  write(path.join(t.home.appDir("0.1.0"), "package-lock.json"), JSON.stringify({ version: "0.1.0", ...lock }));
  write(path.join(t.home.appDir("0.1.0"), "node_modules/zod/index.js"), "z");
  t.source.releases.push(makeRelease(t.root, "0.2.0", {}, { lock }));
  await t.make("0.1.0").check();
  assert.deepEqual(t.log.filter((l) => l.startsWith("npm")), []);
  assert.equal(read(path.join(t.home.appDir("0.2.0"), "node_modules/zod/index.js")), "z");
  // A different package list still installs.
  t.source.releases.push(makeRelease(t.root, "0.3.0", {}, { lock: { packages: { "": { dependencies: { zod: "2" } } } } }));
  await t.make("0.1.0").check();
  assert.equal(t.log.filter((l) => l.startsWith("npm")).length, 1);
});

test("the update timer keeps checking while the studio stays open, and stops when told", async () => {
  const { startUpdateTimer } = await import("../src/update/index.js");
  let n = 0;
  const stop = startUpdateTimer(() => { n++; }, { firstMs: 5, everyMs: 20 });
  await new Promise((r) => setTimeout(r, 120));
  stop();
  const seen = n;
  assert.ok(seen >= 3, `checked repeatedly (${seen})`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, seen, "no checks after stop");
  // a check that throws must not break the studio
  const stop2 = startUpdateTimer(() => { throw new Error("boom"); }, { firstMs: 1, everyMs: 5 });
  await new Promise((r) => setTimeout(r, 20));
  stop2();
});

test("GitHub listing picks studio tags next to antro tags and offers the newest one", async () => {
  const rel = (tag: string, extra = {}) => ({ tag_name: tag, draft: false, prerelease: false, assets: [], body: "", html_url: "", published_at: "", ...extra });
  const body = [rel("antro-v0.9.0"), rel("studio-v0.2.5"), rel("studio-v0.2.4"), rel("studio-v0.2.3"), rel("studio-v0.3.0-dev.1", { prerelease: true }), rel("studio-v0.2.6", { draft: true })];
  const src = new GitHubReleases({ repo: "o/r", tagPrefix: "studio-", fetch: (async () => new Response(JSON.stringify(body))) as any });
  assert.deepEqual((await src.list({ prerelease: false })).map((r) => r.version), ["0.2.5", "0.2.4", "0.2.3"]);
});
