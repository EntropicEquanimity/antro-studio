import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Clock } from "../util/clock.js";
import { backupText, pruneBackups, restoreText, type BackupSource } from "./backup.js";
import { busyJobs } from "./busy.js";
import { readJson, StudioHome, writeJsonAtomic } from "./home.js";
import type { Runner } from "./runner.js";
import { tarCommand } from "./runner.js";
import { compareVersions } from "./semver.js";
import { applyShipped, sha256File, type Manifest } from "./shipped.js";
import { parseSums, SIG_ASSET, SUMS_ASSET, verifySignature } from "./sign.js";
import { UpdateError, type Release, type ReleaseSource } from "./source.js";

/**
 * Self-update, the same behaviour as antro (antro PRs 10 and 11), adapted to a Node app:
 *
 * - check at start and every few hours; a newer release is downloaded, its signature and
 *   checksum verified, unpacked into app/<version>, `npm ci` run, and smoke tested
 *   (`studio version` must report the release's version). Then it is "ready";
 * - "tell" (default): the CLI and agents show "Update ready" until the person installs it;
 *   "auto": installed as soon as it is ready and nothing is busy; "off": no checks;
 * - install: back up text data, merge shipped files, run data migrations with the new code,
 *   then switch app/current.json. Nothing restarts: running processes finish on the old
 *   folder and the next start uses the new one;
 * - rollback: switch back and undo what the install changed. A rolled-back version is not
 *   offered again until the person asks for it.
 */
export type UpdateMode = "tell" | "auto" | "off";

export interface UpdateConfig {
  mode: UpdateMode;
  checkHours: number;
  prerelease: boolean;
  /** Release asset holding the build. */
  asset: string;
}

export interface InstallRecord {
  from: string;
  to: string;
  at: string;
  backup: string;
  written: { path: string; created: boolean }[];
  migrated: boolean;
  confirmedAt?: string;
  rolledBackAt?: string;
}

export interface UpdateState {
  mode?: UpdateMode;
  prerelease?: boolean;
  lastCheck?: string;
  lastError?: string;
  latest?: ReleaseInfo;
  ready?: ReleaseInfo & { preparedAt: string };
  skipped: string[];
  installs: InstallRecord[];
  pending: { path: string; copy: string; version: string }[];
}

export interface ReleaseInfo {
  version: string;
  notes: string;
  url: string;
  published: string;
}

export interface UpdateStatus {
  /** The installed version (what starts next). */
  version: string;
  /** The version of this process, which can be older right after an install. */
  running: string;
  /** Run from an installed studio home (false for a git clone). */
  installed: boolean;
  mode: UpdateMode;
  prerelease: boolean;
  lastCheck?: string;
  lastError?: string;
  latest?: ReleaseInfo;
  ready?: ReleaseInfo;
  /** Kept library/skill files with a newer shipped copy in .studio/merge to merge. */
  pending: { path: string; copy: string; version: string }[];
  rollback?: { to: string; from: string };
  busy: string[];
  note?: string;
}

export interface UpdaterDeps {
  home: StudioHome;
  source: ReleaseSource;
  /** Version of the running code ("dev" for a clone) and its release key. */
  version: string;
  publicKey: string;
  config: UpdateConfig;
  run: Runner;
  clock: Clock;
  /** Text data to back up before an install (projects, ideas, library, settings). */
  backup: { sources: BackupSource[]; files: { name: string; file: string }[] };
  /** node, for running the new version. */
  node?: string;
}

const emptyState = (): UpdateState => ({ skipped: [], installs: [], pending: [] });

/** The dependency part of package-lock.json: equal locks mean the installed packages can be reused. */
function sameDependencies(a: string, b: string): boolean {
  const norm = (f: string) => {
    const lock = readJson<any>(f, undefined);
    if (!lock) return undefined;
    delete lock.version;
    if (lock.packages?.[""]) delete lock.packages[""].version;
    return JSON.stringify(lock);
  };
  const x = norm(a);
  return x !== undefined && x === norm(b);
}

export class Updater {
  /** What a long step is doing right now, for a progress line in the UI. */
  phase: string | undefined;

  constructor(private readonly d: UpdaterDeps) {}

  private get h() { return this.d.home; }

  state(): UpdateState {
    return { ...emptyState(), ...readJson<Partial<UpdateState>>(this.h.stateFile, {}) };
  }

