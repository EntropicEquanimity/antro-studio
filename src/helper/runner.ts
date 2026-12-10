// Pluggable AI Helper Runner for antro-studio:
// Allows clicking a button in the web UI to dispatch work directly to a configured helper:
//   - "local": local OpenAI-compatible server (llama-server / Qwen4-35B-A3B, Ollama)
//   - "api":   cloud OpenAI-compatible API (OpenRouter, Gemini OpenAI-compat, OpenAI, etc.)
//   - "cli":   installed coding-agent CLI (claude, codex, agy) using the user's subscription
// Config (including any API key) is stored outside the repo in %APPDATA%/antro-studio/secrets/helper.json.

import { spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { StudioApi } from "../api/api.js";
import type { Studio } from "../app/compose.js";
import { runHidden } from "../util/proc.js";

const execFileAsync = runHidden;

export type HelperMode = "none" | "local" | "api" | "cli";

export interface HelperConfig {
  mode: HelperMode;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  cliBin?: "claude" | "codex" | "agy";
  /** Start the helper by itself after each person step in a Go video (default true). */
  autoContinue?: boolean;
}

export interface SafeHelperConfig {
  mode: HelperMode;
  baseUrl?: string;
  model?: string;
  hasKey: boolean;
  cliBin?: "claude" | "codex" | "agy";
  configured: boolean;
  autoContinue: boolean;
}

export interface DetectedHelpers {
  local: Array<{ name: string; baseUrl: string; models: string[] }>;
  cli: Array<{ bin: "claude" | "codex" | "agy"; path: string }>;
}

export interface HelperJobState {
  state: "idle" | "running" | "done" | "failed";
  projectId?: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
  logs: string[];
}

export function helperConfigPath(): string {
  const base =
    process.platform === "win32"
      ? process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming")
      : path.join(os.homedir(), ".config");
  return path.join(base, "antro-studio", "secrets", "helper.json");
}

export async function readHelperConfig(): Promise<HelperConfig> {
  const f = helperConfigPath();
  if (!existsSync(f)) return { mode: "none" };
  try {
    const raw = JSON.parse(await fs.readFile(f, "utf8"));
    return {
      mode: raw.mode ?? "none",
      baseUrl: raw.baseUrl,
      model: raw.model,
      apiKey: raw.apiKey,
      cliBin: raw.cliBin,
      autoContinue: raw.autoContinue !== false,
    };
  } catch {
    return { mode: "none" };
  }
}

const VALID_MODES = new Set<HelperMode>(["none", "local", "api", "cli"]);
const VALID_CLI_BINS = new Set(["claude", "codex", "agy"] as const);

export async function writeHelperConfig(patch: Partial<HelperConfig>): Promise<SafeHelperConfig> {
  const prev = await readHelperConfig();
  if (patch.mode !== undefined && !VALID_MODES.has(patch.mode)) {
    throw new Error(`Invalid helper mode: ${String(patch.mode)}`);
  }
  if (patch.cliBin !== undefined && !VALID_CLI_BINS.has(patch.cliBin)) {
    throw new Error(`Invalid CLI binary: ${String(patch.cliBin)}`);
  }
  const next: HelperConfig = {
    mode: patch.mode ?? prev.mode,
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl.trim() : prev.baseUrl,
    model: patch.model !== undefined ? patch.model.trim() : prev.model,
    apiKey: patch.apiKey !== undefined ? (patch.apiKey.trim() || prev.apiKey) : prev.apiKey,
    cliBin: patch.cliBin ?? prev.cliBin,
    autoContinue: patch.autoContinue ?? prev.autoContinue ?? true,
  };
  if (patch.mode === "none") {
    delete next.apiKey;
  }
  const f = helperConfigPath();
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(`${f}.tmp`, JSON.stringify(next, null, 2) + "\n", "utf8");
  await fs.rename(`${f}.tmp`, f);
  return toSafeConfig(next);
}

export function toSafeConfig(cfg: HelperConfig): SafeHelperConfig {
  const configured =
    (cfg.mode === "local" && Boolean(cfg.baseUrl && cfg.model)) ||
    (cfg.mode === "api" && Boolean(cfg.baseUrl && cfg.model && cfg.apiKey)) ||
    (cfg.mode === "cli" && Boolean(cfg.cliBin));
  return {
    mode: cfg.mode,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasKey: Boolean(cfg.apiKey),
    cliBin: cfg.cliBin,
    configured,
    autoContinue: cfg.autoContinue !== false,
  };
}

/** Auto-detects local model servers (llama-server :8080, Ollama :11434) and installed CLI agents. */
export async function detectHelpers(): Promise<DetectedHelpers> {
  const local: DetectedHelpers["local"] = [];
  const cli: DetectedHelpers["cli"] = [];

  // Probe llama-server (e.g. Qwen4-35B-A3B on 127.0.0.1:8080)
  try {
    const r = await fetch("http://127.0.0.1:8080/v1/models", { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      const j = (await r.json()) as { data?: Array<{ id: string }> };
      local.push({ name: "llama-server (local)", baseUrl: "http://127.0.0.1:8080/v1", models: (j.data ?? []).map((x) => x.id) });
    }
  } catch { /* not running */ }

  // Probe Ollama (127.0.0.1:11434)
  try {
    const r = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      const j = (await r.json()) as { models?: Array<{ name: string }> };
      local.push({ name: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1", models: (j.models ?? []).map((x) => x.name) });
    }
  } catch { /* not running */ }

  const whichCmd = process.platform === "win32" ? "where" : "which";
  for (const bin of ["claude", "codex", "agy"] as const) {
    try {
      const { stdout } = await execFileAsync(whichCmd, [bin], { timeout: 2000, windowsHide: true });
      const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) cli.push({ bin, path: first });
    } catch { /* not installed */ }
  }

  return { local, cli };
}

export async function testHelper(cfg?: HelperConfig): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const c = cfg ?? (await readHelperConfig());
  const t0 = Date.now();
  if (c.mode === "none") return { ok: false, latencyMs: 0, message: "No helper configured yet." };

  if (c.mode === "cli") {
    if (!c.cliBin) return { ok: false, latencyMs: 0, message: "Choose a CLI agent first." };
    try {
      const { stdout } = await execFileAsync(c.cliBin, ["--version"], { timeout: 5000, windowsHide: true, shell: process.platform === "win32" });
      return { ok: true, latencyMs: Date.now() - t0, message: `${c.cliBin} ready (${stdout.trim().split(/\r?\n/)[0] || "ok"})` };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - t0, message: `Could not run ${c.cliBin}: ${e.message}` };
    }
  }

  if (!c.baseUrl || !c.model) return { ok: false, latencyMs: 0, message: "Base URL and model are required." };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
  try {
    const url = `${c.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: c.model,
        messages: [{ role: "user", content: "Reply with just OK." }],
        max_tokens: 16,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { ok: false, latencyMs: Date.now() - t0, message: `HTTP ${res.status}: ${txt.slice(0, 180)}` };
    }
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const reply = json.choices?.[0]?.message?.content?.trim() ?? "OK";
    return { ok: true, latencyMs: Date.now() - t0, message: `Connected to ${c.model}: "${reply.slice(0, 60)}"` };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - t0, message: e.message ?? "Connection failed" };
  }
}

const STUDIO_TOOLS = [
  { type: "function", function: { name: "project_status", description: "Read project status, files, and notes.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "niche_get", description: "Read brand niche profile.", parameters: { type: "object", properties: { brand: { type: "string" } }, required: ["brand"] } } },
  { type: "function", function: { name: "lib_search", description: "Search the shared library (music, sfx, footage, hook, style, reference).", parameters: { type: "object", properties: { kind: { type: "string" }, text: { type: "string" }, limit: { type: "number" } } } } },
  { type: "function", function: { name: "doc_read", description: "Read a project doc (idea, brief, research, script, recording).", parameters: { type: "object", properties: { id: { type: "string" }, doc: { type: "string" } }, required: ["id", "doc"] } } },
  { type: "function", function: { name: "doc_write", description: "Write a project doc (idea, brief, research, script).", parameters: { type: "object", properties: { id: { type: "string" }, doc: { type: "string" }, text: { type: "string" } }, required: ["id", "doc", "text"] } } },
  { type: "function", function: { name: "script_check", description: "Run hard checks on script.md.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "recording_sheet", description: "Generate recording.md and recording.html from script.md.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "media_add", description: "Copy media files into the project (role: voice or capture).", parameters: { type: "object", properties: { id: { type: "string" }, files: { type: "array", items: { type: "string" } }, role: { type: "string", enum: ["voice", "capture"] } }, required: ["id", "files", "role"] } } },
  { type: "function", function: { name: "go_get", description: "Read Go job steps and rough-preview check status.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "go_step", description: "Mark a Go step pending, done, or skipped.", parameters: { type: "object", properties: { id: { type: "string" }, key: { type: "string" }, status: { type: "string", enum: ["pending", "done", "skipped"] }, note: { type: "string" } }, required: ["id", "key", "status"] } } },
  { type: "function", function: { name: "assemble_rough", description: "Assemble a rough preview timeline from script.md + clips.", parameters: { type: "object", properties: { id: { type: "string" }, style: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "assemble", description: "Assemble final timeline from script.md, voice, and clips.", parameters: { type: "object", properties: { id: { type: "string" }, style: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "render", description: "Render preview or final MP4.", parameters: { type: "object", properties: { id: { type: "string" }, quality: { type: "string", enum: ["preview", "final"] } }, required: ["id", "quality"] } } },
  { type: "function", function: { name: "go_ready_for_check", description: "Flag the rough preview as ready for the person to check.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
];

export class HelperRunner {
  private job: HelperJobState = { state: "idle", logs: [] };

  status(): HelperJobState {
    return { ...this.job, logs: this.job.logs.slice(-60) };
  }

  private log(line: string) {
    this.job.logs.push(`[${new Date().toLocaleTimeString()}] ${line}`);
    if (this.job.logs.length > 200) this.job.logs = this.job.logs.slice(-200);
  }

  get running(): boolean { return this.job.state === "running"; }

  note(line: string) { this.log(line); }

  async dispatch(studio: Studio, prompt: string, projectId?: string): Promise<HelperJobState> {
    if (this.job.state === "running") {
      throw new Error("A helper job is already running. Wait for it to finish.");
    }
    const cfg = await readHelperConfig();
    const safe = toSafeConfig(cfg);
    if (!safe.configured) {
      throw new Error("No helper is configured yet. Open Settings -> Helper Setup first.");
    }

    this.job = { state: "running", projectId, startedAt: new Date().toISOString(), logs: [] };
    this.log(`Starting helper (${cfg.mode}${cfg.model ? ` · ${cfg.model}` : cfg.cliBin ? ` · ${cfg.cliBin}` : ""})...`);

    if (cfg.mode === "cli") {
      void this.runCli(studio, cfg, prompt);
    } else {
      void this.runOpenAiLoop(studio, cfg, prompt);
    }
    return this.status();
  }

  private async runCli(studio: Studio, cfg: HelperConfig, prompt: string) {
    const bin = cfg.cliBin!;
    if (!VALID_CLI_BINS.has(bin)) {
      this.job.state = "failed";
      this.job.finishedAt = new Date().toISOString();
      this.job.error = `Unsupported CLI binary: ${bin}`;
      return;
    }
    // Pass the prompt over stdin (never in shell argv) and force agent actor env vars.
    const args = bin === "claude" ? ["-p"] : bin === "codex" ? ["exec", "-"] : [];
    try {
      const child = spawn(bin, args, {
        windowsHide: true,
        cwd: studio.config.home,
        env: { ...process.env, STUDIO_HOME: studio.config.home, STUDIO_ACTOR: "agent:helper", CLAUDECODE: "1" },
        shell: process.platform === "win32",
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.on("error", (err) => {
        this.job.state = "failed";
        this.job.finishedAt = new Date().toISOString();
        this.job.error = `Failed to start ${bin}: ${err.message}`;
        this.log(this.job.error);
      });
      child.stdin.write(prompt);
      child.stdin.end();
      child.stdout.on("data", (d) => {
        for (const line of String(d).split(/\r?\n/).filter(Boolean)) this.log(line.slice(0, 240));
      });
      child.stderr.on("data", (d) => {
        for (const line of String(d).split(/\r?\n/).filter(Boolean)) this.log(`stderr: ${line.slice(0, 240)}`);
      });
      child.on("close", (code) => {
        this.job.finishedAt = new Date().toISOString();
        if (this.job.state === "failed") return;
        if (code === 0) {
          this.job.state = "done";
          this.job.summary = `${bin} finished cleanly.`;
        } else {
          this.job.state = "failed";
          this.job.error = `${bin} exited with code ${code}`;
        }
      });
    } catch (e: any) {
      this.job.state = "failed";
      this.job.finishedAt = new Date().toISOString();
      this.job.error = e.message;
    }
  }

  private async runOpenAiLoop(studio: Studio, cfg: HelperConfig, prompt: string) {
    const api = new StudioApi(studio, "agent:helper");
    const url = `${cfg.baseUrl!.replace(/\/+$/, "")}/chat/completions`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

    const messages: any[] = [
      {
        role: "system",
        content:
          "You are the antro-studio helper agent. Use the provided studio tools to complete the user's request step by step. Never invent file paths; always check project_status first and stop at go_ready_for_check when the rough preview is ready.",
      },
      { role: "user", content: prompt },
    ];

    try {
      for (let turn = 0; turn < 12; turn++) {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: cfg.model,
            messages,
            tools: STUDIO_TOOLS,
            tool_choice: "auto",
            temperature: 0.3,
            max_tokens: 1800,
          }),
          signal: AbortSignal.timeout(180_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 240)}`);
        const json = (await res.json()) as any;
        const msg = json.choices?.[0]?.message;
        if (!msg) throw new Error("Helper returned an empty response");
        messages.push(msg);

        const calls = msg.tool_calls ?? [];
        if (!calls.length) {
          this.log(`Helper finished: ${(msg.content ?? "").slice(0, 200)}`);
          this.job.state = "done";
          this.job.summary = (msg.content ?? "Helper completed.").slice(0, 500);
          this.job.finishedAt = new Date().toISOString();
          return;
        }

        for (const tc of calls) {
          const name = tc.function?.name;
          let args: any = {};
          try { args = JSON.parse(tc.function?.arguments || "{}"); } catch { /* empty */ }
          this.log(`Tool call: ${name}(${JSON.stringify(args).slice(0, 120)})`);
          let out: unknown;
          try {
            out = await executeStudioTool(api, name, args);
          } catch (e: any) {
            out = { error: e.message };
            this.log(`Tool error (${name}): ${e.message}`);
          }
          messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(out ?? { ok: true }).slice(0, 6000) });
        }
      }
      this.job.state = "done";
      this.job.summary = "Reached max tool turns (12). Check project status.";
      this.job.finishedAt = new Date().toISOString();
    } catch (e: any) {
      this.job.state = "failed";
      this.job.error = e.message ?? "Helper run failed";
      this.job.finishedAt = new Date().toISOString();
      this.log(`Failed: ${this.job.error}`);
    }
  }
}

async function executeStudioTool(api: StudioApi, name: string, a: any): Promise<unknown> {
  switch (name) {
    case "project_status": return api.projectStatus(a.id);
    case "niche_get": return api.nicheGet(a.brand);
    case "lib_search": return api.libSearch({ kind: a.kind, text: a.text, limit: a.limit ?? 20 });
    case "doc_read": return api.docRead(a.id, a.doc);
    case "doc_write": return api.docWrite(a.id, a.doc, a.text);
    case "script_check": return api.scriptCheck(a.id);
    case "recording_sheet": return api.recordSheet(a.id);
    case "media_add": return api.mediaAdd(a.id, a.files, a.role);
    case "go_get": return api.goGet(a.id);
    case "go_step": return api.goStep(a.id, a.key, a.status, a.note);
    case "assemble_rough": return api.assembleRough(a.id, { style: a.style });
    case "assemble": return api.assemble(a.id, { style: a.style });
    case "render": return api.render(a.id, a.quality ?? "preview");
    case "go_ready_for_check": return api.goReadyForCheck(a.id);
    default: throw new Error(`Unknown helper tool: ${name}`);
  }
}
