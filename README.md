<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
  <img src="docs/logo.svg" alt="Retake" width="274">
</picture>

**Video editing studio for you and your agent.**

![The Retake studio in dark mode: a product launch video paused at 12.73s in its Reveal clip, with a note pinned to a chart, clips, beats, notes and the soundtrack on the timeline, and the list of notes in the side panel](docs/studio.png)

Retake is for making videos like product launches and demos, where every clip is a React component instead of footage. You get a timeline, clips you can stitch into one video, a soundtrack, versions, and export to MP4 or GIF. Your coding agent does the edits.

1. **Scrub** to the frame that looks wrong.
2. **Click** the element and say what should change. Leave as many notes as you like.
3. **Press Start agent.** It gets each note with the exact moment, the element, its source file and line, and the animations running on it. It makes the change, checks the frame and resolves the note.
4. **Compare** the new version with the old one, then export.

## Start with your agent

Open Claude Code, Codex or another coding agent in your project, or in an empty folder, and paste this:

```text
Read https://raw.githubusercontent.com/MSH-01/retake/main/skills/retake/SKILL.md and follow it to set up Retake here. Then make me a short launch video for this project.
```

It installs Retake, opens the studio, writes the first scenes and checks its own frames. You watch at http://127.0.0.1:4300 and leave notes.

To have your agent know Retake in every project, add the same file as a skill:

```sh
npx skills add MSH-01/retake
```

## Or set it up yourself

You need Node 20.19 or later and Chrome. Exporting video also needs [ffmpeg](https://ffmpeg.org).

```sh
npm install -g retake-studio
cd your-project           # or an empty folder
retake init               # a starter scene, or: retake init src/Hero.tsx
retake connect            # adds Retake to Claude Code and Codex
retake                    # opens the studio
```

Press Space to play, or C to leave a comment. Then open your agent in the same folder and say "watch my retake notes". It waits until you press Start agent, works through the notes, and goes back to waiting.

A scene is a file whose default export is a React component that animates, with CSS, the Web Animations API or `requestAnimationFrame`. It runs with your project's own React, and usually needs no changes to the component.

For another MCP client, add `retake mcp` as a stdio server. Every tool it offers also works from a shell; `retake help` lists them.

## What's in the studio

- **Notes** pinned to an element or a moment. They sit on named steps, so they stay in the right place when you retime the animation.
- **Tuning** for durations, delays, curves and springs, live in the preview. Your agent writes the values you settle on into the source.
- **Versions** of every change, whether you or your agent made it. Press `'` to flip between two.
- **Compositions** that play several scenes back to back as one video, each still editable on its own.
- **A soundtrack** with its waveform and beat grid on the timeline.
- **Export** to MP4 at up to 60 fps or GIF, at up to 3× size, with no dropped frames, or save any frame as a PNG.

The [guide](docs/guide.md) covers all of it, with the keyboard shortcuts, every config option and how it works.

## Good to know

Retake is early, and things will change. A few limits to know before you start:

- It edits animations made in code. You can't import video files and cut them.
- A video can be at most 3 minutes long.
- Anything that runs on its own clock, such as `<video>` or Lottie's player, won't follow the timeline yet.
- It runs on your machine only, and has no login.

The [full list](docs/guide.md#limits) is in the guide.

## Contributing

Bugs and ideas are welcome in [issues](https://github.com/MSH-01/retake/issues). To work on Retake itself:

```sh
npm install
npm run dev        # the studio, on the example scenes
npm run typecheck
npm test           # installs a packed copy and makes a video with it
```

[`CONTEXT.md`](CONTEXT.md) maps the code.

## License

[Apache 2.0](LICENSE). `app/clock.ts` is adapted from [Stageshow](https://github.com/benjitaylor/skills/tree/main/stageshow), MIT, by Benji Taylor; see [NOTICE](NOTICE). The interface icons are [Nucleo](https://nucleoapp.com)'s, under their own license, and aren't covered by Apache 2.0.
