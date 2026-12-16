---
name: retake
description: Make videos in code with Retake, a local video editing studio where every clip is a React component. Use when the user wants a product launch video, demo, intro or any animated clip, asks to set up or use Retake, has a retake.config.json, or asks you to work on their Retake notes.
---

# Making videos with Retake

You write React components that animate. Retake puts them on a timeline the user can scrub, comment on and export to MP4, and hands you their comments with the exact frame, element and source line. You write and fix; they watch and point.

## Set up

Skip what is already done.

1. `retake --version`. If it is missing: `npm install -g retake-studio` (Node 20.19 or later). The npm package called `retake` is something else.
2. Work in the folder your session is open in. If neither it nor a parent has a `retake.config.json`, run `retake init` to get a starter scene, or `retake init src/Hero.tsx` to use a component that exists. Delete the starter and its entry once you have scenes of your own. An empty folder is fine: Retake brings its own React.
3. If init reports Chrome or ffmpeg missing, tell the user and ask before installing. Frames and exports need Chrome; MP4 and GIF also need ffmpeg.
4. Start `retake` in the background. It keeps running and prints its address, normally http://127.0.0.1:4300 or the next free port. Leave it running when you finish; stopping the process stops it. Give the user that link now, so they can watch it take shape: edits show up as you save.
5. `retake connect` adds Retake's MCP server to Claude Code and Codex. This changes the user's agent settings, so ask first. It loads in new sessions. Until then use the same tools from the shell; `retake help` lists them.

## Plan, then write

If the user hasn't said, ask in one message what the video is for and the one thing a viewer should remember. Then pick a size and length yourself: 1280 × 720 and 10 to 30 seconds suits most. Look in the project for the real product: its components, colours, fonts, copy and logo. Use those rather than inventing a lookalike, and don't make up figures, quotes or customers. Example content inside a demo, such as a sample bill, is fine.

Split anything over about 8 seconds into scenes and play them as a composition. Each scene can then be reviewed and changed alone.

```json
{
  "scenes": {
    "launch": { "title": "Launch video", "clips": ["hook", "demo", { "scene": "outro", "out": 3 }] },
    "hook": { "entry": "src/Hook.tsx", "widths": { "desktop": 1280 } },
    "demo": { "entry": "src/Demo.tsx", "widths": { "desktop": 1280 } },
    "outro": { "entry": "src/Outro.tsx", "widths": { "desktop": 1280 } }
  },
  "alias": { "@": "src" }
}
```

- Names are lowercase letters, digits and dashes. `in` and `out` trim a clip, in seconds.
- `widths` sets the width of the frame. The height is whatever your component's outer element is, so give it a fixed one.
- Clips in a composition need the same `widths` and should have the same height. Cuts are hard: something that moves across a cut belongs in one scene.
- A soundtrack goes on the composition: `"audio": { "src": "audio/track.mp3", "bpm": 120, "downbeat": 0.45, "fadeOut": 1 }`. With a tempo, land your steps on the beat.
- The studio reloads scenes when this file changes. `alias` needs a restart.

## Write a scene

The default export is a component that plays by itself when it mounts.

```tsx
import { useEffect, useState } from 'react'
import { end, mark } from 'retake-studio'
import './Hook.css'

const STEPS: [number, string][] = [[0, 'title'], [1800, 'product'], [4200, 'result']]
const LENGTH = 7000

export default function Hook() {
  const [step, setStep] = useState('title')
  useEffect(() => {
    const timers = STEPS.map(([at, name]) => setTimeout(() => { mark(name); setStep(name) }, at))
    timers.push(setTimeout(end, LENGTH))
    return () => timers.forEach(clearTimeout)
  }, [])
  return <div className="hook" data-step={step}>…</div>
}
```

- `mark(name)` names the step that starts now. Name every step: notes are pinned to steps, so they survive retiming.
- `end()` finishes the scene. Call it a second or so after the last movement to hold the final frame. Without it, a scene ends the moment nothing is moving.
- For something that repeats, call `loop()` as it starts over instead.
- These come from `retake-studio` without installing it in the project. Install it as a dependency only if the project's own build includes the scene too.

Retake runs the scene on its own clock, so any frame can be reached exactly. That works for CSS animations and transitions, the Web Animations API, `setTimeout`, `requestAnimationFrame`, `Date` and `performance.now`, and libraries built on them. So:

- **Nothing on its own clock.** No `<video>`, animated GIFs, Lottie's player or WebGL that keeps time. Rebuild the movement in code.
- **The same every time.** A scene is played many times over. No `Math.random()` without a fixed seed, and no live data.
- **Nothing that needs a user.** No hover, click or scroll triggers. Draw a cursor and move it.
- **Local files.** Import images and fonts from the project, so a frame never waits on the network.
- **Sizes in pixels.** The frame is not the window, so `vh` and `position: fixed` won't fit it.
- **Keep class names distinct.** Clips in a composition share one page.
- **Always ends.** An `infinite` animation never stops, so a scene with one needs `end()` or `loop()`. The limit is 3 minutes.

## Make it good

- One idea on screen at a time. Let each line of text be read twice before it goes.
- On a 1280-wide frame, keep text at 28px or more. Show the part of the product that matters, large, not the whole window.
- Something should happen within the first second, and something new every second or two after.
- Move with `transform` and `opacity`. Most moves want 400 to 800ms and an ease-out such as `cubic-bezier(.2, .8, .2, 1)`. Stagger related items by 40 to 100ms.
- Pick one or two kinds of movement and reuse them. End on a held frame that says the one thing.

## Check your work

Look at it before the user does. With the studio running:

```sh
retake frame --scene hook --at_ms 2400     # prints the path of a PNG; open that file
retake frame --scene launch --at_ms 999999 # the last frame, and how long it is
```

On a composition, the time counts from the start of the whole video.

Or call the `frame` tool. Check each step just after it starts, in the middle of a move, and the last frame. Look for clipped or overlapping text, empty frames and things that jump. The very first frame is often used as the thumbnail, so have something on it. Then tell the user it is ready, with the link, and how to ask for changes: press C, click what looks wrong, say what to change, then press Start agent.

## Work through notes

When the user asks you to watch their notes:

1. `watch_notes` waits for them to press Start agent, then returns the notes. From a shell, run `retake watch_notes` in the background, because it can wait an hour.
2. For each note: `acknowledge` it, change the source, check `frame` with the note's id, then `resolve` it with a 2 to 5 word name for the version, such as "Rows staggered 120ms".
3. Watch again.

Each note gives the moment, the element, its file and line and the animations running on it. Take it literally and change only what it asks for. Aim to resolve every note, and don't write in the threads: the new version is the answer. Use `reply` only when no sensible change is possible without an answer.

If they ask you to do the notes now, start from `list_notes` instead of waiting.

## Export

The user can press Export in the studio. When they ask you for the file:

```sh
retake export --scene launch --format mp4  # 60 fps at 2×; prints the path
```

It can take a few times the length of the video and prints nothing until it is done, so run it in the background. Files go in `.retake/exports`, a hidden folder: give the user the full path.

`--scale 3` gives 4K from a 1280 × 720 frame, `--format gif` a GIF, and `--format png --at_ms 2400` one frame. Don't edit scenes while it runs, because that stops it.

Everything else, such as tuning, versions and every config option, is in the full guide: https://github.com/MSH-01/retake/blob/main/docs/guide.md
