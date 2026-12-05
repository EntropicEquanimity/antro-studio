import { useEffect, useRef, useState } from "react";
import { post } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { mmss } from "./words";

const token = () => document.querySelector<HTMLMetaElement>('meta[name="studio-token"]')?.content ?? "";

type Take = { k: number; durationMs: number; meanDb: number | null; peakDb: number | null; warn?: string };
type Line = { n: number; beat: string; text: string; takes: Take[]; picked?: number; changed?: boolean };
type State = { lines: Line[]; whole: Line; totalMs: number; source: "whole" | "lines" | "none" };

const takeUrl = (id: string, n: number, k: number) => `/file/project/${id}/media/takes/${n}/take-${k}.wav`;

/** Loudness of the microphone right now, 0..1, from an analyser node. */
function useMeter() {
  const [level, setLevel] = useState(0);
  const stop = useRef<() => void>(() => undefined);
  const start = (stream: MediaStream, onFrame?: (peak: number) => void) => {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let alive = true;
    const tick = () => {
      if (!alive) return;
      an.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      setLevel(peak);
      onFrame?.(peak);
      requestAnimationFrame(tick);
    };
    tick();
    stop.current = () => { alive = false; setLevel(0); void ctx.close(); };
  };
  return { level, start, stop: () => stop.current() };
}

const SILENT_HELP = "Nothing was heard, so this take was not saved. The wrong microphone is probably selected: pick your microphone in the list above, check it is not muted (also in Windows sound settings), then use Check my microphone.";
const MIC_HELP = "The browser could not use your microphone. Allow microphone access for this page (the icon next to the address bar), then try again.";

/**
 * Record the voiceover on the project page: the line to say is shown big, one button records it,
 * retakes are one click, and the best take of each line is joined into the project's voice file.
 */
