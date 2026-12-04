/**
 * Gets a reference video onto disk from a link. Behind an interface because how we download
 * is still being decided (wrap yt-dlp / gallery-dl, or our own). Media is temporary: it is
 * analyzed and then deleted, only stills and the breakdown are kept.
 */
export interface Downloader {
  readonly name: string;
  /** Downloads the media at url into dir and returns the file path. */
  download(url: string, dir: string): Promise<string>;
}

/** Default until a downloader is chosen: the person downloads the file and passes it to `ref add`. */
export class ManualDownloader implements Downloader {
  readonly name = "manual";
  async download(url: string): Promise<string> {
    throw new Error(
      `no downloader configured; download ${url} yourself and run: studio ref add <file> --url ${url}`,
    );
  }
}
