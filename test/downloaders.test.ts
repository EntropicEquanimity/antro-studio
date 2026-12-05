import "../src/cli/quiet.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CookieJar } from "../src/downloaders/cookies.js";
import { parseMpd } from "../src/downloaders/dash.js";
import { BuiltinDownloader, pickFormats, smokeTest } from "../src/downloaders/downloader.js";
import { Http, type FetchFn } from "../src/downloaders/http.js";
import { InstagramExtractor, pkToShortcode, shortcodeToPk } from "../src/downloaders/instagram.js";
import { DownloadError } from "../src/downloaders/types.js";

const tmp = () => mkdtempSync(path.join(tmpdir(), "dl-"));

// ---------------------------------------------------------------- a fake web
type Route = (req: { url: URL; init: RequestInit }) => Response | undefined;

/** Answers requests from routes and records them, so tests can check what was sent. */
function fakeWeb(routes: Route[]) {
  const log: { url: URL; init: RequestInit }[] = [];
  const fetch: FetchFn = async (u, init) => {
    const req = { url: new URL(u), init };
    log.push(req);
    for (const r of routes) {
      const res = r(req);
      if (res) {
        Object.defineProperty(res, "url", { value: res.url || u });
        return res;
      }
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch, log };
}

const at = (url: URL, p: string) => url.hostname.endsWith("instagram.com") && url.pathname === p;
const json = (v: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json", ...headers } });
const redirected = (body: string, url: string) => {
  const r = new Response(body);
  Object.defineProperty(r, "url", { value: url });
  return r;
};
const http = (fetch: FetchFn, cookies?: CookieJar) => new Http({ fetch, cookies, delayMs: 0, sleep: async () => {} });

const CODE = "DAbC_123xyz";
const PRODUCT = {
  pk: shortcodeToPk(CODE),
  code: CODE,
  caption: { text: "what if you pole vaulted the Empire State Building" },
  user: { username: "someone", full_name: "Some One", pk: "42" },
  taken_at: 1764800000,
  play_count: 120000,
  like_count: 5000,
  comment_count: 80,
  video_duration: 31.5,
  has_audio: true,
  video_versions: [
    { url: "https://cdn.example/v-480.mp4", width: 480, height: 852, type: 101 },
    { url: "https://cdn.example/v-720.mp4", width: 720, height: 1280, type: 102 },
  ],
  image_versions2: { candidates: [{ url: "https://cdn.example/thumb.jpg", width: 720, height: 1280 }] },
};

const homePage = () => new Response(`<html><script type="application/json" id="__eqmc">{"l":"LSD123"}</script></html>`, {
  headers: { "set-cookie": "csrftoken=CSRF9; Domain=.instagram.com; Path=/" },
});

// ---------------------------------------------------------------- tests
test("shortcodes and numeric ids convert both ways", () => {
  for (const code of ["aye83DjauH", "B-_xyz", CODE]) assert.equal(pkToShortcode(shortcodeToPk(code)), code);
  assert.equal(shortcodeToPk("B"), "1");
  // private posts carry 28 extra characters, which are not part of the id
  assert.equal(shortcodeToPk(CODE + "x".repeat(28)), shortcodeToPk(CODE));
});

test("Instagram extractor matches posts and reels, not audio pages or share links", () => {
  const x = new InstagramExtractor();
  for (const u of ["https://www.instagram.com/p/DAbC_123xyz/", "https://instagram.com/reel/DAbC_123xyz/?igsh=1", "https://www.instagram.com/someone/reel/DAbC_123xyz", "https://www.instagram.com/tv/DAbC_123xyz"]) assert.ok(x.match(u), u);
  for (const u of ["https://www.instagram.com/reels/audio/123/", "https://www.instagram.com/share/abc", "https://www.instagram.com/someone/", "https://youtube.com/watch?v=x"]) assert.ok(!x.match(u), u);
});

test("signed out: LSD token, ruling check with csrf, then the GraphQL post query", async () => {
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/v1/web/get_ruling_for_content/") ? json({ status: "ok" }) : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({ data: { xig_polaris_media: { if_not_gated_logged_out: PRODUCT } } }) : undefined),
  ]);
  const info = await new InstagramExtractor().extract(`https://www.instagram.com/reel/${CODE}/`, http(web.fetch));
  assert.equal(info.platform, "instagram");
  assert.equal(info.id, CODE);
  assert.equal(info.channel, "someone");
  assert.equal(info.viewCount, 120000);
  assert.equal(info.durationS, 31.5);
  assert.equal(info.formats.length, 2);
  assert.equal(info.thumbnail, "https://cdn.example/thumb.jpg");
  assert.equal(info.headers?.Referer, "https://www.instagram.com/");

  const ruling = web.log.find((r) => r.url.pathname.endsWith("get_ruling_for_content/"))!;
  assert.equal(ruling.url.searchParams.get("target_id"), shortcodeToPk(CODE));
  const gql = web.log.find((r) => r.url.pathname === "/api/graphql")!;
  const h = gql.init.headers as Record<string, string>;
  assert.equal(h["X-CSRFToken"], "CSRF9");
  assert.equal(h["X-FB-LSD"], "LSD123");
  assert.equal(h["X-IG-App-ID"], "936619743392459");
  assert.match(h.Cookie, /csrftoken=CSRF9/);
  const form = new URLSearchParams(String(gql.init.body));
  assert.equal(form.get("doc_id"), "27130156389949648");
  assert.deepEqual(JSON.parse(form.get("variables")!), { media_id: shortcodeToPk(CODE) });
});

