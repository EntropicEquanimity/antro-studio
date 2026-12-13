---
name: video-research
description: Use when researching a BLS topic video (Baseline Sense or similar explainers), when studio-research reaches a topic project, or when asked to research a video's topic, its current debate, or the evidence to show on screen.
---

# Video research

This skill does the research for a single topic video. The person's rules for these videos are in `docs/CONTENT-RULES.md`; read them first, because they decide what counts as relevant here. The output goes into the project's `research.md` in the format `studio-research` defines. studio-research owns that format and the stage handoff.

Related skills: to analyse a reference video's style in depth, use `breakdown`. For what is trending across a whole niche, use `studio-niche-research`. This skill covers one video's content.

## Steps

Run steps 1 to 3 in parallel with Sonnet subagents. The briefs are in [briefs.md](briefs.md); read it before delegating. Then check and merge the results yourself.

1. **The current conversation.**
   - Read the transcripts of the reference videos the person shared (`vidiq_video_transcript`).
   - Search for what people are arguing about now: speeches, viral posts, interviews and policy moments.
   - Done when there are at least three dated moments from the last 12 months, each with a URL and a short quote. An older moment counts only as history.
2. **Each side's strongest version.**
   - For each side of the debate, find its best true argument and the data behind it. Include data that cuts against the video's own angle.
   - Done when every side has at least one sourced number and one recent quote.
3. **The spread behind every average.**
   - For each headline number, find the expensive end, the cheap end and the reason for each.
   - Find what the cheap option really costs: commute, jobs nearby, safety, distance from family. Also find whether the cheap places are staying cheap.
   - Done when each average in the script has a high case and a low case, each with its cause.
4. **Verify and mark.** Tag every fact:
   - [primary] if read at the original source;
   - [secondary] if it comes from a report about it;
   - [disputed] if sources disagree or measure different things.

   Check quotes against the post, video or transcript itself. Read any figure the video leans on at its primary source, or flag it for the person. Done when no fact in research.md lacks a tag.
5. **Evidence to capture.** List what can be shown instead of said:
   - the posts and clips, with URLs;
   - listing searches, with the place and the filters;
   - calculators, with their inputs;
   - footage of real places.

   This becomes the script's footage list. Claude records the website shots itself (`docs/SCREEN-RECORDING.md`); the person films real places. Done when every key number has a visual source next to it.
6. **Write it down.**
   - Add the facts to `research.md`, numbered and grouped by section, each with a one-line fact, its unit and year, its tag and a URL.
   - List what's still unconfirmed under "Open questions for the person".
   - Done when the script stage can use every number without searching again.

## Traps seen before

- A national average hides the story. "5 years of pay" was true and still misleading next to $1M starter homes and $117k Rust Belt houses.
- Two sides often count different things: a different definition of "starter home", a different year, a different city. Find the definitions before choosing a side.
- Figures change between a source's own releases. Zillow re-states its earlier counts, for example. Quote the latest release and its date.
- Search summaries garble quotes and dates. A quote goes on screen only after it has been read at its source.
