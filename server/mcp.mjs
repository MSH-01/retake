import { mkdir } from 'node:fs/promises'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import * as z from 'zod/v4'
import { createHandoff, workable } from './handoff.mjs'
import { notedScenes, watchConfig } from './config.mjs'
import { message } from './store.mjs'

const INSTRUCTIONS = `retake is a video editing studio where every clip is a React component. The user pins notes to moments in a scene, then presses Start agent to hand them to you.

Work through notes like this:
1. Call watch_notes. It waits until the user presses Start agent, then returns the notes to work on.
2. For each note: acknowledge it, make the change in the source, check it with frame, then resolve it with a version name.
3. When the batch is done, call watch_notes again so the next press reaches you.

If the user asks you to watch their notes, start at step 1. If they ask you to do or check the notes now, use list_notes and start straight away rather than waiting for the button.

Aim to resolve every note. The changed animation is the answer, so do not write in the threads: no progress updates, no confirmations, no summaries of what you did. When a note is ambiguous, pick the most sensible reading, make the change and resolve it; the user can compare versions and reopen it. Use reply only when you cannot make any reasonable change without an answer, and dismiss only when a note cannot or should not be acted on.

A <channel source="retake"> event means the user pressed Start agent: call watch_notes to collect the notes.`

export async function serveMcp({ config, store }) {
  const handoff = createHandoff(config.root)
  watchConfig(config)

  const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`
  const signed = (ms) => `${ms < 0 ? '-' : '+'}${(Math.abs(ms) / 1000).toFixed(2)}s`

  async function studioUrl() {
    const info = await store.readInfo()
    if (!info?.url) return null
    try {
      const response = await fetch(`${info.url}/__retake/scenes`, { signal: AbortSignal.timeout(1500) })
      return response.ok ? info.url : null
    } catch {
      return null
    }
  }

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

  async function screenshot({ scene, at, layout }) {
    const url = await studioUrl()
    if (!url) throw new Error('The studio is not running. Start it with `retake` in the project.')
    const widths = config.scenes.get(scene)?.widths ?? {}
    const width = widths[layout] ?? Object.values(widths)[0] ?? 880
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({ executablePath: config.chrome })
    try {
      const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 2 })
      await page.goto(`${url}/?embed=${scene}&layout=${layout}&still=0&seek=${Math.round(at)}`, { waitUntil: 'load' })
      await page.waitForSelector('html[data-seeked]', { timeout: 60000 })
      const shot = await page.locator('#scene').screenshot()
      return shot.toString('base64')
    } finally {
      await browser.close()
    }
  }

  const server = new McpServer({ name: 'retake', version: '0.1.0' }, { instructions: INSTRUCTIONS, capabilities: { experimental: { 'claude/channel': {} } } })

  server.registerTool(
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

  server.registerTool(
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

  server.registerTool(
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

  server.registerTool(
    'acknowledge',
    { description: 'Mark a note as seen, before working on it. The studio shows it as in progress.', inputSchema: z.object(byId) },
    async ({ id, scene }) => {
      const note = await store.findNote(id, scene)
      return json(describe(await store.changeNote(note.scene, id, () => ({ status: 'acknowledged' })), await studioUrl()))
    },
  )

  server.registerTool(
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

  server.registerTool(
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

  server.registerTool(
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

  server.registerTool(
    'frame',
    {
      description: 'Screenshot the demo at the exact frame a note is pinned to, or at any time in a scene. Needs the studio running (retake). Use it to check your own changes before resolving.',
      inputSchema: z.object({
        id: z.string().optional().describe('A note id; its scene, time and width are used'),
        scene: z.string().optional(),
        at_ms: z.number().min(0).optional().describe('Time from the loop start, when no id is given'),
        layout: z.string().optional().describe('A width name from the scene, such as desktop'),
      }),
    },
    async ({ id, scene, at_ms, layout }) => {
      const target = id ? await store.findNote(id, scene) : { scene, at: at_ms ?? 0, layout: layout ?? Object.keys(config.scenes.get(scene)?.widths ?? { desktop: 0 })[0] }
      if (!target.scene) throw new Error('Give a note id, or a scene and at_ms')
      const data = await screenshot({ scene: target.scene, at: target.at, layout: layout ?? target.layout })
      return {
        content: [
          { type: 'image', data, mimeType: 'image/png' },
          { type: 'text', text: `${target.scene} at ${seconds(target.at)} (${layout ?? target.layout})` },
        ],
      }
    },
  )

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
  await server.connect(new StdioServerTransport())
  const requests = handoff.watch((file) => {
    if (file.endsWith('.request')) announce(file.slice(0, -'.request'.length))
  })
  requests.unref()
}


export async function serveIdle(cwd) {
  const server = new McpServer({ name: 'retake', version: '0.1.0' })
  server.registerTool(
    'scenes',
    {
      description: 'List the animation scenes retake can review in this project. This folder has no retake.config.json, so there is nothing to review here.',
      inputSchema: z.object({}),
    },
    async () => ({
      content: [{ type: 'text', text: `No retake project here: there is no retake.config.json in ${cwd} or above. Run \`retake init\` in the project to set one up.` }],
    }),
  )
  await server.connect(new StdioServerTransport())
}
