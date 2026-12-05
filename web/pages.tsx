import { useEffect, useState, type ReactNode } from "react";
import { get, post, put } from "./api";
import { useLoad } from "./hooks";
import { MediaPanel, RenderPanel, UploadBox, VideoJudgeButton } from "./extras";
import { NicheSettings } from "./niche";
import { ago, askFor, DOC_LABEL, FORMAT_LABEL, mmss, stageLabel } from "./words";

type View = { project: any; stage?: any; waitingForPerson: boolean; notes: string[]; files: string[] };

export function Err({ msg }: { msg?: string }) {
  return msg ? <p className="error" role="alert">{msg}</p> : null;
}

export function Loading({ error }: { error?: string }) {
  return error ? <p className="error" role="alert">{error}</p> : <p className="empty">Loading...</p>;
}

/** Run an action; show its error under the button; reload when done. */
export function useAction(after?: () => void): [boolean, string | undefined, (fn: () => Promise<unknown>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  return [busy, err, async (fn) => {
    setBusy(true); setErr(undefined);
    try { await fn(); after?.(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }];
}

export function Steps({ project }: { project: any }) {
  return (
    <ol className="steps">
      {project.stages.map((s: any) => (
        <li key={s.name} className={`${s.status}`} title={s.status.replace("_", " ")}>
          <span className="dot" />{stageLabel(s.name)}
        </li>
      ))}
    </ol>
  );
}

function ProjectCard({ v }: { v: View }) {
  const p = v.project;
  const ask = v.waitingForPerson && v.stage ? askFor(v.stage.name, v.stage.status) : undefined;
  return (
    <a className="card project" href={`#/project/${p.id}`}>
      <div className="row"><strong>{p.title}</strong><span className="tag">Brand {p.brand}</span><span className="tag">{FORMAT_LABEL[p.format] ?? p.format}</span></div>
      <Steps project={p} />
      {ask && <p className="ask">{ask.title}</p>}
      {p.lockedBy && <p className="muted">You are editing this yourself. Helpers are paused.</p>}
    </a>
  );
}

export function Home() {
  const { data, error } = useLoad<any>("/inbox");
  if (!data) return <Loading error={error} />;
  return (
    <>
      <h1>What needs you</h1>
      {data.waiting.length === 0 && (
        <div className="card calm">
          <strong>Nothing is waiting for you.</strong>
          <p className="muted">{data.running ? `${data.running} video(s) are being worked on.` : "Start something new, or turn an idea into a video."}</p>
        </div>
      )}
      {data.waiting.map((v: View) => <ProjectCard key={v.project.id} v={v} />)}
      <div className="grid">
        <a className="card stat" href="#/ideas"><strong>{data.ideas}</strong><span>new ideas</span></a>
        <a className="card stat" href="#/projects"><strong>{data.total}</strong><span>videos in total</span></a>
        <a className="card stat" href="#/projects"><strong>{data.running}</strong><span>in progress</span></a>
      </div>
    </>
  );
}

export function Projects() {
  const { data, error } = useLoad<View[]>("/projects");
  if (!data) return <Loading error={error} />;
  return (
    <>
      <h1>Videos</h1>
      {data.length === 0 && <p className="empty">No videos yet. <a href="#/new">Start your first one</a>.</p>}
      {[...data].reverse().map((v) => <ProjectCard key={v.project.id} v={v} />)}
    </>
  );
}

export function NewVideo() {
  const { data: meta } = useLoad<any>("/meta");
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [format, setFormat] = useState("short");
  const [busy, err, run] = useAction();
  if (!meta) return <Loading />;
  const b = brand || meta.brands[0];
  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); run(async () => { const v = await post("/projects", { title, brand: b, format }); location.hash = `#/project/${v.project.id}`; }); }}>
      <h1>New video</h1>
      <label>What is it about?<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Wall jumps finally feel good" required /></label>
      <label>Which channel?
        <select value={b} onChange={(e) => setBrand(e.target.value)}>{meta.brands.map((x: string) => <option key={x} value={x}>Brand {x}</option>)}</select>
      </label>
      <label>What kind?
        <select value={format} onChange={(e) => setFormat(e.target.value)}>{meta.formats.map((f: string) => <option key={f} value={f}>{FORMAT_LABEL[f] ?? f}</option>)}</select>
      </label>
      <Err msg={err} />
      <button className="btn primary" disabled={busy || !title.trim()}>Create</button>
    </form>
  );
}

