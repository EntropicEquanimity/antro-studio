# antro-studio

An agent-driven video pipeline with a person in control. Claude Code agents take a short video from idea to a judged preview; the person records, approves each gate and decides what ships. This case study is about the taste loop: an AI judge scores every preview against a written rubric, the person's decisions are logged against the judge's, and the gap between them is measured.

> **Numbers.** Every number here comes from `npm run taste-report` on the owner's studio, filled in by hand after each run and never estimated. `[[TODO: …]]` marks what has no data yet.

## Case study: does the judge match the person's taste?

### What the system is

A project moves through fixed stages: idea, brief, research, script, record, assemble, preview, review, package. Agents do every stage except record, through an MCP server (`src/mcp/server.ts`) and one skill per stage (`.claude/skills/studio-*`). The person records the voiceover and footage, and two gates pause for them: the **Script gate** and the **Review gate**. A finished video is handed to a separate publishing tool (antro), where release rules and the person decide what goes out.

It is TypeScript on Node 22: a CLI, an MCP server and a web UI over one API layer (`src/api/api.ts`), ffmpeg and Remotion for rendering, local Whisper for transcripts, and `node:test` for the test suite.

### The taste loop

1. **Rubric.** Each brand has a rubric of 9 weighted criteria (hook, payoff, promise, pacing, visual, audio, brand fit or accuracy, originality, call to action), each with a written description of a 1, a 3 and a 5. A preview passes at a weighted 3.6 out of 5 with every must-pass criterion met. Agents can't edit rubrics; they can only leave proposals for the person.
2. **Judge.** The review pack turns a rendered preview into something a language model can read: a frame after every cut and every 1.5 s, a contact sheet, a waveform, audio levels, the timed transcript, the script, the rubric, the 3 closest references the person has rated, recent A/B picks and the brand's lessons. A judge agent scores each criterion with timed evidence and returns `pass` or `revise` with fixes. `revise` sends the project back to the stage the fixes name; after 3 rounds it stops and asks the person.
3. **A/B picks.** Where taste matters most (the hook first), agents offer 2 to 4 options and the person picks, with an optional reason. Picks are logged and shown to the judge on later videos.
4. **Agreement.** When the person approves or sends back a video the judge reviewed, the studio logs whether they agreed. If agreement over the last 10 decisions falls below 70%, the rubric is flagged for review.
5. **Lessons.** A lessons agent reads the person's hand edits (every person-made version of a stage document is kept next to the agent version before it), their picks and the judge's disagreements, and writes a short lessons file per brand that the judge reads on every review.

### Guardrails

- **Stage gates.** While a project waits at a gate, agents can't change it at all. Passing a gate, taking over a project, changing a licence and approving anything for release are person-only. The rules live in one place (`src/api/api.ts`), so the CLI, MCP server and web UI behave the same. The MCP server always acts as an agent, and the CLI acts as an agent when it runs inside a Claude Code session.
- **A fresh judge.** The judge is a separate subagent that did not make the edit. Its definition (`.claude/agents/studio-judge.md`) gives it read tools and `review_submit` only, so it can't change the video it is judging.
- **The studio checks the judge.** A review is rejected unless every criterion has a 1-5 score with evidence. A `pass` that misses the pass mark, a must-pass minimum or a blocking hard check (length, caption safe zone, hook text timing, black frames, licences, loudness, true peak) becomes `revise`, and the judge's own verdict is kept for the record.
- **Everything is logged.** Each project keeps an event log and a version history of its documents, so every agent change can be traced.

These are guardrails, not security: an agent with file access could still edit project files by hand. The skills tell agents not to, and the logs show it if one does.

### Measuring it

`tools/taste-report` reads a studio's taste logs and prints aggregate numbers only (no titles, scripts, notes or project ids). It never writes to the studio.

- **Agreement per brand:** decisions, agreement rate, 95% interval, last-10 rate.
- **Agreement over time:** per month and over rolling windows of 10 decisions.
- **Before and after each lessons update:** agreement on the decisions before the update compared with the decisions after it.
- **Kinds of disagreement:** *too lenient* (the judge passed it, the person sent it back; split by the stage it went back to), *too strict* (the judge asked for changes, the person approved it; including cases where the judge wanted to pass but the rubric's rules blocked it) and *escalated then approved*, each with the rubric criteria involved.

### Results

**As of 2026-12-18 there is no judge-person data yet.** The taste report on the owner's studio finds 4 projects, 0 judged decisions, 0 A/B picks, 0 script choices, 0 hand edits and 1 idea verdict. One project has a review pack built, but no video has been through a judged review and then approved or sent back. No agreement rate can be reported, and none is estimated here.

The tables below fill in from `npm run taste-report` once there are judged decisions. Below about 20 decisions per brand, treat the rates as anecdotes: the report prints the 95% interval for that reason.

| Brand | Judged decisions | Agreement | 95% interval | Last 10 |
| --- | --- | --- | --- | --- |
| EMG | 0 | n/a | n/a | n/a |
| BLS | 0 | n/a | n/a | n/a |

**Lessons updates.** None yet. [[TODO: one line per update once they exist, e.g. "After the lessons update on DATE, agreement went from X% (n=…) to Y% (n=…)." Say "n too small" where the report does.]]

**Where the judge and the person disagree.** No disagreements yet. [[TODO: the top kinds of disagreement with counts and the criteria most often involved, from the report.]]

**What changed because of it.** [[TODO: rubric versions or proposals that came out of the disagreements, if any.]]

### What I'd do next

[[TODO: owner's own words. Candidates: more decisions per brand before drawing conclusions; a fixed set of videos re-judged after each rubric change; comparing the frame-based judge with the video judge (Gemini watching the real preview) on the same videos.]]

## Docs

- Spec: [docs/SPEC.md](docs/SPEC.md)
- Setup and commands: [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)
- Agents (MCP server and skills): [docs/AGENTS.md](docs/AGENTS.md)
- Taste (rubric, judge, A/B picks, lessons): [docs/TASTE.md](docs/TASTE.md)
- Taste report (judge-person agreement): [tools/taste-report/README.md](tools/taste-report/README.md)
- Handing off to antro (drafts, release rules, vetoes): [docs/ANTRO.md](docs/ANTRO.md)
- Install and updates (studio home, signed releases, rollback): [docs/UPDATES.md](docs/UPDATES.md)

## Install

Download `AntroStudioSetup.exe` from the newest release on this repo's [Releases page](https://github.com/EntropicEquanimity/antro-studio/releases/latest) and open it. Windows only.
The studio then updates itself from the same releases; see [docs/UPDATES.md](docs/UPDATES.md).

Status: S0 (library, projects), S1 (first short end to end: transcribe, silence cuts, captions, music, SFX, render, hard checks), S2 (agents: idea backlog, stage documents, script checks, recording sheet, MCP server, stage skills, gates) S3 (taste: rubric v1, review pack, judge agent, revise loop, A/B picks, agreement, lessons), languages (English, Spanish, Chinese per project) self-update from this repo's GitHub releases, and S4 (the antro link: package, hand off, sync of published, vetoed and edited posts).

## License

Copyright Â© 2026 Entropy. All rights reserved. Not licensed for commercial or public use and not open source; see [LICENSE](LICENSE). Fonts in assets/fonts are under the SIL Open Font Licence (licence files alongside).
