import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cacheDir } from './config.mjs'

export const PROXY_FPS = 20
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

const proxyRootOf = (root) => join(cacheDir(root), 'proxy')
export const proxyDir = (root, scene, layout, revision) => join(proxyRootOf(root), `${scene}-${layout}-${revision}`)

export function createProxies({ root, chrome, widthOf, onProgress }) {
  const proxyRoot = proxyRootOf(root)
  const jobs = new Map()
  const tuned = new Map()
  let revision = `r${Date.now().toString(36)}`
  let browser = null
  let queue = Promise.resolve()
  void rm(proxyRoot, { recursive: true, force: true }).catch(() => {})

  const launch = async () => {
    if (!browser?.isConnected()) {
      const { chromium } = await import('playwright-core')
      browser = await chromium.launch({ executablePath: chrome })
    }
    return browser
  }

  const describe = (job) => ({
    status: job.status,
    count: job.count,
    fps: PROXY_FPS,
    start: job.start,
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
    let context = null
    try {
      context = await within((await launch()).newContext({ viewport: { width: widthOf(scene, layout) ?? 880, height: 1000 }, deviceScaleFactor: 2 }), 'Opening a browser context')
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
      const steps = 60 / PROXY_FPS
      while (!stale()) {
        const { data } = await within(cdp.send('Page.captureScreenshot', { format: 'webp', quality: 78, optimizeForSpeed: true, clip: { ...box, scale: 1 } }), 'A screenshot')
        await writeFile(join(out, `${job.count}.webp`), Buffer.from(data, 'base64'))
        job.count += 1
        if (job.count % 10 === 0) onProgress(scene, layout, describe(job))
        state = await run((n) => window.__studio.step(n), steps)
        if (state.loop >= 2 || state.ended || job.count >= PROXY_FPS * MAX_SECONDS) break
      }
      if (!stale()) job.status = 'ready'
    } catch (error) {
      if (stale()) return
      const stuck = browser
      browser = null
      void stuck?.close().catch(() => {})
      if (job.attempts < RETRIES) {
        job.attempts += 1
        job.status = 'queued'
        job.count = 0
        console.warn(`[retake] recording ${scene} (${layout}) stalled, retrying: ${String(error?.message ?? error)}`)
        queue = queue
          .then(() => {
            if (!stale()) return build(url, scene, layout, job)
            if (jobs.get(key) === job) jobs.delete(key)
          })
          .catch(() => {})
        return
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
        job = { status: 'queued', count: 0, start: 0, width: 0, height: 0, revision: id, base: revision, tune, cancelled: false, error: undefined, attempts: 0 }
        jobs.set(key, job)
        const current = job
        queue = queue
          .then(() => {
            if (current.base === revision && !current.cancelled) return build(url, scene, layout, current)
            if (jobs.get(key) === current) jobs.delete(key)
          })
          .catch(() => {})
      }
      return describe(job)
    },
    invalidate(next) {
      revision = next ?? `r${Date.now().toString(36)}`
      return revision
    },
    async close() {
      await browser?.close().catch(() => {})
    },
  }
}