const DOC_ORDER = ["idea", "brief", "research", "script", "recording", "package"];

function DocEditor({ id, doc }: { id: string; doc: string }) {
  const { data, error, reload } = useLoad<{ text?: string }>(`/projects/${id}/docs/${doc}`);
  const [text, setText] = useState<string>();
  const [busy, err, run] = useAction(reload);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (data) setText(data.text ?? ""); setSaved(false); }, [data]);
  if (!data) return <Loading error={error} />;
  if (data.text === undefined && !text) return <p className="empty">The {DOC_LABEL[doc].toLowerCase()} has not been written yet.</p>;
  return (
    <div>
      <textarea className="doc" value={text ?? ""} onChange={(e) => { setText(e.target.value); setSaved(false); }} spellCheck />
      <div className="row">
        <button className="btn" disabled={busy || text === data.text} onClick={() => run(async () => { await put(`/projects/${id}/docs/${doc}`, { text }); setSaved(true); })}>Save my changes</button>
        {saved && <span className="muted">Saved. Helpers will see your edits.</span>}
        <Err msg={err} />
      </div>
    </div>
  );
}

function ReviewPanel({ id, d }: { id: string; d: any }) {
  const last = d.reviews.at(-1);
  const hasVideo = ["renders/preview.mp4", "renders/final.mp4"].find((f) => d.files.includes(f));
  const [busy, err, run] = useAction();
  return (
    <div>
      {hasVideo ? <video className="player" controls src={`/file/project/${id}/${hasVideo}`} /> : <p className="empty">No video has been made yet.</p>}
      {last ? (
        <div className="card">
          <div className="row">
            <strong>Quality check, round {last.round}</strong>
            <span className={`pill ${last.verdict === "pass" ? "ok" : "warn"}`}>{last.verdict === "pass" ? "Passed" : last.verdict === "revise" ? "Needs changes" : "Needs your call"}</span>
            <span className="muted">score {Number(last.weighted).toFixed(1)} / 5</span>
          </div>
          <p>{last.summary}</p>
          {last.fixes.length > 0 && <ul>{last.fixes.map((f: any, i: number) => <li key={i}>{f.atS != null && <b>{mmss(f.atS * 1000)} </b>}{f.fix}</li>)}</ul>}
          <details><summary>How it was scored</summary>
            <table><tbody>{last.scores.map((s: any) => <tr key={s.criterion}><td>{s.criterion}</td><td>{s.score} / 5</td><td className="muted">{s.evidence?.[0]?.note}</td></tr>)}</tbody></table>
          </details>
        </div>
      ) : <p className="muted">The quality check has not run yet.</p>}
      {d.ab.map((c: any) => (
        <div className="card" key={c.n}>
          <strong>{c.question}</strong>
          <div className="row wrap">
            {c.options.map((o: any) => (
              <button key={o.key} className={`btn ${c.pick?.key === o.key ? "primary" : ""}`} disabled={busy}
                onClick={() => run(async () => { await post(`/projects/${id}/ab`, { n: c.n, key: o.key }); location.reload(); })}>{o.value}</button>
            ))}
          </div>
          {c.pick && <span className="muted">You picked {c.pick.key}. This teaches the judge your taste.</span>}
        </div>
      ))}
      <Err msg={err} />
    </div>
  );
}

