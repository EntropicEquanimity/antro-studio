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
- `cookiesFile`: a spare account's cookies (see the setup steps below). Instagram blocks signed-out downloads, so this is needed for Instagram.
  **Never a brand account**, since automated access can get an account banned.
- `instagram.docId` and `instagram.appId`: the values Instagram changes most. Override them
  here to fix the extractor without a code change.
- `smokeUrls`: known public posts for the weekly check.

## Setting up the Instagram account (each person, once)

Instagram blocks signed-out downloads. The downloader signs in with cookies from a spare
account, never a brand account. Automated access can get an account limited or banned,
so keep it separate.

1. **Create a spare account.** Use an email that isn't tied to any brand account, and don't link it to a brand account or a Facebook page. A plain name is fine.
2. **Sign in with a separate Chrome profile** (Chrome menu > Profiles > Add), so this account never mixes with your real ones. Open a few reels and follow a couple of accounts, so it looks like a normal new user.
3. **Export the cookies.** In that profile, install the open-source **Get cookies.txt LOCALLY** extension (the one yt-dlp recommends; avoid look-alikes). Open instagram.com while signed in, click the extension, and export as `instagram-cookies.txt` (Netscape format). Check that the file has a `sessionid` line.
4. **Store the file outside any repository, readable only by you.** On Windows, move it to `%APPDATA%\antro-studio\secrets\instagram-cookies.txt`, then lock the folder down:
   `icacls "%APPDATA%\antro-studio\secrets" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F"`
   A moved file keeps its old permissions, so reset it to inherit the folder's:
   `icacls "%APPDATA%\antro-studio\secrets\instagram-cookies.txt" /reset`
   Treat it like a password: anyone with the file is signed in as that account. Don't paste it into chats or commit it. Git ignores `*cookies*.txt` as a safety net.
5. **Point the studio at it** in `studio.local.yaml`, which is git-ignored and per machine:
   ```yaml
   downloader:
     cookiesFile: C:/Users/<you>/AppData/Roaming/antro-studio/secrets/instagram-cookies.txt
   ```
6. **Install a full ffmpeg** (`winget install Gyan.FFmpeg`). Without it you only get the 720p single file, because 1080p comes as separate video and audio streams that ffmpeg joins. The breakdown needs ffmpeg anyway.
7. **Check it works:** `studio fetch --info --debug <reel link>` should list formats.

**When it stops working:** if `--debug` shows a redirect to `/accounts/login`, the session has
expired or been signed out. Sign in again in that Chrome profile and re-export the file. If
Instagram asks the spare account to verify itself, do that in the browser. If it gets
banned, make a new one. Your brand accounts are unaffected either way.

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