  private save(s: UpdateState): void {
    writeJsonAtomic(this.h.stateFile, s);
  }

  mode(): UpdateMode {
    return this.state().mode ?? this.d.config.mode;
  }

  prerelease(): boolean {
    return this.state().prerelease ?? this.d.config.prerelease;
  }

  setMode(mode: UpdateMode, prerelease?: boolean): void {
    if (!["tell", "auto", "off"].includes(mode)) throw new UpdateError(`mode must be tell, auto or off, not ${mode}`, "bad_mode");
    const s = this.state();
    s.mode = mode;
    if (prerelease !== undefined) s.prerelease = prerelease;
    this.save(s);
  }

  /** The version that starts next (installed), or the running one (clone). */
  currentVersion(): string {
    return this.h.current()?.version ?? this.d.version;
  }

  private enabled(): string | undefined {
    if (this.d.version === "dev") return "this is a development copy (a git clone); updates are off. Pull from git instead";
    if (!this.h.installed()) return "the studio isn't installed in a studio home; see docs/UPDATES.md";
    return undefined;
  }

  status(): UpdateStatus {
    const s = this.state();
    const last = s.installs.at(-1);
    const cur = this.currentVersion();
    const rollback = last && !last.rolledBackAt && last.to === cur && existsSync(this.h.appDir(last.from)) ? { from: last.to, to: last.from } : undefined;
    const ready = s.ready && compareVersions(s.ready.version, cur) > 0 && existsSync(this.h.appDir(s.ready.version)) ? s.ready : undefined;
    return {
      version: cur,
      running: this.d.version,
      installed: this.h.installed(),
      mode: this.mode(),
      prerelease: this.prerelease(),
      lastCheck: s.lastCheck,
      lastError: s.lastError,
      latest: s.latest,
      ready: ready && { version: ready.version, notes: ready.notes, url: ready.url, published: ready.published },
      pending: s.pending.filter((p) => existsSync(path.join(this.h.dir, ...p.copy.split("/")))),
      rollback,
      busy: busyJobs(this.h.busyDir).map((b) => b.label),
      note: this.enabled(),
    };
  }

  /** One line for the CLI's top of output, like a top-bar notice. Undefined when nothing to say. */
  notice(): string | undefined {
    const st = this.status();
    if (!st.ready) return undefined;
    return `Update ready: antro-studio ${st.ready.version} (you have ${this.currentVersion()}). Install it with: studio update install`;
  }

  /** Whether a background check is due (start, then every checkHours). */
  due(): boolean {
    if (this.enabled() || this.mode() === "off") return false;
    const last = this.state().lastCheck;
    return !last || this.d.clock.now().getTime() - Date.parse(last) >= this.d.config.checkHours * 3600_000;
  }

  /** Mark the running version as having started fine after an install. */
  confirm(): void {
    const s = this.state();
    const last = s.installs.at(-1);
    if (last && last.to === this.d.version && !last.confirmedAt && !last.rolledBackAt) {
      last.confirmedAt = this.d.clock.now().toISOString();
      this.save(s);
    }
  }

  /**
   * Look for a newer release; download, verify and prepare it. In auto mode, install it when
   * nothing is busy. force: also offer a version that was rolled back.
   */
  async check(o: { force?: boolean; background?: boolean } = {}): Promise<UpdateStatus> {
    const off = this.enabled();
    if (off) throw new UpdateError(off, "disabled");
    if (o.background && this.mode() === "off") return this.status();
    return this.locked(async () => {
      const s = this.state();
      s.lastCheck = this.d.clock.now().toISOString();
      try {
        const releases = await this.d.source.list({ prerelease: this.prerelease() });
        const cur = this.currentVersion();
        const next = releases.find((r) => compareVersions(r.version, cur) > 0 && (o.force || !s.skipped.includes(r.version)));
        s.latest = releases[0] && info(releases[0]);
        s.lastError = undefined;
        this.save(s);
        if (next && !(s.ready?.version === next.version && existsSync(this.h.appDir(next.version)))) await this.prepare(next);
      } catch (e: any) {
        const st = this.state();
        st.lastCheck = s.lastCheck;
        st.lastError = e.message;
        this.save(st);
        throw e;
      }
      if (this.mode() === "auto" && this.status().ready && !this.status().busy.length) await this.installLocked();
      return this.status();
    });
  }

