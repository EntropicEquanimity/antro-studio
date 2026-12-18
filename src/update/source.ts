import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { compareVersions, isPrerelease, parseVersion } from "./semver.js";

/** One published build of the studio. */
export interface Release {
  /** Without the app prefix, e.g. "0.2.0". */
  version: string;
  tag: string;
  notes: string;
  url: string;
  published: string;
  prerelease: boolean;
  assets: Asset[];
}

export interface Asset {
  name: string;
  size: number;
  /** Public download URL. */
  url: string;
  /** API URL; needs `Accept: application/octet-stream` (and works with a token on a private repo). */
  apiUrl: string;
}

/** Where builds come from. GitHub releases in practice; a fake one in tests. */
export interface ReleaseSource {
  /** Releases of this app, newest first. */
  list(o: { prerelease: boolean }): Promise<Release[]>;
  download(asset: Asset, file: string): Promise<void>;
}

export class UpdateError extends Error {
  constructor(message: string, readonly code = "update") {
    super(message);
  }
}

export interface GitHubReleasesOptions {
  /** owner/name, e.g. EntropicEquanimity/antro-studio (the repo that holds the releases). */
  repo: string;
  /** Tags start with this before the version. Empty for this repo's own tags (v0.2.0); "studio-" for a shared repo (studio-v0.2.0). */
  tagPrefix: string;
  /** Optional fine-grained token (Contents: read-only). A public repo needs none. */
  token?: string;
  apiBase?: string;
  fetch?: typeof fetch;
}

/**
 * GitHub releases of one app in a shared releases repo. /releases/latest names one release
 * for the whole repo, so this lists releases and keeps the app's own tags (same rule as antro).
 */
export class GitHubReleases implements ReleaseSource {
  private readonly api: string;
  private readonly f: typeof fetch;

  constructor(private readonly o: GitHubReleasesOptions) {
    this.api = (o.apiBase ?? "https://api.github.com").replace(/\/$/, "");
    this.f = o.fetch ?? fetch;
  }

  private headers(accept = "application/vnd.github+json"): Record<string, string> {
    const h: Record<string, string> = { Accept: accept, "User-Agent": "antro-studio-updater", "X-GitHub-Api-Version": "2022-11-28" };
    if (this.o.token) h.Authorization = `Bearer ${this.o.token}`;
    return h;
  }

  async list(o: { prerelease: boolean }): Promise<Release[]> {
    const res = await this.f(`${this.api}/repos/${this.o.repo}/releases?per_page=100`, { headers: this.headers() });
    if (res.status === 401) throw new UpdateError("GitHub did not accept the update token; check it hasn't expired, or clear it with `studio update token --clear`", "bad_token");
    if (res.status === 404) throw new UpdateError(`can't see ${this.o.repo}; check the repo name${this.o.token ? " and that the token can read it" : ""}`, "no_access");
    if (!res.ok) throw new UpdateError(`GitHub answered ${res.status} when listing releases`, "github");
    const raw = (await res.json()) as any[];
    const out: Release[] = [];
    for (const r of raw) {
      if (r.draft || typeof r.tag_name !== "string" || !r.tag_name.startsWith(this.o.tagPrefix)) continue;
      const version = r.tag_name.slice(this.o.tagPrefix.length).replace(/^v/, "");
      if (!parseVersion(version)) continue;
      const prerelease = Boolean(r.prerelease) || isPrerelease(version);
      if (prerelease && !o.prerelease) continue;
      out.push({
        version,
        tag: r.tag_name,
        notes: String(r.body ?? ""),
        url: String(r.html_url ?? ""),
        published: String(r.published_at ?? ""),
        prerelease,
        assets: (r.assets ?? []).map((a: any) => ({ name: a.name, size: a.size, url: a.browser_download_url, apiUrl: a.url })),
      });
    }
    return out.sort((a, b) => compareVersions(b.version, a.version));
  }

  async download(asset: Asset, file: string): Promise<void> {
    // With a token use the API URL (works on private repos); without, the public download URL.
    const url = this.o.token ? asset.apiUrl : asset.url;
    const res = await this.f(url, { headers: this.headers("application/octet-stream"), redirect: "follow" });
    if (!res.ok || !res.body) throw new UpdateError(`downloading ${asset.name} failed (${res.status})`, "download");
    await pipeline(Readable.fromWeb(res.body as any), createWriteStream(file));
  }
}
