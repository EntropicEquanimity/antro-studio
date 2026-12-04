/**
 * Gets a reference video onto disk from a link. Media is temporary: it is analyzed and then
 * deleted, only stills and the breakdown are kept. The real implementation is our own
 * BuiltinDownloader (src/downloaders/); ManualDownloader is the fallback when it is turned off.
 */
export interface Downloader {
  readonly name: string;
  /** Downloads the media at url into dir and returns the file path, plus what is known about the post. */
  download(url: string, dir: string): Promise<Downloaded>;
}

export interface Downloaded {
  file: string;
  /** Post metadata (platform, id, uploader, caption, counts...) kept on the reference. */
  info?: Record<string, unknown> & { title?: string };
}

/** Used when downloader.kind is "manual": the person downloads the file and passes it to `ref add`. */
export class ManualDownloader implements Downloader {
  readonly name = "manual";
  async download(url: string): Promise<Downloaded> {
    throw new Error(
      `no downloader configured; download ${url} yourself and run: studio ref add <file> --url ${url}`,
    );
  }
}
