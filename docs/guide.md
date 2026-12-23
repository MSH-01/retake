# Retake guide

Everything beyond the [README](../README.md).

- [The studio](#the-studio)
- [The agent](#the-agent)
- [retake.config.json](#retakeconfigjson)
- [Timelines](#timelines)
- [Compositions](#compositions)
- [How it works](#how-it-works)
- [Limits](#limits)

## The studio

| Key | |
|---|---|
| ⌘K or ⌘⇧P | Search scenes, actions, steps and notes, or type a time to go to it. Ctrl instead of ⌘ on Windows and Linux |
| Space | Play or pause |
| ← → | Step one frame; with Shift, one second |
| Home | Jump to the start |
| C | Comment mode: click an element in the paused frame to pin a note to it |
| T | Tune mode: click an element to dial its animations |
| N | A note on the whole moment |
| F | Fill the window with the preview; click it to play or pause |
| D | Darken everything but the preview |
| + / - | Zoom the timeline in or out; 0 fits it all. Pinching or ⌘-scrolling on it works too |
| G | Show or hide a grid over the preview; it isn't exported |
| Enter | Send; Shift+Enter for a new line |
| ⌘Enter | Start the agent on your notes, saving the one you're typing first. Ctrl instead of ⌘ on Windows and Linux |
| Esc | Leave comment mode, or go back from a clip to its composition |
| [ ] | Previous or next version |
| ' | Flip back to the version you were just on |

The studio has a light and a dark theme, under ⋯ above the preview. It follows your system until you pick one, and scenes look the same in both.

Notes sit on a named step plus an offset (`second +0.46s`) rather than a raw time, so they stay on the right moment when you retime the animation. Each note is a thread: reply to one to send it back, or reopen or resolve it yourself.

A note pinned to an element records:

- a selector, the element's text and its React component chain (`Flyer → Stage → LetlooseDemo`)
- its source file and line, stamped on your JSX at build time
- its box and key computed styles
- every CSS animation, transition and Web Animation running on it and its ancestors at that frame, with keyframes, timing and progress

### Starting the agent

Leave as many notes as you like, then press Start agent at the bottom of the Notes tab. Nothing is sent until you do. The Agents heading above the button tells you when an agent is listening, working, or needs an answer from you. If none is listening, the request waits, and the next agent you ask to "watch my retake notes" picks it up. Send to agent in the Tune tab starts it too.

### Exporting

Export in the top bar renders the scene at the current width to an MP4 (60 or 30 fps, with its soundtrack) or a GIF, at 1×, 2× or 3×. It steps the virtual clock, so no frame is dropped however slow the render, and it covers exactly one loop. Still, or the camera button above the preview, exports just the frame on screen, as a lossless PNG rendered fresh at that size: 3× is 4K for a 1280 × 720 scene. All of them export what you see, including tuning you haven't sent. Files are saved in `.retake/exports`. Videos and GIFs need [ffmpeg](https://ffmpeg.org) on your path. Exporting doesn't involve the agent.

Export at 2× or 3× when text moves slowly, such as during a camera push. Chrome places glyphs on a quarter-pixel grid while shapes move freely, so at 1× slow-moving text steps and looks shaky. At 2× or 3× the steps become too small to see, and you can scale the file down afterwards.

### Tuning

Press `T` (or Tune to the left of the preview) and click an element. The Tune tab lists every CSS rule that animates it, its contents or its parents, including rules that only apply in another state, such as `.row[data-new]`; the hover label shows how many there are before you click. Each rule gets duration, delay, and either a bezier curve you drag or a spring with a bounce. Changes apply to the scene straight away without touching your source, and hold through scrubbing and replays (the stills used for scrubbing are recorded again with your timing a moment after you stop changing it). Play it jumps to just before that motion and plays it.

Changes collect in a tray at the bottom of the Tune tab, across as many elements as you like, and survive a reload. Send to agent turns them into one note naming each rule, its file and the before and after values; your agent puts them in the source. Animations driven by JavaScript, such as a counter on `requestAnimationFrame`, still need a comment.

### Versions

Every change to the scene's source becomes a version, whether you made it or your agent did. Edits made while your agent works on a note fold into one version. When it resolves the note it names that version ("Eased morph, no spring"), and your note shows underneath, so two attempts at the same note are easy to tell apart. Rename any version from the list. Pick one from the version button in the top bar, or step through them with `[` and `]`, and press `'` to flip between two versions and compare them. A version is a snapshot of the whole project, minus what your `.gitignore` leaves out, kept in a git repository of Retake's own so your own git is never touched. Going to a version writes its files back to disk, including files since deleted and the scene list in `retake.config.json`, and removes files added after it, so whichever one you leave it on is the one you keep. History lives in `.retake/history`, and each version keeps its own recorded stills, so flipping back and forth stays scrubbable.

## The agent

Run `retake connect`, or press Connect next to your agent at the bottom of the notes panel. It runs the agent's own `mcp add` command, which registers Retake's MCP server for all your projects. Sessions that are already open need restarting.

To register it yourself:

```sh
claude mcp add -s user retake -- retake mcp
```

Or with Codex:

```sh
codex mcp add retake -- retake mcp
```

`watch_notes` waits for up to an hour, so in `~/.codex/config.toml` give the server (Connect does this for you) a longer limit on tool calls: `tool_timeout_sec = 3700` under `[mcp_servers.retake]`. Other MCP clients can run `retake mcp` as a stdio server.

In a folder without a `retake.config.json` it offers only `guide`, so it stays quiet in your other projects. Once `retake init` has run there, the rest appear without a restart.

| Tool | What it does |
|---|---|
| `guide` | How to set up a project, write scenes and check them: [the same file](../skills/retake/SKILL.md) the README gives your agent |
| `scenes` | The project's scenes and how many notes are open on each |
| `list_notes` | Notes, open by default, with their moment, element and thread |
| `watch_notes` | Waits for you to press Start agent, then returns the notes as a batch |
| `acknowledge` | Marks a note in progress |
| `reply` | Asks you a question in a note's thread, when it can't go on without an answer |
| `resolve` | Marks a note done, with a name for the version it made |
| `dismiss` | Closes a note without a change, with the reason |
| `frame` | Screenshots a scene at a note's moment or any time (needs `retake` running) |
| `export` | Renders a scene to MP4, GIF or PNG and returns the file's path (needs `retake` running) |

Each one also runs from a shell, with its options as flags, so an agent can use Retake before its MCP server has loaded: `retake frame --scene intro --at_ms 1200`. `retake help` lists them.

The loop is: watch, acknowledge, change, `frame` to check, resolve, watch again. Asking your agent to "watch my retake notes" is enough: it keeps listening for the button after each batch. The server tells it to resolve notes rather than write in their threads.

To have the button wake a Claude Code session that is sitting idle, start the session with Retake loaded as a [channel](https://code.claude.com/docs/en/channels), a research preview that needs this flag:

```sh
claude --dangerously-load-development-channels server:retake
```

## retake.config.json

```json
{
  "alias": { "@": "src" },
  "scenes": {
    "hero": {
      "entry": "src/components/Hero.tsx",
      "title": "Hero",
      "description": "Optional line under the scene picker.",
      "widths": { "desktop": 880, "phone": 358 },
      "audio": { "src": "audio/track.mp3", "start": 0, "bpm": 120, "downbeat": 0.45 }
    }
  }
}
```

- `scenes`: each scene's entry file, or just the path as a string. Names are lowercase letters, digits and dashes.
- `clips`: makes the scene a [composition](#compositions) of other scenes, in place of `entry`.
- `widths`: the widths to review it at; the first is the one it opens at, and clicking the size above the preview switches between them. Defaults to desktop 880 and phone 358.
- `audio`: a soundtrack that plays in step with the scene, or just the path as a string. `start` is the track time, in seconds, that plays at the scene's 0s; `bpm` and `downbeat` (the track time of a first beat) draw a beat grid, with bars every four beats, over the waveform under the timeline; `volume` is 0 to 1; `fadeOut` fades the track out over the scene's last that many seconds, in the studio and in exports. M mutes it. The `scenes` tool gives your agent the same numbers, so it can time steps to the beat.
- `alias`: import aliases the component uses, such as `@` → `src`.
- `chrome`: path to Chrome. Found automatically when Chrome or a Playwright browser is installed; `CHROME_PATH` also works.

Retake loads your scene with your project's own React, so it behaves as it does in your app. Notes are stored in `.retake/notes/<scene>.json`; commit them if you want the review history with the code. `retake init` adds a `.gitignore` that leaves out versions and exports. Scans and stills are cached in `node_modules/.cache/retake`.

## Timelines

A scene that plays by itself, on mount or as a loop, works as it is: Retake finds its length by running it until it loops or goes quiet, with no timers, frames or animations left.

Name the steps so notes survive retiming, and say where a loop restarts:

```tsx
import { mark, loop } from 'retake-studio'

mark('search')
mark('results')
loop()
```

They do nothing outside the studio. Inside it, `retake-studio` always resolves; if your app builds the same component, run `npm install retake-studio` in the project so its build can find the import too. The npm package called `retake` is a different project. `end()` marks a one-shot animation as finished. [Stageshow](https://github.com/benjitaylor/skills/tree/main/stageshow) scenes need none of this: Retake reads their steps and loops directly.

## Compositions

A composition plays several scenes back to back as one. Give it `clips` instead of an `entry`:

```json
{
  "scenes": {
    "launch": {
      "title": "Launch video",
      "clips": ["closeups", { "scene": "reveal", "in": 0.5, "out": 4 }, "outro"],
      "audio": "audio/track.mp3"
    },
    "closeups": "src/Closeups.tsx",
    "reveal": "src/Reveal.tsx",
    "outro": "src/Outro.tsx"
  }
}
```

It plays, scrubs and exports as one scene, with a Clips row above its steps. Double-click a clip to open that scene at the same moment, with everything a scene has; the breadcrumb or Esc takes you back to where you were. Tune opens the clip for you.

- A clip lasts until its scene loops, ends or goes quiet. `in` and `out` trim it, in seconds. A clip that never stops, or never moves, needs an `out`.
- Cuts are hard, and each clip starts from a fresh mount. Anything that moves across a cut has to live in one scene.
- A note left on a composition is kept on the clip it was left on, so it shows in both places. Start agent on a composition sends the notes of every clip in it.
- The soundtrack is the composition's own. A clip opened from it plays its part of that track.
- All clips must share at least one width. The composition is as tall as its first clip.
- Compositions can't contain other compositions.

The studio picks up changes to the scenes in `retake.config.json` as you save it. `alias` and `chrome` still need a restart.

## How it works

Retake runs your component in an iframe on a virtual clock. It takes over `performance.now`, `Date`, `requestAnimationFrame`, timers and CSS and Web Animations, so time only moves when Retake moves it. Every frame is exact and repeatable, which is what lets you scrub, step and screenshot any moment without changing the component.

The studio (`retake`) and the MCP server (`retake mcp`) are separate processes. They share the notes file in your repo, and a small handoff folder in `node_modules/.cache/retake` that carries the Start agent button.

```mermaid
sequenceDiagram
  participant S as Studio
  participant F as Scene iframe
  participant C as retake (Vite)
  participant N as .retake/notes
  participant M as retake mcp
  participant A as Agent
  S->>C: open scene
  C->>F: your component, from source
  F-->>S: steps and loop length
  S->>F: seek, hit-test an element
  F-->>S: element and its animations
  S->>C: POST note
  C->>N: write
  A->>M: watch_notes
  S->>C: Start agent
  C-->>M: request
  M->>N: read
  M-->>A: notes with element details
  A->>C: edits source, Vite hot-reloads
  A->>M: frame(id)
  M->>C: render that frame
  M-->>A: PNG
  A->>M: resolve(id, name)
  M->>N: write status
  N-->>C: file changed
  C-->>S: thread updates
```

## Limits

- A composition's clips share one page, so global CSS from one can reach another. Keep class names distinct. Stageshow scenes can't be clips yet, and tuning you haven't sent shows only in the clip itself.
- Animations triggered by the user (hover, click, scroll) have no timeline until something triggers them. Script the trigger inside the scene for now.
- Video, Lottie's own player, and WebGL that keeps its own clock are not virtualised yet. Pins on a canvas record a position only.
- A scene or composition can be at most 3 minutes long.
- A scene too heavy to run live plays from its render instead, at 30 frames a second, and the preview says so. The blue line on the timeline shows how much is rendered. Until that reaches the playhead, the scene plays as fast as it can. Exports are always full quality.
- Seeking backwards replays from the start. Retake hides it with parked copies of the scene and recorded stills, but very long scenes take longer to settle.
- Pins mark where you clicked; after a big layout change the marker can sit off its element until you re-pin.
- Versions need git installed. Large files in the project folder go into every version unless your `.gitignore` leaves them out.
- The studio is for local use: it listens on 127.0.0.1 and has no authentication.
