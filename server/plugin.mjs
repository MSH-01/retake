import { createReadStream, existsSync, statSync, watch } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { notedScenes, watchConfig } from './config.mjs'
import { message } from './store.mjs'
import { createProxies, proxyDir } from './proxy.mjs'
import { createHistory } from './history.mjs'
import { createTimelines } from './timeline.mjs'
import { createAgents } from './agents.mjs'
import { createHandoff, workable } from './handoff.mjs'
import { createExports, FORMATS, SCALES } from './export.mjs'

const SCENES = 'virtual:retake/scenes'
const EDITABLE = ['text', 'layout', 'beat', 'offset', 'at']

const AUDIO_TYPES = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.webm': 'audio/webm' }

const send = (res, status, body) => {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

async function bodyOf(req) {
  let body = ''
  for await (const chunk of req) body += chunk
  return body ? JSON.parse(body) : {}
}

export function retakePlugin({ config, store, skip = [] }) {
  const clients = new Set()
  let watcher = null
  let url = null
  const timers = new Map()
  const emit = (payload) => {
    for (const res of clients) res.write(`data: ${JSON.stringify(payload)}\n\n`)
  }
  const broadcast = (scene) => {
    clearTimeout(timers.get(scene))
    timers.set(scene, setTimeout(() => emit({ scene }), 60))
  }
  const scans = new Map()
  let scanRevision = 1
  const widthOf = (scene, layout) => config.scenes.get(scene)?.widths[layout]
  const proxies = createProxies({ root: config.root, chrome: config.chrome, widthOf, onProgress: (scene, layout, proxy) => emit({ proxy: { scene, layout, ...proxy } }) })
  let graph = null
  // The scene's own files, and those of its clips, that Vite has loaded so far
  const filesOf = (name) => {
    const { entry, clips } = config.scenes.get(name)
    const files = new Set()
    const visit = (module) => {
      if (!module?.file || files.has(module.file) || module.file.includes('/node_modules/') || !existsSync(module.file)) return
      files.add(module.file)
      for (const next of module.importedModules) visit(next)
    }
    for (const file of clips ? clips.map((clip) => config.scenes.get(clip.scene).entry) : [entry]) for (const module of graph?.getModulesByFile(file) ?? []) visit(module)
    return [...files]
  }
  const aboutScene = (name, layout) => {
    const { clips } = config.scenes.get(name)
    return JSON.stringify([widthOf(name, layout), clips ?? null, clips?.map((clip) => config.scenes.get(clip.scene).entry) ?? config.scenes.get(name).entry])
  }
  const keepScan = (scene, layout, scan, key = `${scene}:${layout}:`) => {
    scans.set(key, scan)
    if (Number.isFinite(scan.duration)) void timelines.save(scene, layout, scan, filesOf(scene), aboutScene(scene, layout)).catch(() => {})
  }
  const timelines = createTimelines({ root: config.root, launch: proxies.launch, widthOf, revision: () => scanRevision, keep: keepScan, emit })
  const history = createHistory({
    root: config.root,
    skip,
    labelOf: async () => {
      const recent = (note) => note.status === 'resolved' && note.resolvedBy === 'agent' && Date.now() - Date.parse(note.updated) < 15000
      const working = (await store.allNotes()).filter((note) => note.status === 'acknowledged' || recent(note)).sort((a, b) => b.updated.localeCompare(a.updated))[0]
      if (!working) return null
      const text = working.text.trim().split('\n')[0]
      return { id: working.id, label: text.length > 60 ? `${text.slice(0, 59)}…` : text, name: working.version }
    },
    onChange: () => emit({ history: true }),
  })
  const handoff = createHandoff(config.root)
  let agentWatcher = null
  let agentTimer = null
  const exporter = createExports({ root: config.root, chrome: config.chrome, scenes: config.scenes, onChange: (state) => emit({ export: state }) })
  const sceneList = () =>
    [...config.scenes.values()].map(({ name, title, description, entry, widths, audio, clips }) => ({
      name,
      title,
      description,
      entry: entry?.startsWith(config.root) ? entry.slice(config.root.length + 1) : entry,
      widths,
      clips,
      audio: audio ? { src: `/__retake/audio?scene=${name}`, start: audio.start, bpm: audio.bpm, downbeat: audio.downbeat, volume: audio.volume, fadeOut: audio.fadeOut } : null,
    }))

  const importOf = (name) => `import(${JSON.stringify(`/@fs${config.scenes.get(name).entry}`)})`
  const loaderOf = ({ name, clips }) => (clips ? `Promise.all([${clips.map((clip) => importOf(clip.scene)).join(', ')}])` : importOf(name))
  const revisionKey = async () => createHash('sha1').update(`${await history.key().catch(() => Date.now())}${JSON.stringify(sceneList())}`).digest('hex').slice(0, 16)
  let refreshes = 0
  const refreshScenes = () => {
    exporter.sourceChanged()
    scans.clear()
    scanRevision += 1
    timelines.invalidate()
    // Stills already recording stop now; the project's key, which can take a moment, says which ones to keep
    const turn = ++refreshes
    proxies.invalidate()
    void revisionKey().then((key) => { if (turn === refreshes) emit({ proxyStale: proxies.invalidate(key) }) })
  }

  return {
    name: 'retake',
    resolveId(id) {
      if (id === SCENES) return `\0${SCENES}`
    },
    load(id) {
      if (id !== `\0${SCENES}`) return
      const entries = [...config.scenes.values()].map((scene) => `  ${JSON.stringify(scene.name)}: () => ${loaderOf(scene)},`)
      return `export const scenes = ${JSON.stringify(sceneList())}\nexport const loaders = {\n${entries.join('\n')}\n}\n`
    },
    transform(code, id) {
      // Vite's client keeps its connection alive on a timer. It loads before a scene's clock is installed, so it can
      // hold on to the real timers; on the scene's clock, that timer makes a finished scene look busy for ever.
      if (/\/vite\/dist\/client\/client\.mjs$/.test(id.split('?')[0])) {
        const real = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map((name) => `const ${name} = globalThis.${name}.bind(globalThis);`)
        return { code: `${real.join(' ')} ${code}`, map: null }
      }
    },
    handleHotUpdate({ file }) {
      if (file.startsWith(store.notesDir) || /\.tmp$/.test(file) || skip.some((dir) => file.startsWith(dir))) return
      if (history.change(file)) emit({ history: true })
      refreshScenes()
    },
    configureServer(server) {
      graph = server.moduleGraph
      const stopConfig = watchConfig(config, () => {
        const scenes = server.moduleGraph.getModuleById(`\0${SCENES}`)
        if (scenes) server.moduleGraph.invalidateModule(scenes)
        refreshScenes()
        server.ws.send({ type: 'full-reload' })
      })
      const startWatch = () => {
        if (watcher || !existsSync(store.notesDir)) return
        watcher = watch(store.notesDir, (_, file) => {
          const match = file && String(file).match(/^([a-z0-9-]+)\.json$/)
          if (!match) return
          broadcast(match[1])
          if (store.valid(match[1])) void store.readNotes(match[1]).then((notes) => history.nameNotes(notes)).catch(() => {})
        })
      }
      startWatch()
      agentWatcher = handoff.watch(() => {
        clearTimeout(agentTimer)
        agentTimer = setTimeout(() => emit({ agent: true }), 60)
      })
      server.httpServer?.once('listening', () => {
        const address = server.httpServer.address()
        if (address && typeof address === 'object') {
          url = `http://127.0.0.1:${address.port}`
          void store.writeInfo({ url, pid: process.pid })
        }
      })
      server.httpServer?.once('close', () => {
        stopConfig()
        watcher?.close()
        agentWatcher?.close()
        history.close()
        exporter.cancel()
        void proxies.close()
      })

      server.middlewares.use('/__retake/scenes', (_req, res) => send(res, 200, { scenes: sceneList() }))

      server.middlewares.use('/__retake/audio', (req, res) => {
        const scene = new URL(req.url ?? '/', 'http://retake').searchParams.get('scene') ?? ''
        const file = config.scenes.get(scene)?.audio?.file
        if (!file || !existsSync(file)) return send(res, 404, { error: 'No audio for this scene' })
        const size = statSync(file).size
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
        const start = range?.[1] ? Number(range[1]) : range?.[2] ? Math.max(0, size - Number(range[2])) : 0
        const end = range?.[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
        if (range && start > end) {
          res.writeHead(416, { 'content-range': `bytes */${size}` })
          return res.end()
        }
        res.writeHead(range ? 206 : 200, {
          'content-type': AUDIO_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'content-length': end - start + 1,
          'accept-ranges': 'bytes',
          'cache-control': 'no-cache',
          ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
        })
        if (req.method === 'HEAD') return res.end()
        createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
      })

      server.middlewares.use('/__retake/scan', async (req, res) => {
        const params = new URL(req.url ?? '/', 'http://retake').searchParams
        const scene = params.get('scene') ?? ''
        const layout = params.get('layout') ?? ''
        if (!store.valid(scene) || !widthOf(scene, layout)) return send(res, 400, { error: 'Bad scene or layout' })
        const key = `${scene}:${layout}:${params.get('variant') ?? ''}`
        if (req.method === 'GET') {
          const revision = scanRevision
          if (!scans.has(key)) {
            const saved = await timelines.saved(scene, layout, aboutScene(scene, layout))
            if (revision === scanRevision && !scans.has(key) && saved) {
              if (!saved.fresh) return send(res, 200, { revision, scan: null, last: saved.scan, reading: timelines.reading(scene, layout) })
              scans.set(key, saved.scan)
              // Stopped before the exact one was read
              if (saved.scan.rough && url && config.chrome) timelines.start(url, scene, layout)
            }
          }
          return send(res, 200, { revision: scanRevision, scan: scans.get(key) ?? null, reading: timelines.reading(scene, layout) })
        }
        if (req.method === 'POST') {
          const body = await bodyOf(req).catch(() => ({}))
          // The tab gave up on a heavy scene
          if (body.read) {
            if (!url || !config.chrome) return send(res, 200, { reading: false })
            timelines.start(url, scene, layout)
            return send(res, 200, { reading: true })
          }
          if (body.revision === scanRevision && Number.isFinite(body.scan?.duration) && Array.isArray(body.scan?.beats)) keepScan(scene, layout, body.scan, key)
          return send(res, 200, { ok: true })
        }
        return send(res, 405, { error: 'Method not allowed' })
      })

      server.middlewares.use('/__retake/proxy', async (req, res) => {
        const params = new URL(req.url ?? '/', 'http://retake').searchParams
        const scene = params.get('scene') ?? ''
        const layout = params.get('layout') ?? ''
        if (!store.valid(scene) || !widthOf(scene, layout)) return send(res, 400, { error: 'Bad scene or layout' })
        if (params.has('frame')) {
          const revision = params.get('revision') ?? ''
          if (!/^[a-z0-9]+$/.test(revision)) return send(res, 400, { error: 'Bad revision' })
          const file = join(proxyDir(config.root, scene, layout, revision), String(Number(params.get('frame'))))
          if (!existsSync(file)) return send(res, 404, { error: 'No such frame' })
          return createReadStream(file)
            .on('open', () => {
              res.setHeader('cache-control', 'public, max-age=31536000, immutable')
            })
            .on('error', () => {
              if (!res.headersSent) send(res, 404, { error: 'No such frame' })
              else res.destroy()
            })
            .pipe(res)
        }
        if (!url) return send(res, 503, { error: 'Not listening yet' })
        if (req.method === 'POST') {
          const body = await bodyOf(req).catch(() => null)
          const tune = typeof body?.tune === 'string' ? body.tune.slice(0, 200_000) : ''
          return send(res, 200, proxies.get(url, scene, layout, tune))
        }
        return send(res, 200, proxies.get(url, scene, layout))
      })

      const agents = createAgents(config.root)
      server.middlewares.use('/__retake/connect', async (req, res) => {
        try {
          if (req.method === 'POST') {
            // This changes the agent's own settings, so only the studio's page may ask for it
            if (req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'Not allowed' })
            const id = new URL(req.url ?? '/', 'http://retake').searchParams.get('agent') ?? ''
            if (!agents.has(id)) return send(res, 400, { error: 'No such agent' })
            await agents.connect(id)
          } else if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' })
          return send(res, 200, { agents: await agents.list() })
        } catch (error) {
          return send(res, 500, { error: String(error?.message ?? error) })
        }
      })

      server.middlewares.use('/__retake/agent', async (req, res) => {
        const scene = new URL(req.url ?? '/', 'http://retake').searchParams.get('scene') ?? ''
        if (!store.valid(scene)) return send(res, 400, { error: 'Bad scene' })
        try {
          const scenes = notedScenes(config, scene)
          if (req.method === 'POST') {
            const ready = []
            for (const name of scenes) if (scenes.length === 1 || (await store.readNotes(name)).some(workable)) ready.push(name)
            await Promise.all(ready.map(handoff.request))
          } else if (req.method === 'DELETE') await Promise.all(scenes.map(handoff.cancel))
          else if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' })
          const states = scenes.map(handoff.state)
          const latest = (key) => states.map((state) => state[key]).filter(Boolean).sort().at(-1) ?? null
          return send(res, 200, { listening: states.some((state) => state.listening), requested: latest('requested'), taken: latest('taken') })
        } catch (error) {
          return send(res, 500, { error: String(error?.message ?? error) })
        }
      })

      server.middlewares.use('/__retake/export', async (req, res) => {
        const params = new URL(req.url ?? '/', 'http://retake').searchParams
        try {
          if (req.method === 'GET' && params.has('file')) {
            const file = exporter.fileOf(params.get('file'))
            if (!file || !existsSync(file.path)) return send(res, 404, { error: 'No such export' })
            res.writeHead(200, { 'content-type': file.type, 'content-length': statSync(file.path).size, 'content-disposition': `attachment; filename="${file.name}"` })
            return createReadStream(file.path).on('error', () => res.destroy()).pipe(res)
          }
          if (req.method === 'GET') return send(res, 200, { export: exporter.state() })
          if (req.method === 'DELETE') {
            exporter.cancel()
            return send(res, 200, { export: exporter.state() })
          }
          if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' })
          if (!url) return send(res, 503, { error: 'Not listening yet' })
          const { scene, layout, format, fps, scale, sound, tune, duration, at, shots } = await bodyOf(req)
          if (!store.valid(scene) || !widthOf(scene, layout)) return send(res, 400, { error: 'Bad scene or layout' })
          if (!Object.hasOwn(FORMATS, format) || !FORMATS[format].fps.includes(fps) || !SCALES.includes(scale)) return send(res, 400, { error: 'Bad export settings' })
          const stills = format === 'zip' && Array.isArray(shots) ? shots.filter((shot) => Number.isFinite(shot?.at) && shot.at >= 0 && shot.at <= 180_000) : []
          if (format === 'zip' && (!stills.length || stills.length !== shots.length || stills.length > 200)) return send(res, 400, { error: 'Stills need 1 to 200 frames, each in the first 3 minutes of the scene' })
          if (format === 'png' && !(Number.isFinite(at) && at >= 0 && at <= 180_000)) return send(res, 400, { error: 'Stills work in the first 3 minutes of a scene' })
          return send(res, 200, {
            export: exporter.start(url, {
              scene,
              layout,
              format,
              fps,
              scale,
              sound: Boolean(sound),
              tune: typeof tune === 'string' ? tune.slice(0, 200_000) : '',
              duration: Number.isFinite(duration) ? duration : null,
              at,
              shots: stills
                .map((shot, i) => ({ at: shot.at, name: `${typeof shot.name === 'string' && shot.name ? shot.name.replace(/[^\w.-]+/g, '-').slice(0, 60) : String(i + 1).padStart(2, '0')}.png` }))
                .sort((a, b) => a.at - b.at),
            }),
          })
        } catch (error) {
          return send(res, 400, { error: String(error?.message ?? error) })
        }
      })

      server.middlewares.use('/__retake/history', async (req, res) => {
        try {
          if (req.method === 'GET') return send(res, 200, await history.ready.then(() => history.list(), () => history.list()))
          if (req.method === 'POST') {
            const { id } = await bodyOf(req)
            return send(res, 200, await history.checkout(Number(id)))
          }
          if (req.method === 'PATCH') {
            const { id, name } = await bodyOf(req)
            if (typeof name !== 'string') return send(res, 400, { error: 'Bad name' })
            return send(res, 200, await history.name(Number(id), name.trim().slice(0, 60)))
          }
          return send(res, 405, { error: 'Method not allowed' })
        } catch (error) {
          return send(res, 400, { error: String(error?.message ?? error) })
        }
      })

      server.middlewares.use('/__retake/events', (req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        res.write(': retake\n\n')
        clients.add(res)
        req.on('close', () => clients.delete(res))
      })

      server.middlewares.use('/__retake/notes', async (req, res) => {
        const requested = new URL(req.url ?? '/', 'http://retake')
        const scene = requested.searchParams.get('scene') ?? ''
        const id = decodeURIComponent(requested.pathname.replace(/^\/+/, ''))
        if (!store.valid(scene)) return send(res, 400, { error: 'Bad scene' })
        try {
          if (req.method === 'GET' && !id) return send(res, 200, { scene, notes: await store.readNotes(scene) })
          if (req.method === 'POST' && !id) {
            const data = await bodyOf(req)
            const now = new Date().toISOString()
            const note = {
              id: randomUUID().slice(0, 8),
              layout: typeof data.layout === 'string' ? data.layout : 'desktop',
              beat: typeof data.beat === 'string' ? data.beat : null,
              offset: Number(data.offset) || 0,
              at: Number(data.at) || 0,
              text: typeof data.text === 'string' ? data.text : '',
              ...(data.target && typeof data.target === 'object' && !Array.isArray(data.target) && JSON.stringify(data.target).length < 40000 ? { target: data.target } : {}),
              ...(config.scenes.get(data.within)?.clips ? { within: data.within } : {}),
              status: 'pending',
              thread: [],
              created: now,
              updated: now,
            }
            await store.updateNotes(scene, (notes) => {
              notes.push(note)
            })
            startWatch()
            return send(res, 201, note)
          }
          if (req.method === 'PATCH' && id) {
            const data = await bodyOf(req)
            const note = await store.changeNote(scene, id, (current) => {
              const patch = Object.fromEntries(EDITABLE.filter((key) => key in data).map((key) => [key, data[key]]))
              if (data.status === 'resolved' && current.status !== 'resolved') Object.assign(patch, { status: 'resolved', resolvedBy: 'human' })
              if (data.status === 'pending') Object.assign(patch, { status: 'pending', resolvedBy: undefined })
              if (typeof data.reply === 'string' && data.reply.trim()) {
                patch.thread = [...current.thread, message('human', data.reply.trim())]
                if (current.status !== 'pending') patch.status = 'pending'
              }
              return patch
            })
            return send(res, 200, note)
          }
          if (req.method === 'DELETE' && id) {
            await store.updateNotes(scene, (notes) => {
              const index = notes.findIndex((note) => note.id === id)
              if (index >= 0) notes.splice(index, 1)
            })
            return send(res, 200, { ok: true })
          }
          return send(res, 405, { error: 'Method not allowed' })
        } catch (error) {
          return send(res, 500, { error: String(error?.message ?? error) })
        }
      })
    },
  }
}
