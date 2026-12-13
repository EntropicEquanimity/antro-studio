---
name: studio
description: Work on antro-studio content projects (videos and posts) through the studio MCP tools. Use when asked to make a video, continue a project, see what is ready, or run the content pipeline.
---

# antro-studio: how agents work here

The studio turns ideas into finished videos for two brands. **A** is game dev progress and advertising (devlogs from the person's Unity games). **B** is topics the person finds interesting. Every piece of content is a **project** that moves through ten stages:

ideate → brief → research → script → **record (the person)** → assemble → preview → review → package → handoff

Use the `studio` MCP tools (`mcp__studio__*`) for everything. They apply the rules below for you.

## Rules

- Never edit `project.json` or move a project by hand. Use `project_advance` and `project_send_back`.
- A **paused gate** (after Script and after Review by default) or the **record** stage waits for the person. When `project_advance` returns `waitingForPerson: true`, stop and tell the person what is ready for them. Don't try to get around it.
- If the person has **taken over** a project, leave it alone.
- Before redoing a stage, read `notes` from `project_status`. That's what the person or the judge asked for.
- Write stage documents with `doc_write`. History keeps every version, and the person's own edits are kept as taste signals.
- In anything that will be published, use only library assets that can be published (`lib_search` with `publishable: true`). Never invent a licence.
- Everything is shared by all brands and accounts. Styles and library assets are not tied to one brand.
- Each brand's identity (mascot, look, signature intro and ending, on-screen tag, voice, thumbnails) is in `brands/<brand>/BRAND.md`. Read it before the brief, script, assemble and package stages. Record new identity decisions the person makes there. `brands/README.md` explains the layout.

## Which skill for which stage

| Current stage | Skill |
| --- | --- |
| no project yet, or "find ideas" | `studio-ideate` |
| brief | `studio-brief` |
| research | `studio-research` |
| script | `studio-script` (it also makes the recording sheet) |
| record | none: the person records. Point them to `recording.md` and `recording.html` |
| assemble, preview | `studio-assemble` |
| review | `studio-review` (a fresh `studio-judge` subagent scores it; up to 3 revise rounds) |
| package, handoff | `studio-package` (package.md, final render, then the draft into antro) |

Every few projects, or when asked, run `studio-lessons` so the judge learns from the person's edits and picks.

## "Continue" or "what's ready?"

1. `project_list`. Skip projects that are waiting for the person or taken over.
2. For each remaining project, run the skill for its current stage, then `project_advance` with a one-line note saying what you did.
3. Keep going until every project is waiting for the person or finished. Then report what is waiting and why, as one short list.

## Files of a project (`projects/<id>/`)

`idea.md`, `brief.md`, `research.md`, `script.md`, `recording.md` and `recording.html`, `media/raw/` (voice and captures), `transcript.json`, `timeline.json`, `renders/preview.mp4` and `renders/final.mp4`, `checks.json`, `history/`.
