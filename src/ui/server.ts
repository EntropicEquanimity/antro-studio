import { createReadStream, existsSync, statSync } from "node:fs";
import { pipeline } from "node:stream";
import http from "node:http";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { StudioApi } from "../api/api.js";
import type { Studio } from "../app/compose.js";
import { Ollama, suggestTags, type LocalLlm } from "../ai/ollama.js";
import { writeAntroToken } from "../antro/token.js";
import type { LicenseStatus } from "../library/types.js";
import { ProjectError } from "../projects/projects.js";
import { loadWebAssets, type WebAssets } from "./assets.js";
import { setupChecks } from "./setup.js";
import { RenderJobs } from "./render-jobs.js";
import { HelperRunner, detectHelpers, readHelperConfig, testHelper, toSafeConfig, writeHelperConfig } from "../helper/runner.js";
import { saveUpload, UploadError } from "./upload.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".ogg": "audio/ogg", ".flac": "audio/flac", ".m4a": "audio/mp4", ".aac": "audio/aac",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
};

export interface UiOptions {
  port?: number;
  llm?: LocalLlm;
  assets?: WebAssets;
  /** Tests pass a fixed token. */
  token?: string;
  /** Called after the person presses "Quit studio" (the CLI exits the process). */
  onQuit?: () => void;
  /** Called after an update was installed, so the CLI can restart the studio on the new version. */
  onRestart?: () => void;
}

export interface UiServer {
  url: string;
  token: string;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code = "error") {
    super(message);
  }
}

/**
 * The web UI's server (S5): the front door for people who never open a terminal. It is a thin
 * layer over StudioApi acting as "person", exactly like the CLI, so rules and behaviour match.
 *
 * Safety: it listens on 127.0.0.1 only, rejects other Host and Origin headers (DNS rebinding,
 * other websites), and every change needs the per-run token that only our own page receives.
 */
