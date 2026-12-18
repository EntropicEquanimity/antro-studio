# Updates

The studio updates itself from GitHub releases, the same way antro does. Releases live on this
repo's Releases page (**EntropicEquanimity/antro-studio**), tagged `v<version>`, for example
`v0.2.0`. The repo is public, so no token is needed to update. The old shared repo
`antro-releases` is retired for downloads; only a temporary bridge step in the release workflow
still copies each release there (as `studio-v0.2.0`) for copies installed before the move.
A home whose `studio.yaml` still names `antro-releases` is read from this repo instead.

## On your PC

The studio lives in a **studio home**, `D:\antro-studio`. Your data sits next to the
installed versions and is never part of an update:

```
D:\antro-studio\
  studio.yaml  studio.local.yaml        settings (put your own in studio.local.yaml)
  projects\  ideas\  library\  .tools\  your data
  .claude\  .mcp.json                   skills and agents for Claude Code opened here
  studio.cmd  studio.mjs                launchers: always start the current version
  app\0.1.0\  app\0.2.0\  app\current.json
  backups\                              text backups from before each update (last 3)
  .studio\                              update state, files waiting to merge
```

**First install.** Download `AntroStudioSetup.exe` from the newest release on this repo's Releases page (it is the first
file under Assets) and open it. It needs no admin rights, no Node.js and no terminal: it copies the
studio, its own private Node, and the signed release files into a folder (`D:\antro-studio` if that
already exists, otherwise `antro-studio` in your user folder), adds Start menu and desktop icons, and
runs the first-time setup. Then click the icon. Windows may say "Windows protected your PC" because
the file is not code-signed; **More info**, then **Run anyway**. Uninstall from Windows Settings, Apps;
projects, ideas and library are kept. The installer's Node lives in `<home>\runtime`, and the
launchers and `.mcp.json` use it when it is there. Running an older installer over a newer install
does not roll it back.

For developers there is also `install.ps1` (needs Node.js 22.13 or newer):

```
powershell -ExecutionPolicy Bypass -File install.ps1
```

Add `-StudioHome <folder>` to pick another home, or `-Adopt <clone>` to copy projects, ideas,
library, `.tools` and `studio.local.yaml` from a git clone. Then run `D:\antro-studio\studio.cmd`,
and open Claude Code in `D:\antro-studio` for the agents.

**Background and quit.** `studio ui` (and the desktop icon) starts the studio as a hidden background process and opens the browser, so closing a window never stops it; its log is `<home>\.studio\ui.log`. Stop it with Settings, Quit studio, or `studio stop`. Use `studio ui --foreground` to keep it in the terminal. Settings also has Check now, Install, Go back and the update mode, and the studio restarts itself on the new version after an install.

**How updates arrive.** This works like Discord:

1. The studio checks when it starts and every 6 hours. It checks in the background, so a
   command never waits.
2. When a newer release appears, it is downloaded and checked. The checks are the release
   signature, the SHA-256, `npm ci`, and a smoke test that the new version reports its own
   version.
3. Every command then starts with this line:
   `Update ready: antro-studio 0.2.0 (you have 0.1.0). Install it with: studio update install`
4. Agents see the same in `update_status`. The web UI's top bar will show it once S5 adds the
   web UI.

**Install.** `studio update install` does four things:

1. Backs up the text in `projects`, `ideas`, `library` and your settings.
2. Updates the shipped files (see below).
3. Runs any data migrations.
4. Switches `app\current.json`.

Nothing restarts. Work that is already running finishes on the old version, and the next
command uses the new one. Restart Claude Code to restart the MCP server. An install waits
while a render, transcription or review pack is running.

**Roll back.** `studio update rollback` goes back to the previous version and undoes what the
install changed. If the install ran a data migration, it restores the whole text backup.
After a rollback, that version isn't offered again until you run
`studio update check --force`.

**Modes.**
- `studio update mode tell` is the default: it shows "Update ready".
- `auto` installs by itself when nothing is running.
- `off` stops checking.
- Add `--prerelease` to get beta releases.

## Shipped files and your edits

Each release ships `studio.yaml`, the starter library (rubrics, styles, formats, hooks,
taxonomy), and the Claude skills and agents. Reference breakdowns and lessons are yours, so
they are never shipped. On each update:

- A file you never changed is updated quietly.
- A file you or an agent changed is **kept**. The new version goes to
  `.studio\merge\<same path>` and is listed by `studio update status` until you merge it and
  delete the copy. Only the newest copy is kept.
- A shipped file you deleted stays deleted, and your own files are never touched.

## Commands

| Command | Who |
| --- | --- |
| `studio version` | anyone |
| `studio update status` / `check [--force]` | anyone (agents: `update_status`) |
| `studio update install` / `rollback` / `mode <tell\|auto\|off>` | the person |
| `studio update token <token>` / `--clear` | the person, only if the repo is private again |
| `studio release-key` | the person, once: makes the signing keys |

## Making a release

One-time setup, in the studio repo's Settings → Secrets and variables → Actions:

1. Run `npm run studio -- release-key` (in a clone), then add the **secret** `SIGNING_KEY`
   and the **variable** `RELEASE_PUBKEY` it prints. Use a different key pair from antro's.
2. Optional, bridge only: the **secret** `RELEASES_TOKEN` (a fine-grained token with Contents
   read and write on `antro-releases`) and the variable `RELEASES_REPO`. Delete the secret, and
   the bridge step in the workflow, once installs are on a version from this change.

Then for each release, go to Actions → **release** → **Run workflow** and type the version
(for example `0.2.0`). Pushing a `v0.2.0` tag works too. The workflow:

1. Runs the typecheck and tests, and builds.
2. Packs `antro-studio.tar.gz` and writes `SHA256SUMS`.
3. Signs `SHA256SUMS` with the signing key.
4. Publishes the release here as `v0.2.0` (and, while the bridge secret exists, to `antro-releases` as `studio-v0.2.0`).

A version with a dash (`0.3.0-beta.1`) becomes a pre-release.

Anything in the release, including the studio's JavaScript source, is public.

## A git clone

A clone reports version `dev` and doesn't update itself. Pull from git instead. Development
works as before.
