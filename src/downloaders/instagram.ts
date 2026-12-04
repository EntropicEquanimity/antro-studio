import { parseMpd } from "./dash.js";
import type { Http, HttpResponse } from "./http.js";
import { DownloadError, type Extractor, type MediaFormat, type MediaInfo } from "./types.js";

/**
 * Instagram posts and reels, modeled on how yt-dlp does it (late 2026):
 *
 * - Signed in (a throwaway account's cookies with `sessionid`): the web app's media info
 *   endpoint, /api/v1/media/<pk>/info/.
 * - Signed out: load the home page for the LSD token, ask /api/v1/web/get_ruling_for_content/
 *   (which also sets the csrftoken cookie), then the same GraphQL query the logged-out post
 *   page runs. If that comes back empty, read the post page's embedded JSON instead.
 *
 * Instagram changes these every few weeks. The values most likely to change (app id and
 * GraphQL doc id) can be overridden in studio.yaml under downloader.instagram, so a fix can be
 * a config change before it is a code change.
 */
export interface InstagramOptions {
  appId?: string;
  docId?: string;
}

const BASE = "https://www.instagram.com";
const API = `${BASE}/api/v1`;
const DEFAULT_APP_ID = "936619743392459"; // the web app
const DEFAULT_DOC_ID = "27130156389949648"; // PolarisLoggedOutDesktopWWWPostRootContentQuery
const URL_RE = /^https?:\/\/(?:www\.)?instagram\.com(?:\/(?!share\/)[^/?#]+)?\/(?:p|tv|reels?(?!\/audio\/))\/([^/?#&]+)/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** A post's shortcode (the part after /p/) is its numeric id in base 64. Private posts add 28 characters. */
export function shortcodeToPk(code: string): string {
  const c = code.length > 28 ? code.slice(0, -28) : code;
  let n = 0n;
  for (const ch of c) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new DownloadError("not-found", `not an Instagram shortcode: ${code}`);
    n = n * 64n + BigInt(i);
  }
  return n.toString();
}

export function pkToShortcode(pk: string): string {
  let n = BigInt(pk.split("_")[0]);
  let s = "";
  do {
    s = ALPHABET[Number(n % 64n)] + s;
    n /= 64n;
  } while (n > 0n);
  return s;
}

export class InstagramExtractor implements Extractor {
  readonly platform = "instagram";
  private readonly appId: string;
  private readonly docId: string;

  constructor(o: InstagramOptions = {}) {
    this.appId = o.appId ?? DEFAULT_APP_ID;
    this.docId = o.docId ?? DEFAULT_DOC_ID;
  }

  match(url: string): boolean {
    return URL_RE.test(url);
  }

  async extract(url: string, http: Http): Promise<MediaInfo> {
    const code = url.match(URL_RE)?.[1];
    if (!code) throw new DownloadError("unsupported", `not an Instagram post or reel link: ${url}`);
    const pk = shortcodeToPk(code);
    const postUrl = `${BASE}/p/${code}/`;

    if (http.cookies.get("www.instagram.com", "sessionid")) {
      const { res, data } = await http.json(`${API}/media/${pk}/info/`, { headers: this.apiHeaders() });
      const item = data?.items?.[0];
      if (item) return this.toInfo(item, code, postUrl);
      if (!isLoginRedirect(res.url)) throw unexpected(res, "media info");
      // The cookies have expired: fall through to the signed-out path.
    }

    const lsd = await this.lsdToken(http);
    const homeCsrf = http.cookies.get("www.instagram.com", "csrftoken");
    const ruling = (await http.json(`${API}/web/get_ruling_for_content/`, {
      headers: { ...this.apiHeaders(), ...(homeCsrf ? { "X-CSRFToken": homeCsrf } : {}), Referer: postUrl },
      query: { content_type: "MEDIA", target_id: pk },
    })).data ?? {};
    // The home page sets csrftoken; the web app always echoes it in X-CSRFToken.
    const csrf = http.cookies.get("www.instagram.com", "csrftoken");
    http.trace?.(`instagram: lsd ${lsd ? "found" : "MISSING"}, ruling ${JSON.stringify(ruling).slice(0, 200)}, csrf ${csrf ? "set" : "none"}`);

    const { res: gqlRes, data } = await http.json(`${BASE}/api/graphql`, {
      headers: {
        ...this.apiHeaders(),
        "X-FB-Friendly-Name": "PolarisLoggedOutDesktopWWWPostRootContentQuery",
        ...(csrf ? { "X-CSRFToken": csrf } : {}),
        ...(lsd ? { "X-FB-LSD": lsd } : {}),
        "X-Requested-With": "XMLHttpRequest",
        Referer: postUrl,
      },
      form: {
        ...(lsd ? { lsd } : {}),
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: "PolarisLoggedOutDesktopWWWPostRootContentQuery",
        server_timestamps: "true",
        variables: JSON.stringify({ media_id: pk }),
        doc_id: this.docId,
      },
    });
    let product = data?.data?.xig_polaris_media?.if_not_gated_logged_out;
    if (!product) http.trace?.(`instagram: graphql gave no post: ${gqlRes.text.slice(0, 400).replace(/\s+/g, " ")}`);

    if (!product) {
      const reason = [ruling.title, ruling.description].filter(Boolean).join(": ");
      if (/restricted/i.test(reason)) throw new DownloadError("login-required", reason);
      if (reason) throw new DownloadError("not-found", reason);
      if (code.length > 28) throw new DownloadError("login-required", "private post: only followers can see it");
      const page = await http.request(postUrl);
      if (isLoginRedirect(page.url)) {
        throw new DownloadError("rate-limited", "Instagram redirected to the login page: too many signed-out requests. Wait a few hours or add a throwaway account's cookies.");
      }
      const blobs = embeddedJson(page.text);
      product = findKey(blobs, "xig_polaris_media")?.if_not_gated_logged_out;
      if (!product) http.trace?.(`instagram: post page had ${blobs.length} data-sjs blobs, <title>${page.text.match(/<title>([^<]*)/)?.[1] ?? "?"}</title>, video_versions ${page.text.includes("video_versions") ? "present" : "absent"}`);
    }
    if (!product) {
      throw new DownloadError("changed", "Instagram sent no post data. If the post opens in a signed-out browser, the extractor needs a fix (check downloader.instagram.docId first).");
    }
    return this.toInfo(product, code, postUrl);
  }

  private apiHeaders(): Record<string, string> {
    return { "X-IG-App-ID": this.appId, "X-ASBD-ID": "359341", "X-IG-WWW-Claim": "0", Origin: BASE, Accept: "*/*" };
  }

  private async lsdToken(http: Http): Promise<string | undefined> {
    const home = await http.request(`${BASE}/`);
    const eqmc = home.text.match(/<script\b[^>]*\bid="__eqmc"[^>]*>(\{[\s\S]*?\})<\/script>/)?.[1];
    if (eqmc) {
      try {
        const l = JSON.parse(eqmc).l;
        if (typeof l === "string") return l;
      } catch {
        /* fall back to the regex */
      }
    }
    return home.text.match(/\["LSD",\[\],\{"token":"([^"]+)"/)?.[1];
  }

  private toInfo(p: any, code: string, url: string): MediaInfo {
    const base = {
      platform: this.platform,
      url,
      title: str(p.title) || (p.user?.username ? `Video by ${p.user.username}` : undefined),
      description: str(p.caption?.text),
      uploader: str(p.user?.full_name),
      channel: str(p.user?.username),
      timestamp: num(p.taken_at),
      viewCount: num(p.view_count ?? p.play_count),
      likeCount: num(p.like_count),
      commentCount: num(p.comment_count),
      headers: { Referer: `${BASE}/` },
    };
    if (Array.isArray(p.carousel_media) && p.carousel_media.length) {
      const entries = p.carousel_media.map((m: any) => ({ ...base, ...media(m, code) }));
      return { ...base, id: code, formats: [], entries };
    }
    return { ...base, ...media(p, code) };
  }
}

function media(m: any, fallbackId: string): Pick<MediaInfo, "id" | "formats" | "durationS" | "thumbnail"> {
  const formats: MediaFormat[] = [];
  for (const v of Array.isArray(m.video_versions) ? m.video_versions : []) {
    if (typeof v?.url !== "string") continue;
    formats.push({
      url: v.url,
      kind: "progressive",
      width: num(v.width),
      height: num(v.height),
      vcodec: str(m.video_codec),
      hasAudio: m.has_audio === false ? false : undefined,
    });
  }
  if (typeof m.video_dash_manifest === "string") formats.push(...parseMpd(m.video_dash_manifest));
  const thumbs = m.image_versions2?.candidates;
  return {
    id: m.pk ? pkToShortcode(String(m.pk)) : (str(m.code) ?? fallbackId),
    formats,
    durationS: num(m.video_duration),
    thumbnail: Array.isArray(thumbs) && typeof thumbs[0]?.url === "string" ? thumbs[0].url : undefined,
  };
}

function isLoginRedirect(url: string): boolean {
  try {
    const p = new URL(url).pathname;
    return p.startsWith("/accounts/login") || p === "/";
  } catch {
    return false;
  }
}

/** The post page carries its data in <script data-sjs> JSON blobs. */
function embeddedJson(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script\b[^>]+\bdata-sjs>(\{[\s\S]+?\})<\/script>/g)) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      /* skip */
    }
  }
  return out;
}

/** Depth-first search for the first object value under key. */
export function findKey(v: unknown, key: string, depth = 0): any {
  if (depth > 40 || v === null || typeof v !== "object") return undefined;
  if (!Array.isArray(v) && key in (v as any) && (v as any)[key] && typeof (v as any)[key] === "object") return (v as any)[key];
  for (const child of Array.isArray(v) ? v : Object.values(v as object)) {
    const r = findKey(child, key, depth + 1);
    if (r) return r;
  }
  return undefined;
}

function unexpected(res: HttpResponse, what: string): DownloadError {
  return new DownloadError("changed", `Instagram ${what} answered HTTP ${res.status} without the expected data`);
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && !isNaN(Number(v)) ? Number(v) : undefined);
