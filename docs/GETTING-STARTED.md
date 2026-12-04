# Getting started (S0)

Needs Node 22.13 or newer and FFmpeg (ffmpeg and ffprobe on PATH, or set their paths in `studio.local.yaml`).

    git clone https://github.com/EntropicEquanimity/antro-studio D:\antro-studio
    cd D:\antro-studio
    npm install
    npm test

Run commands with `npm run studio -- <command>`, or `npm run build` then `npm link` to get a global `studio` command.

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
