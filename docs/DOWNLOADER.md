# Our own downloader

`studio ref add <link>` and `studio fetch <link>` download reference videos with our own
code in `src/downloaders/`. Media is temporary: it is analyzed, then deleted. Only stills and
the breakdown are kept.

## Layout

| File | What it does |
|---|---|
| `types.ts` | `Extractor` (one per platform), `MediaInfo`, `MediaFormat`, `DownloadError` codes |
| `http.ts` | Shared client: cookie jar, one request at a time with a gap (`delayMs`), retries on 5xx, file downloads |
| `cookies.ts` | Cookie jar, loads a Netscape `cookies.txt` |
| `dash.ts` | Reads separate video and audio streams out of a DASH manifest |
| `downloader.ts` | `BuiltinDownloader`: picks the extractor and the best format, downloads, joins video and audio with ffmpeg, enforces the daily cap. Also `smokeTest` |
| `instagram.ts` | Instagram posts and reels |

To add a platform, write `<platform>.ts` with `match` and `extract`, add it to the list in
`src/app/compose.ts`, add tests with a fake web like `test/downloaders.test.ts`, and add a
known public post to `downloader.smokeUrls`.

## Settings (studio.yaml, `downloader:`)

- `kind`: `builtin`, or `manual` to turn it off. With `manual`, the person downloads files and
  runs `studio ref add <file>`.
- `dailyCap` (20) and `delayMs` (3000): polite limits. Only flagged standouts get downloaded.
- `cookiesFile`: a throwaway account's cookies, used only if signed-out access is blocked.
  **Never a brand account**, since automated access can get an account banned.
- `instagram.docId` and `instagram.appId`: the values Instagram changes most. Override them
  here to fix the extractor without a code change.
- `smokeUrls`: known public posts for the weekly check.

## When it breaks

Platforms change their pages every few weeks. yt-dlp ships about weekly for this reason.

1. Run `studio fetch --smoke`. `BROKEN ... changed:` means the response no longer has the
   shape we expect. `rate-limited` means we were blocked for a while: wait. It is not a bug.
2. For Instagram, check first whether the GraphQL `doc_id` changed. yt-dlp's
   `yt_dlp/extractor/instagram.py` (public domain) is the best reference for the current values
   and flow. Put the new value in `downloader.instagram.docId`, then update the default in
   `instagram.ts`.
3. Until it is fixed, the person downloads standouts by hand and runs `studio ref add <file> --url <link>`.

## Why our own instead of wrapping yt-dlp

Decided by the person on 2026-12-05. We own the code and only support what we use. YouTube is
left out for now: it needs proof-of-origin tokens and JavaScript challenge solving, and it
breaks the most often.
