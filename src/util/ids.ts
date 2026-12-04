import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";

export async function sha256File(absPath: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(absPath)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** Asset ids are content-addressed: adding the same file twice gives the same id. */
export function assetId(prefix: string, sha256: string): string {
  return `${prefix}_${sha256.slice(0, 10)}`;
}

/** Project ids sort by creation time: p_20261204_1305_a1b2 (UTC). */
export function projectId(now: Date): string {
  const iso = now.toISOString(); // 2026-12-04T13:05:00.000Z
  const stamp = `${iso.slice(0, 10).replaceAll("-", "")}_${iso.slice(11, 16).replace(":", "")}`;
  return `p_${stamp}_${randomBytes(2).toString("hex")}`;
}

export function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}
