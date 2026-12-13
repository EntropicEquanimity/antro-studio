/**
 * Packages a release (run by .github/workflows/release.yml after `npm run build`):
 *
 *   tsx tools/release.ts --version 0.2.0 --out release [--pubkey <base64>]
 *
 * release/antro-studio.tar.gz holds the code (dist, src, assets, docs, package files),
 * release.json (version and release key), and shipped/ with shipped-manifest.json: the files a
 * studio home gets from each release (studio.yaml, the starter library, Claude skills and agents).
 * Then SHA256SUMS, and SHA256SUMS.sig when SIGNING_KEY is set. install.ps1 goes alongside.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseVersion } from "../src/update/semver.js";
import { buildManifest, sha256File } from "../src/update/shipped.js";
import { signMessage } from "../src/update/sign.js";

const { values } = parseArgs({ options: { version: { type: "string" }, out: { type: "string" }, pubkey: { type: "string" } } });
const version = String(values.version ?? "").replace(/^v/, "");
if (!parseVersion(version)) throw new Error(`--version must be semver, got "${values.version}"`);
const root = path.resolve(import.meta.dirname, "..");
const out = path.resolve(values.out ?? "release");
const stage = path.join(out, "stage");
const ASSET = "antro-studio.tar.gz";

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
if (!existsSync(path.join(root, "dist", "cli", "main.js"))) throw new Error("run npm run build first");

// Code.
// tools/voicestudio-start.ps1 is run by the app itself (Start VoiceStudio), so it ships with the code.
for (const p of ["dist", "src", "assets", "docs", "tools/voicestudio-start.ps1", "tsconfig.json", "README.md", "LICENSE"]) {
  if (existsSync(path.join(root, p))) cpSync(path.join(root, p), path.join(stage, p), { recursive: true });
}
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
pkg.version = version;
writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
lock.version = version;
if (lock.packages?.[""]) lock.packages[""].version = version;
writeFileSync(path.join(stage, "package-lock.json"), JSON.stringify(lock, null, 2) + "\n");
const commit = process.env.GITHUB_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
writeFileSync(path.join(stage, "release.json"), JSON.stringify({ app: "antro-studio", version, publicKey: values.pubkey ?? "", commit }, null, 2) + "\n");

// Shipped home files: what git tracks, minus the person's own taste: lessons, and reference
// breakdowns of other people's videos, which shouldn't go out in a public release.
const tracked = execFileSync("git", ["ls-files", "-z", "studio.yaml", ".claude", "library"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && !f.startsWith("library/lessons/") && !f.startsWith("library/references/") && !f.startsWith(".claude/settings"));
for (const f of tracked) {
  const dst = path.join(stage, "shipped", ...f.split("/"));
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(path.join(root, ...f.split("/")), dst);
}
writeFileSync(path.join(stage, "shipped-manifest.json"), JSON.stringify(buildManifest(path.join(stage, "shipped")), null, 2) + "\n");

// Pack, sum, sign.
execFileSync("tar", ["-czf", path.join(out, ASSET), "-C", stage, "."]);
copyFileSync(path.join(root, "tools", "install.ps1"), path.join(out, "install.ps1"));
const sums = [ASSET, "install.ps1"].map((f) => `${sha256File(path.join(out, f))}  ${f}`).join("\n") + "\n";
writeFileSync(path.join(out, "SHA256SUMS"), sums);
if (process.env.SIGNING_KEY) writeFileSync(path.join(out, "SHA256SUMS.sig"), signMessage(process.env.SIGNING_KEY, Buffer.from(sums)) + "\n");
rmSync(stage, { recursive: true, force: true });
console.log(`release ${version}: ${out} (${tracked.length} shipped files${process.env.SIGNING_KEY ? ", signed" : ", NOT signed"})`);
