import { useEffect, useState } from "react";
import { post } from "./api";
import { useLoad } from "./hooks";
import { Err, useAction } from "./pages";

type SafeConfig = {
  mode: "none" | "local" | "api" | "cli";
  baseUrl?: string;
  model?: string;
  hasKey: boolean;
  cliBin?: "claude" | "codex" | "agy";
  configured: boolean;
  autoContinue?: boolean;
};

type Detected = {
  local: { name: string; baseUrl: string; models: string[] }[];
  cli: { bin: "claude" | "codex" | "agy"; path: string }[];
};

const API_PRESETS = [
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4" },
  { label: "Google Gemini (OpenAI API)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
];

/**
 * Guided Helper Setup wizard in Settings (modeled after antro's setup wizard):
 * Auto-detects local Qwen4 / Ollama and installed CLI agents, or lets users paste a cloud API key.
 */
export function HelperSetup() {
  const { data: cfg, reload } = useLoad<SafeConfig>("/helper/config");
  const { data: detected, reload: rescan } = useLoad<Detected>("/helper/detect");
  const [mode, setMode] = useState<SafeConfig["mode"]>("none");
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:8080/v1");
  const [model, setModel] = useState("qwen4-35b-a3b");
  const [apiKey, setApiKey] = useState("");
  const [cliBin, setCliBin] = useState<"claude" | "codex" | "agy">("claude");
  const [auto, setAuto] = useState(true);
  const [testRes, setTestRes] = useState<{ ok: boolean; latencyMs: number; message: string }>();
  const [busy, err, run] = useAction(reload);

  useEffect(() => {
    if (!cfg) return;
    setMode(cfg.mode);
    if (cfg.baseUrl) setBaseUrl(cfg.baseUrl);
    if (cfg.model) setModel(cfg.model);
    if (cfg.cliBin) setCliBin(cfg.cliBin);
    setAuto(cfg.autoContinue !== false);
  }, [cfg?.autoContinue, cfg?.mode, cfg?.baseUrl, cfg?.model, cfg?.cliBin]);

  const save = (override?: Partial<SafeConfig & { apiKey?: string }>) =>
    run(async () => {
      await post("/helper/config", {
        mode: override?.mode ?? mode,
        baseUrl: override?.baseUrl ?? baseUrl,
        model: override?.model ?? model,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        cliBin: override?.cliBin ?? cliBin,
        autoContinue: auto,
      });
      setApiKey("");
      setTestRes(undefined);
    });

  const runTest = () =>
    run(async () => {
      setTestRes(await post("/helper/test", {}));
    });

  return (
    <div className="card">
      <div className="row between">
        <strong>AI Helper (one-click automation)</strong>
        <span className={`pill ${cfg?.configured ? "ok" : "off"}`}>
          {cfg?.configured ? `Ready · ${cfg.mode}${cfg.model ? ` (${cfg.model})` : cfg.cliBin ? ` (${cfg.cliBin})` : ""}` : "Not set up"}
        </span>
      </div>
      <p className="muted">Connect a model once so pressing <b>Go</b> runs your helper automatically instead of copying prompts. Keys stay in your local AppData folder, never in git.</p>

      <div className="row wrap" style={{ marginBottom: 12 }}>
        <button className={`btn small ${mode === "local" ? "primary" : ""}`} onClick={() => setMode("local")}>1. Local AI (free)</button>
        <button className={`btn small ${mode === "api" ? "primary" : ""}`} onClick={() => setMode("api")}>2. Cloud API key</button>
        <button className={`btn small ${mode === "cli" ? "primary" : ""}`} onClick={() => setMode("cli")}>3. Coding agent CLI</button>
        <button className={`btn small ${mode === "none" ? "primary" : ""}`} onClick={() => void save({ mode: "none" })}>Manual copy-paste</button>
      </div>

      {mode === "local" && (
        <div className="form">
          <p className="muted small">Step 1: Start your local server (e.g. <code>D:\Models\run-qwen4.cmd</code> or Ollama), then pick a detected server below:</p>
          <div className="row wrap">
            {(detected?.local ?? []).length > 0 ? (
              detected!.local.map((srv) => (
                <button
                  key={srv.baseUrl}
                  type="button"
                  className="btn small"
                  onClick={() => { setBaseUrl(srv.baseUrl); if (srv.models[0]) setModel(srv.models[0]); }}
                >
                  ✓ Found {srv.name} ({srv.models[0] ?? "ready"})
                </button>
              ))
            ) : (
              <span className="muted small">No local server detected on :8080 or :11434 yet.</span>
            )}
            <button type="button" className="btn small" onClick={rescan}>Scan again</button>
          </div>
          <label>Server URL<input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://127.0.0.1:8080/v1" /></label>
          <label>Model<input value={model} onChange={(e) => setModel(e.target.value)} placeholder="qwen4-35b-a3b" /></label>
          <div className="row">
            <button className="btn primary" disabled={busy || !baseUrl.trim() || !model.trim()} onClick={() => void save()}>Save local helper</button>
            <button className="btn" disabled={busy || !cfg?.configured} onClick={() => void runTest()}>Test helper</button>
          </div>
        </div>
      )}

      {mode === "api" && (
        <div className="form">
          <p className="muted small">Step 1: Pick a provider (or enter any OpenAI-compatible URL) and paste your API key:</p>
          <div className="row wrap">
            {API_PRESETS.map((p) => (
              <button key={p.label} type="button" className="btn small" onClick={() => { setBaseUrl(p.baseUrl); setModel(p.model); }}>{p.label}</button>
            ))}
          </div>
          <label>API Base URL<input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://openrouter.ai/api/v1" /></label>
          <label>Model<input value={model} onChange={(e) => setModel(e.target.value)} placeholder="gemini-2.5-flash" /></label>
          <label>API Key {cfg?.hasKey && <span className="muted small">(saved — leave blank to keep)</span>}
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
          </label>
          <div className="row">
            <button className="btn primary" disabled={busy || !baseUrl.trim() || !model.trim() || (!apiKey.trim() && !cfg?.hasKey)} onClick={() => void save()}>Save API helper</button>
            <button className="btn" disabled={busy || !cfg?.configured} onClick={() => void runTest()}>Test helper</button>
          </div>
        </div>
      )}

      {mode === "cli" && (
        <div className="form">
          <p className="muted small">Step 1: Uses an installed coding agent CLI on your computer (uses your existing subscription, no extra API key):</p>
          <div className="row wrap">
            {(["claude", "codex", "agy"] as const).map((b) => {
              const found = detected?.cli.find((c) => c.bin === b);
              return (
                <button key={b} type="button" className={`btn small ${cliBin === b ? "primary" : ""}`} onClick={() => setCliBin(b)}>
                  {found ? `✓ ${b}` : `${b} (not found)`}
                </button>
              );
            })}
            <button type="button" className="btn small" onClick={rescan}>Check again</button>
          </div>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => void save()}>Save CLI helper</button>
            <button className="btn" disabled={busy || !cfg?.configured} onClick={() => void runTest()}>Test helper</button>
          </div>
        </div>
      )}

      <label className="row" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); void run(() => post("/helper/config", { mode: cfg?.mode ?? mode, autoContinue: e.target.checked })); }} />
        <span>Continue by itself after each of my steps (preview check, voice, final approval, send-back)</span>
      </label>

      {testRes && (
        <p className={testRes.ok ? "ok-text" : "error"} style={{ marginTop: 8 }}>
          {testRes.ok ? "✓ " : "✕ "}{testRes.message} ({testRes.latencyMs} ms)
        </p>
      )}
      <Err msg={err} />
    </div>
  );
}
