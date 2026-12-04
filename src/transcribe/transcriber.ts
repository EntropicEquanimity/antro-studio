import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { CaptionWord } from "../timeline/types.js";

const run = promisify(execFile);

/** Turns speech into words with timings. Swappable (spec 8.2). */
export interface Transcriber {
  readonly name: string;
  transcribe(audioFile: string): Promise<CaptionWord[]>;
}

export interface WhisperCppOptions {
  /** Folder for the whisper.cpp install and models (git-ignored). */
  dir: string;
  version: string;
  /** e.g. tiny.en, base.en, small.en, medium.en, large-v3-turbo */
  model: string;
  ffmpeg: string;
  language?: string;
}

/**
 * whisper.cpp through Remotion's installer: no Python needed on Windows, word-level timings.
 * Installs itself and the model on first use. WhisperX (GPU) can replace it behind the same
 * interface later.
 */
export class WhisperCppTranscriber implements Transcriber {
  readonly name = "whisper.cpp";

  constructor(private readonly o: WhisperCppOptions) {}

  async transcribe(audioFile: string): Promise<CaptionWord[]> {
    const w = await import("@remotion/install-whisper-cpp");
    const whisperPath = path.join(this.o.dir, `whisper.cpp-${this.o.version}`);
    mkdirSync(this.o.dir, { recursive: true });
    await w.installWhisperCpp({ to: whisperPath, version: this.o.version, printOutput: false });
    await w.downloadWhisperModel({ model: this.o.model as any, folder: whisperPath, printOutput: false });

    // whisper.cpp wants 16 kHz mono WAV.
    const wav = `${audioFile}.16k.wav`;
    if (!existsSync(wav)) {
      await run(this.o.ffmpeg, ["-v", "error", "-y", "-i", audioFile, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav]);
    }
    const out = await w.transcribe({
      inputPath: wav,
      whisperPath,
      whisperCppVersion: this.o.version,
      model: this.o.model as any,
      tokenLevelTimestamps: true,
      splitOnWord: true,
      language: (this.o.language ?? "en") as any,
    });
    const { captions } = w.toCaptions({ whisperCppOutput: out });
    return normalizeWords(
      captions.map((c) => ({ text: c.text, startMs: c.startMs, endMs: c.endMs, confidence: c.confidence })),
    );
  }
}

/** Drop empty tokens and whisper's bracketed noise markers; keep a leading space on every word. */
export function normalizeWords(words: CaptionWord[]): CaptionWord[] {
  return words
    .filter((w) => w.text.trim() && !/^\s*[[(].*[\])]\s*$/.test(w.text))
    .map((w, i) => ({
      ...w,
      text: i === 0 ? w.text.trimStart() : w.text.startsWith(" ") ? w.text : ` ${w.text}`,
      endMs: Math.max(w.endMs, w.startMs + 1),
    }));
}