test("doc id and app id come from config, so a fix can be a config change", async () => {
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({ data: { xig_polaris_media: { if_not_gated_logged_out: PRODUCT } } }) : undefined),
  ]);
  await new InstagramExtractor({ docId: "999", appId: "111" }).extract(`https://www.instagram.com/p/${CODE}/`, http(web.fetch));
  const gql = web.log.find((r) => r.url.pathname === "/api/graphql")!;
  assert.equal(new URLSearchParams(String(gql.init.body)).get("doc_id"), "999");
  assert.equal((gql.init.headers as Record<string, string>)["X-IG-App-ID"], "111");
});

test("empty GraphQL answer falls back to the post page's embedded JSON", async () => {
  const embedded = { require: [["x", "y", null, [{ __bbox: { require: [["RelayPrefetchedStreamCache", "next", [], ["k", { __bbox: { result: { data: { xig_polaris_media: { if_not_gated_logged_out: PRODUCT } } } } }]]] } }]]] };
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({ data: {} }) : undefined),
    ({ url }) => (at(url, `/p/${CODE}/`) ? new Response(`<script type="application/json" data-sjs>${JSON.stringify(embedded)}</script>`) : undefined),
  ]);
  const info = await new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web.fetch));
  assert.equal(info.formats.length, 2);
});

test("a login redirect on the post page is reported as rate limited; no data at all as changed", async () => {
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({}) : undefined),
    ({ url }) => (at(url, `/p/${CODE}/`) ? redirected("login", "https://www.instagram.com/accounts/login/?next=x") : undefined),
  ]);
  await assert.rejects(new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web.fetch)), (e: DownloadError) => e.code === "rate-limited");

  const web2 = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({}) : undefined),
    ({ url }) => (at(url, `/p/${CODE}/`) ? new Response("<html>nothing here</html>") : undefined),
  ]);
  await assert.rejects(new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web2.fetch)), (e: DownloadError) => e.code === "changed");
});

test("a restricted post is login-required, and HTTP 429 is rate-limited", async () => {
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/v1/web/get_ruling_for_content/") ? json({ status: "fail", title: "Restricted Video", description: "You must be 18" }) : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({}) : undefined),
  ]);
  await assert.rejects(new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web.fetch)), (e: DownloadError) => e.code === "login-required");

  const web2 = fakeWeb([() => new Response("slow down", { status: 429 })]);
  await assert.rejects(new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web2.fetch)), (e: DownloadError) => e.code === "rate-limited");
});

