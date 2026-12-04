import type { AntroFormat, Platform } from "./types.js";

/**
 * Text limits per platform, checked before a hand off so antro doesn't refuse a post later.
 * Checked 2026-12-05: YouTube titles 100 and descriptions 5000 characters; Instagram captions
 * 2200 characters and at most 5 hashtags (limit introduced Dec 2025); Facebook post text
 * 63206; X 280 (non-Premium); TikTok captions 4000. Platforms change these: keep them here only.
 */
export interface PlatformLimits {
  title?: number;
  caption: number;
  hashtags?: number;
  /** Uses a separate title field (YouTube); others put everything in the caption. */
  hasTitle: boolean;
  formats: AntroFormat[];
}

export const PLATFORMS: Record<Platform, PlatformLimits> = {
  youtube: { title: 100, caption: 5000, hasTitle: true, formats: ["long", "short"] },
  instagram: { caption: 2200, hashtags: 5, hasTitle: false, formats: ["long", "short", "carousel"] },
  facebook: { caption: 63206, hasTitle: false, formats: ["long", "short", "carousel"] },
  x: { caption: 280, hasTitle: false, formats: ["long", "short", "carousel"] },
  tiktok: { caption: 4000, hasTitle: false, formats: ["long", "short", "carousel"] },
};

export const isPlatform = (p: string): p is Platform => Object.hasOwn(PLATFORMS, p);

export const hashtags = (text: string): string[] => text.match(/(^|\s)#[\p{L}\p{N}_]+/gu)?.map((h) => h.trim()) ?? [];

/** Count like the platforms do: by code point, so emoji and Chinese count as one each. */
export const charCount = (s: string): number => [...s].length;
