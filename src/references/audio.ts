import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Audio facts turned into text, because the agents that read breakdowns cannot hear. */
export interface AudioFacts {
  /** Estimated tempo of the strongest beat, or undefined when there is no steady pulse. */
  bpm?: number;
  /** 0..1, how clearly periodic the onsets are; below ~0.3 the bpm is a guess. */
  beatConfidence: number;
  beatTimesS: number[];
  /** Share of video cuts that land within 80 ms of a beat (only when there are cuts and a bpm). */
  cutsOnBeat?: number;
  /** Short-term loudness per second, LUFS (rounded), for the shape of the mix. */
  loudnessPerSecond: number[];
  silences: { startS: number; endS: number }[];
}

export interface AudioAnalyzer {
  analyze(file: string, cutTimesS: number[]): Promise<AudioFacts>;
}

const SR = 11025;
const HOP = 256; // ~23 ms

export class FfmpegAudioAnalyzer implements AudioAnalyzer {
  constructor(private readonly ffmpeg = "ffmpeg") {}

  async analyze(file: string, cutTimesS: number[]): Promise<AudioFacts> {
    const pcm = await this.decode(file);
    const env = onsetEnvelope(pcm);
    const tempo = estimateTempo(env, SR / HOP);
    const beatTimesS = tempo.bpm ? beatTimes(env, SR / HOP, tempo.bpm) : [];
    return {
      ...(tempo.bpm ? { bpm: tempo.bpm } : {}),
      beatConfidence: tempo.confidence,
      beatTimesS,
      ...(tempo.bpm && cutTimesS.length ? { cutsOnBeat: onBeatShare(cutTimesS, beatTimesS, 0.08) } : {}),
      loudnessPerSecond: await this.loudnessCurve(file),
      silences: await this.silences(file),
    };
  }

  private async decode(file: string): Promise<Float32Array> {
    const { stdout } = await run(this.ffmpeg, ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], {
      encoding: "buffer",
      maxBuffer: 512 * 1024 * 1024,
    });
    const buf = stdout as unknown as Buffer;
    return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  }

  private async loudnessCurve(file: string): Promise<number[]> {
    try {
      const { stderr } = await run(this.ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=metadata=0", "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
      return parseShortTerm(stderr);
    } catch {
      return [];
    }
  }

  private async silences(file: string): Promise<{ startS: number; endS: number }[]> {
    try {
      const { stderr } = await run(this.ffmpeg, ["-hide_banner", "-i", file, "-vn", "-af", "silencedetect=n=-40dB:d=0.3", "-f", "null", "-"], { maxBuffer: 16 * 1024 * 1024 });
      const out: { startS: number; endS: number }[] = [];
      let start: number | undefined;
      for (const m of stderr.matchAll(/silence_(start|end): ([\d.]+)/g)) {
        if (m[1] === "start") start = Number(m[2]);
        else if (start !== undefined) {
          out.push({ startS: r2(start), endS: r2(Number(m[2])) });
          start = undefined;
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}

/** Positive change in frame energy (spectral-flux stand-in), normalised to 0..1. */
export function onsetEnvelope(pcm: Float32Array, hop = HOP): Float32Array {
  const n = Math.floor(pcm.length / hop);
  const energy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) e += pcm[j] * pcm[j];
    energy[i] = Math.log1p(1000 * Math.sqrt(e / hop));
  }
  const env = new Float32Array(n);
  let max = 0;
  for (let i = 1; i < n; i++) {
    env[i] = Math.max(0, energy[i] - energy[i - 1]);
    if (env[i] > max) max = env[i];
  }
  if (max > 0) for (let i = 0; i < n; i++) env[i] /= max;
  return env;
}

/** Autocorrelation of the onset envelope over 60-180 BPM; returns the best tempo and how peaked it is. */
export function estimateTempo(env: Float32Array, framesPerS: number): { bpm?: number; confidence: number } {
  if (env.length < framesPerS * 4) return { confidence: 0 };
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const x = Array.from(env, (v) => v - mean);
  const ac = (lag: number) => {
    let s = 0;
    for (let i = lag; i < x.length; i++) s += x[i] * x[i - lag];
    return s / (x.length - lag);
  };
  const zero = ac(0) || 1;
  let best = { lag: 0, v: -Infinity };
  const scores: number[] = [];
  const minLag = Math.round((60 / 180) * framesPerS);
  const maxLag = Math.round((60 / 60) * framesPerS);
  for (let lag = minLag; lag <= maxLag; lag++) {
    // Log-normal prior around 120 BPM (as in common beat trackers) to avoid half/double-tempo picks.
    const bpmAt = (60 * framesPerS) / lag;
    const prior = Math.exp(-0.5 * Math.log2(bpmAt / 120) ** 2 / 0.5 ** 2);
    const v = ac(lag) * prior;
    scores.push(v);
    if (v > best.v) best = { lag, v };
  }
  const sorted = [...scores].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  // How far the best lag stands out from a typical lag, relative to the signal's own variance.
  const confidence = Math.max(0, Math.min(1, (3 * (best.v - median)) / zero));
  if (confidence < 0.05) return { confidence: r2(confidence) };
  // Refine the lag with a parabola through its neighbours.
  const i = best.lag - minLag;
  const [a, b, c] = [scores[i - 1] ?? best.v, best.v, scores[i + 1] ?? best.v];
  const offset = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
  const bpm = (60 * framesPerS) / (best.lag + offset);
  return { bpm: Math.round(bpm * 10) / 10, confidence: r2(confidence) };
}

/** Beat grid at the given tempo, phase chosen to sit on the strongest onsets. */
export function beatTimes(env: Float32Array, framesPerS: number, bpm: number): number[] {
  const period = (60 / bpm) * framesPerS;
  let bestPhase = 0;
  let bestSum = -1;
  for (let p = 0; p < period; p++) {
    let s = 0;
    for (let t = p; t < env.length; t += period) s += env[Math.round(t)] ?? 0;
    if (s > bestSum) {
      bestSum = s;
      bestPhase = p;
    }
  }
  const out: number[] = [];
  for (let t = bestPhase; t < env.length; t += period) out.push(r2(t / framesPerS));
  return out;
}

export function onBeatShare(cuts: number[], beats: number[], tolS: number): number {
  if (!cuts.length || !beats.length) return 0;
  const hit = cuts.filter((c) => beats.some((b) => Math.abs(b - c) <= tolS)).length;
  return r2(hit / cuts.length);
}

/** One short-term loudness value per second from ebur128's per-frame log lines (every 0.1 s). */
export function parseShortTerm(stderr: string): number[] {
  const out: number[] = [];
  for (const m of stderr.matchAll(/t:\s*([\d.]+)\s+TARGET.*?S:\s*(-?[\d.]+|-inf)/g)) {
    const t = Number(m[1]);
    if (Math.abs(t - Math.round(t)) < 0.05 && Math.round(t) === out.length + 1) {
      const v = m[2] === "-inf" ? -Infinity : Number(m[2]);
      out.push(v < -70 ? -70 : Math.round(v)); // the first 2 s have no full 3 s window yet
    }
  }
  return out;
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}