test("signed in with a cookies.txt: uses the media info endpoint", async () => {
  const jar = CookieJar.fromNetscape([
    "# Netscape HTTP Cookie File",
    "#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t1999999999\tsessionid\tSESS",
    ".instagram.com\tTRUE\t/\tTRUE\t1999999999\tcsrftoken\tC1",
  ].join("\n"));
  const web = fakeWeb([({ url }) => (at(url, `/api/v1/media/${shortcodeToPk(CODE)}/info/`) ? json({ items: [PRODUCT] }) : undefined)]);
  const info = await new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web.fetch, jar));
  assert.equal(info.channel, "someone");
  assert.equal(web.log.length, 1);
  assert.match((web.log[0].init.headers as Record<string, string>).Cookie, /sessionid=SESS/);
});

test("carousel posts list each item", async () => {
  const carousel = { ...PRODUCT, video_versions: undefined, carousel_media: [{ pk: "1", image_versions2: PRODUCT.image_versions2 }, { pk: "2", video_versions: PRODUCT.video_versions, video_duration: 9 }] };
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({ data: { xig_polaris_media: { if_not_gated_logged_out: carousel } } }) : undefined),
  ]);
  const info = await new InstagramExtractor().extract(`https://www.instagram.com/p/${CODE}/`, http(web.fetch));
  assert.equal(info.formats.length, 0);
  assert.equal(info.entries?.length, 2);
  assert.equal(info.entries?.[1].formats.length, 2);
});

test("DASH manifests give separate video and audio streams", () => {
  const mpd = `<MPD><Period>
    <AdaptationSet contentType="video"><Representation id="v1" bandwidth="900000" width="720" height="1280" codecs="avc1.64001f"><BaseURL>https://cdn.example/v.mp4?a=1&amp;b=2</BaseURL></Representation>
    <Representation id="v2" bandwidth="2000000" width="1080" height="1920"><BaseURL>https://cdn.example/v2.mp4</BaseURL></Representation></AdaptationSet>
    <AdaptationSet contentType="audio"><Representation id="a1" bandwidth="96000"><BaseURL>https://cdn.example/a.mp4</BaseURL></Representation></AdaptationSet>
  </Period></MPD>`;
  const f = parseMpd(mpd);
  assert.equal(f.length, 3);
  assert.deepEqual(f[0], { url: "https://cdn.example/v.mp4?a=1&b=2", kind: "video", width: 720, height: 1280, bitrate: 900000, vcodec: "avc1.64001f" });
  assert.equal(f[2].kind, "audio");
  // the 1080p DASH stream beats the 720p single file, so it is muxed with the audio
  const pick = pickFormats([...f, { url: "p", kind: "progressive", width: 720, height: 1280 }]);
  assert.equal(pick?.video.height, 1920);
  assert.equal(pick?.audio?.url, "https://cdn.example/a.mp4");
  // otherwise one file with sound wins
  assert.equal(pickFormats([{ url: "p", kind: "progressive", height: 1920 }, ...f])?.audio, undefined);
});

test("cookie jar keeps, replaces and deletes cookies by domain and path", () => {
  const jar = new CookieJar();
  jar.store("https://www.instagram.com/", ["a=1; Domain=.instagram.com; Path=/", "b=2; Path=/api"]);
  assert.equal(jar.header("https://i.instagram.com/x"), "a=1");
  assert.equal(jar.header("https://www.instagram.com/api/x"), "a=1; b=2");
  jar.store("https://www.instagram.com/", ["a=; Domain=.instagram.com; Path=/; Max-Age=0"]);
  assert.equal(jar.get("www.instagram.com", "a"), undefined);
  assert.equal(jar.header("https://example.com/"), undefined);
});

