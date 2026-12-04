import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { languageInfo, type Language } from "../i18n/language.js";
import type { CaptionWord } from "../timeline/types.js";

const run = promisify(execFile);

/** Turns speech into words with timings. Swappable (spec 8.2). */
export interface Transcriber {
  readonly name: string;
  transcribe(audioFile: string, o?: { language?: Language }): Promise<CaptionWord[]>;
}

export interface WhisperCppOptions {
  /** Folder for the whisper.cpp install and models (git-ignored). */
  dir: string;
  version: string;
  /** English model, e.g. medium.en */
  model: string;
  /** Model for every other language, e.g. large-v3-turbo. Defaults to model. */
  multilingualModel?: string;
  /** Whisper language for calls that name none, e.g. "auto" for reference videos in any language. */
  language?: string;
  ffmpeg: string;
}

/**
 * whisper.cpp through Remotion's installer: no Python needed on Windows, word-level timings.
 * Installs itself and the model on first use. WhisperX (GPU) can replace it behind the same
 * interface later.
 */
export class WhisperCppTranscriber implements Transcriber {
  readonly name = "whisper.cpp";

  constructor(private readonly o: WhisperCppOptions) {}

  async transcribe(audioFile: string, opts: { language?: Language } = {}): Promise<CaptionWord[]> {
    // A transcriber made with a fixed whisper language (references: "auto") uses it when the call names none.
    const fixed = opts.language === undefined ? this.o.language : undefined;
    const lang = languageInfo(opts.language);
    const model = fixed || lang.code === "en" ? this.o.model : (this.o.multilingualModel ?? this.o.model);
    if (!fixed && lang.code !== "en" && model.endsWith(".en")) throw new Error(`model ${model} is English-only; set whisper.multilingualModel`);
    const w = await import("@remotion/install-whisper-cpp");
    const whisperPath = path.join(this.o.dir, `whisper.cpp-${this.o.version}`);
    mkdirSync(this.o.dir, { recursive: true });
    await w.installWhisperCpp({ to: whisperPath, version: this.o.version, printOutput: false });
    windowsLayoutFix(whisperPath);
    await w.downloadWhisperModel({ model: model as any, folder: whisperPath, printOutput: false });

    // whisper.cpp wants 16 kHz mono WAV.
    const wav = `${audioFile}.16k.wav`;
    if (!existsSync(wav)) {
      await run(this.o.ffmpeg, ["-v", "error", "-y", "-i", audioFile, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav]);
    }
    const out = await w.transcribe({
      inputPath: wav,
      whisperPath,
      whisperCppVersion: this.o.version,
      model: model as any,
      tokenLevelTimestamps: true,
      // Remotion passes "--split-on-word true", and whisper.cpp reads "true" as an input file; pass the bare flag.
      additionalArgs: ["--split-on-word"],
      language: (fixed ?? lang.whisper) as any,
    });
    const { captions } = w.toCaptions({ whisperCppOutput: out });
    const words = captions.map((c) => ({ text: c.text, startMs: c.startMs, endMs: c.endMs, confidence: c.confidence }));
    if (fixed) return normalizeWords(words, "en");
    return toScript(normalizeWords(words, lang.code), lang.code);
  }
}

/**
 * The Windows zip of whisper.cpp 1.7.x unpacks into Release/, but Remotion runs
 * build/bin/whisper-cli.exe. Copy Release/ there once so transcription works on a fresh install.
 */
export function windowsLayoutFix(whisperPath: string, platform = process.platform): boolean {
  if (platform !== "win32") return false;
  const want = path.join(whisperPath, "build", "bin", "whisper-cli.exe");
  const release = path.join(whisperPath, "Release");
  if (existsSync(want) || !existsSync(path.join(release, "whisper-cli.exe"))) return false;
  mkdirSync(path.dirname(want), { recursive: true });
  cpSync(release, path.dirname(want), { recursive: true });
  return true;
}

/** Whisper writes Chinese in either script (often Simplified); convert to the project's script. */
export async function toScript(words: CaptionWord[], language: Language): Promise<CaptionWord[]> {
  const cc = languageInfo(language).opencc;
  if (!cc) return words;
  const { Converter } = await import("opencc-js");
  const convert = Converter(cc);
  return words.map((w) => ({ ...w, text: convert(w.text) }));
}

/**
 * Drop empty tokens and whisper's bracketed noise markers. Words carry a leading space
 * (Remotion's caption convention), except in Chinese, which has no spaces between words.
 */
export function normalizeWords(words: CaptionWord[], language: Language = "en"): CaptionWord[] {
  const cjk = languageInfo(language).cjk;
  return words
    .filter((w) => w.text.trim() && !/^\s*[[(（【].*[\])）】]\s*$/.test(w.text))
    .map((w, i) => ({
      ...w,
      text: cjk ? w.text.trim() : i === 0 ? w.text.trimStart() : w.text.startsWith(" ") ? w.text : ` ${w.text}`,
      endMs: Math.max(w.endMs, w.startMs + 1),
    }));
}