export async function startUi(studio: Studio, api: StudioApi, o: UiOptions = {}): Promise<UiServer> {
  if (!api.person) throw new Error("the web UI is the person's: it cannot run as an agent");
  const llm = o.llm ?? new Ollama(studio.config.ollama.url, studio.config.ollama.model);
  const assets = o.assets ?? (await loadWebAssets());
  const token = o.token ?? randomBytes(24).toString("hex");
  const cfg = studio.config;
  const renders = new RenderJobs(async (id, quality, onProgress) => {
    await prepareTimeline(api, id);
    return api.render(id, quality, onProgress);
  });
  const helper = new HelperRunner();

  let port = o.port ?? cfg.port;
  const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: any) => {
      const status = e instanceof HttpError || e instanceof UploadError ? e.status : e?.code === "busy" ? 409 : e instanceof ProjectError ? (e.code.startsWith("not_found") || e.code === "no_project" ? 404 : 409) : 500;
      const body = JSON.stringify({ error: e.code ?? "error", message: e.message });
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!allowedHosts().has(String(req.headers.host))) throw new HttpError(403, "unexpected host", "forbidden");
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const method = req.method ?? "GET";
    // Nobody else's page may frame the studio (click-jacking).
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("content-security-policy", "frame-ancestors 'none'");
    const origin = req.headers.origin;
    if (origin && !allowedHosts().has(new URL(origin).host)) throw new HttpError(403, "unexpected origin", "forbidden");

    if (method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return void res.end(assets.html.replace("__TOKEN__", token));
    }
    if (method === "GET" && url.pathname === "/version") return json(res, { version: (await import("../update/build.js")).buildInfo().version });
    if (method === "GET" && url.pathname === "/app.js") return send(res, 200, "text/javascript; charset=utf-8", assets.js);
    if (method === "GET" && url.pathname === "/app.css") return send(res, 200, "text/css; charset=utf-8", assets.css);
    if (method === "GET" && url.pathname.startsWith("/file/")) return serveFile(req, res, url.pathname.slice(6));
    const evalClip = method === "GET" ? url.pathname.match(/^\/(?:api\/)?eval\/clip\/([\w-]+)$/) : null;
    if (evalClip) return await serveEvalClip(req, res, evalClip[1]);

    if (!url.pathname.startsWith("/api/")) throw new HttpError(404, "not found", "not_found");
    if (method !== "GET" && req.headers["x-studio-token"] !== token) throw new HttpError(403, "missing token; reload the page", "forbidden");
    if (method === "POST" && url.pathname === "/api/library/upload") return json(res, await upload(req, url));
    const mediaUp = method === "POST" ? url.pathname.match(/^\/api\/projects\/([\w-]+)\/media$/) : null;
    if (mediaUp) return json(res, await mediaUpload(req, url, mediaUp[1]));
    const takeUp = method === "POST" ? url.pathname.match(/^\/api\/projects\/([\w-]+)\/voice\/take$/) : null;
    if (takeUp) return json(res, await voiceTakeUpload(req, url, takeUp[1]));
    const body = method === "GET" ? {} : await readBody(req);
    const data = await route(method, url, body);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data ?? null));
  }

  /** Idea cards with the library hook behind each option, so the page can show what the hook looks like. */
  async function ideaCards() {
    const ideas = await api.ideaList();
    const hooks = new Map<string, { id: string; name: string } | null>();
    const find = async (id: string) => {
      if (!hooks.has(id)) hooks.set(id, await api.libShow(id).then((a: any) => ({ id: a.id, name: String(a.title ?? a.id) }), () => null));
      return hooks.get(id)!;
    };
    return Promise.all(ideas.map(async (i) => ({ ...i, hookCards: await Promise.all(i.hooks.map(async (text, k) => ({ text, asset: i.hookAssets?.[k] ? await find(i.hookAssets[k]) : null }))) })));
  }

  /** After a person step in a Go video, start the helper by itself so the next step runs with no click. Never throws. */
  async function autoContinue(id: string): Promise<void> {
    try {
      const cfg = await readHelperConfig();
      if (cfg.autoContinue === false || !toSafeConfig(cfg).configured || helper.running) return;
      const prompt = "Continue this video from where it stopped: some steps are already done. Read go_get first and pick up at its next step.\n\n" + (await api.goPrompt(id));
      await helper.dispatch(studio, prompt, id);
    } catch (e: any) {
      if (/no Go job|no_job/.test(String(e?.message))) return;
      helper.note(`Auto-continue failed for ${id}: ${e?.message ?? e}`);
    }
  }
  /** Fire the auto-continue (not awaited) and pass the route's result through. */
  function after<T>(result: T, id: string): T { void autoContinue(id); return result; }

  async function route(method: string, url: URL, b: any): Promise<unknown> {
    const parts = url.pathname.split("/").filter(Boolean).slice(1); // after "api"
    const key = `${method} /${parts.map((p, i) => (i === 1 && p !== "proposals" && p !== "prompt" && ["projects", "ideas", "library", "references", "rubrics", "niche", "research"].includes(parts[0]) ? ":id" : i === 3 && parts[0] === "projects" && parts[2] === "docs" ? ":doc" : p)).join("/")}`;
    const id = parts[1];
    switch (key) {
      case "GET /inbox": return inbox();
      case "GET /board": return api.board({ brand: url.searchParams.get("brand") || undefined });
      case "GET /projects/:id/poster": return api.poster(id);
      case "GET /projects": return api.projectList();
      case "POST /projects": return api.projectNew({ title: need(b, "title"), brand: need(b, "brand"), format: need(b, "format"), language: b.language, style: b.style });
      case "GET /projects/:id": return projectDetail(id);
      case "POST /projects/:id/advance": return after(await api.advance(id, b.note), id);
      case "POST /projects/:id/send-back": return after(await api.sendBack(id, need(b, "stage"), need(b, "note")), id);
      case "POST /projects/:id/take-over": return api.takeOver(id);
      case "POST /projects/:id/hand-back": return api.handBack(id, b.note);
      case "POST /projects/:id/cancel": return api.projectCancel(id, b.note);
      case "POST /projects/:id/restore": return api.projectRestore(id);
      case "POST /projects/:id/delete": return api.projectDelete(id);
      case "GET /projects/:id/docs/:doc": return api.docRead(id, parts[3]);
      case "PUT /projects/:id/docs/:doc": return api.docWrite(id, parts[3], String(b.text ?? ""));
      case "GET /projects/:id/script-options": return (await api.scriptOptionsGet(id)) ?? null;
      case "GET /projects/:id/script-options/prompt": return { text: await api.scriptOptionsPrompt(id) };
      case "POST /projects/:id/script-options/pick": return api.scriptOptionPick(id, need(b, "option"), { markdown: b.markdown, note: b.note });
      case "POST /projects/:id/ab": return api.abPick(id, Number(b.n), need(b, "key"), b.reason);
      case "POST /projects/:id/handoff": return api.handoff(id);
      case "GET /research": return api.researchList(url.searchParams.get("brand") || undefined);
      case "GET /research/prompt": return { text: api.researchPrompt(url.searchParams.get("brand") || need({}, "brand")) };
      case "POST /research/:id/standout": return api.researchStandoutSave(id, need(b, "url"));
      case "GET /niche": return api.nicheGet();
      case "PUT /niche/:id": return api.nicheSet(id, { niche: b.niche, audience: b.audience, tone: b.tone, languages: b.languages, exampleChannels: b.exampleChannels, topics: b.topics, notes: b.notes });
      case "GET /ideas": return ideaCards();
      case "GET /ideas/prompt": return { text: await api.ideaPrompt(url.searchParams.get("brand") || need({}, "brand")) };
      case "POST /ideas": return api.ideaAdd({ title: need(b, "title"), brand: need(b, "brand"), format: need(b, "format"), hooks: b.hooks, angle: b.angle, why: b.why, notes: b.notes, source: "person" });
      case "POST /ideas/:id/keep": return api.ideaKeep(id);
      case "POST /ideas/:id/more": return api.ideaMoreLike(id, b.note);
      case "POST /ideas/:id/promote": return api.ideaPromote(id, { title: b.title, style: b.style });
      case "POST /ideas/:id/drop": return api.ideaDrop(id, b.note);
      case "GET /library": return library(url);
      case "GET /library/:id": return api.libShow(id);
      case "GET /library/:id/visual": return api.libVisual(id);
      case "GET /style-groups": return api.styleGroups();
      case "POST /library/:id/suggest": return suggest(id);
      case "POST /library/:id/tags": return api.libTag(id, { tags: Array.isArray(b.tags) ? b.tags.map(String) : [] });
      case "POST /library/:id/license": {
        if (!["ok", "attribution", "restricted", "unknown"].includes(String(b.status))) throw new Error("status must be ok, attribution, restricted or unknown");
        return api.libTag(id, { license: { status: b.status as LicenseStatus, type: b.type ? String(b.type) : undefined, proof: b.proof ? String(b.proof) : undefined } });
      }
      case "GET /references": return api.refList({ text: url.searchParams.get("q") || undefined });
      case "POST /references/:id/verdict": return api.refVerdict(id, { rating: b.rating === undefined ? undefined : Number(b.rating), why: b.why, copy: b.copy, avoid: b.avoid });
      case "GET /projects/:id/media": return api.mediaList(id);
      case "GET /projects/:id/voice": return api.voiceState(id);
      case "POST /projects/:id/voice/pick": return api.voicePick(id, Number(b.line), Number(b.take));
      case "POST /projects/:id/voice/discard": return api.voiceDiscard(id, Number(b.line), Number(b.take));
      case "POST /projects/:id/voice/build": return after(await api.voiceBuild(id), id);
      case "POST /projects/:id/voice/synthesize": return api.voiceSynthesize(id, { narrator: b.narrator ? String(b.narrator) : undefined, lines: Array.isArray(b.lines) ? b.lines.map(Number) : undefined });
      case "GET /voicestudio/status": return api.voiceStudioStatus();
      case "POST /voicestudio/start": return api.voiceStudioStart();
      case "POST /voicestudio/stop": return api.voiceStudioStop();
      case "GET /narrators": return api.narratorList();
      case "POST /narrators/clone":
        if (b.consent !== true) throw new HttpError(400, "Tick the box to say this is your own voice, or that you have permission to use it.", "consent_needed");
        return api.narratorClone(need(b, "project"), { name: need(b, "name"), line: Number(b.line), take: Number(b.take) });
      case "POST /narrators/remove": return api.narratorRemove(need(b, "id"));
      case "POST /narrators/default": return api.narratorDefault(b.id ? String(b.id) : undefined);
      case "POST /go": return api.goStart({ topic: need(b, "topic"), brand: need(b, "brand"), research: !!b.research, style: b.style ? String(b.style) : undefined, format: b.format });
      case "GET /projects/:id/go": return api.goGet(id);
      case "GET /projects/:id/go/prompt": return { prompt: await api.goPrompt(id) };
      case "POST /projects/:id/go/decide": return after(await api.goDecide(id, b.verdict === "approve" ? "approve" : "veto", b.note ? String(b.note) : undefined), id);
      case "GET /projects/:id/cockpit": return api.cockpit(id);
      case "POST /projects/:id/edit": return editAndRender(id, b);
      case "POST /projects/:id/edit/undo": return editAndRender(id, undefined);
      case "POST /projects/:id/render": return renders.start(id, b.quality === "final" ? "final" : "preview");
      case "POST /projects/:id/video-judge": return api.reviewWatch(id);
      case "GET /projects/:id/render": return renders.get(id);
      case "GET /rubrics": return rubrics();
      case "PUT /rubrics/:id": return api.rubricSave(id, { passScore: b.passScore === undefined ? undefined : Number(b.passScore), criteria: Array.isArray(b.criteria) ? b.criteria : undefined });
      case "POST /rubrics/proposals/dismiss": return void api.rubricProposalDismiss(need(b, "file"));
      case "GET /taste": return taste();
      case "GET /eval/next": {
        const skipRaw = url.searchParams.get("skip") ?? "";
        const skip = skipRaw ? skipRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
        return api.evalNextToLabel({ skip });
      }
      case "POST /eval/label": {
        const item = String(need(b, "item"));
        const rawVerdict = String(need(b, "verdict"));
        const verdict = rawVerdict === "pass" ? "pass" : rawVerdict === "send_back" || rawVerdict === "send-back" ? "send_back" : null;
        if (!verdict) throw new HttpError(400, "verdict must be pass or send_back", "bad_request");
        return api.evalLabel(item, verdict, b.reason ? String(b.reason) : undefined);
      }
      case "POST /eval/undo": return { undone: await api.evalUndoLabel() };
      case "POST /update/check": return updateJob("check");
      case "POST /update/install": return updateJob("install");
      case "POST /update/rollback": return updateJob("rollback");
      case "GET /update/job": return job;
      case "POST /update/mode": (await updater()).setMode(need(b, "mode") as any); return status();
      case "POST /quit": setTimeout(() => o.onQuit?.(), 300); return { ok: true };
      case "GET /status": return status();
      case "GET /helper/config": return toSafeConfig(await readHelperConfig());
      case "POST /helper/config": return writeHelperConfig({
        mode: b.mode,
        baseUrl: b.baseUrl !== undefined ? String(b.baseUrl) : undefined,
        model: b.model !== undefined ? String(b.model) : undefined,
        apiKey: b.apiKey !== undefined ? String(b.apiKey) : undefined,
        cliBin: b.cliBin,
        autoContinue: b.autoContinue === undefined ? undefined : !!b.autoContinue,
      });
      case "GET /helper/detect": return detectHelpers();
      case "POST /helper/test": return testHelper();
      case "GET /helper/status": return helper.status();
      case "POST /helper/run": return helper.dispatch(studio, need(b, "prompt"), b.projectId ? String(b.projectId) : undefined);
      case "POST /antro/sync": return api.antroSync();
      case "POST /antro/token": writeAntroToken(String(b.token ?? "").trim() || undefined); return status();
      case "GET /meta": return { brands: Object.keys(cfg.brands), formats: ["short", "long", "carousel"], stages: cfg.stages, styles: api.styles() };
      default: throw new HttpError(404, `no such call: ${method} ${url.pathname}`, "not_found");
    }
  }

  /** One edit (or undo), then a quick preview render so the person sees it. A render already running is not interrupted: the page asks again when it ends. */
  async function editAndRender(id: string, op: any) {
    const r = op ? await api.timelineEdit(id, op) : await api.timelineUndo(id);
    let render: unknown = null;
    try { render = renders.start(id, "preview"); } catch { render = renders.get(id); }
    return { label: r.label, render };
  }

  /** Add one dropped file to the library: the body is the raw file, its name is in ?name=. */
  async function upload(req: http.IncomingMessage, url: URL) {
    const dir = await mkdtemp(path.join(tmpdir(), "studio-upload-"));
    try {
      const file = await saveUpload(req, dir, url.searchParams.get("name") ?? "", 2_000_000_000);
      const [outcome] = await api.libAdd([file], {});
      return outcome;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Add the person's voice recording or a game clip to a project: raw body, ?role=voice|capture&name=. */
  async function mediaUpload(req: http.IncomingMessage, url: URL, id: string) {
    const role = url.searchParams.get("role") === "voice" ? "voice" : "capture";
    const dir = await mkdtemp(path.join(tmpdir(), "studio-media-"));
    try {
      const file = await saveUpload(req, dir, url.searchParams.get("name") ?? "", 20_000_000_000);
      await api.mediaAdd(id, [file], role);
      return api.mediaList(id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** One voiceover take for a script line: raw body, ?line=<n>&name=. */
  async function voiceTakeUpload(req: http.IncomingMessage, url: URL, id: string) {
    const dir = await mkdtemp(path.join(tmpdir(), "studio-take-"));
    try {
      const file = await saveUpload(req, dir, url.searchParams.get("name") || "take.webm", 2_000_000_000);
      return await api.voiceTakeAdd(id, Number(url.searchParams.get("line") ?? 0), file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Every rubric with its numbers, so the person can see and change what the judge looks for. */
  function rubrics() {
    return api.rubricList().map((name) => {
      const [brand, format] = name.split("-");
      return api.rubricGet(brand, format);
    });
  }

  /** How well the judge and the person agree, the person's recent picks, and changes agents suggested. */
  async function taste() {
    return { ...(await api.tasteOverview()), proposals: api.rubricProposals() };
  }

  /** The landing page: what needs the person, in the order to do it. */
  async function inbox() {
    const waiting = await api.projectList({ waiting: true });
    const ideas = (await api.ideaList("new")).length;
    const all = await api.projectList();
    const running = all.filter((v) => !v.waitingForPerson && v.stage && v.stage.status === "active").length;
    return { waiting, ideas, running, total: all.length };
  }

  async function projectDetail(id: string) {
    const view = await api.projectStatus(id);
    const reviews = await api.reviews(id).catch(() => []);
    const ab = await api.abList(id).catch(() => []);
    const record = await api.antroRecord(id).catch(() => undefined);
    return { ...view, reviews, ab, antro: record ?? null };
  }

  function library(url: URL) {
    const kind = url.searchParams.get("kind") || undefined;
    const text = url.searchParams.get("q") || undefined;
    const hits = api.libSearch({ kind: kind as any, text, limit: Number(url.searchParams.get("limit") ?? 60) });
    return hits;
  }

  async function suggest(id: string) {
    const a = await api.libShow(id);
    return suggestTags(llm, { title: a.title, kind: a.kind, description: a.description, tags: a.tags });
  }

  const updater = () => import("../update/index.js").then((m) => m.createUpdater(cfg));

  // Update steps take minutes (download, packages), so they run in the background and the page polls.
  let job: { state: "idle" | "running" | "done" | "failed"; what?: string; phase?: string; error?: string } = { state: "idle" };
  function updateJob(what: "check" | "install" | "rollback") {
    if (job.state === "running") throw new HttpError(409, "an update step is already running", "busy");
    job = { state: "running", what, phase: "Starting" };
    void (async () => {
      const u = await updater();
      const tick = setInterval(() => { job.phase = u.phase ?? job.phase; }, 500);
      try {
        if (what === "check") await u.check({ force: true });
        else if (what === "install") await u.install();
        else await u.rollback();
        job = { state: "done", what };
        if (what !== "check") setTimeout(() => o.onRestart?.(), 500);
      } catch (e: any) {
        job = { state: "failed", what, error: e.message };
      } finally {
        clearInterval(tick);
      }
    })();
    return job;
  }

  async function status() {
    const update = await import("../update/index.js").then((m) => m.createUpdater(cfg).status()).catch((e: Error) => ({ error: e.message }));
    const antro = await api.antroStatus();
    const checks = await setupChecks(cfg, llm, async () => antro.connected, antro.connected ? undefined : (antro as { error?: string }).error);
    return { antro, update, checks, ollama: await llm.status(), actor: api.actor };
  }

  async function serveEvalClip(req: http.IncomingMessage, res: http.ServerResponse, id: string): Promise<void> {
    const file = await api.evalClipPath(id);
    if (!existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, "not found", "not_found");
    streamMediaFile(req, res, file, "video/mp4");
  }

  function serveFile(req: http.IncomingMessage, res: http.ServerResponse, rel: string): void {
    const decoded = decodeURIComponent(rel);
    let root: string, sub: string;
    if (decoded.startsWith("project/")) {
      const [, pid, ...rest] = decoded.split("/");
      sub = rest.join("/");
      if (!/^[\w-]+$/.test(pid) || !/^(renders\/|review\/pack\/|media\/raw\/|media\/takes\/|cache\/frames\/|poster\.jpg$)/.test(sub)) throw new HttpError(404, "not found", "not_found");
      root = studio.projects.folder(pid);
    } else if (decoded.startsWith("library/")) {
      root = cfg.libraryDir;
      sub = decoded.slice(8);
    } else throw new HttpError(404, "not found", "not_found");
    const file = path.resolve(root, sub);
    if (!file.startsWith(path.resolve(root) + path.sep) || !existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, "not found", "not_found");
    const type = MIME[path.extname(file).toLowerCase()];
    if (!type) throw new HttpError(404, "not found", "not_found");
    streamMediaFile(req, res, file, type);
  }

  function streamMediaFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, type: string): void {
    const size = statSync(file).size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (range) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        res.writeHead(416, { "content-range": `bytes */${size}` });
        return void res.end();
      }
      res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      return void pipeline(createReadStream(file, { start, end }), res, () => undefined); // a closed player or a read error must not crash the server
    }
    res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": size });
    pipeline(createReadStream(file), res, () => undefined);
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  port = (server.address() as { port: number }).port;
  // The studio runs hidden for days, and the check at startup would be the only one: keep looking.
  const stopChecks = await import("../update/index.js").then((m) => m.startUpdateTimer(() => m.checkInBackground(cfg))).catch(() => () => undefined);
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    close: () => new Promise<void>((r) => { stopChecks(); server.close(() => r()); server.closeAllConnections(); }),
  };
}

function json(res: http.ServerResponse, data: unknown): void {
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data ?? null));
}

function send(res: http.ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

function need(b: any, k: string): any {
  if (b?.[k] === undefined || b[k] === "") throw new HttpError(400, `missing ${k}`, "bad_request");
  return b[k];
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > 5_000_000) throw new HttpError(413, "too large", "too_large");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "bad JSON", "bad_request");
  }
}

const plainErrors: [RegExp, string][] = [
  [/no voice file/, "There is no voice recording yet. Add your voice recording to this project first."],
  [/no capture footage/, "There is no game footage yet. Add your clips to this project first."],
];

/** Build the cut for the person when it has not been made yet, so "Make a preview" just works. */
export async function prepareTimeline(api: StudioApi, id: string): Promise<void> {
  try {
    await api.timelineGet(id);
    return;
  } catch {
    // no timeline yet: make one
  }
  try {
    try {
      await api.assemble(id);
    } catch (e: any) {
      if (!/no transcript/.test(String(e?.message))) throw e;
      await api.transcribe(id);
      await api.assemble(id);
    }
  } catch (e: any) {
    const plain = plainErrors.find(([re]) => re.test(String(e?.message)));
    throw plain ? new Error(plain[1]) : e;
  }
}