test("requests wait between each other", async () => {
  let clock = 0;
  const waits: number[] = [];
  const h = new Http({ fetch: async () => new Response("ok"), delayMs: 3000, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  await Promise.all([h.request("https://a.example/1"), h.request("https://a.example/2"), h.request("https://a.example/3")]);
  assert.deepEqual(waits, [3000, 3000]);
});

function downloaderWith(product: unknown, files: Record<string, Buffer>, o: { cap?: number; state?: string } = {}) {
  const web = fakeWeb([
    ({ url }) => (at(url, "/") ? homePage() : undefined),
    ({ url }) => (at(url, "/api/graphql") ? json({ data: { xig_polaris_media: { if_not_gated_logged_out: product } } }) : undefined),
    ({ url }) => (url.hostname === "cdn.example" && files[url.pathname] ? new Response(new Uint8Array(files[url.pathname])) : undefined),
  ]);
  const d = new BuiltinDownloader({ extractors: [new InstagramExtractor()], http: http(web.fetch), dailyCap: o.cap, stateFile: o.state });
  return { d, web };
}

test("downloads the best single file, sends the Referer, and returns the post metadata", async () => {
  const dir = tmp();
  const { d, web } = downloaderWith(PRODUCT, { "/v-720.mp4": Buffer.from("720p"), "/v-480.mp4": Buffer.from("480p") });
  const r = await d.download(`https://www.instagram.com/reel/${CODE}/`, dir);
  assert.equal(path.basename(r.file), `instagram-${CODE}.mp4`);
  assert.equal(readFileSync(r.file, "utf8"), "720p");
  assert.equal(r.info?.channel, "someone");
  assert.equal((r.info as any).formats, undefined);
  const media = web.log.find((x) => x.url.hostname === "cdn.example")!;
  assert.equal((media.init.headers as Record<string, string>).Referer, "https://www.instagram.com/");
});

test("daily cap is remembered between runs", async () => {
  const dir = tmp();
  const state = path.join(dir, "state.json");
  const files = { "/v-720.mp4": Buffer.from("x") };
  await downloaderWith(PRODUCT, files, { cap: 1, state }).d.download(`https://www.instagram.com/p/${CODE}/`, dir);
  await assert.rejects(
    downloaderWith(PRODUCT, files, { cap: 1, state }).d.download(`https://www.instagram.com/p/${CODE}/`, dir),
    (e: DownloadError) => e.code === "daily-cap",
  );
  // an old download no longer counts
  writeFileSync(state, JSON.stringify({ downloads: [Date.now() - 25 * 3600_000] }));
  await downloaderWith(PRODUCT, files, { cap: 1, state }).d.download(`https://www.instagram.com/p/${CODE}/`, dir);
});

test("unsupported links and posts without video fail clearly", async () => {
  const { d } = downloaderWith({ ...PRODUCT, video_versions: [] }, {});
  await assert.rejects(d.download("https://www.youtube.com/watch?v=x", tmp()), (e: DownloadError) => e.code === "unsupported");
  await assert.rejects(d.download(`https://www.instagram.com/p/${CODE}/`, tmp()), (e: DownloadError) => e.code === "no-video");
});

test("smoke test reports each link without downloading", async () => {
  const { d, web } = downloaderWith(PRODUCT, {});
  const r = await smokeTest(d, [`https://www.instagram.com/p/${CODE}/`, "https://example.com/x"]);
  assert.deepEqual(r.map((x) => x.ok), [true, false]);
  assert.equal(r[0].formats, 2);
  assert.equal(r[1].error?.code, "unsupported");
  assert.ok(!web.log.some((x) => x.url.hostname === "cdn.example"));
});

test("separate video and audio streams are joined with ffmpeg", async (t) => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  } catch {
    t.skip("ffmpeg not installed");
    return;
  }
  const src = tmp();
  const v = path.join(src, "v.mp4");
  const a = path.join(src, "a.m4a");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x568:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", v]);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", a]);
  const mpd = `<MPD><AdaptationSet contentType="video"><Representation bandwidth="1" width="320" height="568"><BaseURL>https://cdn.example/v.mp4</BaseURL></Representation></AdaptationSet><AdaptationSet contentType="audio"><Representation bandwidth="1"><BaseURL>https://cdn.example/a.m4a</BaseURL></Representation></AdaptationSet></MPD>`;
  const { d } = downloaderWith({ ...PRODUCT, video_versions: [], video_dash_manifest: mpd }, { "/v.mp4": readFileSync(v), "/a.m4a": readFileSync(a) });
  const dir = tmp();
  const r = await d.download(`https://www.instagram.com/p/${CODE}/`, dir);
  const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", r.file], { encoding: "utf8" }).trim().split(/\r?\n/).sort();
  assert.deepEqual(streams, ["audio", "video"]);
  assert.ok(!existsSync(`${r.file}.video`) && !existsSync(`${r.file}.audio`));
});
