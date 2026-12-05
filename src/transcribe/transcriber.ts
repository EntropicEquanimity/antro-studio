import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { languageInfo, type Language } from "../i18n/language.js";
import type { CaptionWord } from "../timeline/types.js";
import { ensureModel, ensureWhisperCli, whisperWords } from "./whisper-install.js";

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
 * whisper.cpp: no Python needed on Windows, word-level timings.
 * Downloads the program and the model on first use (whisper-install.ts). WhisperX (GPU) can replace it behind the same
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
    const cli = await ensureWhisperCli(this.o.dir, this.o.version);
    const modelFile = await ensureModel(this.o.dir, this.o.version, model);

    // whisper.cpp wants 16 kHz mono WAV.
    const wav = `${audioFile}.16k.wav`;
    if (!existsSync(wav)) {
      await run(this.o.ffmpeg, ["-v", "error", "-y", "-i", audioFile, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav]);
    }
    const words = await whisperWords({ cli, model: modelFile, wav, language: fixed ?? lang.whisper });
    if (fixed) return normalizeWords(words, "en");
    return toScript(normalizeWords(words, lang.code), lang.code);
  }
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
 * (whisper's convention), except in Chinese, which has no spaces between words.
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
