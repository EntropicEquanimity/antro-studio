// Languages the studio makes content in. Data, not logic: add a row to add a language.
// Chinese has two scripts; each project picks one (decided 2026-12-04, default Traditional).

export type Language = "en" | "es" | "zh-Hant" | "zh-Hans";

export interface LanguageInfo {
  code: Language;
  name: string;
  /** Code whisper understands. */
  whisper: string;
  /** No spaces between words: captions join tokens directly and lengths count characters. */
  cjk: boolean;
  /** Spoken units per second for length estimates: words, or characters for Chinese. */
  unitsPerSecond: number;
  /** Longest hook, in the same units. */
  hookMaxUnits: number;
  /** Google font added behind the style's font for glyphs it lacks. */
  fallbackFont?: string;
  /** OpenCC conversion applied to transcripts so they match the project's script. */
  opencc?: { from: "cn" | "tw" | "hk" | "t"; to: "cn" | "tw" | "twp" | "hk" | "t" };
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: "en", name: "English", whisper: "en", cjk: false, unitsPerSecond: 2.7, hookMaxUnits: 12 },
  { code: "es", name: "Spanish", whisper: "es", cjk: false, unitsPerSecond: 2.9, hookMaxUnits: 12 },
  { code: "zh-Hant", name: "Chinese (Traditional)", whisper: "zh", cjk: true, unitsPerSecond: 4.5, hookMaxUnits: 20, fallbackFont: "Noto Sans TC", opencc: { from: "cn", to: "twp" } },
  { code: "zh-Hans", name: "Chinese (Simplified)", whisper: "zh", cjk: true, unitsPerSecond: 4.5, hookMaxUnits: 20, fallbackFont: "Noto Sans SC", opencc: { from: "t", to: "cn" } },
];

const ALIASES: Record<string, Language> = {
  en: "en", english: "en",
  es: "es", spanish: "es", "español": "es",
  zh: "zh-Hant", "zh-hant": "zh-Hant", "zh-tw": "zh-Hant", "zh-hk": "zh-Hant", traditional: "zh-Hant",
  "zh-hans": "zh-Hans", "zh-cn": "zh-Hans", simplified: "zh-Hans",
};

/** "zh" means Traditional; unknown codes are refused with the list of known ones. */
export function parseLanguage(s: string | undefined, fallback: Language = "en"): Language {
  if (!s) return fallback;
  const l = ALIASES[s.trim().toLowerCase()];
  if (!l) throw Object.assign(new Error(`unknown language ${s}; use one of ${LANGUAGES.map((x) => x.code).join(", ")} (zh = Traditional)`), { code: "unknown_language" });
  return l;
}

export function languageInfo(l: Language | undefined): LanguageInfo {
  return LANGUAGES.find((x) => x.code === (l ?? "en")) ?? LANGUAGES[0];
}

const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/g;

/** Spoken length units of a text: words, or CJK characters plus any Latin words mixed in. */
export function countUnits(text: string, l: Language | undefined): number {
  if (!languageInfo(l).cjk) return text.split(/\s+/).filter(Boolean).length;
  const cjk = (text.match(CJK) ?? []).length;
  const latin = text.replace(CJK, " ").split(/[\s\p{P}]+/u).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return cjk + latin;
}
