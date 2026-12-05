// Finds or downloads whisper.cpp and its speech models, and runs it. Our own code, no third-party installer.
import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface WhisperWord {
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
}

async function download(url: string, to: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`could not download ${url}: HTTP ${res.status}`);
  mkdirSync(path.dirname(to), { recursive: true });
  const part = `${to}.part`;
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part));
  await fs.rename(part, to);
}

function findFile(dir: string, name: string, depth = 4): string | undefined {
  if (!existsSync(dir) || depth < 0) return undefined;
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (e.toLowerCase() === name) return p;
    if (statSync(p).isDirectory()) {
      const f = findFile(p, name, depth - 1);
      if (f) return f;
    }
  }
  return undefined;
}

/** The whisper.cpp program: already installed in the tools folder, on the PATH, or (Windows) downloaded. */
export async function ensureWhisperCli(dir: string, version: string): Promise<string> {
  const home = path.join(dir, `whisper.cpp-${version}`);
  const exe = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const have = findFile(home, exe);
  if (have) return have;
  if (process.platform !== "win32") {
    for (const name of ["whisper-cli", "whisper-cpp"]) {
      try {
        const { stdout } = await run("which", [name]);
        if (stdout.trim()) return stdout.trim().split("\n")[0];
      } catch { /* not installed */ }
    }
    throw new Error("whisper.cpp is not installed. Install it (for example `brew install whisper-cpp`) so that `whisper-cli` is on the PATH.");
  }
  const zip = path.join(tmpdir(), `whisper-bin-${version}.zip`);
  await download(`https://github.com/ggml-org/whisper.cpp/releases/download/v${version}/whisper-bin-x64.zip`, zip);
  mkdirSync(home, { recursive: true });
  await run("tar", ["-xf", zip, "-C", home]); // Windows 10+ ships a tar that reads zip files
  await fs.rm(zip, { force: true });
  const found = findFile(home, exe);
  if (!found) throw new Error("whisper.cpp downloaded but whisper-cli.exe was not inside it");
  return found;
}

/** The speech model file, downloaded on first use. */
export async function ensureModel(dir: string, version: string, model: string): Promise<string> {
  const file = path.join(dir, `whisper.cpp-${version}`, `ggml-${model}.bin`);
  if (existsSync(file)) return file;
  await download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${model}.bin`, file);
  return file;
}

/** Word-level timings for a 16 kHz mono WAV. `language` is whisper's code or "auto". */
export async function whisperWords(o: { cli: string; model: string; wav: string; language: string }): Promise<WhisperWord[]> {
  const out = path.join(await fs.mkdtemp(path.join(tmpdir(), "studio-whisper-")), "out");
  try {
    // One word per line: --max-len 1 with --split-on-word.
    await run(o.cli, ["-m", o.model, "-f", o.wav, "-l", o.language, "-ojf", "-of", out, "-ml", "1", "-sow", "-np"], { maxBuffer: 256 * 1024 * 1024 });
    return parseWhisperJson(JSON.parse(await fs.readFile(`${out}.json`, "utf8")));
  } finally {
    await fs.rm(path.dirname(out), { recursive: true, force: true });
  }
}

export function parseWhisperJson(json: any): WhisperWord[] {
  const words: WhisperWord[] = [];
  for (const seg of json.transcription ?? []) {
    const text: string = seg.text ?? "";
    if (!text.trim()) continue;
    const ps = (seg.tokens ?? []).filter((t: any) => !String(t.text).startsWith("[_")).map((t: any) => Number(t.p)).filter(Number.isFinite);
    words.push({
      text,
      startMs: Number(seg.offsets?.from ?? 0),
      endMs: Number(seg.offsets?.to ?? 0),
      confidence: ps.length ? ps.reduce((a: number, b: number) => a + b, 0) / ps.length : null,
    });
  }
  return words;
}
