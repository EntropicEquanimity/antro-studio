import { useEffect, useState } from "react";
import { get, post } from "./api";
import { useLoad } from "./hooks";
import { Err, useAction } from "./pages";

type Step = { key: string; title: string; status: "pending" | "done" | "skipped"; note?: string };
type GoState = {
  id: string;
  title?: string; warnings?: string[];
  job: { topic: string; style: string; research: boolean; steps: Step[]; check: { status: "none" | "waiting" | "approved" | "vetoed"; autoPassAt?: string; note?: string; by?: string } } | null;
  policy?: { pass: "ask" | "auto"; vetoHours: number };
  waitingOn?: "person-check" | "person-voice" | "person-review" | "agent" | "done";
  rough?: boolean;
};

type StyleGroup = { id: string; title: string; description?: string; frames?: string[]; count?: number };
type HelperCfg = { mode: string; model?: string; cliBin?: string; configured: boolean };
type HelperJob = { state: "idle" | "running" | "done" | "failed"; projectId?: string; summary?: string; error?: string; logs: string[] };

const fileUrl = (p: string) => `/file/library/${p.split("/").map(encodeURIComponent).join("/")}`;

const WAIT_TEXT: Record<string, string> = {
  agent: "Next step is for your helper.",
  "person-check": "Your turn: watch the rough preview and say go or send it back.",
  "person-review": "Your turn: watch the finished video and approve it, or send it back.",
  "person-voice": "Your turn: record your voice, one clip card per line.",
  done: "All done.",
};

function until(iso: string | undefined): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "any moment";
  const h = Math.floor(ms / 3_600_000), m = Math.round((ms % 3_600_000) / 60_000);
  return h ? `${h} h ${m} min` : `${m} min`;
}

