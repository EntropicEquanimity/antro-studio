# Subagent briefs for video-research

Run these on Sonnet (`model: sonnet`), in the background, all in one message. Fill in every `<...>`. Each subagent sees only its brief.

## Brief 1: the current conversation

```
Today is <date>. I'm researching a YouTube explainer about <topic>, for <audience>. Find what people are arguing about on this topic right now. Prefer the last 12 months; 2–3 years is the most.

Find:
1. <any event the person named, e.g. "what the US vice president said recently">: the date, an exact quote under 25 words, and the reaction.
2. Recent statements from politicians, executives, commentators or viral posts on each side of <the debate>.
3. Recent policy moments that people argued about.
4. Recent trends or survey data from <the group most affected>.

For each item give a one-line fact, the date, a quote if there is one, the URL, and [primary] if you read it at the original or [secondary] if it comes from a report. Flag anything you couldn't confirm. Use WebSearch (standard first, extended for very recent events). Under 900 words.
```

## Brief 2: each side's strongest case

```
Today is <date>. For a video on <topic>, find the strongest true argument and the data behind it for each side: <side A> and <side B>. Include data that cuts against <the video's working angle>.

For each fact give one line, the number with its unit and year, the URL, and a [primary], [secondary] or [disputed] tag. Under 800 words.
```

## Brief 3: the spread behind the averages

```
Today is <date>. A video on <topic> uses these headline numbers: <list>. For each one, find:
1. The expensive end: where it is, the number, and why.
2. The cheap end: where it is, the number, and why. Also what the cheap option really costs (commute, jobs, safety, distance) and whether it is staying cheap.
3. Any concrete example a viewer could see on screen (a listing search, a calculator, a map).

For each fact give one line, the number with its unit and year, the URL, and its tag. Say which facts you could not find instead of estimating them. Under 1,000 words.
```
