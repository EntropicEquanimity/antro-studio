# Baseline Sense (BLS)

What the channel is about lives in `niche/BLS.yaml`. Writing and research rules are in `docs/CONTENT-RULES.md`, and editing and mix rules in `docs/EDITING-RULES.md`. This file covers how Baseline Sense looks and sounds.

## Mascot

- **The bear** is an anthropomorphic person, drawn as a 2D ink doodle: ink lines, paper-white fur, a slight wobble on twos. He has an office job, rents a flat, and has a landlord who calls him "buddy". He is deadpan, and the humour comes from his reactions.
  - Outfit: pale blue shirt, navy tie, grey trousers, black shoes.
  - No animal jokes: no caves, hibernation or wild-bear gags.
- **Files:**
  - `projects/p_20261210_2110_0b12/media/tests/first-minute-01/bear_poses2.py` renders 12 poses to `bear2/` (SVG, 340×290 viewBox, foot point at 110,280).
  - The shadow cards are `card2_*.png`.
  - Move these into `brands/BLS/assets/` once the design is final.
- **Supporting cast:** not decided.

## Look

- **Footage:** real footage and screen recordings come first (Zillow and other listing sites, job boards, calculators, posts, real places). See `docs/CONTENT-RULES.md` (Footage) and `docs/SCREEN-RECORDING.md`.
- **The bear on footage:** the 2D bear is composited over the real footage with a soft contact shadow, sometimes only as a paw typing or scrolling.
- **Infographics:**
  - Paper and ink, with brand red `#C8392B` for the value that matters.
  - Data shown as stacks of red year-blocks where it fits.
  - Every number carries its unit and year.
- **Headless Blender 3D** (the Poly Haven kit in `library/3d/polyhaven`) is now for the intro and for data scenes that can't be filmed. It's no longer used for b-roll.

## Signature opening

Every video opens in this order:
1. **The signature intro** (below): title in the sky, tilt down to the bear sitting in front of his house.
2. **The question.** The bear asks it from his step, talking on screen (lip flaps). An absurd, escalating question about the topic, ending on a deadpan check-in ("No? Never thought about it?"). Cutaways while he asks: a blank page with a huge "?" on the first beat, then real examples for each escalation (for housing: a revolving door of the most expensive "starter" houses). The question changes with each video.
3. **The pile.** About 50 real screenshots from about 20 cities slam onto the screen one by one, faster and faster, each with its value converted to US dollars and a thud; rising-tension music, no narration. Captured per `docs/SCREEN-RECORDING.md`; no private people's faces.
4. **Back to the bear** for the video's setup, then real examples on screen, ending on a question the video answers later. Then chapter 1.

## Signature intro

The opening shot of every video, about 6–8 s:

1. Open like the start of a film: the video's title, large and calm, set against an evening sky. Quiet music, no narration.
2. The camera tilts slowly down from the sky, past rooftops, and settles on the bear sitting on the front step of an ordinary house, looking at his phone or a laptop.
3. The bear starts talking in the same shot (see Signature opening).

- **What changes per video:** the title, and sometimes the house (a house in the city the video starts in).
- **What stays the same:** the tilt-down, the bear on the step, the length, and the title type.
- **Status:** not built yet.
- **Undecided:**
  - real drone footage of a house versus a Blender render;
  - the title font;
  - which music cue to use.

## Ending

- End on a question that makes the viewer think harder about what they hear from people and the news, the bear included.
- Hold the question on an end card in silence.
- No "next time" teaser.

## On-screen text

- **Satire tag:** "Satire but stats are real". It sits in a small corner for the first ~10 s, and goes in the description too.
- **Style:** labels are a few casual words, not clipped sentences.

## Voice

- The narration is the bear, in first person, short and dry.
- Voice: the person's own narrator once it's made (`docs/VOICESTUDIO.md`). Until then, a voxcpm2 clone from one reference.

## Music

- The person's BGM in `D:\Audio\Video Use\` (library tag `video-use`), with the mood swapped at topic changes, per `docs/EDITING-RULES.md`.
- No Baseline Sense–specific track yet. The intro's music cue is undecided.

## Thumbnails

- Not decided since the move to real footage.
- The earlier idea was a big deadpan bear with one red number.

## Decisions log

- 2026-12-11: approved the hybrid look of an ink bear over Blender and Poly Haven 3D (person).
- 2026-12-13:
  - The bear is an anthropomorphic person, not an animal (person).
  - Real footage and screen recordings replace 3D b-roll (person).
  - The satire tag reads "Satire but stats are real" (person).
  - The signature intro is a title in the sky that tilts down to the bear in front of a house, on every video (person).
  - 2026-12-13 (person): intro first, then the bear asks the question from his step; the price montage stays on screen with a thud per price in USD and rising-tension music.
  - Edits are built in Remotion from `edit.yaml` (person asked for Remotion).
