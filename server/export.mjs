import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataFolder, launchChrome } from './config.mjs'

const STEP_TIMEOUT = 30000
const MAX_SECONDS = 180
export const FORMATS = { mp4: { fps: [60, 30], type: 'video/mp4' }, gif: { fps: [20], type: 'image/gif' }, png: { fps: [60], type: 'image/png' } }
export const SCALES = [1, 2, 3]
// Hardware decoders refuse H.264 larger than this on either side, and software ones can't play it smoothly. Matches MP4_SIDE in app/studio.tsx.
const MP4_SIDE = 4096

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const stamp = () => {
  const now = new Date()
  const two = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}${String(now.getMilliseconds()).padStart(3, '0')}`
}

function encoderArgs({ format, fps, audio, start, duration, out }) {
  const input = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', 'pipe:0']
  if (format === 'gif') {
    return [...input, '-vf', 'split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle', '-loop', '0', out]
  }
  const video = ['-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
  if (!audio) return [...input, ...video, out]
  // The track's own time at the scene's first frame; before 0 the scene starts in silence
  const at = audio.start + start / 1000
  const fade = audio.fadeOut > 0 && duration ? [`afade=t=out:st=${Math.max(0, duration / 1000 - audio.fadeOut)}:d=${audio.fadeOut}`] : []
  const filters = [`volume=${audio.volume}`, ...(at < 0 ? [`adelay=${Math.round(-at * 1000)}:all=1`] : []), 'apad', ...fade]
  return [...input, '-ss', String(Math.max(0, at)), '-i', audio.file, '-map', '0:v', '-map', '1:a', ...video, '-af', filters.join(','), '-c:a', 'aac', '-b:a', '256k', '-shortest', out]
}

export function createExports({ root, chrome, scenes, onChange }) {
  const dir = join(root, dataFolder(root), 'exports')
  let job = null
  let last = null

  const describe = (item) =>
    item && { id: item.id, scene: item.scene, layout: item.layout, format: item.format, status: item.status, done: item.done, total: item.total, file: item.file, path: `${dataFolder(root)}/exports/${item.file}`, error: item.error }

  async function render(item, { url, width, tune, fps, scale: asked, audio, duration, at }) {
    const out = join(dir, item.file)
    const steps = 60 / fps
    let browser = null
    let encoder = null
    let timer
    const guard = (promise) =>
      Promise.race([promise, item.stopped, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`A frame took over ${STEP_TIMEOUT / 1000}s`)), STEP_TIMEOUT) })]).finally(() => clearTimeout(timer))
    try {
      await mkdir(dir, { recursive: true })
      browser = await launchChrome(chrome)
      let scale = asked
      let context
      let page
      const prepare = async () => {
        await context?.close()
        context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: scale })
        page = await context.newPage()
        if (tune) await page.addInitScript((css) => { window.__retakeTune = css }, tune)
      }
      await prepare()
      const run = (fn, arg) => guard(page.evaluate(fn, arg))
      const open = async () => {
        await guard(page.goto(`${url}/?embed=${item.scene}&layout=${item.layout}&still=0&proxy=1`, { waitUntil: 'load' }))
        for (let i = 0; i < 300 && !(await run(() => Boolean(window.__studio))); i++) await sleep(100)
        let first = await run(() => window.__studio.state())
        for (let i = 0; i < 600 && first.loop < 1 && !first.ended; i++) first = await run(() => window.__studio.step(1))
        return first
      }
      let state = await open()
      const box = await run(() => {
        const r = document.getElementById('scene').getBoundingClientRect()
        return { x: r.x, y: r.y, width: Math.round(r.width), height: Math.round(r.height) }
      })
      const fits = Math.max(1, Math.min(scale, Math.floor(MP4_SIDE / Math.max(box.width, box.height))))
      if (item.format === 'mp4' && fits < scale) {
        scale = fits
        await prepare()
        state = await open()
      }
      const cdp = await context.newCDPSession(page)
      const shoot = async (fast) => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: fast, captureBeyondViewport: box.height > 1000, clip: { ...box, scale } })).data, 'base64')

      if (item.format === 'png') {
        // Stepped there like a video is, so the still is the same frame a video would have
        const goTo = async (time) => {
          item.done = 0
          item.total = Math.max(1, Math.round(((time - state.position) * 60) / 1000))
          while (item.done < item.total && time > state.position && !state.ended && state.loop < 2) {
            const frames = Math.min(20, item.total - item.done)
            state = await run((n) => window.__studio.step(n), frames)
            item.done += frames
            onChange(describe(item))
          }
        }
        await goTo(at)
        if (state.loop >= 2) {
          // It went past the end and started over, so take the last frame
          const { length } = state
          state = await open()
          await goTo(length - 1000 / 60)
        }
        await writeFile(out, await guard(shoot(false)))
        item.status = 'ready'
        return
      }

      encoder = spawn('ffmpeg', encoderArgs({ format: item.format, fps, audio, start: state.position, duration, out }), { stdio: ['pipe', 'ignore', 'pipe'] })
      let log = ''
      encoder.stderr.on('data', (chunk) => { log = `${log}${chunk}`.slice(-2000) })
      encoder.stdin.on('error', () => {})
      const closed = new Promise((resolve, reject) => {
        encoder.once('error', (error) => reject(error.code === 'ENOENT' ? new Error('Exporting needs ffmpeg. Install it (brew install ffmpeg), then try again.') : error))
        encoder.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${log.trim() || `exit code ${code}`}`))))
      })
      closed.catch(() => {})
      const failed = closed.then(() => { throw new Error('ffmpeg stopped early') })
      failed.catch(() => {})

      while (true) {
        const data = await Promise.race([guard(shoot(true)), failed])
        if (!encoder.stdin.write(data)) await Promise.race([guard(once(encoder.stdin, 'drain')), failed])
        item.done += 1
        if (item.done % 10 === 0) onChange(describe(item))
        state = await run((n) => window.__studio.step(n), steps)
        if (state.loop >= 2 || state.ended) break
        if (item.done >= fps * MAX_SECONDS) throw new Error(`The scene has no end: it ran past ${MAX_SECONDS / 60} minutes. Add loop() or end() to it.`)
      }
      item.status = 'encoding'
      onChange(describe(item))
      encoder.stdin.end()
      await Promise.race([closed, item.stopped])
      item.status = 'ready'
    } catch (error) {
      encoder?.kill('SIGKILL')
      await rm(out, { force: true }).catch(() => {})
      item.status = item.cancelled ? 'cancelled' : 'failed'
      item.error = item.cancelled ? undefined : String(error?.message ?? error)
      if (item.error) console.warn(`[retake] exporting ${item.scene} (${item.layout}) failed: ${item.error}`)
    } finally {
      await browser?.close().catch(() => {})
      last = item
      job = null
      onChange(describe(item))
    }
  }

  return {
    state: () => describe(job ?? last),
    start(url, { scene, layout, format, fps, scale, sound, tune, duration, at }) {
      if (job) throw new Error('An export is already running')
      const { widths, audio } = scenes.get(scene)
      const item = { id: stamp(), scene, layout, format, status: 'rendering', done: 0, total: duration && format !== 'png' ? Math.ceil((duration * fps) / 1000) : null, cancelled: false, error: undefined }
      item.file = `${scene}-${layout}-${item.id}.${format}`
      item.stopped = new Promise((_, reject) => { item.stop = reject })
      item.stopped.catch(() => {})
      job = item
      void render(item, { url, width: widths[layout], tune, fps, scale, audio: sound && format === 'mp4' ? audio : null, duration, at })
      return describe(item)
    },
    cancel() {
      if (!job) return
      job.cancelled = true
      job.stop(new Error('Cancelled'))
    },
    sourceChanged() {
      job?.stop(new Error('The source changed while exporting. Export again.'))
    },
    fileOf: (id) => (last?.id === id && last.status === 'ready' ? { path: join(dir, last.file), name: last.file, type: FORMATS[last.format].type } : null),
  }
}
