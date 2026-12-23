import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cacheDir } from './config.mjs'

const TIMEOUT = 20 * 60 * 1000
const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 16)

/**
 * Reads the timelines of scenes too heavy to read in the studio's own tab, in headless Chrome: a rough one first, in
 * big steps, then the exact one. Keeps every timeline on disk with the hashes of the files it came from, so a
 * restart doesn't read it again.
 */
export function createTimelines({ root, launch, widthOf, revision, keep, emit }) {
  const dir = join(cacheDir(root), 'timelines')
  const jobs = new Map()
  const fileOf = (scene, layout) => join(dir, `${scene}-${layout}.json`)

  const hashes = async (files) => Object.fromEntries(await Promise.all(files.map(async (file) => [file, hashOf(await readFile(file))])))

  async function read(job, url, scene, layout, rough) {
    const context = await (await launch()).newContext({ viewport: { width: widthOf(scene, layout) ?? 880, height: 1000 } })
    job.context = context
    try {
      const page = await context.newPage()
      await page.goto(`${url}/?embed=${scene}&layout=${layout}&still=0&scan=1${rough ? '&rough=1' : ''}`, { waitUntil: 'load' })
      const result = await (await page.waitForFunction(() => window.__retakeScan, null, { polling: 100, timeout: TIMEOUT })).jsonValue()
      if (result.error) throw new Error(result.error)
      return result.scan
    } finally {
      await context.close().catch(() => {})
    }
  }

  return {
    reading: (scene, layout) => jobs.get(`${scene}:${layout}`)?.revision === revision(),
    start(url, scene, layout) {
      const key = `${scene}:${layout}`
      if (jobs.get(key)?.revision === revision()) return
      const job = { revision: revision() }
      jobs.set(key, job)
      const current = () => jobs.get(key) === job && job.revision === revision()
      void (async () => {
        try {
          for (const rough of [true, false]) {
            const scan = await read(job, url, scene, layout, rough)
            if (!current()) return
            if (!rough) jobs.delete(key)
            const found = rough ? { ...scan, rough } : scan
            keep(scene, layout, found)
            emit({ timeline: { scene, layout, scan: found } })
          }
        } catch (error) {
          if (!current()) return
          jobs.delete(key)
          console.warn(`[retake] reading the timeline of ${scene} (${layout}) failed: ${String(error?.message ?? error)}`)
          emit({ timeline: { scene, layout, error: true } })
        }
      })()
    },
    /** Stops reading scenes whose source has changed. */
    invalidate() {
      for (const job of jobs.values()) void job.context?.close().catch(() => {})
      jobs.clear()
    },
    /** `about` is everything besides the files that decides the timeline, such as the scene's entry in the config. */
    async save(scene, layout, scan, files, about) {
      await mkdir(dir, { recursive: true })
      await writeFile(fileOf(scene, layout), JSON.stringify({ about, files: await hashes(files), scan }))
    },
    async saved(scene, layout, about) {
      try {
        const kept = JSON.parse(await readFile(fileOf(scene, layout), 'utf8'))
        const files = Object.entries(kept.files)
        const now = await hashes(Object.keys(kept.files)).catch(() => ({}))
        return { scan: kept.scan, fresh: kept.about === about && files.length > 0 && files.every(([file, hash]) => now[file] === hash) }
      } catch {
        return null
      }
    },
  }
}