function Actions({ d, reload }: { d: any; reload: () => void }) {
  const p = d.project;
  const [busy, err, run] = useAction(reload);
  const [back, setBack] = useState(false);
  const [stage, setStage] = useState("script");
  const [note, setNote] = useState("");
  const cur = d.stage;
  const locked = Boolean(p.lockedBy);
  const stages = p.stages.filter((s: any) => ["script", "record", "assemble"].includes(s.name) && s.status !== "skipped");
  return (
    <div className="card actions">
      {cur && <p><strong>{askFor(cur.name, cur.status).title}</strong>{d.waitingForPerson && <><br /><span className="muted">{askFor(cur.name, cur.status).action}</span></>}</p>}
      {d.notes.length > 0 && <p className="muted">Notes so far: {d.notes.join(" / ")}</p>}
      <div className="row wrap">
        {cur && <button className="btn primary" disabled={busy} onClick={() => run(() => post(`/projects/${p.id}/advance`))}>
          {d.waitingForPerson ? "Looks good, continue" : "Move to the next step"}
        </button>}
        <button className="btn" disabled={busy} onClick={() => setBack(!back)}>Send back with a note</button>
        {locked
          ? <button className="btn" disabled={busy} onClick={() => run(() => post(`/projects/${p.id}/hand-back`))}>Let helpers continue</button>
          : <button className="btn" disabled={busy} onClick={() => run(() => post(`/projects/${p.id}/take-over`))} title="Pauses helpers so you can edit by hand">I'll do it myself</button>}
      </div>
      {back && (
        <div className="form">
          <label>Go back to<select value={stage} onChange={(e) => setStage(e.target.value)}>{stages.map((s: any) => <option key={s.name} value={s.name}>{stageLabel(s.name)}</option>)}</select></label>
          <label>What should change?<textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} /></label>
          <button className="btn" disabled={busy || !note.trim()} onClick={() => run(async () => { await post(`/projects/${p.id}/send-back`, { stage, note }); setBack(false); setNote(""); })}>Send back</button>
        </div>
      )}
      <Err msg={err} />
    </div>
  );
}

export function ProjectPage({ id, tab }: { id: string; tab?: string }) {
  const { data, error, reload } = useLoad<any>(`/projects/${id}`);
  if (!data) return <Loading error={error} />;
  const p = data.project;
  const t = tab ?? (data.stage?.name === "review" ? "review" : "script");
  const tabs: [string, string][] = [...DOC_ORDER.map((d): [string, string] => [d, DOC_LABEL[d]]), ["review", "Video and check"], ["history", "History"]];
  return (
    <>
      <h1>{p.title}</h1>
      <div className="row"><span className="tag">Brand {p.brand}</span><span className="tag">{FORMAT_LABEL[p.format] ?? p.format}</span>{p.language && <span className="tag">{p.language}</span>}</div>
      <Steps project={p} />
      <Actions d={data} reload={reload} />
      {data.antro && <p className="muted">Sent to antro: {(data.antro.posts ?? []).length} post(s). <a href="#/settings">Check status</a></p>}
      <div className="tabs">{tabs.map(([k, label]) => <a key={k} href={`#/project/${id}/${k}`} className={t === k ? "on" : ""}>{label}</a>)}</div>
      {t === "review" ? <><MediaPanel id={id} onDone={reload} /><RenderPanel id={id} onDone={reload} />{data.stage?.name === "review" && <VideoJudgeButton id={id} onDone={reload} />}<ReviewPanel id={id} d={data} /></> 
        : t === "history" ? <ul className="history">{[...p.events].reverse().map((e: any, i: number) => <li key={i}><span className="muted">{ago(e.at)}</span> {e.actor === "person" ? "You" : e.actor} {e.verb}{e.stage ? ` (${stageLabel(e.stage)})` : ""}{e.note ? `: ${e.note}` : ""}</li>)}</ul>
        : <><DocEditor id={id} doc={t} key={t} />{t === "recording" && <MediaPanel id={id} onDone={reload} />}</>}
    </>
  );
}

export function Ideas() {
  const { data, error, reload } = useLoad<any[]>("/ideas");
  const { data: meta } = useLoad<any>("/meta");
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [busy, err, run] = useAction(reload);
  if (!data || !meta) return <Loading error={error} />;
  const b = brand || meta.brands[0];
  return (
    <>
      <h1>Ideas</h1>
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(async () => { await post("/ideas", { title, brand: b, format: "short" }); setTitle(""); }); }}>
        <input className="grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add an idea" />
        <select value={b} onChange={(e) => setBrand(e.target.value)}>{meta.brands.map((x: string) => <option key={x} value={x}>Brand {x}</option>)}</select>
        <button className="btn" disabled={busy || !title.trim()}>Add</button>
      </form>
      <Err msg={err} />
      {data.filter((i) => i.status !== "dropped").map((i) => (
        <div className="card" key={i.id}>
          <div className="row"><strong>{i.title}</strong><span className="tag">Brand {i.brand}</span>{i.status === "promoted" && <span className="pill ok">Video started</span>}</div>
          {i.hooks.length > 0 && <ul className="muted">{i.hooks.map((h: string) => <li key={h}>{h}</li>)}</ul>}
          {i.status === "new" && (
            <div className="row">
              <button className="btn primary" disabled={busy} onClick={() => run(async () => { const v = await post(`/ideas/${i.id}/promote`); location.hash = `#/project/${v.project.id}`; })}>Make this a video</button>
              <button className="btn" disabled={busy} onClick={() => run(() => post(`/ideas/${i.id}/drop`))}>Not for me</button>
            </div>
          )}
          {i.project && <a href={`#/project/${i.project}`}>Open the video</a>}
        </div>
      ))}
    </>
  );
}

