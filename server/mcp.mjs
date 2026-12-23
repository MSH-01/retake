import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import * as z from 'zod/v4'
import { createHandoff, workable } from './handoff.mjs'
import { notedScenes, watchConfig } from './config.mjs'
import { message } from './store.mjs'
import { createStudio } from './studio.mjs'

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

// The skill file without its frontmatter
export const readGuide = () => readFileSync(new URL('../skills/retake/SKILL.md', import.meta.url), 'utf8').replace(/^---\n[\s\S]*?\n---\n+/, '')

const guideTool = {
  spec: {
    description: 'How to make a video with retake: setting up a project, writing scenes that work on its timeline, checking frames, exporting, and working through notes. Read it before creating or changing a scene.',
    inputSchema: z.object({}),
  },
  run: async () => ({ content: [{ type: 'text', text: readGuide() }] }),
}

const INSTRUCTIONS = `retake is a video editing studio where every clip is a React component. The user pins notes to moments in a scene, then presses Start agent to hand them to you.

To make a video, or to write or change a scene, call guide first. It also covers setting up a folder that has no retake.config.json, where guide is the only tool until there is one.

Work through notes like this:
1. Call watch_notes. It waits until the user presses Start agent, then returns the notes to work on.
2. For each note: acknowledge it, make the change in the source, check it with frame, then resolve it with a version name.
3. When the batch is done, call watch_notes again so the next press reaches you.

If the user asks you to watch their notes, start at step 1. If they ask you to do or check the notes now, use list_notes and start straight away rather than waiting for the button.

Aim to resolve every note. The changed animation is the answer, so do not write in the threads: no progress updates, no confirmations, no summaries of what you did. When a note is ambiguous, pick the most sensible reading, make the change and resolve it; the user can compare versions and reopen it. Use reply only when you cannot make any reasonable change without an answer, and dismiss only when a note cannot or should not be acted on.

A <channel source="retake"> event means the user pressed Start agent: call watch_notes to collect the notes.`

const serverInfo = { name: 'retake', version: VERSION }