export function VoiceRecorder({ id, onDone }: { id: string; onDone: () => void }) {
  const { data, error, reload } = useLoad<State>(`/projects/${id}/voice`);
  const [mode, setMode] = useState<"lines" | "whole">("lines");
  const [cur, setCur] = useState(0);
  const [rec, setRec] = useState<MediaRecorder>();
  const [msg, setMsg] = useState("");
  const [mic, setMic] = useState<string>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState(() => localStorage.getItem("studio-mic") ?? "");
  const [busy, err, run] = useAction();
  const meter = useMeter();
  const recording = useRef(false);

  const lines = data?.lines ?? [];
  const whole = mode === "whole" || lines.length === 0;
  const line: Line | undefined = data ? (whole ? data.whole : lines[Math.min(cur, lines.length - 1)]) : undefined;

  /** Opens the chosen microphone (or the system default) and refreshes the list of microphones. */
  async function openMic() {
    const audio: MediaTrackConstraints | boolean = deviceId ? { deviceId: { ideal: deviceId } } : true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    void navigator.mediaDevices.enumerateDevices().then((d) => setDevices(d.filter((x) => x.kind === "audioinput"))).catch(() => undefined);
    return stream;
  }
  const pickMic = (id: string) => { setDeviceId(id); localStorage.setItem("studio-mic", id); };

  async function micCheck() {
    setMic("Stay quiet for 3 seconds...");
    try {
      const stream = await openMic();
      let peak = 0;
      meter.start(stream, (p) => { peak = Math.max(peak, p); });
      await new Promise((r) => setTimeout(r, 3000));
      meter.stop();
      stream.getTracks().forEach((t) => t.stop());
      setMic(peak > 0.12 ? "The room is noisy. Close a window, turn off a fan, or move somewhere quieter." : peak < 0.0005 ? "Hearing nothing. Is the microphone muted or the wrong one chosen?" : "Quiet enough. Now say a sentence and watch the bar: it should reach about the middle.");
      // Keep the meter alive for a few seconds so the person can try their voice.
      const s2 = await openMic();
      meter.start(s2);
      setTimeout(() => { meter.stop(); s2.getTracks().forEach((t) => t.stop()); }, 6000);
    } catch {
      setMic(MIC_HELP);
    }
  }

  const [recN, setRecN] = useState<number>(); // which line is being recorded
  async function start(target: Line | undefined = line) {
    if (!target || recording.current) return;
    setMsg("");
    try {
      const stream = await openMic();
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      let heard = 0;
      const n = target.n;
      setRecN(n);
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = () => {
        meter.stop();
        stream.getTracks().forEach((t) => t.stop());
        recording.current = false;
        setRec(undefined);
        setRecN(undefined);
        if (heard < 0.002) { setMsg(SILENT_HELP); return; } // the microphone gave nothing at all: do not save an empty take
        const blob = new Blob(chunks, { type: mr.mimeType });
        void run(async () => {
          setMsg("Saving your take...");
          const res = await fetch(`/api/projects/${id}/voice/take?line=${n}&name=take.webm`, { method: "POST", headers: { "x-studio-token": token() }, body: blob });
          if (!res.ok) throw new Error((await res.json()).message);
          const { take } = await res.json();
          setMsg(take.warn ?? "Saved. Listen to it below, or record the line again.");
          reload();
        });
      };
      meter.start(stream, (p) => { heard = Math.max(heard, p); });
      mr.start();
      recording.current = true;
      setRec(mr);
    } catch {
      setMsg(MIC_HELP);
    }
  }

  const stop = () => rec?.stop();

  // Space starts and stops recording (when the person is not typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.code !== "Space" || tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || tag === "AUDIO") return;
      e.preventDefault();
      if (rec) stop(); else void start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!data) return <Loading error={error} />;
  const noScript = lines.length === 0;
  const doneLines = lines.filter((l) => l.picked).length;
  const build = () => run(async () => {
    await post(`/projects/${id}/voice/build`, {});
    setMsg("Your voice is added to the video. You can go on to the next step.");
    onDone();
  });

  return (
    <div className="card voice">
      <h3>Record your voiceover</h3>
      {!noScript && (
        <div className="row">
          <button className={`btn small ${!whole ? "primary" : ""}`} disabled={!!rec} onClick={() => setMode("lines")}>Line by line</button>
          <button className={`btn small ${whole ? "primary" : ""}`} disabled={!!rec} onClick={() => setMode("whole")}>Whole script in one go</button>
          <button className="btn small" disabled={!!rec} onClick={() => void micCheck()}>Check my microphone</button>
        </div>
      )}
      {noScript && <p className="muted">There is no script yet, so there is nothing to read. You can still record freely.</p>}
      {devices.length > 1 && (
        <div className="row"><label className="muted">Microphone: <select value={deviceId} disabled={!!rec} onChange={(e) => pickMic(e.target.value)}>
          <option value="">System default</option>
          {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || "Microphone"}</option>)}
        </select></label></div>
      )}
      {mic && <p className="muted">{mic}</p>}

      {!whole && (
        <>
          <div className="voice-chips"><span className="muted">{doneLines} of {lines.length} lines recorded</span></div>
          <div className="voice-cards">
            {lines.map((l, i) => {
              const active = recN === l.n;
              const pick = l.takes.find((t) => t.k === l.picked);
              return (
                <div key={l.n} className={`voice-card ${l.picked ? "done" : ""} ${active ? "live" : ""} ${i === cur ? "cur" : ""}`} onClick={() => !rec && setCur(i)}>
                  <div className="voice-card-head"><span className="voice-num">{l.n}</span><span className="muted">{l.beat}</span>{pick && <span className="muted">{mmss(pick.durationMs)}</span>}</div>
                  <p className="voice-card-text">{l.text || "Say anything you like."}</p>
                  {l.changed && <p className="muted">The script changed after you recorded this. Check your take still matches.</p>}
                  {active && <div className="voice-meter" aria-hidden><div style={{ width: `${Math.min(100, Math.round(meter.level * 130))}%` }} /></div>}
                  <div className="row">
                    {active
                      ? <button className="btn primary voice-rec on" onClick={(e) => { e.stopPropagation(); stop(); }}>■ Stop</button>
                      : <button className="btn primary" disabled={busy || (!!rec && !active)} onClick={(e) => { e.stopPropagation(); setCur(i); void start(l); }}>● {l.takes.length ? "Record again" : "Record"}</button>}
                    {pick && !active && <audio controls src={takeUrl(id, l.n, pick.k)} preload="none" />}
                  </div>
                  {pick?.warn && <p className="error">{pick.warn}</p>}
                  {l.takes.length > 1 && !active && (
                    <details className="voice-more"><summary className="muted">{l.takes.length} takes</summary>
                      <ul className="voice-takes">
                        {l.takes.map((t) => (
                          <li key={t.k}>
                            <label><input type="radio" name={`take-${l.n}`} checked={l.picked === t.k} disabled={busy || !!rec} onChange={() => void run(async () => { await post(`/projects/${id}/voice/pick`, { line: l.n, take: t.k }); reload(); })} /> Take {t.k}</label>
                            <audio controls src={takeUrl(id, l.n, t.k)} preload="none" />
                            <button className="btn small" disabled={busy || !!rec} onClick={() => void run(async () => { await post(`/projects/${id}/voice/discard`, { line: l.n, take: t.k }); reload(); })}>Delete</button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {whole && line && (
        <div className="voice-prompt">
          <div className="muted">Read the whole script. Leave a breath between lines.</div>
          <p className="voice-say">{line.text || "Say anything you like."}</p>
        </div>
      )}

      {whole && (<>
      <div className="voice-meter" aria-hidden><div style={{ width: `${Math.min(100, Math.round(meter.level * 130))}%` }} /></div>
      <div className="row">
        {!rec
          ? <button className="btn primary voice-rec" disabled={busy} onClick={() => void start()}>● {line?.takes.length ? "Record again" : "Start recording"}</button>
          : <button className="btn primary voice-rec on" onClick={stop}>■ Stop</button>}
        <span className="muted">{rec ? "Recording... speak now." : "Tip: press the space bar to start and stop."}</span>
      </div>
      </>)}

      {whole && line && line.takes.length > 0 && (
        <ul className="voice-takes">
          {line.takes.map((t) => (
            <li key={t.k}>
              <label><input type="radio" name={`take-${line.n}`} checked={line.picked === t.k} disabled={busy || !!rec} onChange={() => void run(async () => { await post(`/projects/${id}/voice/pick`, { line: line.n, take: t.k }); reload(); })} /> Take {t.k}</label>
              <audio controls src={takeUrl(id, line.n, t.k)} preload="none" />
              <span className="muted">{mmss(t.durationMs)}</span>
              <button className="btn small" disabled={busy || !!rec} onClick={() => void run(async () => { await post(`/projects/${id}/voice/discard`, { line: line.n, take: t.k }); reload(); })}>Delete</button>
              {t.warn && <span className="error">{t.warn}</span>}
            </li>
          ))}
        </ul>
      )}

      <div className="row">
        <button className="btn primary" disabled={busy || !!rec || data.source === "none"} onClick={() => void build()}>
          Use these takes{data.source !== "none" ? ` (${mmss(data.totalMs)})` : ""}
        </button>
        <span className="muted">{data.source === "none" ? "Record at least one line first." : data.source === "whole" ? "Using your whole-script take." : "Joins the picked take of each line. Silence at the start and end of each take is cut for you."}</span>
      </div>
      {msg && <p className="muted">{msg}</p>}
      <Err msg={err} />
    </div>
  );
}
