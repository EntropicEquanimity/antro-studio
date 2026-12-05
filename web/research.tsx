import { useState } from "react";
import { get, post } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";

/*
 * Ideas > What's working. Self-contained (own file, own rs-* styles). Shows the agent's dated report
 * at a glance: heat bars for topics, hook chips, length bars for formats, numbered sources.
 * Every button calls the same API an agent uses.
 */

function AskHelper({ brand }: { brand: string }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  if (!text) return <button className="btn primary" onClick={async () => setText((await get<{ text: string }>(`/research/prompt?brand=${brand}`)).text)}>Ask my helper to research</button>;
  return (
    <div className="card idea-prompt">
      <strong>Paste this into your Claude</strong>
      <p className="muted">Claude searches the web and your saved references, then fills this page with a new report. It can take a few minutes. Come back here when it is done.</p>
      <pre>{text}</pre>
      <div className="row">
        <button className="btn primary" onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
        <button className="btn" onClick={() => setText("")}>Close</button>
      </div>
    </div>
  );
}

const Cites = ({ n, sources }: { n: number[]; sources: any[] }) => (
  <span className="rs-cites">{n.map((k) => <a key={k} href={`#rs-src-${k}`} title={sources[k - 1]?.title} onClick={(e) => { e.preventDefault(); document.getElementById(`rs-src-${k}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>{k}</a>)}</span>
);

function Standout({ s, id, busy, run }: { s: any; id: string; busy: boolean; run: (f: () => Promise<unknown>) => void }) {
  return (
    <li className="rs-standout">
      <div className="grow">
        <a href={s.url} target="_blank" rel="noreferrer"><strong>{s.title}</strong></a>
        <p className="muted small">{s.why}</p>
      </div>
      {s.referenceId
        ? <a className="pill ok" href={`#/reference/${s.referenceId}`}>Saved as reference</a>
        : <button className="btn" disabled={busy} title="Downloads it, breaks it down and files it with your references" onClick={() => run(() => post(`/research/${id}/standout`, { url: s.url }))}>Save as reference</button>}
    </li>
  );
}

function Report({ r, reload }: { r: any; reload: () => void }) {
  const [busy, err, run] = useAction(reload);
  const maxSec = Math.max(1, ...r.formats.map((f: any) => f.seconds ?? 0));
  return (
    <div className="rs-report rs-cols">
      <p className="rs-summary">{r.summary}</p>
      <div className="rs-stats"><span><b>{r.topics.length}</b> topics</span><span><b>{r.hooks.length}</b> hooks</span><span><b>{r.formats.length}</b> formats</span><span><b>{r.sources.length}</b> sources</span></div>
      <Err msg={err} />
      {r.topics.length > 0 && (
        <section className="card">
          <h3>Trending topics</h3>
          <ul className="rs-list">
            {[...r.topics].sort((a: any, b: any) => b.heat - a.heat).map((t: any, k: number) => (
              <li key={k}>
                <span className="rs-heat" title={`Heat ${t.heat} of 5`}>{[1, 2, 3, 4, 5].map((n) => <i key={n} className={n <= t.heat ? "on" : ""} />)}</span>
                <span className="grow"><strong>{t.name}</strong> <span className="muted">{t.why}</span></span>
                <Cites n={t.sources} sources={r.sources} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.hooks.length > 0 && (
        <section className="card">
          <h3>Hooks that keep showing up</h3>
          <div className="rs-chips">
            {r.hooks.map((h: any, k: number) => (
              <div key={k} className="rs-chip">
                <strong>{h.pattern}</strong>
                <span>“{h.example}”</span>
                <span className="row">{h.hookAsset && <a className="tag" href={`#/library`} title="A hook pattern already in your library">{h.hookAsset}</a>}<Cites n={h.sources} sources={r.sources} /></span>
              </div>
            ))}
          </div>
        </section>
      )}
      {r.formats.length > 0 && (
        <section className="card">
          <h3>Formats</h3>
          <ul className="rs-list">
            {r.formats.map((f: any, k: number) => (
              <li key={k}>
                <span className="rs-len" title={f.seconds ? `About ${f.seconds} seconds` : "Length not given"}><b style={{ width: `${f.seconds ? Math.max(6, (f.seconds / maxSec) * 100) : 0}%` }} /><em>{f.seconds ? `${f.seconds}s` : "?"}</em></span>
                <span className="grow"><strong>{f.name}</strong> <span className="muted">{f.note}</span></span>
                <Cites n={f.sources} sources={r.sources} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.standouts.length > 0 && (
        <section className="card">
          <h3>Worth studying</h3>
          <ul className="rs-list">{r.standouts.map((s: any) => <Standout key={s.url} s={s} id={r.id} busy={busy} run={run} />)}</ul>
        </section>
      )}
      <section className="card">
        <h3>Sources</h3>
        <ol className="rs-sources">
          {r.sources.map((s: any, k: number) => (
            <li key={k} id={`rs-src-${k + 1}`}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>{s.note && <span className="muted small"> {s.note}</span>}</li>
          ))}
        </ol>
        {r.fromReferences.length > 0 && <p className="muted small">Also drew on your references: {r.fromReferences.map((x: string, k: number) => <span key={x}>{k > 0 && ", "}<a href={`#/reference/${x}`}>{x}</a></span>)}</p>}
      </section>
    </div>
  );
}

export function Research({ brand }: { brand: string }) {
  const { data, error, reload } = useLoad<any[]>(`/research?brand=${brand}`);
  const [pick, setPick] = useState("");
  if (!data) return <Loading error={error} />;
  const cur = data.find((r) => r.id === pick) ?? data[0];
  return (
    <>
      <div className="row wrap">
        <h2 className="grow">What's working{cur ? `, ${cur.date}` : ""}</h2>
        {data.length > 1 && (
          <select value={cur?.id} onChange={(e) => setPick(e.target.value)}>
            {data.map((r) => <option key={r.id} value={r.id}>{r.date}</option>)}
          </select>
        )}
        <AskHelper brand={brand} />
      </div>
      {!cur
        ? <p className="empty">No report for Brand {brand} yet. Ask your helper to research the niche: it searches the web and your saved references, and the report lands here with its sources.</p>
        : <Report r={cur} reload={reload} key={cur.id} />}
    </>
  );
}
