# antro-studio: specification

Status: **all open questions settled 2026-12-04** (section 10). Coding starts at S0.
Owner: Entropy. Time zone for everything the person sees: Asia/Taipei (UTC+8).
Working copy of this spec (for comments): https://claude.ai/artifact/WAqr9Cw4SS1pZoHHzj4sxS. This file is the version of record in the repo.

---

## 1. What the studio is

The studio turns an idea into a finished, taste-checked video, short or carousel, then hands it to antro to publish. It is a separate repo and program (**antro-studio**) on the person's Windows PC. It talks to antro only through antro's HTTP API and MCP tools.

It is a **toolbox plus a library**, not an AI of its own. Claude Code agents (the person's subscription) do the creative work by calling the studio's command-line tool, MCP tools and skills. The person can open any project at any stage, change it, and send it back to the agents.

### 1.1 Decided (2026-12-04)

| # | Decision |
| --- | --- |
| D1 | Separate repo; connects to antro only through antro's API and MCP. |
| D2 | Renderer: **Remotion** (React/TypeScript), free for a solo creator. Behind a renderer interface so it can be swapped. Motion graphics from Remotion's own packages plus LottieFiles; more libraries added as found. |
| D3 | Claude Code agents drive the studio through CLI, MCP and skills. The studio makes no paid AI calls of its own. |
| D4 | Music: the person generates a large stock with Google Flow; free libraries cover SFX. Paid services only when needed. |
| D5 | Voice: the person records narration. Later, a voice model trained on their voice. |
| D6 | Taste: rubrics, reference videos with notes, A/B picks, and lessons from vetoes and stats. The person adds references later. **Styles and the whole library are shared by every brand, account and agent.** |
| D7 | Footage: Brand A from Unity Recorder or OBS captures of the game; Brand B from free stock footage plus motion graphics. AI-generated video can plug in later. |
| D8 | No outside editor. Manual edits happen in the studio's own preview (Remotion Studio plus a timeline JSON). |
| D9 | Runs on the person's PC, which has an NVIDIA GPU (used for transcription and rendering). |

### 1.2 Not in v1

- Publishing, scheduling, analytics storage: antro owns these.
- A built-in agent loop or paid model calls.
- Exports to Premiere, Resolve or CapCut (the timeline format leaves room for it later).
- AI-generated video clips and voice cloning (planned as plug-ins, see milestones).

---

## 2. Pipeline

Every piece of content is a **project** that moves through ten stages. Each stage reads the files the earlier stages wrote and writes its own, so an agent or the person can pick up at any stage. Stages are a list in config, not code: a stage can be skipped (a carousel has no voiceover) or added.

| # | Stage | What happens | Writes | Who |
| --- | --- | --- | --- | --- |
| 1 | Ideate | Ideas collected from the person's notes, game dev progress (Brand A), topic research (Brand B) and antro's stats. Each idea gets a brand, format and 3 hook options. | `ideas/` backlog cards | Agent, person adds freely |
| 2 | Brief | One idea becomes a brief: goal, audience, format, target length, style pick, references. Can also start from a brief claimed in antro. | `brief.md` | Agent |
| 3 | Research | Facts with sources; every claim the script makes is traceable. Mostly Brand B. | `research.md` | Agent |
| 4 | Script | Hook variants, beat-by-beat script, on-screen text, shot and B-roll notes, length checked against the format. | `script.md` | Agent, judged before moving on |
| 5 | Record and capture | The studio makes a recording sheet (teleprompter) and a shot list. The person records voiceover; Brand A footage is captured from Unity Recorder or OBS. | `media/raw/` | **Person** |
| 6 | Assemble | Transcribe with word timings, cut silences and retakes, then build the edit: clips, captions, music, SFX, transitions and motion graphics, all picked from the library by id. | `timeline.json` | Agent |
| 7 | Preview | Fast low-resolution render. | `renders/preview.mp4` | Studio |
| 8 | Review | Technical checks plus the taste judge (section 5). Fails go back to stage 4 or 6 with notes, up to 3 rounds, then to the person. | `review.json` | Agent judge |
| 9 | Package | Final render, thumbnail or cover, caption file, title and description options per platform, and the agent's rationale. | `renders/final.*`, `package.json` | Agent |
| 10 | Hand off | Draft created in antro with the files and rationale, then submitted; antro's release rules take over. | antro draft id | Agent |

**Gates.** Like antro's release rules, each brand has a gate setting per stage: *pause for me* or *continue*. Starting defaults: pause after Script (4) and after Review (8) for both brands; loosen per brand once the judge agrees with the person often. Stage 5 always needs the person when it has a voiceover.

**Brand A idea sources.** Agents read git history (read-only, never write) of the person's game projects: active games and the Entro engine in `C:\GameDev` first, less active games in `D:\GameDev`.

---

## 3. Architecture

The studio is one local program with four parts behind one API, and every outside tool sits behind a swappable interface.

```
  The person                         Claude Code agents
  (web UI, Remotion Studio)          (CLI, MCP, stage skills)
          │                                   │
          ▼                                   ▼
 ┌──────────────────────── antro-studio ────────────────────────┐
 │  Local API: the single source of truth                       │
 │  ┌────────────┐  ┌──────────────────┐  ┌──────────────────┐  │      hand off       ┌──────────────┐
 │  │ Pipeline   │  │ Library          │  │ Taste            │  │ ──────────────────► │ antro        │
 │  │ 10 stages  │  │ assets, licences │  │ rubrics, refs,   │  │                     │ drafts,      │
 │  │ gates      │  │ styles, hooks    │  │ A/B, judge,      │  │ ◄────────────────── │ release      │
 │  │ projects   │  │ shared by all    │  │ lessons          │  │   feedback, stats   │ rules, stats │
 │  └────────────┘  └──────────────────┘  └──────────────────┘  │                     └──────┬───────┘
 │  Swappable parts: Renderer (Remotion) · Transcriber (WhisperX)│                            ▼
 │  Judge (agent) · Voice (recordings) · Assets (local) ·        │                      Platforms
 │  Publisher (antro)                                            │
 └───────────────────────────────────────────────────────────────┘
```

The person and agents reach the same API, so anything an agent does the person can do or undo. antro sees only finished drafts and returns feedback and stats; the studio never publishes on its own.

---

## 4. The library

The library is one shared folder of assets, each with a small metadata file beside it, used by every brand, account and agent. Files are the source of truth; a search index is rebuilt from them, so the person can drop files in by hand and nothing breaks. Brand tags are hints for search, never restrictions.

### 4.1 What it holds

| Kind | Examples | Key metadata |
| --- | --- | --- |
| Music | Google Flow tracks, free library tracks | mood, energy, BPM, key, length, loop points, loudness |
| SFX | whooshes, pops, UI clicks, risers, impacts | category, length, loudness |
| Voice | the person's recordings, later a voice model | project, take, transcript |
| Footage | game captures, stock B-roll | source, resolution, fps, what is on screen |
| Images | screenshots, stock photos, logos | subject, size, transparent or not |
| Fonts and palettes | caption fonts, brand colors | licence, weights |
| Motion templates | Remotion components: lower thirds, title cards, counters, callouts, progress bars | props they take, length, format fit |
| Transitions | Remotion components or overlay clips | length, energy |
| Caption styles | word-pop, karaoke highlight, plain | font, colors, position, animation |
| Hooks | opening-line patterns with real examples | pattern, format, when it works, results so far |
| Styles | bundles of the above (section 4.2) | name, intended feel |
| References | videos the person likes, each with a note on why | link or file, format, what to copy |
| Rubrics | the written taste criteria (section 5) | brand, format, version |

### 4.2 Styles

A **style** is a named bundle that gives a video a consistent feel: caption style, fonts, palette, transition set, motion templates, music moods, SFX set, pacing (average shot length, cut rhythm) and intro/outro. A brief picks a style; the agent may override single parts. Any brand can use any style. Styles are plain files, so the person can copy one and tweak it.

**Format profiles** sit beside styles and hold the hard specs for long video, shorts/reels and carousels: aspect ratio, resolution, length limits, safe zones for captions and platform buttons, loudness target, slide counts.

### 4.3 Rules

- **Every asset has a licence record**: source, licence type, link, attribution text if needed, and proof (receipt or download page). Agents may not use an asset without one in anything that will be published. Google Flow tracks are recorded as generated by the person, with the prompt and date. Flow's current terms for commercial and monetized use are read during S0 and recorded before agents rely on Flow tracks.
- **Adding assets** (`studio lib add <files>`): the studio reads technical facts itself (length, resolution, loudness, BPM). Agents tag visuals by looking at sampled frames. Music and SFX get a local audio-embedding model (CLAP family) so agents can search by description ("tense, building, synth").
- **Avoid repetition**: the library records every use. Search prefers assets not used recently on the same account.
- **Big files stay out of git**: the library lives on D: (default `D:\antro-studio\library`); only metadata and Remotion components are versioned.

---

## 5. Taste

Taste is encoded in five layers, from cheap and objective to slow and personal. A draft must pass the hard checks, then the judge, before it reaches the person. Research on AI video judges says the same two things repeatedly: written criteria beat a vague "is it good", and comparing A against B beats scoring 1 to 10.

### 5.1 The five layers

1. **Hard checks** (code, no AI): loudness around −14 LUFS with peaks under −1 dBTP; voice clearly above music; captions inside the format's safe zones; no dead air or black frames over a set length; on-screen text in the first second of a short; length within the format; every asset licensed.
2. **Rubric** (per brand and format, versioned files): about 8 criteria, each with a weight and written anchors for what a 1, 3 and 5 look like. Some criteria are must-pass. Starting criteria: hook in the first 2 seconds, clarity of the promise, pacing, payoff, visual polish, audio mix, brand fit, call to action, originality.
3. **References**: the judge compares the draft with the 2 or 3 closest reference videos from the library, using the person's notes on why each is good.
4. **A/B picks**: for choices that matter most (hook line, thumbnail, music), agents make two options. The person's picks are logged with an optional reason, and the judge uses past picks as examples.
5. **Outcomes**: vetoes and veto notes from antro, retention, CTR and views from antro's stats, and the person's hand edits become a **lessons** file per brand. Agents may propose rubric changes from lessons; the person accepts or rejects them, so the rubric never drifts on its own.

### 5.2 How the judge sees a video

Claude reads images and text, not video files, so the studio builds a **review pack** for every preview: frames sampled at each cut and every 1 to 2 seconds, a contact sheet, the transcript with timings, audio level curves, and the timeline. The judge is a **separate agent** with fresh context, never the one that made the edit, so it is not grading its own work.

The judge writes `review.json`: a score and evidence (with timestamps) per criterion, the comparison with references, concrete fixes, and a verdict of *pass*, *revise* or *ask the person*. A judge with true video input (for example Gemini) can be added later behind the same interface.

### 5.3 Keeping the judge honest

- Every time the person approves, vetoes or picks A/B, the studio records whether the judge agreed. The UI shows that agreement rate per brand.
- When agreement drops, the studio flags the rubric for review instead of silently trusting the judge.
- The person can score any video against the rubric in about a minute; those scores are the calibration set.

---

## 6. Agents and the person

Agents and the person use the same operations through three doors: a CLI, MCP tools and a small web UI, all over one local API. The API is the single source of truth, as in antro.

### 6.1 What agents get

- **CLI** `studio`: `project new | status | advance`, `lib search | add`, `transcribe`, `render preview | final`, `review-pack`, `check`, `handoff`.
- **MCP** `studio mcp`: the same operations as tools, a thin layer over the API.
- **Skills**: one Claude Code skill per stage (ideate, brief, research, script, assemble, judge, package), kept in the repo. A skill says how to do the stage well and points at the rubric and styles, so the know-how lives in versioned text the person can edit.
- **Roles**: antro's researcher, editor and publisher, plus a **judge**. Roles are labels; permissions are by capability. Agents cannot approve their own gates, change rubrics, or delete library assets.

### 6.2 What the person gets (web UI at `127.0.0.1:7374`, linked from antro)

| Page | Shows and lets them do |
| --- | --- |
| Projects | Board of every project by stage, with what is waiting for them on top. |
| Project | Each stage's files, editable in place (script, timeline, captions). Preview player, A/B picks, review result, gate buttons: *continue*, *send back with notes*, *take over*. |
| Library | Browse and search with audio and video preview, add files, edit tags and licences, see where an asset was used. |
| Styles | Styles and format profiles, with a sample render of each. |
| Taste | Rubrics, references, lessons, A/B history, judge agreement rate, rubric change proposals. |

Fine-grained timeline edits open in **Remotion Studio**, which shows the same composition the renderer uses.

### 6.3 Stepping in

- **Take over** locks a project from agents until the person hands it back.
- **Send back with notes** returns it to a stage; the notes go into that stage's input.
- **Every hand edit is a taste signal**: when the person changes a script line, a cut or a music pick, the studio stores the before and after, and the difference feeds the lessons file.

---

## 7. Handoff to antro

The studio uses only antro's existing agent tools (antro spec section 12), so antro needs no studio-specific code. The studio is just another agent client of antro.

| Studio moment | antro tool |
| --- | --- |
| Start a project from the person's request in antro | `list_briefs`, `claim_brief`, `update_brief` |
| Ideas from what is performing | `get_overview`, `get_account_stats`, `list_posts` |
| Hand off a finished piece | `create_draft` (files, per-platform captions and titles, rationale), then `validate_draft` |
| Release | `submit_for_release`; antro's per-brand rules and veto windows decide the rest |
| Learn | `get_feedback` (vetoes and notes) and stats feed the lessons file |

Rules:

- One studio project becomes one antro content item. Shorts cut from a long video are their own projects, linked to the parent.
- The studio project id goes in the draft's notes, and the rationale links to the review result.
- Final files live in `D:\antro-studio\projects\<id>\renders\`, inside antro's allowed media folders (antro allows `D:\` by default).
- If antro is not running, the handoff waits and retries; nothing is lost.
- Two optional antro additions (a `source_ref` field on content items, a studio link in antro's sidebar) are passed to the antro thread when S4 starts.

---

## 8. Tech stack and folders

TypeScript on Node, the same language as Remotion, so compositions, the API and the CLI share types. Python appears only in two small local workers.

| Concern | Choice | Why |
| --- | --- | --- |
| Core, API, CLI, web UI | TypeScript on Node (LTS), one repo | Remotion is TypeScript; one language for everything that touches the timeline. |
| Rendering | Remotion, local render | Free for an individual, commercial use included; agent-friendly; Studio preview built in. |
| Motion graphics | Remotion packages (transitions, Lottie, shapes, paths, noise, motion blur, three) plus LottieFiles, as components in `library/motion/` | Official, maintained, render deterministically. |
| Media tools | FFmpeg and ffprobe | Cuts, probes, loudness measurement, proxies. |
| Silence and retake cuts | auto-editor (public domain) | Proven rough-cut tool; output is converted into the timeline. |
| Transcription | WhisperX on the NVIDIA GPU (Python worker) | Word-level timings for captions and cuts; free, local. |
| Audio search | CLAP embedding model (Python worker) | Search music and SFX by description. |
| Index | SQLite, rebuilt from the metadata files | Fast search; safe to delete and rebuild. |
| MCP | Official TypeScript MCP SDK, stdio | Same pattern as antro. |

### 8.1 Folders

```
D:\antro-studio\                 the repo
  src\                           core, API, CLI, web UI
  remotion\                      compositions and format profiles
  skills\                        one Claude Code skill per stage
  library\                       shared library (metadata in git, big files ignored)
    music\  sfx\  footage\  images\  fonts\  motion\  transitions\
    captions\  hooks\  styles\  references\  rubrics\  lessons\
  projects\<id>\                 one folder per project (ignored by git)
    project.json  brief.md  research.md  script.md
    media\raw\  timeline.json  review.json  package.json  renders\
```

### 8.2 Swappable parts

Each part sits behind an interface chosen in one place, matching antro's approach: **Renderer** (Remotion today), **Transcriber** (WhisperX), **Judge** (Claude agent; a video-native model later), **Voice** (the person's recordings; a voice model later), **Asset sources** (local files; stock APIs such as Pexels or Pixabay later), **Footage generator** (none today; AI video later), **Publisher** (antro).

---

## 9. Milestones

The first real output is a Brand A short from a game capture, because it uses footage the person already makes. Agents and taste come next, then the antro link, which waits for antro's agent features (antro M6).

| # | Delivers | Done when |
| --- | --- | --- |
| S0 | Repo, config, project folders and state, CLI shell, library metadata and index, `lib add` with probing | `studio lib add` tags a folder of Flow tracks and `lib search` finds them. |
| S1 | First short end to end: transcribe, cut silences, captions, one style, music and SFX, preview and final render, hard checks | A devlog short from a Unity capture plus voiceover renders with captions and music from the CLI. |
| S2 | Agents: MCP server, stage skills, gates | An agent takes an idea to a rendered short; the person only records. |
| S3 | Taste: rubric v1 per brand and format, review pack, judge agent, A/B picks, revise loop | The judge returns scored fixes and a revised render passes. |
| S4 | antro link: briefs, drafts, submit, feedback into lessons | A studio short appears in antro as a draft and follows its release rules. |
| S5 | Web UI: Projects, Project, Library, Styles, Taste | The person reviews, edits and approves a project without the terminal. |
| S6 | More formats and Brand B: long video, carousels, research flow, stock footage | One Brand B long video and one carousel ship through the pipeline. |
| S7 | Plug-ins: voice model, AI video, video-native judge, stock APIs | Each works behind its interface without core changes. |

---

## 10. Questions settled 2026-12-04

The person accepted every recommendation.

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Repo name and place | `antro-studio`, private repo on the person's GitHub, local `D:\antro-studio`. |
| Q2 | Animation libraries | Remotion's own packages plus LottieFiles; more added as found. |
| Q3 | Google Flow music terms | Read during S0; result recorded in each track's licence record. |
| Q4 | Starting gates | Pause after Script and after Review, both brands. |
| Q5 | Core language | TypeScript. |
| Q6 | Studio UI | Its own page at `127.0.0.1:7374`, linked from antro. |
| Q7 | Game projects for devlog ideas | Read-only git history; `C:\GameDev` (active, plus Entro) first, then `D:\GameDev`. |
| Q8 | Review loop | Up to 3 revise rounds, then ask the person. |
| Q9 | Optional antro additions | Passed to the antro thread when S4 starts. |

## Sources

- [Remotion licence FAQ](https://www.remotion.dev/docs/license/faq) and [pricing](https://www.remotion.dev/docs/license/pricing)
- [Remotion vs Motion Canvas vs Revideo, 2026](https://www.pkgpulse.com/guides/remotion-vs-motion-canvas-vs-revideo-programmatic-video-2026)
- [Open-source AI video tools compared: OpenMontage, Remotion, auto-editor](https://dev.to/eliofbm/open-source-ai-video-tools-compared-openmontage-remotion-and-auto-editor-2odk)
- [Evaling video slop, AI Engineer World's Fair 2026](https://www.ai.engineer/talks/b_PmGocP4rc-evaling-video-slop)
- [WhisperX](https://github.com/m-bain/whisperx)
- [Lyria and Flow music rights discussion, Google AI forum](https://discuss.ai.google.dev/t/commercial-use-and-youtube-publishing-rights-for-lyria-3-5-music-generated-via-paid-gemini-api/189157)