  private async prepare(r: Release): Promise<void> {
    const asset = r.assets.find((a) => a.name === this.d.config.asset);
    const sums = r.assets.find((a) => a.name === SUMS_ASSET);
    const sig = r.assets.find((a) => a.name === SIG_ASSET);
    if (!asset || !sums) throw new UpdateError(`release ${r.tag} has no ${this.d.config.asset} or ${SUMS_ASSET}`, "bad_release");
    const dl = path.join(this.h.downloadsDir, r.version);
    rmSync(dl, { recursive: true, force: true });
    mkdirSync(dl, { recursive: true });
    const sumsFile = path.join(dl, SUMS_ASSET);
    this.phase = `Downloading ${r.version}`;
    await this.d.source.download(sums, sumsFile);
    if (this.d.publicKey) {
      if (!sig) throw new UpdateError(`release ${r.tag} is not signed; not installing it`, "unsigned");
      await this.d.source.download(sig, path.join(dl, SIG_ASSET));
    }
    const tarball = path.join(dl, asset.name);
    await this.d.source.download(asset, tarball);
    verifyDownload(dl, asset.name, this.d.publicKey);

    const dest = this.h.appDir(r.version);
    const partial = `${dest}.partial`;
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true });
    this.phase = "Unpacking the update";
    await this.must(tarCommand(), ["-xzf", tarball, "-C", partial], {}, "unpacking the release");
    // Most releases change only the studio's own code. When the package list is identical to the
    // installed version's, reuse its packages: no download, no wait, and it works offline.
    const curApp = this.h.appDir(this.currentVersion());
    if (existsSync(path.join(curApp, "node_modules")) && sameDependencies(path.join(curApp, "package-lock.json"), path.join(partial, "package-lock.json"))) {
      this.phase = "Copying the installed packages";
      cpSync(path.join(curApp, "node_modules"), path.join(partial, "node_modules"), { recursive: true });
    } else {
      this.phase = "Installing the update's packages (a few minutes)";
      await this.must("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: partial }, "installing its packages (npm ci)");
    }
    this.phase = "Testing the new version";
    const smoke = await this.must(this.node, [path.join(partial, "dist", "cli", "main.js"), "--json", "version"], { cwd: partial, env: { ...process.env, STUDIO_HOME: this.h.dir } }, "the smoke test");
    let reported = "";
    try {
      reported = JSON.parse(smoke.stdout).version;
    } catch {
      /* reported stays empty */
    }
    if (reported !== r.version) {
      rmSync(partial, { recursive: true, force: true });
      throw new UpdateError(`the smoke test reported version "${reported}", expected ${r.version}; not installing it`, "smoke");
    }
    rmSync(dest, { recursive: true, force: true });
    renameSync(partial, dest);
    rmSync(dl, { recursive: true, force: true });
    const s = this.state();
    s.ready = { ...info(r), preparedAt: this.d.clock.now().toISOString() };
    this.save(s);
  }

  /** Install the ready update (checking first if none is ready). Refuses while a job runs. */
  async install(o: { check?: boolean } = {}): Promise<UpdateStatus> {
    const off = this.enabled();
    if (off) throw new UpdateError(off, "disabled");
    if (!this.status().ready && o.check !== false) await this.check({ force: true });
    return this.locked(async () => {
      await this.installLocked();
      return this.status();
    });
  }

  private async installLocked(): Promise<void> {
    const st = this.status();
    if (!st.ready) throw new UpdateError("no update is ready; run `studio update check`", "nothing_ready");
    if (st.busy.length) throw new UpdateError(`waiting for running work to finish (${st.busy.join(", ")}); try again when it's done`, "busy");
    this.phase = "Installing the update";
    const to = st.ready.version;
    const from = this.currentVersion();
    const newApp = this.h.appDir(to);
    const stamp = this.d.clock.now().toISOString().replace(/[:.]/g, "-");
    const backup = path.join(this.h.backupsDir, `${stamp}-from-${from}`);

    backupText(path.join(backup, "data"), this.d.backup.sources, this.d.backup.files);
    if (existsSync(this.h.manifestFile)) copyFileSync(this.h.manifestFile, path.join(backup, "shipped-manifest.json"));

    const next = readJson<Manifest>(path.join(newApp, "shipped-manifest.json"), {});
    const previous = readJson<Manifest | undefined>(this.h.manifestFile, undefined);
    const shipped = applyShipped({
      home: this.h.dir,
      from: path.join(newApp, "shipped"),
      next,
      previous,
      version: to,
      beforeReplace: (rel) => {
        const dst = path.join(backup, "shipped", ...rel.split("/"));
        mkdirSync(path.dirname(dst), { recursive: true });
        copyFileSync(path.join(this.h.dir, ...rel.split("/")), dst);
      },
    });
    writeJsonAtomic(this.h.manifestFile, next);

    let migrated = false;
    try {
      const m = await this.must(this.node, [path.join(newApp, "dist", "cli", "main.js"), "--json", "update", "migrate"], { cwd: newApp, env: { ...process.env, STUDIO_HOME: this.h.dir } }, "data migrations");
      migrated = (JSON.parse(m.stdout).ran ?? []).length > 0;
    } catch (e) {
      // Put everything back as it was before failing.
      restoreText(path.join(backup, "data"), this.d.backup.sources, this.d.backup.files);
      this.undoShipped(backup, shipped.written);
      throw e;
    }

    this.h.setCurrent({ version: to, previous: from });
    this.h.writeLaunchers();

    const s = this.state();
    s.ready = undefined;
    s.skipped = s.skipped.filter((v) => v !== to);
    s.pending = [...s.pending.filter((p) => !shipped.pending.some((q) => q.path === p.path)), ...shipped.pending];
    s.installs = [...s.installs, { from, to, at: this.d.clock.now().toISOString(), backup, written: shipped.written, migrated }].slice(-20);
    this.save(s);
    this.prune([to, from]);
    pruneBackups(this.h.backupsDir, 3);
  }

  /** Go back to the version before the last install and undo what it changed. */
  async rollback(): Promise<UpdateStatus> {
    const off = this.enabled();
    if (off) throw new UpdateError(off, "disabled");
    return this.locked(async () => {
      const s = this.state();
      const rec = s.installs.at(-1);
      const cur = this.currentVersion();
      if (!rec || rec.rolledBackAt || rec.to !== cur) throw new UpdateError("there is no update to roll back", "nothing_to_roll_back");
      if (!existsSync(this.h.appDir(rec.from))) throw new UpdateError(`version ${rec.from} is no longer on disk`, "gone");
      if (busyJobs(this.h.busyDir).length) throw new UpdateError("waiting for running work to finish; try again when it's done", "busy");
      if (rec.migrated) restoreText(path.join(rec.backup, "data"), this.d.backup.sources, this.d.backup.files);
      this.undoShipped(rec.backup, rec.written);
      const m = path.join(rec.backup, "shipped-manifest.json");
      if (existsSync(m)) copyFileSync(m, this.h.manifestFile);
      else rmSync(this.h.manifestFile, { force: true });
      this.h.setCurrent({ version: rec.from, previous: rec.to });
      rec.rolledBackAt = this.d.clock.now().toISOString();
      s.skipped = [...new Set([...s.skipped, rec.to])];
      for (const p of s.pending.filter((p) => p.version === rec.to)) rmSync(path.join(this.h.dir, ...p.copy.split("/")), { force: true });
      s.pending = s.pending.filter((p) => p.version !== rec.to);
      this.save(s);
      return this.status();
    });
  }

  private undoShipped(backup: string, written: { path: string; created: boolean }[]): void {
    for (const w of written) {
      const dest = path.join(this.h.dir, ...w.path.split("/"));
      if (w.created) rmSync(dest, { force: true });
      else {
        const src = path.join(backup, "shipped", ...w.path.split("/"));
        if (existsSync(src)) copyFileSync(src, dest);
      }
    }
  }

  /** Remove installed versions other than keep (a folder still in use is left for next time). */
  private prune(keep: string[]): void {
    if (!existsSync(this.h.appsDir)) return;
    for (const e of readdirSync(this.h.appsDir, { withFileTypes: true })) {
      if (!e.isDirectory() || keep.includes(e.name)) continue;
      try {
        rmSync(path.join(this.h.appsDir, e.name), { recursive: true, force: true });
      } catch {
        /* in use on Windows; next install tries again */
      }
    }
  }

  private get node(): string {
    return this.d.node ?? process.execPath;
  }

  private async must(cmd: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv }, what: string) {
    const r = await this.d.run(cmd, args, o);
    if (r.code !== 0) throw new UpdateError(`${what} failed: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-5).join(" | ")}`, "step_failed");
    return r;
  }

  /** One update operation at a time across processes. */
  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    mkdirSync(this.h.stateDir, { recursive: true });
    const held = readJson<{ pid: number; at: string } | undefined>(this.h.lockFile, undefined);
    if (held && held.pid !== process.pid && Date.now() - Date.parse(held.at) < 2 * 3600_000 && alive(held.pid)) {
      throw new UpdateError("another update step is running; try again in a few minutes", "locked");
    }
    writeFileSync(this.h.lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    try {
      return await fn();
    } finally {
      rmSync(this.h.lockFile, { force: true });
    }
  }
}

