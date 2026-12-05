# Usability test plan for the web UI

Goal: find where a designer or video editor who has never used a terminal gets stuck. Run it with 3 to 5 people. Do not explain anything first; say only the task, then watch and write down where they pause, misread a label or click the wrong thing. Do not help for 60 seconds.

Setup: a fresh install (`install.ps1`), the "antro studio" desktop shortcut, a library with a few tracks, one idea card and one video waiting at Review.

## Tasks

1. **Open the studio and say what it wants from you.** Pass: they double-click the shortcut and name the waiting item from Home without help.
2. **Start a new short video about a topic you pick.** Pass: they reach the video page in under a minute and say which channel they chose and why.
3. **Read the script, change one line, save.** Pass: they find the Script tab, edit, press "Save my changes", and say whether it saved.
4. **Watch the video and send it back asking for a faster opening.** Pass: they use "Send back with a note" and pick Edit or Script without being told which.
5. **Find a calm piece of music and hear it.** Pass: they use Library, search or filter, and press play.
6. **Describe your channel.** Pass: they find "What is each channel about?" in Settings, fill in the first three boxes, and say what the helper will use it for.
7. **Say whether everything is set up.** Pass: they open Settings and name the one thing still missing.

## What to record per task

- Done alone, done with a hint, or failed.
- Words they used for things (compare with our labels in `web/words.ts`).
- Any label they misread. Change the label, not the person.

## Rules for fixes

Fix labels and order first, then layout. Anything that needs a sentence of explanation gets a clearer name or an inline hint instead. Re-test the failed tasks with two new people.

## Ideas tab (S7b)

- Task: "Your helper added some ideas. Keep two you like and drop one." Success: uses Keep and Drop on cards without help.
- Task: "You liked this idea and want more like it." Success: finds "More like this" on the card.
- Task: "Ask your helper for new ideas." Success: opens "Ask my helper for ideas", copies the text, understands it goes into Claude.
- Task: "Turn the idea you like best into a video." Success: presses "Make a video" and lands on the new video.

## Script options (S7c)

- Task: "Your helper wrote three scripts for this video. Pick the one you like best." Success: compares the cards and presses "Use this one" without help.
- Task: "Change one line in option 2, then use it." Success: finds "Edit first".
- Task: "Which version needs the least new filming?" Success: reads the "new shots to film" badge.
- Task: "Ask your helper for script options." Success: copies the text and understands it goes into Claude.

## What's working (S7d)

- Task: "Find out what is trending for your channel." Success: opens Ideas > What's working, understands the page is empty until the helper researches, and finds "Ask my helper to research".
- Task: "Which topic is hottest right now?" Success: reads the heat bars without help.
- Task: "Where does this claim come from?" Success: presses a source number and lands on the source.
- Task: "Keep one of the videos it found as a reference." Success: presses "Save as reference" and later finds it under References.

## Home board and posters (V2)

- Task: "Something is waiting for you. Approve it." Success: finds the card in "Needs you" and presses Approve without opening it.
- Task: "That video needs a change. Send it back and say what." Success: presses Send back, types a note, sends.
- Task: "Which video is your helper working on right now?" Success: reads the "Helper is working" label on the board.
- Task: "Find last week's short." Success: recognises it from its poster in Videos, or switches to Table.

## Video page and simple edits (V3)

- Task: "Is this video good?" Success: reads the score ring, check chips and loudness marker without opening anything.
- Task: "The second scene is boring. Remove it." Success: finds Drop on the shot card, sees the preview update, notices Undo.
- Task: "Swap two scenes." Success: uses the up or down arrow on a shot card.
- Task: "A caption has a typo and shows too late." Success: clicks the caption on the timeline, fixes the text, nudges the time.
- Task: "The music is too loud over your voice." Success: clicks the Music bar and lowers the slider.
- Task: "That whoosh sound is in the wrong place." Success: clicks the diamond, nudges it or deletes it.
- Task: "You want to edit without helpers interfering." Success: understands the banner and presses "I'll do it myself".

## Library, references and taste pictures (V4)

- Task: "Find a calm track for a cozy video." Success: filters by a mood chip in Library, hovers the waveform tiles to hear them, opens one.
- Task: "Which footage clip is the one with the blue sky?" Success: recognises it from its thumbnail without opening files.
- Task: "What kinds of videos do you like?" Success: scans the style groups on References by their frame strips and opens one video.
- Task: "Is the judge doing a good job for you?" Success: reads the ring and the trend line on Taste and understands amber means "worth reviewing".
- Task: "What did you choose last time and what did you pass over?" Success: reads the Passed over / You chose pair.
