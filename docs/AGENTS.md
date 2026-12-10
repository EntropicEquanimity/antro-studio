# Agents (S2)

Claude Code agents run the pipeline through the studio's MCP server and the stage skills in this repo. You record the voiceover and footage; agents do the rest up to the preview and stop at the gates.

## Setup on your PC

1. Open Claude Code in `D:\antro-studio`.
2. The first time, Claude Code asks whether to use the `studio` MCP server from `.mcp.json`. Say yes. It starts with `node --import tsx src/cli/main.ts mcp`.
3. The skills in `.claude/skills/` load on their own: `studio` (overview and rules), `studio-ideate`, `studio-brief`, `studio-research`, `studio-script`, `studio-assemble`, `studio-review` and `studio-lessons`. The judge is a subagent in `.claude/agents/studio-judge.md`.
4. Optional: so you aren't asked about every studio tool call, allow them in your own `.claude/settings.local.json`:

   ```json
   { "permissions": { "allow": ["mcp__studio"] } }
   ```

   That choice is yours, so the repo doesn't set it.

## A run, start to finish

| You say or do | What happens |
| --- | --- |
| "Find devlog ideas from this week" | `studio-ideate` reads recent commits in C:\GameDev (then D:\GameDev), read-only, and adds idea cards with three hooks each. |
| "Give me script options" | `studio-script` writes 3 different versions with `script_options_set`; the person compares them side by side in the Script tab and picks one, which becomes `script.md`. `script_feedback` shows what they picked before. |
| "Who is this channel for?" | `niche_get` returns the person's profile of each brand (niche, audience, tone, languages, example channels, topics). Read it before ideas or scripts. `niche_set` only when the person asks. They fill it in under Settings. |
| "What's working in my niche?" | `studio-niche-research` searches the web and reads your saved references, then `research_set` files a dated report with sources (Ideas > What's working). `research_list`/`research_get` read it. Standout videos are only flagged: you press "Save as reference" (or an agent runs `ref_add_url`). |
| `studio idea promote <id>` or "make idea X" | The idea becomes a project at Brief. |
| "Continue" | Brief, research and script get written, the script is checked, and `recording.md` plus a teleprompter `recording.html` are made. It stops at the **Script gate**. |
| Read the script, then `studio project advance <id>` (or `studio project send-back <id> script --note "..."`) | Approve it, or send it back with notes the agent reads. |
| Record with `recording.html`, then `studio media add <id> <voice> --role voice`, `studio media add <id> <clips...> --role capture`, `studio project advance <id>` | Your part is done. |
| "Continue" | Transcribe, assemble, preview render and hard checks. Then a fresh **judge** agent scores the preview against the rubric. A revise sends it back for fixes (up to 3 rounds). A pass stops at the **Review gate** with `renders/preview.mp4` and `review.json`. See [TASTE.md](TASTE.md). |
| Watch it, then `studio render <id> --final` | Final render. Packaging and the antro handoff arrive in S4. |

`studio project list --waiting` shows everything waiting for you.

Narrator voices: `narrator_list` and `voice_synthesize` speak script lines through the local VoiceStudio server, per line and per narrator. Agents can't make narrators from a voice. See [VOICESTUDIO.md](VOICESTUDIO.md).

## What agents can't do

The rules live in one place (`src/api/api.ts`), so the CLI and MCP behave the same.

- Pass a gate or finish the record stage: while a project waits for you, agents can't change it at all.
- Touch a project you took over (`studio project take-over <id>`) until you hand it back.
- Take over, hand back, or change a licence. There is no delete.
- Approve, confirm or veto anything in antro. Agents hand off drafts and submit them. antro's release rules and the person decide what goes out (docs/ANTRO.md).
- Install or roll back an update, or change the update mode. Agents can read `update_status`, and should tell you when an update is ready or shipped files are waiting to merge.

Who is acting:

- The MCP server always acts as an agent (`STUDIO_ACTOR`, default `agent:claude`).
- The CLI acts as you, except inside a Claude Code session (where `CLAUDECODE` is set). There it acts as an agent too, so an agent running `studio` in its shell has no extra powers.
- These are guardrails, not security. An agent with file access could still edit `project.json` by hand. The skills tell agents not to, and every change is in the project's event log and `history/`.

## Hand edits are taste signals

Every write of a stage document through the studio keeps a version in `projects/<id>/history/<doc>/`. If you edited the file yourself in between, your version is saved first, marked `person`. S3 turns those before/after pairs into lessons.