const info = (r: Release): ReleaseInfo => ({ version: r.version, notes: r.notes, url: r.url, published: r.published });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === "EPERM";
  }
}

/**
 * Check a downloaded release: the signature of SHA256SUMS (when the build has a key), then the
 * asset's hash against SHA256SUMS.
 */
export function verifyDownload(dir: string, assetName: string, publicKey: string): void {
  const sums = readFileSync(path.join(dir, SUMS_ASSET));
  if (publicKey) {
    const sigFile = path.join(dir, SIG_ASSET);
    if (!existsSync(sigFile)) throw new UpdateError("the release is not signed; not installing it", "unsigned");
    verifySignature(publicKey, sums, readFileSync(sigFile, "utf8"));
  }
  const want = parseSums(sums.toString("utf8")).get(assetName);
  if (!want) throw new UpdateError(`${SUMS_ASSET} has no line for ${assetName}`, "bad_release");
  if (sha256File(path.join(dir, assetName)) !== want) throw new UpdateError(`${assetName} doesn't match its checksum; not installing it`, "checksum");
}

/**
 * First install, run by install.ps1 from inside <home>/app/<version> after it unpacked the
 * release and ran npm ci there. Verifies the download it left, copies the shipped files,
 * writes the launchers and (optionally) copies data from an existing git clone.
 */
