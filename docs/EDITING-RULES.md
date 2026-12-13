# Video editing rules

The person's standing rules for editing any video in the studio. Edits are built with the Remotion engine in `remotion/` (see its README): one `edit.yaml` per project, so new lines can be dropped in between beats and only they get re-voiced. Agents follow these at the assemble, preview and review stages, for every brand, unless a project's notes say otherwise. Add new rules here when the person gives them.

## Music

- **Use the person's own BGM.** The tracks are in `D:\Audio\Video Use\`, one folder per mood: Inspirational, Somber, Thoughtful, Uplifting. They are in the library as `kind: music` with tag `video-use` and the folder's mood (`lib_search` with `kind: music`, `mood: somber`). Prefer these over other library music.
- **Swap the track when the topic or mood changes.** Give each section of the script a mood, and start a new track from that mood's folder where the section starts. Crossfade over about 1.5 s, on a pause between lines, never mid-sentence. Don't swap more often than every 15 s or so; two sections in a row with the same mood and topic keep one track.
- **Keep the bed low.** The voice must sit well clear of the music. Level each track first (the tracks range from about -14 to -19 LUFS), then put the bed about 20 LU under the voice while someone speaks, rising to about 12 LU under in pauses longer than a second. The first test cut's bed (about 12 LU under the voice the whole time) was too loud.
- Fade the music in over about 1.5 s at the start and out over 2–3 s at the end.

## Voice

- **One voice for the whole video.** Never generate lines with a voice description alone (VoiceStudio's design mode makes a slightly different voice on every call). Use a narrator cloned from a reference recording, the same one for every line.
- The person's own narrator, once made from their recording (see `docs/VOICESTUDIO.md`), is the default.

## Numbers on screen

- **Every number carries its unit** ("3 yrs", "5 years of pay"), including labels on stacks, bars and charts. A bare "3.5" next to a stack of blocks was read as "3.5 houses".
- What the narration says and what the screen shows must match. If the hook says "about three" and "about five", the data section uses the same basis and shows those same numbers.

## Shots

- **Mix shot types; don't lock the camera off shot after shot.** Use three kinds:
  - **Operator shots:** a camera person on the ground, slowly panning or turning to follow something, with small natural sway. Most scene shots.
  - **Drone shots:** high and moving: a slow rise, flyover or orbit. For establishing a place and for scale (many houses, a whole street, a city).
  - **Infographic shots:** a 2D chart or graph in the brand's look (paper and ink, brand red for the highlighted value), animated in. Use one whenever the narration compares numbers across time or places.
- No more than two shots in a row of the same kind.
- Movement is slow and motivated: it follows the subject or reveals the next thing. No random spinning.

## Loudness

- Finish at the format's target from `library/formats/formats.yaml` (-14 LUFS for shorts and long videos, true peak under -1 dB).