const KINDS: [string, string][] = [["", "Everything"], ["music", "Music"], ["sfx", "Sound effects"], ["hook", "Hooks"], ["style", "Styles"], ["reference", "References"], ["footage", "Footage"]];

function Preview({ hit }: { hit: any }) {
  const url = `/file/library/${hit.file.split("/").map(encodeURIComponent).join("/")}`;
  if (["music", "sfx", "voice"].includes(hit.kind)) return <audio controls preload="none" src={url} />;
  return null;
}

function AssetCard({ hit, onChange }: { hit: any; onChange: () => void }) {
  const [sug, setSug] = useState<{ tags: string[]; description: string }>();
  const [busy, err, run] = useAction();
  return (
    <div className="card">
      <div className="row"><strong>{hit.title}</strong><span className="tag">{hit.kind}</span>{hit.durationMs ? <span className="muted">{mmss(hit.durationMs)}</span> : null}
        {hit.licenseStatus !== "ok" && <span className="pill warn" title="Check the licence before publishing">licence: {hit.licenseStatus}</span>}</div>
      <Preview hit={hit} />
      <div className="row wrap">{hit.tags.map((t: string) => <span className="tag" key={t}>{t}</span>)}</div>
      {sug ? (
        <div className="suggest">
          <p>Suggested tags: {sug.tags.join(", ") || "none"}{sug.description && <><br /><span className="muted">{sug.description}</span></>}</p>
          <button className="btn" disabled={busy || !sug.tags.length} onClick={() => run(async () => { await post(`/library/${hit.id}/tags`, { tags: [...new Set([...hit.tags, ...sug.tags])] }); setSug(undefined); onChange(); })}>Add these tags</button>
          <button className="btn" onClick={() => setSug(undefined)}>No thanks</button>
        </div>
      ) : (
        <button className="btn small" disabled={busy} onClick={() => run(async () => setSug(await post(`/library/${hit.id}/suggest`)))} title="Uses the assistant running on this computer">Suggest tags</button>
      )}
      <Err msg={err} />
    </div>
  );
}

export function Library() {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const path = `/library?kind=${encodeURIComponent(kind)}&q=${encodeURIComponent(q)}`;
  const { data, error, reload } = useLoad<any[]>(path);
  return (
    <>
      <h1>Library</h1>
      <UploadBox onDone={reload} />
      <div className="row wrap">
        <input className="grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, mood or tag" />
        {KINDS.map(([k, label]) => <button key={k} className={`btn ${kind === k ? "primary" : ""}`} onClick={() => setKind(k)}>{label}</button>)}
      </div>
      {!data ? <Loading error={error} /> : data.length === 0 ? <p className="empty">Nothing here yet. Add music and sounds with <code>studio lib add</code>, or drop them in your library folder.</p>
        : data.map((h) => <AssetCard key={h.id} hit={h} onChange={reload} />)}
    </>
  );
}

