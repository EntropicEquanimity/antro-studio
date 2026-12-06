import { useMemo, useState } from "react";
import { post } from "./api";
import { useLoad } from "./hooks";
import { UploadBox } from "./extras";
import { Err, Loading, useAction } from "./pages";
import { mmss } from "./words";
import { libUrl, Picture, useHoverAudio, useVisual, Wave } from "./visuals";

const KINDS: [string, string][] = [["", "Everything"], ["music", "Music"], ["sfx", "Sound effects"], ["hook", "Hooks"], ["style", "Styles"], ["reference", "References"], ["footage", "Footage"]];
const AUDIO = ["music", "sfx", "voice"];

function Tile({ hit, open, onOpen }: { hit: any; open: boolean; onOpen: () => void }) {
  const [v, ref] = useVisual(hit.id);
  const audio = AUDIO.includes(hit.kind);
  const snd = useHoverAudio(libUrl(hit.file));
  return (
    <div className="vcard" style={open ? { borderColor: "var(--accent)" } : undefined}>
      <button ref={ref as any} className="vthumb" onClick={onOpen} aria-label={`Open ${hit.title}`}
        onMouseEnter={audio ? snd.start : undefined} onMouseLeave={audio ? snd.stop : undefined}>
        {audio && v?.peaks ? <Wave peaks={v.peaks} playing={snd.on} /> : <Picture src={v?.thumb} kind={hit.kind} />}
        {audio && <span className="play">{snd.on ? "❚❚" : "▶"}</span>}
        {hit.durationMs ? <span className="dur">{mmss(hit.durationMs)}</span> : null}
      </button>
      <div className="vbody">
        <strong title={hit.title}>{hit.title}</strong>
        <div className="row"><span className="tag">{hit.kind}</span>
          {hit.licenseStatus !== "ok" && <span className="pill warn" title="Check the licence before publishing">licence: {hit.licenseStatus}</span>}</div>
      </div>
    </div>
  );
}

const LICENCES: [string, string][] = [
  ["ok", "OK to publish (I made it, or it is free for any use)"],
  ["attribution", "OK, but I must credit the author"],
  ["restricted", "Not allowed in published videos"],
  ["unknown", "Not sure yet"],
];

/** Only the person can set this: it decides whether a track may go into a published video. */
function License({ hit, onChange }: { hit: any; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string>(hit.licenseStatus);
  const [type, setType] = useState("");
  const [proof, setProof] = useState("");
  const [busy, err, run] = useAction();
  if (!open) return <button className="btn small" onClick={() => setOpen(true)}>Licence: {hit.licenseStatus}. Change</button>;
  return (
    <div className="form">
      <label>Can this be used in a published video?
        <select value={status} onChange={(e) => setStatus(e.target.value)}>{LICENCES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
      <label>Where is it from? <span className="muted">(optional, e.g. made in Google Flow, YouTube Audio Library)</span>
        <input value={type} onChange={(e) => setType(e.target.value)} /></label>
      <label>Proof <span className="muted">(optional: a link or a note)</span>
        <input value={proof} onChange={(e) => setProof(e.target.value)} /></label>
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={() => run(async () => { await post(`/library/${hit.id}/license`, { status, type: type || undefined, proof: proof || undefined }); setOpen(false); onChange(); })}>Save licence</button>
        <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <Err msg={err} />
    </div>
  );
}

function Detail({ hit, onChange, onClose }: { hit: any; onChange: () => void; onClose: () => void }) {
  const [v, ref] = useVisual(hit.id);
  const [sug, setSug] = useState<{ tags: string[]; description: string }>();
  const [busy, err, run] = useAction();
  const audio = AUDIO.includes(hit.kind);
  const url = libUrl(hit.file);
  return (
    <div className="detail" ref={ref as any}>
      <div className="row"><strong className="grow">{hit.title}</strong><span className="tag">{hit.kind}</span>
        {hit.licenseStatus !== "ok" && <span className="pill warn">licence: {hit.licenseStatus}</span>}
        <button className="btn small" onClick={onClose}>Close</button></div>
      {audio && v?.peaks && <div className="wavebig"><Wave peaks={v.peaks} /></div>}
      {audio && <audio controls preload="none" src={url} />}
      {!audio && /\.(mp4|mov|webm|m4v)$/i.test(hit.file) && <video controls preload="none" poster={v?.thumb ? libUrl(v.thumb) : undefined} src={url} style={{ maxHeight: 320, maxWidth: "100%" }} />}
      {!audio && v && v.stills.length > 0 && <div className="strip">{v.stills.map((s) => <a key={s} href={libUrl(s)} target="_blank" rel="noreferrer"><img loading="lazy" src={libUrl(s)} alt="" /></a>)}</div>}
      <div className="row wrap">{[...hit.tags, ...hit.mood].map((t: string) => <span className="tag" key={t}>{t}</span>)}</div>
      {sug ? (
        <div className="suggest">
          <p>Suggested tags: {sug.tags.join(", ") || "none"}{sug.description && <><br /><span className="muted">{sug.description}</span></>}</p>
          <button className="btn" disabled={busy || !sug.tags.length} onClick={() => run(async () => { await post(`/library/${hit.id}/tags`, { tags: [...new Set([...hit.tags, ...sug.tags])] }); setSug(undefined); onChange(); })}>Add these tags</button>
          <button className="btn" onClick={() => setSug(undefined)}>No thanks</button>
        </div>
      ) : (
        <button className="btn small" disabled={busy} onClick={() => run(async () => setSug(await post(`/library/${hit.id}/suggest`)))} title="Uses the assistant running on this computer">Suggest tags</button>
      )}
      <License hit={hit} onChange={onChange} />
      <Err msg={err} />
    </div>
  );
}

export function Library() {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [tag, setTag] = useState("");
  const [openId, setOpenId] = useState<string>();
  const { data, error, reload } = useLoad<any[]>(`/library?kind=${encodeURIComponent(kind)}&q=${encodeURIComponent(q)}&limit=300`);
  const tags = useMemo(() => {
    const n = new Map<string, number>();
    for (const h of data ?? []) for (const t of [...h.tags, ...h.mood]) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).slice(0, 24);
  }, [data]);
  const shown = (data ?? []).filter((h) => !tag || h.tags.includes(tag) || h.mood.includes(tag));
  const open = shown.find((h) => h.id === openId);
  return (
    <>
      <h1>Library</h1>
      <UploadBox onDone={reload} />
      <div className="libshell">
        <nav className="facetpanel" aria-label="Filter the library">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, mood or tag" />
          <h4>Type</h4>
          {KINDS.map(([k, label]) => <button key={k} className={kind === k ? "on" : ""} onClick={() => { setKind(k); setTag(""); }}>{label}</button>)}
          {tags.length > 0 && <h4>Tags and moods</h4>}
          {tag && <button onClick={() => setTag("")}>✕ Clear “{tag}”</button>}
          {tags.map(([t, n]) => <button key={t} className={tag === t ? "on" : ""} onClick={() => setTag(tag === t ? "" : t)}><span>{t}</span><span>{n}</span></button>)}
        </nav>
        <div>
          {open && <Detail hit={open} onChange={reload} onClose={() => setOpenId(undefined)} />}
          {!data ? <Loading error={error} /> : shown.length === 0 ? <p className="empty">Nothing here yet. Drop music and sounds in the box above, or add them with <code>studio lib add</code>.</p>
            : <div className="vgrid">{shown.map((h) => <Tile key={h.id} hit={h} open={h.id === openId} onOpen={() => setOpenId(h.id === openId ? undefined : h.id)} />)}</div>}
        </div>
      </div>
    </>
  );
}
