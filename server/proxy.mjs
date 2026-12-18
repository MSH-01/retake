import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cacheDir, launchChrome } from './config.mjs'

export const PROXY_FPS = 30
const MAX_SECONDS = 180

const STEP_TIMEOUT = 15000
const RETRIES = 2

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const within = (promise, label) => {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} took over ${STEP_TIMEOUT / 1000}s`)), STEP_TIMEOUT) }),
  ])
}

// Runs in the page
const isOpaque = async (data) => {
  const image = new Image()
  image.src = `data:image/webp;base64,${data}`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const context = canvas.getContext('2d')
  context.drawImage(image, 0, 0, 64, 64)
  return context.getImageData(0, 0, 64, 64).data.every((value, i) => i % 4 !== 3 || value === 255)
}

const proxyRootOf = (root) => join(cacheDir(root), 'proxy')
export const proxyDir = (root, scene, layout, revision) => join(proxyRootOf(root), `${scene}-${layout}-${revision}`)

export function createProxies({ root, chrome, widthOf, onProgress }) {
  const proxyRoot = proxyRootOf(root)
  const jobs = new Map()
  const tuned = new Map()
  let revision = `r${Date.now().toString(36)}`
  let front = null
  let browser = null
  void rm(proxyRoot, { recursive: true, force: true }).catch(() => {})

  // Scenes share one browser, held as a promise so two that start together don't each launch one
  const launch = async () => {
    const current = browser
    if (current && (await current.catch(() => null))?.isConnected()) return current
    if (browser === current) browser = launchChrome(chrome)
    return browser
  }

  const describe = (job) => ({
    status: job.status,
    count: job.count,
    fps: PROXY_FPS,
    start: job.start,
    loops: job.loops,
    width: job.width,
    height: job.height,
    revision: job.revision,
    error: job.error,
  })

  async function build(url, scene, layout, job) {
    const out = proxyDir(root, scene, layout, job.revision)
    await rm(out, { recursive: true, force: true })
    await mkdir(out, { recursive: true })
    const stale = () => job.base !== revision || job.cancelled
    const key = `${scene}:${layout}:${job.revision}`
    // Only the scene last asked for renders; another one waits where it is, and carries on after
    const turn = async () => { while (!stale() && front !== job && front && !front.cancelled && front.base === revision && ['queued', 'building'].includes(front.status)) await sleep(150) }
    let context = null
    let used = null
    try {
      await turn()
      if (stale()) return
      used = await launch()
      context = await within(used.newContext({ viewport: { width: widthOf(scene, layout) ?? 880, height: 1000 }, deviceScaleFactor: 2 }), 'Opening a browser context')
      const page = await context.newPage()
      if (job.tune) await page.addInitScript((css) => { window.__retakeTune = css }, job.tune)
      const run = (fn, arg) => within(page.evaluate(fn, arg), 'A demo step')
      await page.goto(`${url}/?embed=${scene}&layout=${layout}&still=0&proxy=1&ground=transparent`, { waitUntil: 'load', timeout: STEP_TIMEOUT })
      for (let i = 0; i < 300 && !(await run(() => Boolean(window.__studio))); i++) await sleep(100)
      let state = await run(() => window.__studio.state())
      for (let i = 0; i < 600 && state.loop < 1 && !state.ended; i++) state = await run(() => window.__studio.step(1))
      const box = await run(() => {
        const r = document.getElementById('scene').getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      })
      job.width = Math.round(box.width)
      job.height = Math.round(box.height)
      job.start = state.position
      job.status = 'building'
      onProgress(scene, layout, describe(job))
      const cdp = await context.newCDPSession(page)
      await within(cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }), 'Clearing the page background')
      const shoot = async (format) => (await within(cdp.send('Page.captureScreenshot', { format, quality: 80, optimizeForSpeed: true, clip: { ...box, scale: 1 } }), 'A screenshot')).data
      // JPEG captures more than twice as fast, but a scene you can see through needs the alpha WebP keeps
      const format = (await run(isOpaque, await shoot('webp'))) ? 'jpeg' : 'webp'
      const steps = 60 / PROXY_FPS
      while (!stale()) {
        await turn()
        if (stale()) break
        await writeFile(join(out, String(job.count)), Buffer.from(await shoot(format), 'base64'))
        job.count += 1
        if (job.count % 10 === 0) onProgress(scene, layout, describe(job))
        state = await run((n) => window.__studio.step(n), steps)
        if (state.loop >= 2 || state.ended || job.count >= PROXY_FPS * MAX_SECONDS) break
      }
      if (!stale()) {
        job.loops = state.loop >= 2
        job.status = 'ready'
      }
    } catch (error) {
      if (stale()) return
      // Another scene may have replaced the browser already; only drop the one this ran in
      if (browser && (await browser.catch(() => null)) === used) browser = null
      void used?.close().catch(() => {})
      if (job.attempts < RETRIES) {
        job.attempts += 1
        job.status = 'queued'
        job.count = 0
        console.warn(`[retake] recording ${scene} (${layout}) stalled, retrying: ${String(error?.message ?? error)}`)
        await context?.close().catch(() => {})
        context = null
        return build(url, scene, layout, job)
      }
      job.status = 'failed'
      job.error = String(error?.message ?? error)
      console.warn(`[retake] recording ${scene} (${layout}) failed: ${job.error}`)
    } finally {
      if (stale() && job.status !== 'ready' && jobs.get(key) === job) jobs.delete(key)
      await context?.close().catch(() => {})
      if (!stale()) onProgress(scene, layout, describe(job))
    }
  }

  return {
    launch,
    get(url, scene, layout, tune = '') {
      const id = tune ? `${revision}t${createHash('sha1').update(tune).digest('hex').slice(0, 12)}` : revision
      const key = `${scene}:${layout}:${id}`
      const slot = `${scene}:${layout}`
      if (tune) {
        const previous = tuned.get(slot)
        if (previous && previous !== key) {
          const old = jobs.get(previous)
          if (old && old.status !== 'ready') {
            old.cancelled = true
            jobs.delete(previous)
          }
        }
        tuned.set(slot, key)
      }
      let job = jobs.get(key)
      if (!job || job.status === 'failed') {
        job = { status: 'queued', count: 0, start: 0, loops: false, width: 0, height: 0, revision: id, base: revision, tune, cancelled: false, error: undefined, attempts: 0 }
        jobs.set(key, job)
        front = job
        void build(url, scene, layout, job).catch(() => {})
      }
      front = job
      return describe(job)
    },
    invalidate(next) {
      revision = next ?? `r${Date.now().toString(36)}`
      return revision
    },
    async close() {
      await (await browser?.catch(() => null))?.close().catch(() => {})
    },
  }
}
