import { useState } from "react";
import { put } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";

const LANGS: [string, string][] = [["en", "English"], ["zh", "Chinese (Traditional)"], ["zh-Hans", "Chinese (Simplified)"], ["es", "Spanish"]];
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

function NicheForm({ p, onSaved }: { p: any; onSaved: () => void }) {
  const [niche, setNiche] = useState(p.niche);
  const [audience, setAudience] = useState(p.audience);
  const [tone, setTone] = useState(p.tone);
  const [languages, setLanguages] = useState<string[]>(p.languages.map((l: string) => (l === "zh-Hant" ? "zh" : l)));
  const [channels, setChannels] = useState(p.exampleChannels.join("\n"));
  const [topics, setTopics] = useState(p.topics.join("\n"));
  const [notes, setNotes] = useState(p.notes);
  const [done, setDone] = useState(false);
  const [busy, err, run] = useAction(onSaved);
  const toggle = (c: string) => { setDone(false); setLanguages((ls) => (ls.includes(c) ? ls.filter((x) => x !== c) : [...ls, c])); };
  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => { setDone(false); set(e.target.value); };
  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); run(async () => { await put(`/niche/${p.brand}`, { niche, audience, tone, languages, exampleChannels: lines(channels), topics: lines(topics), notes }); setDone(true); }); }}>
      <strong>Brand {p.brand}</strong>
      {!p.saved && <p className="muted">{p.niche ? "This is a starting point. Change what is not right and press Save." : "Not filled in yet. A few words each is plenty."}</p>}
      <label>What is this channel about?<textarea rows={2} value={niche} onChange={edit(setNiche)} placeholder="Example: Progress on my indie games, made funny and short" /></label>
      <label>Who is it for?<input value={audience} onChange={edit(setAudience)} placeholder="Example: People who like cozy games" /></label>
      <label>How should it sound?<input value={tone} onChange={edit(setTone)} placeholder="Example: Friendly, a bit silly, quick" /></label>
      <div><div>Languages</div><div className="row">{LANGS.map(([c, name]) => <label key={c} className="row"><input type="checkbox" checked={languages.includes(c)} onChange={() => toggle(c)} />{name}</label>)}</div></div>
      <label>Channels you would like yours to feel like <span className="muted">(one per line, names or links)</span><textarea rows={3} value={channels} onChange={edit(setChannels)} /></label>
      <label>Topics to cover <span className="muted">(optional, one per line)</span><textarea rows={3} value={topics} onChange={edit(setTopics)} placeholder="Handy when the channel covers several subjects" /></label>
      <label>Anything else your helper should know<textarea rows={2} value={notes} onChange={edit(setNotes)} placeholder="Example: Never mention politics" /></label>
      <div className="row"><button className="btn primary" disabled={busy || !niche.trim()}>Save</button>{done && <span className="pill ok">Saved</span>}</div>
      <Err msg={err} />
    </form>
  );
}

/** Settings: "What is each channel about?" The agent reads this before brainstorming (niche_get). */
export function NicheSettings() {
  const { data, error, reload } = useLoad<any[]>("/niche");
  if (!data) return <Loading error={error} />;
  return (
    <>
      <h2>What is each channel about?</h2>
      <p className="muted">Your helper reads this before it suggests ideas or scripts, so the more it knows, the closer the suggestions get.</p>
      {data.map((p) => <NicheForm key={`${p.brand}-${p.updatedAt ?? "new"}`} p={p} onSaved={reload} />)}
    </>
  );
}
