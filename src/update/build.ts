import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The folder the running code lives in: a git clone, or <home>/app/<version> once installed. */
export const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface BuildInfo {
  app: string;
  /** "dev" for a clone; release builds carry the tag's version, e.g. "0.2.0". */
  version: string;
  /** Base64 ed25519 key that release signatures must match. Empty for dev builds. */
  publicKey: string;
  commit?: string;
}

/** release.json is written by the release workflow; a clone has none and is a dev build. */
export function buildInfo(root = appRoot): BuildInfo {
  const file = path.join(root, "release.json");
  if (!existsSync(file)) return { app: "antro-studio", version: "dev", publicKey: "" };
  const j = JSON.parse(readFileSync(file, "utf8"));
  return { app: String(j.app ?? "antro-studio"), version: String(j.version ?? "dev"), publicKey: String(j.publicKey ?? ""), commit: j.commit };
}
