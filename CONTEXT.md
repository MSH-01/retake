# Context

- `bin/retake.mjs`: the CLI. Any command it doesn't know itself is looked up among the agent's tools, with flags as their options. Starts Vite with `app/` as root and the project's scenes, aliases and React. `retake mcp` outside a retake project offers only `guide`, and adds the other tools when a config appears, so it can be registered at user scope.
- `server/config.mjs`: finds `retake.config.json` by walking up from the working folder, and finds Chrome.
- `server/store.mjs`: notes in `.retake/notes/<scene>.json`, shared by the dev server and the MCP server, which are separate processes.
- `server/plugin.mjs`: the dev-server plugin. The notes API, the timeline cache, stills, and an SSE stream that tells the studio when the notes file changes.
- `server/handoff.mjs`: the Start agent button. The studio writes `<scene>.request` in the cache folder; a waiting `watch_notes` claims it by renaming it, so one session gets each request. Listening sessions each keep a `<pid>.listener` file.
- `server/agents.mjs`: the Connect buttons (`app/connect.tsx`). Finds Claude Code and Codex on the PATH and registers `retake mcp` by running their own `mcp add`.
- `server/export.mjs`: renders a scene to MP4 or GIF by stepping the virtual clock in headless Chrome and piping frames to ffmpeg. Files go to `.retake/exports`.
- `server/proxy.mjs`: records the stills for scrubbing, and for playing scenes too heavy to run live, in headless Chrome. One set per version of the source; the scene last opened renders first.
- `server/timeline.mjs`: reads timelines that take the studio's tab more than 1.5s, in headless Chrome: a rough pass (`rough=1`, 200ms steps) and then the exact one. Keeps all timelines on disk with the hashes of their source files.
- `launchChrome` in `server/config.mjs`: the only way to start headless Chrome. Its flags put WebGL on the GPU (tens of times faster) and keep 2D canvases off it (also faster). `RETAKE_GPU=0` turns the GPU off.
- `app/tune.ts`: groups a pin's motions and builds the override rules that tune them, keeping each element's other transitions as they were; also generates spring curves as CSS `linear()`.
- `app/dials.tsx`: the Tune tab: the picked element's dials (sliders, the curve editor, Play) and the tray of changes waiting to be sent.
- `server/history.mjs`: versions of the whole project, as commits in Retake's own git repository (`.retake/history/git`, work tree = project root, follows the project's .gitignore, never touches the project's git), plus `index.json` for labels, names and notes. Records after edits settle (it watches the project folder itself, since Vite only sees loaded files), names a version after the note being worked on, and checks a version out with `read-tree --reset -u`, which restores deleted files and removes added ones. Histories from before git are converted once on start (old `index.json` kept as `index.json.before-git`).
- `server/source.mjs`: a Babel pass that stamps `data-retake-source="file:line:col"` on the project's own JSX elements.
- `server/mcp.mjs`: the agent's tools, served over MCP and run from the shell, and the instructions every connected agent gets: work in batches, resolve notes, don't write in threads.
- `server/studio.mjs`: how those tools reach the running studio, for frames and exports.
- `skills/retake/SKILL.md`: what agents are told about making videos. The README links to it, and `retake guide` and the `guide` tool print it, so it is the one place to change.
- `starter/`: the scene `retake init` writes.
- `test/smoke.mjs`: packs Retake, installs it and makes a video in an empty folder.
- `app/runtime.tsx`: runs one scene in an iframe on the virtual clock (`app/clock.ts`) and answers the studio's `retake:control` messages with `retake:status`.
- `app/sequence.tsx`: plays a composition's clips in turn inside one runtime. It renders only the current clip, and decides when to cut. Looking for a clip's end and running up to its `in` use clock time that `skip` takes back out of the composition's position.
- `app/inspect.ts`: comment mode's element capture: selector, React component chain, source, box, styles and running animations.
- `app/soundtrack.tsx`: a scene's soundtrack: plays it in step with the reported position, decodes its peaks, and draws the waveform and beat grid lane on the timeline. The server streams the file from `/__retake/audio` with range requests.
- `app/viewer.tsx`, `app/studio.tsx`, `app/editor.css`: the studio UI.
- `src/index.js`: `mark`, `loop`, `end`, the API scenes import as `retake-studio`. The studio also resolves `retake` and `cue`, its old names.
- `examples/title`: CSS animations only, ending when it goes quiet. `dinner` in `retake.config.json` is a composition of it and `split`.
- `examples/split`: plain React with CSS transitions, timers, requestAnimationFrame, `mark()` and `loop()`.

## Gotchas

- A composition has no notes file. Its notes are stored on its clips' scenes, in the clip's own time, and `notedScenes` in `server/config.mjs` expands it wherever notes or the agent are involved.
- Vite's client keeps its socket alive with `setInterval`. If that lands on the virtual clock the scene never goes quiet, so its length can't be found. `server/plugin.mjs` gives the client the real timers.
- Export frames come from `Page.captureScreenshot`, whose `clip.scale` must be the export scale. With `scale: 1` Chrome still renders at the context's `deviceScaleFactor` but returns CSS-pixel frames, so every export came out at 1×.
- Chrome snaps glyph positions to a quarter of a device pixel. Slow motion on text, such as a camera push, then moves in visible steps at 1× while the shapes around it move smoothly. Rendering at 2× or 3× is the fix. `text-rendering: geometricPrecision`, a tiny rotation, and a `will-change` layer drawn at 4× and scaled down were all tried and don't remove it.
