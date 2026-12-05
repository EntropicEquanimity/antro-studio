# Getting started

From a git clone you need Node 22.13 or newer. Everyone needs FFmpeg (ffmpeg and ffprobe on PATH, or set their paths in `studio.local.yaml`).

To use the studio, download and open `AntroStudioSetup.exe` from the newest release (no Node.js needed; see [UPDATES.md](UPDATES.md)); it then keeps itself up to date (see [UPDATES.md](UPDATES.md)), and you run `D:\antro-studio\studio.cmd <command>`. A git clone is for working on the studio itself:

    git clone https://github.com/EntropicEquanimity/antro-studio D:\antro-studio-dev
    cd D:\antro-studio-dev
    npm install
    npm test

Run commands with `npm run studio -- <command>`, or `npm run build` then `npm link` to get a global `studio` command.

## The web UI (S5)

Double-click the **antro studio** desktop shortcut (or `studio-ui.cmd` in the studio home, or run `studio` with no command). It opens http://127.0.0.1:7374 in your browser. Leave the window open while you work.

- **Home**: what needs you now (a script to approve, a video to review, a recording to make).
- **Videos**: every video with its steps; open one to edit its documents, watch the render, read the quality check, pick A/B options, send it back with a note, or take it over.
- **Ideas**, **Library** (search, preview, tag with the local assistant) and **Settings** (setup checklist, antro token, updates).

It only accepts connections from your own computer. The CLI and agents stay available; they use the same rules. Usability testing: [USABILITY.md](USABILITY.md). In a clone, `npm run studio` bundles the UI on the fly; `npm run build` prepares it for releases.

The local assistant (Ollama, model in `studio.yaml` under `ollama`) is used only for small jobs such as suggesting tags. Nothing needs it.

## Library

    studio lib add "D:\Music\Flow" --tag synthwave --mood driving --license ok --license-type generated-by-owner --source google-flow
    studio lib add D:\SFX\whooshes --kind sfx --tag whoosh
    studio lib search --kind music --mood driving --publishable
    studio lib search airy whoosh
    studio lib tag mus_52418faef2 --tag boss-fight
    studio lib show mus_52418faef2
    studio lib reindex

Files are copied into `library/<kind>/` (use `--move` to move them). Adding the same file twice does nothing: ids come from the file's content. Search lists least recently used first.

## Projects

    studio project new --title "Wall jump devlog" --brand A --format short
    studio project list
    studio project status <id>
    studio project advance <id>
    studio project send-back <id> script --note "hook is too slow"
    studio project take-over <id>
    studio project hand-back <id>

Agents set `STUDIO_ACTOR=agent:<name>` and add `--json` for machine-readable output. Gates in `studio.yaml` pause agents after Script and Review; recording always waits for the person.

## Ideas and stage documents (S2)

    studio idea add "Wall jumps finally feel good" --brand A --hook "I broke wall jumps for 3 days" --hook "Wall jumps: before vs after"
    studio idea list
    studio idea promote <idea id>
    studio games --since "14 days ago"
    studio doc show <id> script
    studio doc write <id> script my-script.md
    studio script check <id>
    studio record-sheet <id>
    studio project list --waiting

Agents do most of this through MCP; see [AGENTS.md](AGENTS.md). Idea cards live in `ideas/`. `gameDirs` in `studio.yaml` lists the game folders agents may read git history from (read-only).

## Languages

Projects are in English (`en`), Spanish (`es`) or Chinese, with the script chosen per project: `zh` or `zh-Hant` for Traditional (the default), `zh-Hans` for Simplified. Each brand has a default `language` in `studio.yaml`; `--language` on `idea add` and `project new` overrides it.

- Transcription uses `whisper.model` (default `medium.en`) for English and `whisper.multilingualModel` (default `large-v3-turbo`, about 1.6 GB, downloaded on first use) for the rest. Chinese transcripts are converted to the project's script, with Taiwan phrasing for Traditional.
- Chinese captions add Noto Sans TC or SC behind the style's font, and fall back to Microsoft JhengHei or PingFang when offline. Pages split by time, since Chinese has no spaces.
- Script checks count characters for Chinese (about 4.5 a second, hooks up to 20) and words otherwise.

## Taste (S3)

    studio review pack <id>
    studio review show <id> --all
    studio ab list <id>
    studio ab pick <id> 1 B --reason "shows the result"
    studio taste stats
    studio taste rubric A

See [TASTE.md](TASTE.md).

## Making a short (S1)

    studio media add <id> D:\Captures\walljump.mp4 D:\Captures\walljump2.mp4 --role capture
    studio media add <id> D:\Recordings\walljump-vo.wav --role voice
    studio transcribe <id>
    studio assemble <id> --title "I fixed wall jumps"
    studio render <id>
    studio render <id> --final
    studio check <id>

- `transcribe` uses whisper.cpp. The first run downloads whisper.cpp and the `medium.en` model into `.tools/` (about 1.5 GB). It writes `transcript.json`, which you can fix by hand before assembling.
- `assemble` cuts the silences out of the voice, covers it with the capture clips, adds captions, a title, music (least used publishable track matching the style's moods) and whoosh SFX on cuts. It writes `timeline.json`, which you or an agent can edit. Options: `--style`, `--music <asset id>`, `--no-music`, `--no-sfx`.
- `render` makes `renders/preview.mp4` (half size). `--final` makes `renders/final.mp4` at full size. Hard checks (length, caption safe zone, hook text in the first second, no black frames, licences, loudness, true peak, resolution) run before and after. A blocking failure exits with code 2 and is saved in `checks.json`.
- Remotion downloads its own headless Chrome on the first render. To use an installed Chrome instead, set `browserExecutable` in `studio.local.yaml` or the `STUDIO_BROWSER` environment variable.
- Captions use the style's Google Font. Offline, the render warns and falls back to a system font.

Styles live in `library/styles/` and formats in `library/formats/formats.yaml`.
