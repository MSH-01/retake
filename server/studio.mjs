import { spawnSync } from 'node:child_process'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const NO_CHROME = 'Chrome was not found. Install it, set CHROME_PATH, or run `npx playwright@1.57 install chromium-headless-shell`.'
export const hasFfmpeg = () => spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

/** Talks to the project's running studio, for the agent's tools. */
export function createStudio({ config, store }) {
  async function url() {
    const info = await store.readInfo()
    if (!info?.url) return null
    try {
      const response = await fetch(`${info.url}/__retake/scenes`, { signal: AbortSignal.timeout(1500) })
      return response.ok ? info.url : null
    } catch {
      return null
    }
  }

  async function running() {
    const found = await url()
    if (!found) throw new Error('The studio is not running. Start it with `retake` in the project, in the background.')
    return found
  }

  function widthOf(scene, layout) {
    const widths = config.scenes.get(scene)?.widths
    if (!widths) throw new Error(`No scene named ${scene}. There are: ${[...config.scenes.keys()].join(', ')}`)
    const name = layout ?? Object.keys(widths)[0]
    if (!widths[name]) throw new Error(`${scene} has no width named ${name}. It has: ${Object.keys(widths).join(', ')}`)
    return { layout: name, width: widths[name] }
  }

  return {
    url,
    async frame({ scene, at, layout }) {
      const size = widthOf(scene, layout)
      const base = await running()
      if (!config.chrome) throw new Error(NO_CHROME)
      const { chromium } = await import('playwright-core')
      const browser = await chromium.launch({ executablePath: config.chrome })
      try {
        const page = await browser.newPage({ viewport: { width: size.width, height: 1000 }, deviceScaleFactor: 2 })
        const seek = async (to) => {
          await page.goto(`${base}/?embed=${scene}&layout=${size.layout}&still=0&frame=1&seek=${Math.round(to)}`, { waitUntil: 'load' })
          await page.waitForSelector('html[data-seeked], [role=alert]', { timeout: 60000 })
          const error = await page.locator('#root > [role=alert]').first().textContent({ timeout: 1 }).catch(() => null)
          if (error) throw new Error(error)
          return page.evaluate(() => Number(document.documentElement.dataset.length) || null)
        }
        const length = await seek(at)
        const past = length !== null && at > length - 1000 / 60
        if (past) await seek(Math.max(0, Math.floor(length - 1000 / 60)))
        return { layout: size.layout, at: past ? Math.max(0, length - 1000 / 60) : at, length: past ? length : null, data: (await page.locator('#scene').screenshot()).toString('base64') }
      } finally {
        await browser.close()
      }
    },
    async export({ scene, layout, format, fps, scale, at, signal }) {
      const size = widthOf(scene, layout)
      const base = await running()
      const ask = async (method, body) => {
        const response = await fetch(`${base}/__retake/export`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error ?? 'The studio could not export')
        return data.export
      }
      let job = await ask('POST', { scene, layout: size.layout, format, fps: format === 'mp4' ? fps : format === 'gif' ? 20 : 60, scale, sound: true, at })
      const { id } = job
      while (job?.id === id && (job.status === 'rendering' || job.status === 'encoding')) {
        if (signal?.aborted) {
          await ask('DELETE')
          throw new Error('Cancelled')
        }
        await sleep(400)
        job = await ask('GET')
      }
      if (job?.id !== id) throw new Error('Another export replaced this one')
      if (job.status !== 'ready') throw new Error(job.error ?? `The export was ${job.status}`)
      return job
    },
  }
}