/** Visual, instinctual Create New Video flow: pick format, topic, brand, visual style, and dispatch directly to a connected helper. */
export function GoStart({ brands }: { brands: string[] }) {
  const [topic, setTopic] = useState("");
  const [brand, setBrand] = useState(brands[0] ?? "A");
  const [format, setFormat] = useState<"short" | "long">("short");
  const [research, setResearch] = useState(false);
  const [style, setStyle] = useState("default");
  const groups = useLoad<StyleGroup[]>("/style-groups");
  const helperCfg = useLoad<HelperCfg>("/helper/config");
  const [res, setRes] = useState<{ id: string; prompt: string }>();
  const [helperJob, setHelperJob] = useState<HelperJob>();
  const [copied, setCopied] = useState(false);
  const [busy, err, run] = useAction();

  useEffect(() => {
    if (helperJob?.state !== "running") return;
    const t = setInterval(() => {
      void get<HelperJob>("/helper/status").then(setHelperJob).catch(() => undefined);
    }, 1500);
    return () => clearInterval(t);
  }, [helperJob?.state]);

  const startAndMaybeRun = () =>
    run(async () => {
      const created = await post<{ id: string; prompt: string }>("/go", { topic, brand, format, research, style });
      setRes(created);
      if (helperCfg.data?.configured) {
        const job = await post<HelperJob>("/helper/run", { prompt: created.prompt, projectId: created.id });
        setHelperJob(job);
      }
    });

  const visibleStyles = (groups.data ?? []).slice(0, 5);

  return (
    <div className="card go-start">
      <div className="row between">
        <h3 style={{ margin: 0 }}>Create a new video</h3>
        {helperCfg.data?.configured
          ? <span className="pill ok">Helper ready · {helperCfg.data.model ?? helperCfg.data.cliBin}</span>
          : <a href="#/settings" className="pill off" title="Connect a local or cloud AI model to run with one click">Connect AI helper →</a>}
      </div>

      {/* Step 1: Visual Format Cards */}
      <div className="row wrap" style={{ gap: 10, marginTop: 10 }}>
        <button
          type="button"
          className={`card ${format === "short" ? "sel" : ""}`}
          style={{ flex: "1 1 180px", textAlign: "left", cursor: "pointer", padding: "10px 12px", border: format === "short" ? "2px solid var(--accent, #ff5733)" : "1px solid var(--border, #333)", margin: 0 }}
          onClick={() => setFormat("short")}
        >
          <div className="row" style={{ gap: 10, alignItems: "center" }}>
            <span style={{ display: "inline-block", width: 18, height: 30, borderRadius: 3, border: "2px solid currentColor", opacity: 0.85 }} />
            <div>
              <strong>Short (9:16)</strong>
              <div className="muted small">Shorts, Reels, TikTok · 15–60s</div>
            </div>
          </div>
        </button>
        <button
          type="button"
          className={`card ${format === "long" ? "sel" : ""}`}
          style={{ flex: "1 1 180px", textAlign: "left", cursor: "pointer", padding: "10px 12px", border: format === "long" ? "2px solid var(--accent, #ff5733)" : "1px solid var(--border, #333)", margin: 0 }}
          onClick={() => setFormat("long")}
        >
          <div className="row" style={{ gap: 10, alignItems: "center" }}>
            <span style={{ display: "inline-block", width: 32, height: 18, borderRadius: 3, border: "2px solid currentColor", opacity: 0.85 }} />
            <div>
              <strong>Full YouTube (16:9)</strong>
              <div className="muted small">Long-form narrative · 5–30 min</div>
            </div>
          </div>
        </button>
      </div>

      {/* Step 2: Topic + Brand Chips */}
      <div className="row wrap" style={{ marginTop: 10, gap: 8 }}>
        <input
          className="grow"
          placeholder={format === "long" ? "What is this YouTube video about? (e.g. How I built my own 3D engine)" : "What is this short about? (e.g. Amateur Town visual glow-up)"}
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
        <div className="row" style={{ gap: 4 }}>
          {brands.map((b) => (
            <button key={b} type="button" className={`btn small ${brand === b ? "primary" : ""}`} onClick={() => setBrand(b)}>
              Brand {b}
            </button>
          ))}
        </div>
      </div>

      {/* Step 3: Visual Style Picker */}
      <div style={{ marginTop: 10 }}>
        <div className="muted small" style={{ marginBottom: 6 }}>Visual style</div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button
            type="button"
            className={`btn small ${style === "default" ? "primary" : ""}`}
            onClick={() => setStyle("default")}
          >
            ✨ Auto (best match)
          </button>
          {visibleStyles.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`btn small ${style === g.title ? "primary" : ""}`}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              onClick={() => setStyle(g.title)}
            >
              {g.frames?.[0] && <img src={fileUrl(g.frames[0])} alt="" loading="lazy" style={{ width: 22, height: 22, objectFit: "cover", borderRadius: 3 }} />}
              <span>{g.title}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Step 4: Research toggle + Primary Go Button */}
      <div className="row wrap between" style={{ marginTop: 12 }}>
        <label className="row" style={{ gap: 6, cursor: "pointer" }}>
          <input type="checkbox" checked={research} onChange={(e) => setResearch(e.target.checked)} />
          <span className="small">Research niche trends first</span>
        </label>
        <button className="btn primary" disabled={busy || !topic.trim()} onClick={() => void startAndMaybeRun()}>
          {helperCfg.data?.configured ? "Create & Run Helper" : "Create Video"}
        </button>
      </div>

      {/* Live Helper Status or Copy-Paste Fallback */}
      {res && (
        <div className="go-brief" style={{ marginTop: 12 }}>
          {helperJob ? (
            <>
              <p>
                <b>{helperJob.state === "running" ? "Helper is working…" : helperJob.state === "done" ? "Helper finished." : "Helper stopped."}</b>{" "}
                <a href={`#/project/${res.id}`}>Open video →</a>
              </p>
              {helperJob.summary && <p className="muted small">{helperJob.summary}</p>}
              {helperJob.error && <p className="error">{helperJob.error}</p>}
              {helperJob.logs.length > 0 && (
                <pre style={{ maxHeight: 140, overflow: "auto", fontSize: 12, padding: 8, background: "rgba(0,0,0,0.25)", borderRadius: 6 }}>
                  {helperJob.logs.slice(-12).join("\n")}
                </pre>
              )}
            </>
          ) : (
            <>
              <p><b>Created.</b> Give this brief to your helper, or <a href="#/settings">connect a helper in Settings</a> so this button runs automatically next time.</p>
              <textarea readOnly rows={5} value={res.prompt} />
              <div className="row">
                <button className="btn" onClick={() => { void navigator.clipboard.writeText(res.prompt).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy for my helper"}</button>
                <a className="btn" href={`#/project/${res.id}`}>Open the video</a>
              </div>
            </>
          )}
        </div>
      )}
      <Err msg={err} />
    </div>
  );
}

/** Progress strip for a Go video, and the preview check: watch, approve or send back. */
export function GoStrip({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, reload } = useLoad<GoState>(`/projects/${id}/go`);
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, err, run] = useAction();
  const helperCfg = useLoad<HelperCfg>("/helper/config");
  const [helperJob, setHelperJob] = useState<HelperJob>();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    void get<HelperJob>("/helper/status").then((s) => { if (s.projectId === id && s.state !== "idle") setHelperJob(s); }).catch(() => undefined);
  }, [id]);
  useEffect(() => {
    if (helperJob?.state !== "running") return;
    const t = setInterval(() => {
      void get<HelperJob>("/helper/status").then((s) => { setHelperJob(s); if (s.state !== "running") { reload(); onChange(); } }).catch(() => undefined);
    }, 1500);
    return () => clearInterval(t);
  }, [helperJob?.state]);
  const continuePrompt = async () => {
    const { prompt } = await get<{ prompt: string }>(`/projects/${id}/go/prompt`);
    return `Continue this video from where it stopped: some steps are already done. Read go_get first and pick up at its next step.

${prompt}`;
  };
  const runHelper = () => run(async () => { setHelperJob(await post<HelperJob>("/helper/run", { prompt: await continuePrompt(), projectId: id })); });
  const copyBrief = () => run(async () => { await navigator.clipboard.writeText(await continuePrompt()); setCopied(true); });
  const j = data?.job;
  if (!j) return null;
  const helperRunning = helperJob?.state === "running";
  const decide = (verdict: "approve" | "veto") => run(async () => { await post(`/projects/${id}/go/decide`, { verdict, note }); setNote(""); setAsking(false); reload(); onChange(); });
  return (
    <div className="card go-strip">
      <div className="go-steps">
        {j.steps.map((s) => <span key={s.key} className={`go-step ${s.status}`} title={s.note}>{s.status === "done" ? "✓ " : s.status === "skipped" ? "– " : ""}{s.title}</span>)}
      </div>
      <p className="muted"><strong>{data.title ?? j.topic}</strong> <small>(#{id.slice(-4)})</small>. {WAIT_TEXT[data.waitingOn ?? "agent"]}</p>
      {(data.warnings ?? []).map((w) => <p key={w} className="error">{w}</p>)}
      {j.check.status === "vetoed" && <p className="error">Sent back: {j.check.note}. Your helper is fixing it.</p>}
      {(data.waitingOn ?? "agent") === "agent" && (
        <div className="row">
          {helperCfg.data?.configured
            ? <button className="btn primary" disabled={busy || helperRunning} onClick={() => void runHelper()}>{helperRunning ? "Helper is working…" : "Continue with helper"}</button>
            : <a href="#/settings" className="pill off" title="Connect a local or cloud AI model to run with one click">Connect AI helper →</a>}
          <button className="btn" disabled={busy} onClick={() => void copyBrief()}>{copied ? "Copied" : "Copy brief for my helper"}</button>
        </div>
      )}
      {helperJob && helperJob.projectId === id && (
        <div className="muted small">
          <b>{helperRunning ? "Helper is working…" : helperJob.state === "done" ? "Helper finished." : "Helper stopped."}</b>{" "}
          {helperJob.summary}
          {helperJob.error && <p className="error">{helperJob.error}</p>}
          {helperJob.logs.length > 0 && <pre className="small">{helperJob.logs.slice(-8).join("\n")}</pre>}
        </div>
      )}
      {j.check.status === "waiting" && (
        <div className="go-check">
          <video className="player" controls src={`/file/project/${id}/renders/preview.mp4`} />
          <p><strong>Preview check for “{data.title ?? j.topic}”</strong> <small className="muted">(#{id.slice(-4)})</small></p>
          <p>This is a rough cut with a placeholder voice. Captions, cuts and music are the real thing.</p>
          {j.check.autoPassAt && <p className="muted">It goes ahead by itself in {until(j.check.autoPassAt)} unless you send it back.</p>}
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => void decide("approve")}>Approve the rough preview</button>
            <button className="btn" disabled={busy} onClick={() => setAsking(!asking)}>Send it back</button>
          </div>
          {asking && (
            <div className="row">
              <input className="grow" placeholder="What should change?" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn" disabled={busy || !note.trim()} onClick={() => void decide("veto")}>Send</button>
            </div>
          )}
        </div>
      )}
      {j.check.status === "approved" && <p className="muted">{j.check.by === "auto" ? "Passed by itself, no veto." : "You approved the preview."}</p>}
      <Err msg={err} />
    </div>
  );
}