export function Settings() {
  const { data, error, reload } = useLoad<any>("/status");
  const [token, setToken] = useState("");
  const [busy, err, run] = useAction(reload);
  const [job, setJob] = useState<any>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Start an update step and follow it until it ends. An install or rollback restarts the studio. */
  async function runUpdate(kind: "check" | "install" | "rollback") {
    await post(`/update/${kind}`);
    let j: any = { state: "running", phase: "Starting" };
    setJob(j);
    while (j.state === "running") {
      await sleep(1000);
      try { j = await get("/update/job"); } catch { if (kind === "check") throw new Error("lost contact with the studio"); j = { state: "done" }; }
      setJob(j);
    }
    if (j.state === "failed") throw new Error(j.error);
    if (kind !== "check") {
      document.body.innerHTML = "<p style='padding:2em;font-family:sans-serif'>The studio is restarting on the new version. This page reloads by itself.</p>";
      await sleep(3000);
      for (let i = 0; i < 60; i++) { try { await fetch("/"); break; } catch { await sleep(1000); } }
      location.reload();
    }
  }
  if (!data) return <Loading error={error} />;
  const u = data.update;
  return (
    <>
      <h1>Settings</h1>
      <h2>Is everything ready?</h2>
      {data.checks.map((c: any) => (
        <div className="card check" key={c.id}>
          <span className={`pill ${c.ok ? "ok" : c.required ? "bad" : "off"}`}>{c.ok ? "Ready" : c.required ? "Needs fixing" : "Optional"}</span>
          <strong>{c.title}</strong>
          {!c.ok && <p className="muted">{c.help}</p>}
        </div>
      ))}
      <NicheSettings />
      <h2>antro</h2>
      <div className="card">
        <p>{data.antro.connected ? `Connected to antro ${data.antro.version ?? ""}.` : `Not connected (${data.antro.error ?? "no token"}).`}</p>
        {data.antro.brands?.map((b: any) => <p key={b.studioBrand} className="muted">Brand {b.studioBrand} sends to {b.antroBrand ?? "nowhere yet"}{b.accounts.length ? `: ${b.accounts.join(", ")}` : ""}{b.problem ? ` (${b.problem})` : ""}</p>)}
        <form className="row" onSubmit={(e) => { e.preventDefault(); run(async () => { await post("/antro/token", { token }); setToken(""); }); }}>
          <input className="grow" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste the token from antro's Agents page" />
          <button className="btn" disabled={busy || !token.trim()}>Save token</button>
        </form>
        <button className="btn" disabled={busy} onClick={() => run(() => post("/antro/sync"))}>Check what was published</button>
        <Err msg={err} />
      </div>
      <h2>Studio</h2>
      <div className="card">
        <p className="muted">The studio runs quietly in the background, so closing this page does not stop it. Open it again any time from the desktop icon.</p>
        <button className="btn" disabled={busy} onClick={() => { if (confirm("Quit the studio? Anything being rendered will stop.")) run(async () => { await post("/quit"); document.body.innerHTML = "<p style='padding:2em;font-family:sans-serif'>The studio has quit. Open it again from the desktop icon.</p>"; }); }}>Quit studio</button>
      </div>
      <h2>Updates</h2>
      <div className="card">
        <p>{u?.error ? `Could not check (${u.error})` : u?.ready ? `Version ${u.version} is installed. Version ${u.ready.version} is ready to install.` : `Version ${u?.version ?? "?"}. You are up to date.`}</p>
        {u?.lastCheck && <p className="muted">Last checked {new Date(u.lastCheck).toLocaleString()}.</p>}
        {u?.lastError && <p className="muted">Last problem: {u.lastError}</p>}
        {job && job.state === "running" && <p><strong>{job.phase ?? "Working"}...</strong> <span className="muted">This can take a few minutes. You can keep using the studio.</span></p>}
        <div className="row">
          <button className="btn" disabled={busy} onClick={() => run(() => runUpdate("check"))}>Check now</button>
          {u?.ready && <button className="btn primary" disabled={busy} onClick={() => run(() => runUpdate("install"))}>Install {u.ready.version}</button>}
          {u?.rollback && <button className="btn" disabled={busy} onClick={() => run(() => runUpdate("rollback"))}>Go back to {u.rollback.to}</button>}
        </div>
        <label className="muted">When an update is found: </label>
        <select value={u?.mode ?? "tell"} disabled={busy} onChange={(e) => run(() => post("/update/mode", { mode: e.target.value }))}>
          <option value="tell">Tell me, and I click Install</option>
          <option value="auto">Install it for me when I am not busy</option>
          <option value="off">Do not check</option>
        </select>
        <Err msg={err} />
      </div>
    </>
  );
}