/** The agent's tools for one project: `retake mcp` serves them, and `retake <tool>` runs one from a shell. */
export function createTools({ config, store }) {
  const tools = new Map([['guide', guideTool]])
  const tool = (name, spec, run) => tools.set(name, { spec, run })
  const handoff = createHandoff(config.root)
  const studio = createStudio({ config, store })
  const studioUrl = studio.url

  const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`
  const signed = (ms) => `${ms < 0 ? '-' : '+'}${(Math.abs(ms) / 1000).toFixed(2)}s`

  function describe(note, url) {
    return {
      id: note.id,
      scene: note.scene,
      layout: note.layout,
      ...(note.within ? { left_while_watching: note.within } : {}),
      time: seconds(note.at),
      moment: note.beat ? `${note.beat} ${signed(note.offset)}` : `${seconds(note.at)} from the loop start`,
      status: note.status,
      text: note.text,
      ...(note.target ? { element: note.target } : {}),
      thread: note.thread,
      created: note.created,
      updated: note.updated,
      ...(url ? { open: `${url}/?scene=${note.scene}&layout=${note.layout}&seek=${Math.round(note.at)}` } : {}),
    }
  }

  const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] })

  // Also wakes every few seconds, in case a file event is missed
  function waitForChange(ms, signal) {
    return new Promise((resolve) => {
      const watcher = handoff.watch(() => finish())
      const timer = setTimeout(finish, Math.min(ms, 5000))
      signal.addEventListener('abort', finish, { once: true })
      function finish() {
        clearTimeout(timer)
        watcher.close()
        signal.removeEventListener('abort', finish)
        resolve()
      }
    })
  }

  async function takeNotes(scenes) {
    const taken = []
    // A composition hands over several scenes at once; let every request land
    if (scenes.some(handoff.requested)) await new Promise((resolve) => setTimeout(resolve, 150))
    for (const scene of scenes) {
      if (!handoff.requested(scene) || !(await handoff.take(scene))) continue
      const notes = (await store.readNotes(scene)).filter(workable).sort((a, b) => a.at - b.at)
      taken.push(...notes.map((note) => ({ ...note, scene })))
    }
    return taken
  }

  tool(
    'scenes',
    {
      description: 'List the scenes retake knows about in this project (from retake.config.json): name, entry file, the widths it is reviewed at, its soundtrack (file, the track time scene 0 plays at, bpm and the track time of its first beat, all in seconds) when it has one, and how many notes are open on it. A scene with `clips` is a composition: it plays those scenes one after another (in and out trim a clip, in seconds), and has no file of its own. To change what happens in a clip, edit that scene; to change the order, the trims or the music, edit the composition in retake.config.json, which the studio reloads by itself. Notes left on a composition are kept on the clip they were left on.',
      inputSchema: z.object({}),
    },
    async () => {
      const notes = await store.allNotes()
      return json({
        scenes: [...config.scenes.values()].map((scene) => ({
          name: scene.name,
          title: scene.title,
          ...(scene.clips ? { clips: scene.clips.map((clip) => ({ scene: clip.scene, ...(clip.in ? { in: clip.in / 1000 } : {}), ...(clip.out === null ? {} : { out: clip.out / 1000 }) })) } : { entry: scene.entry }),
          widths: scene.widths,
          ...(scene.audio ? { audio: { file: scene.audio.file, start: scene.audio.start, bpm: scene.audio.bpm, downbeat: scene.audio.downbeat } } : {}),
          open: notes.filter((note) => notedScenes(config, scene.name).includes(note.scene) && (note.status === 'pending' || note.status === 'acknowledged')).length,
        })),
      })
    },
  )

  tool(
    'list_notes',
    {
      description: 'List review notes left on animation timelines. Each note is pinned to a moment in an animation (a named step plus an offset, or a time) and asks for a change at that moment. A note pinned to an element carries `element`: its selector, text, React component chain, source file and line, box, computed styles, and every animation or transition running on it and its ancestors at that moment, with keyframes, timing and progress.',
      inputSchema: z.object({
        scene: z.string().optional().describe('Only notes on this scene'),
        status: z.enum(['open', 'pending', 'acknowledged', 'resolved', 'dismissed', 'all']).optional().describe('open (default) is pending plus acknowledged'),
      }),
    },
    async ({ scene, status = 'open' }) => {
      const url = await studioUrl()
      const notes = (await store.allNotes())
        .filter((note) => !scene || notedScenes(config, scene).includes(note.scene))
        .filter((note) => status === 'all' || (status === 'open' ? note.status === 'pending' || note.status === 'acknowledged' : note.status === status))
        .sort((a, b) => a.scene.localeCompare(b.scene) || a.at - b.at)
      return json({ count: notes.length, notes: notes.map((note) => describe(note, url)) })
    },
  )

  tool(
    'watch_notes',
    {
      description: 'Wait for the user to press Start agent in the studio, then return the notes to work on as a batch. Returns at once if they already pressed it. While this is waiting, the studio shows that an agent is listening. Loop: watch, then acknowledge, change and resolve each note without writing in its thread, then watch again. A note that is already in progress was left unfinished: finish it.',
      inputSchema: z.object({
        scene: z.string().optional(),
        timeout_seconds: z.number().int().min(5).max(3600).optional().describe('Default 3600'),
      }),
    },
    async ({ scene, timeout_seconds = 3600 }, ctx) => {
      if (scene && !store.valid(scene)) throw new Error(`No scene named ${scene}`)
      const { signal } = ctx.mcpReq
      const deadline = Date.now() + timeout_seconds * 1000
      const only = scene ? notedScenes(config, scene) : null
      const stops = only ? only.map((name) => handoff.listen(name)) : [handoff.listen()]
      try {
        while (Date.now() < deadline && !signal.aborted) {
          const notes = await takeNotes(only ?? [...config.scenes.keys()])
          if (notes.length) {
            const url = await studioUrl()
            return json({ count: notes.length, notes: notes.map((note) => describe(note, url)) })
          }
          await waitForChange(deadline - Date.now(), signal)
        }
      } finally {
        for (const stop of stops) stop()
      }
      return json({ count: 0, notes: [], timedOut: true, next: 'Call watch_notes again to keep listening.' })
    },
  )

  const byId = { id: z.string().describe('The note id'), scene: z.string().optional() }

  tool(
    'acknowledge',
    { description: 'Mark a note as seen, before working on it. The studio shows it as in progress.', inputSchema: z.object(byId) },
    async ({ id, scene }) => {
      const note = await store.findNote(id, scene)
      return json(describe(await store.changeNote(note.scene, id, () => ({ status: 'acknowledged' })), await studioUrl()))
    },
  )

  tool(
    'reply',
    {
      description: 'Ask the user a question in a note thread. Only for when no reasonable change is possible without the answer: the note stays open and waits for them. Never use it to report progress or say what you did; resolve the note instead.',
      inputSchema: z.object({ ...byId, message: z.string().min(1) }),
    },
    async ({ id, scene, message: text }) => {
      const note = await store.findNote(id, scene)
      return json(describe(await store.changeNote(note.scene, id, (current) => ({ thread: [...current.thread, message('agent', text)] })), await studioUrl()))
    },
  )

  tool(
    'resolve',
    {
      description: 'Mark a note as done, once the change is in the source. This is how every note should end, and it needs no message. The studio keeps a version of the source for each note; `name` labels that version in its version list, so the user can tell attempts apart when comparing.',
      inputSchema: z.object({
        ...byId,
        summary: z.string().min(1).optional().describe('Leave out. Only for something the user must know and cannot see in the animation, such as a change that also affects another scene; it is added to the thread.'),
        name: z.string().min(1).max(48).describe('A name for the version this change made, 2 to 5 words saying what it is, such as "Eased morph, no spring" or "Rows staggered 120ms"'),
      }),
    },
    async ({ id, scene, summary, name }) => {
      const note = await store.findNote(id, scene)
      return json(describe(await store.changeNote(note.scene, id, (current) => ({ status: 'resolved', resolvedBy: 'agent', version: name.trim(), ...(summary ? { thread: [...current.thread, message('agent', summary)] } : {}) })), await studioUrl()))
    },
  )

  tool(
    'dismiss',
    {
      description: 'Close a note without changing anything, with the reason.',
      inputSchema: z.object({ ...byId, reason: z.string().min(1) }),
    },
    async ({ id, scene, reason }) => {
      const note = await store.findNote(id, scene)
      return json(describe(await store.changeNote(note.scene, id, (current) => ({ status: 'dismissed', thread: [...current.thread, message('agent', reason)] })), await studioUrl()))
    },
  )

  tool(
    'frame',
    {
      description: 'Screenshot a scene at the exact frame a note is pinned to, or at any time in a scene. Needs the studio running (retake). Use it to check your own changes before resolving.',
      inputSchema: z.object({
        id: z.string().optional().describe('A note id; its scene, time and width are used'),
        scene: z.string().optional(),
        at_ms: z.number().min(0).optional().describe('Milliseconds from the start of the scene or composition, when no id is given. Past the end gives the last frame and the length'),
        layout: z.string().optional().describe('A width name from the scene, such as desktop'),
      }),
    },
    async ({ id, scene, at_ms, layout }) => {
      const target = id ? await store.findNote(id, scene) : { scene, at: at_ms ?? 0 }
      if (!target.scene) throw new Error('Give a note id, or a scene and at_ms')
      const shot = await studio.frame({ scene: target.scene, at: target.at, layout: layout ?? target.layout })
      return {
        content: [
          { type: 'image', data: shot.data, mimeType: 'image/png' },
          { type: 'text', text: `${target.scene} at ${seconds(shot.at)} (${shot.layout})${shot.length === null ? '' : `, its last frame: it is ${seconds(shot.length)} long`}` },
        ],
      }
    },
  )

  tool(
    'export',
    {
      description: 'Render a scene to a file and return its path. Needs the studio running (retake), and ffmpeg for mp4 and gif. The user can also export from the studio, so use this when they ask you for the file.',
      inputSchema: z.object({
        scene: z.string(),
        format: z.enum(['mp4', 'gif', 'png']).optional().describe('Default mp4, with the soundtrack. png is one frame, at at_ms'),
        scale: z.number().int().min(1).max(3).optional().describe('Pixels per CSS pixel. Default 2, which keeps slow-moving text smooth. An mp4 drops to the largest that keeps both sides within 4096px, so it plays everywhere'),
        fps: z.union([z.literal(60), z.literal(30)]).optional().describe('For mp4. Default 60'),
        at_ms: z.number().min(0).max(180000).optional().describe('The frame to save, for png'),
        layout: z.string().optional().describe('A width name from the scene. Default is its first'),
      }),
    },
    async ({ scene, format = 'mp4', scale = 2, fps = 60, at_ms, layout }, ctx) => {
      const job = await studio.export({ scene, layout, format, scale, fps, at: at_ms ?? 0, signal: ctx.mcpReq.signal })
      return json({ file: join(config.root, job.path), scene, layout: job.layout, format })
    },
  )

  return { tools, handoff }
}

async function serveProject(server, { config, store }) {
  const { tools, handoff } = createTools({ config, store })
  watchConfig(config)
  for (const [name, { spec, run }] of tools) if (name !== 'guide') server.registerTool(name, spec, run)

  // Wakes an idle Claude Code session that loaded retake as a channel. Others ignore it, and the request waits for the next watch_notes.
  const announced = new Map([...config.scenes.keys()].map((scene) => [scene, handoff.requested(scene)]))
  const announce = (scene) => {
    const at = handoff.requested(scene)
    if (!at || announced.get(scene) === at) return
    announced.set(scene, at)
    setTimeout(() => {
      if (handoff.requested(scene) !== at) return
      server.server
        .notification({ method: 'notifications/claude/channel', params: { content: 'The user pressed Start agent in the retake studio. Call watch_notes to collect the notes and work through them.', meta: { scene } } })
        .catch(() => {})
    }, 1000)
  }

  await mkdir(store.notesDir, { recursive: true })
  const requests = handoff.watch((file) => {
    if (file.endsWith('.request')) announce(file.slice(0, -'.request'.length))
  })
  requests.unref()
}

/** Serves the project around this folder. Without one it offers only `guide`, and adds the rest when one is set up. */
export async function serveMcp(openProject) {
  const server = new McpServer(serverInfo, { instructions: INSTRUCTIONS, capabilities: { experimental: { 'claude/channel': {} } } })
  server.registerTool('guide', guideTool.spec, guideTool.run)
  let problem = null
  const open = async () => {
    try {
      const project = await openProject()
      if (project) await serveProject(server, project)
      return Boolean(project)
    } catch (error) {
      // Such as a config that is half written; it gets read again
      if (error.message !== problem) console.error(`[retake] ${error.message}`)
      problem = error.message
      return false
    }
  }
  const retry = () => setTimeout(async () => { if (!(await open())) retry() }, 1000).unref()
  const opened = await open()
  await server.connect(new StdioServerTransport())
  if (!opened) retry()
}