export function setupHome(o: {
  home: StudioHome;
  version: string;
  publicKey: string;
  appRoot: string;
  asset: string;
  adopt?: string;
  clock: Clock;
}): { version: string; adopted: string[]; pending: number } {
  if (o.version === "dev") throw new UpdateError("run setup from a release build (install.ps1 does this)", "dev");
  if (path.resolve(o.appRoot) !== path.resolve(o.home.appDir(o.version))) {
    throw new UpdateError(`this copy is at ${o.appRoot}; setup expects ${o.home.appDir(o.version)}`, "wrong_place");
  }
  const dl = path.join(o.home.downloadsDir, o.version);
  if (existsSync(path.join(dl, SUMS_ASSET))) verifyDownload(dl, o.asset, o.publicKey);
  else if (o.publicKey) throw new UpdateError(`the downloaded release isn't in ${dl}, so it can't be verified`, "unverified");

  const adopted: string[] = [];
  if (o.adopt) {
    for (const name of ["projects", "ideas", "library", ".tools", "studio.local.yaml"]) {
      const src = path.join(o.adopt, name);
      const dst = path.join(o.home.dir, name);
      if (!existsSync(src) || existsSync(dst)) continue;
      cpSync(src, dst, { recursive: true });
      adopted.push(name);
    }
  }
  const next = readJson<Manifest>(path.join(o.appRoot, "shipped-manifest.json"), {});
  const res = applyShipped({ home: o.home.dir, from: path.join(o.appRoot, "shipped"), next, version: o.version });
  writeJsonAtomic(o.home.manifestFile, next);
  // Running an older installer over a newer install must not roll it back.
  const cur = o.home.current();
  if (!cur || compareVersions(cur.version, o.version) < 0) o.home.setCurrent({ version: o.version });
  o.home.writeLaunchers();
  const s: UpdateState = { ...emptyState(), ...readJson<Partial<UpdateState>>(o.home.stateFile, {}) };
  s.pending = res.pending;
  writeJsonAtomic(o.home.stateFile, s);
  rmSync(dl, { recursive: true, force: true });
  return { version: o.version, adopted, pending: res.pending.length };
}
