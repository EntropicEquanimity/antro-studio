import type { Http } from "./http.js";

/** One way to get the media: a single file with both tracks, or a video-only / audio-only stream to mux. */
export interface MediaFormat {
  url: string;
  kind: "progressive" | "video" | "audio";
  width?: number;
  height?: number;
  bitrate?: number;
  vcodec?: string;
  /** false when a progressive file is known to have no sound. */
  hasAudio?: boolean;
}

/** What an extractor found at a link. Metadata is kept on the reference; formats are only used to download. */
export interface MediaInfo {
  platform: string;
  id: string;
  url: string;
  title?: string;
  description?: string;
  uploader?: string;
  channel?: string;
  /** Unix seconds. */
  timestamp?: number;
  durationS?: number;
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  thumbnail?: string;
  formats: MediaFormat[];
  /** Carousel posts: one entry per item. */
  entries?: MediaInfo[];
  /** Headers the media URLs need (Referer). */
  headers?: Record<string, string>;
}

/** One per platform. Keep each extractor small: when a platform changes, only its file changes. */
export interface Extractor {
  readonly platform: string;
  match(url: string): boolean;
  extract(url: string, http: Http): Promise<MediaInfo>;
}

export type DownloadErrorCode =
  | "unsupported" // no extractor for this link
  | "login-required" // private, age-gated, or the platform wants a signed-in account
  | "rate-limited" // too many requests; wait or add a throwaway account's cookies
  | "daily-cap" // our own cap (downloader.dailyCap) is reached
  | "network" // the site could not be reached at all
  | "not-found"
  | "no-video" // the post has no video
  | "changed"; // the platform's response no longer has the shape we expect: the extractor needs a fix

export class DownloadError extends Error {
  constructor(readonly code: DownloadErrorCode, message: string) {
    super(message);
  }
}
