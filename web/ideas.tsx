import { useState } from "react";
import { post, get } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { Research } from "./research";


/*
 * Ideas tab. Self-contained (own file, own idea-* styles, only the shared helpers) so it can move into
 * the full-width layout without changes. Every button calls the same API an agent uses.
 */

const VIEWS: [string, string][] = [["open", "To review"], ["kept", "Kept"], ["promoted", "Made into videos"], ["dropped", "Dropped"]];
const inView = (status: string, view: string) => (view === "open" ? status === "new" : status === view);

function AgentPrompt({ brand }: { brand: string }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const open = async () => setText((await get<{ text: string }>(`/ideas/prompt?brand=${brand}`)).text);
  if (!text) return <button className="btn" onClick={open}>Ask my helper for ideas</button>;
  return (
    <div className="card idea-prompt">
      <strong>Paste this into your Claude</strong>
      <p className="muted">Claude fills this page with new cards. Open Claude in this folder, paste, and come back here.</p>
      <pre>{text}</pre>
      <div className="row">
        <button className="btn primary" onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
        <button className="btn" onClick={() => setText("")}>Close</button>
      </div>
    </div>
  );
}

function IdeaCard({ i, busy, run }: { i: any; busy: boolean; run: (f: () => Promise<unknown>) => void }) {
  const cards: { text: string; asset: { id: string; name: string } | null }[] = i.hookCards ?? [];
  return (
    <article className={`card idea-card ${i.status} brand${i.brand}`}>
      <div className="row wrap">
        <span className={`idea-frame ${i.format === "long" ? "wide" : ""}`} title={i.format}><i /></span>
        <span className={`tag brand${i.brand}`}>Brand {i.brand}</span>
        <span className="tag">{i.format}</span>
        <span className="grow" />
        {i.status === "kept" && <span className="pill ok">Kept</span>}
        {i.moreLikeThis && <span className="pill warn">More like this</span>}
        {i.status === "dropped" && <span className="pill off">Dropped</span>}
      </div>
      <h3>{i.title}</h3>
      {i.angle && <p className="idea-angle">{i.angle}</p>}
      {cards.length > 0 && (
        <ol className="idea-hooks">
          {cards.map((h, k) => (
            <li key={k} className={h.asset ? "styled" : ""}><span className="idea-hook-n">{k + 1}</span><span>{h.text}{h.asset && <em className="idea-pattern" title="Hook style from your library">{h.asset.name}</em>}</span></li>
          ))}
        </ol>
      )}
      {i.why && <details className="idea-why"><summary>Why it should work</summary><p>{i.why}</p></details>}
      {i.source && <p className="muted small">From {i.source}</p>}
      {i.status === "promoted" && i.project && <a href={`#/project/${i.project}`}>Open the video</a>}
      {(i.status === "new" || i.status === "kept") && (
        <div className="row wrap idea-actions">
          <button className="btn primary" disabled={busy} onClick={() => run(async () => { const v = await post(`/ideas/${i.id}/promote`); location.hash = `#/project/${v.project.id}`; })}>Make a video</button>
          {i.status === "new" && <button className="btn" disabled={busy} onClick={() => run(() => post(`/ideas/${i.id}/keep`))}>Keep</button>}
          <button className="btn" disabled={busy || i.moreLikeThis} onClick={() => run(() => post(`/ideas/${i.id}/more`))}>More like this</button>
          <button className="btn" disabled={busy} onClick={() => run(() => post(`/ideas/${i.id}/drop`))}>Drop</button>
        </div>
      )}
    </article>
  );
}

export function Ideas({ section }: { section?: string }) {
  const { data, error, reload } = useLoad<any[]>("/ideas");
  const { data: meta } = useLoad<any>("/meta");
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [view, setView] = useState("open");
  const [busy, err, run] = useAction(reload);
  if (!data || !meta) return <Loading error={error} />;
  const b = brand || meta.brands[0];
  const research = section === "research";
  const shown = data.filter((i) => inView(i.status, view) && (!brand || i.brand === brand));
  return (
    <>
      <div className="row wrap">
        <h1 className="grow">Ideas</h1>
        {!research && <AgentPrompt brand={b} />}
      </div>
      <div className="rs-sub seg">
        <a className={`btn ${research ? "" : "primary"}`} href="#/ideas">Idea cards</a>
        <a className={`btn ${research ? "primary" : ""}`} href="#/ideas/research">What's working</a>
      </div>
      {research ? (
        <>
          <div className="row wrap">
            <span className="grow" />
            <select value={b} onChange={(e) => setBrand(e.target.value)}>{meta.brands.map((x: string) => <option key={x} value={x}>Brand {x}</option>)}</select>
          </div>
          <Research brand={b} key={b} />
        </>
      ) : <>
      <div className="row wrap">
        {VIEWS.map(([k, label]) => <button key={k} className={`idea-tab ${view === k ? "on" : ""}`} onClick={() => setView(k)}>{label}<b>{data.filter((i) => inView(i.status, k) && (!brand || i.brand === brand)).length}</b></button>)}
        <span className="grow" />
        <select value={brand} onChange={(e) => setBrand(e.target.value)}>
          <option value="">All channels</option>
          {meta.brands.map((x: string) => <option key={x} value={x}>Brand {x}</option>)}
        </select>
      </div>
      <Err msg={err} />
      {shown.length === 0 && <p className="empty">{view === "open" ? "No ideas to review. Add one below, or ask your helper for ideas." : "Nothing here yet."}</p>}
      <div className="idea-grid">{shown.map((i) => <IdeaCard key={i.id} i={i} busy={busy} run={run} />)}</div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(async () => { await post("/ideas", { title, brand: b, format: "short" }); setTitle(""); }); }}>
        <input className="grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add your own idea" />
        <button className="btn" disabled={busy || !title.trim()}>Add</button>
      </form>
      </>}
    </>
  );
}
