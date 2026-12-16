import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { dataFolder } from './config.mjs'

const SETTLE_MS = 1200
const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 16)

export function createHistory({ root, skip = [], labelOf = async () => null, onChange = () => {} }) {
  const dir = join(root, dataFolder(root), 'history')
  const blobs = join(dir, 'blobs')
  const indexPath = join(dir, 'index.json')
  const live = new Map()
  let index = { current: 1, baseline: {}, versions: [] }
  try {
    const saved = JSON.parse(readFileSync(indexPath, 'utf8'))
    if (Array.isArray(saved.versions) && saved.versions.length) index = { ...index, ...saved }
  } catch {}
  if (!index.versions.length) index.versions = [{ id: 1, at: new Date().toISOString(), label: 'Original', files: {} }]

  let timer = null
  let chain = Promise.resolve()
  const serial = (task) => (chain = chain.then(task, task))

  const relOf = (file) => {
    const clean = file.split('?')[0]
    if (!clean.startsWith(root + sep)) return null
    if (clean.includes(`${sep}node_modules${sep}`) || clean.includes(`${sep}.retake${sep}`) || clean.includes(`${sep}.cue${sep}`) || clean.includes(`${sep}.git${sep}`)) return null
    if (skip.some((path) => clean.startsWith(path))) return null
    return relative(root, clean)
  }

  const save = async () => {
    await mkdir(dir, { recursive: true })
    const temp = `${indexPath}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(index, null, 2)}\n`)
    await rename(temp, indexPath)
  }

  const store = (text) => {
    const hash = hashOf(text)
    const file = join(blobs, hash)
    if (!existsSync(file)) {
      mkdirSync(blobs, { recursive: true })
      writeFileSync(file, text)
    }
    return hash
  }

  const versionOf = (id) => index.versions.find((version) => version.id === id)
  const fileIn = (version, rel) => version?.files[rel] ?? index.baseline[rel]

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void serial(record), SETTLE_MS)
  }

  async function record() {
    timer = null
    const current = versionOf(index.current)
    const files = Object.fromEntries(live)
    const changed = [...live].filter(([rel, hash]) => fileIn(current, rel) !== hash).map(([rel]) => rel)
    if (!changed.length) return
    const note = await labelOf().catch(() => null)
    const last = index.versions.at(-1)
    const merge = note && last && last.id === index.current && last.note === note.id && last.id !== 1
    if (merge) {
      if (note.name && last.named !== note.name) Object.assign(last, { name: note.name, named: note.name })
      last.files = files
      last.at = new Date().toISOString()
      last.changed = [...new Set([...(last.changed ?? []), ...changed])]
    } else {
      index.versions.push({
        id: last.id + 1,
        at: new Date().toISOString(),
        label: note?.label ?? `Edited ${changed.map((rel) => basename(rel)).join(', ')}`,
        ...(note ? { note: note.id } : {}),
        ...(note?.name ? { name: note.name, named: note.name } : {}),
        from: index.current,
        changed,
        files,
      })
      index.current = last.id + 1
    }
    await save()
    onChange()
  }

  const finish = async () => {
    await save()
    onChange()
  }

  const api = {
    name(id, name) {
      return serial(async () => {
        const version = versionOf(id)
        if (!version || id === 1) throw new Error(`No version ${id} to name`)
        version.name = name
        await finish()
        return api.list()
      })
    },
    nameNotes(notes) {
      return serial(async () => {
        let changed = false
        for (const note of notes) {
          if (!note.version) continue
          for (const version of index.versions) {
            if (version.note !== note.id || version.named === note.version) continue
            version.name = note.version
            version.named = note.version
            changed = true
          }
        }
        if (changed) await finish()
      })
    },
    track(file) {
      const rel = relOf(file)
      if (!rel || live.has(rel)) return
      let text
      try {
        text = readFileSync(join(root, rel), 'utf8')
      } catch {
        return
      }
      const hash = store(text)
      live.set(rel, hash)
      if (!(rel in index.baseline)) {
        index.baseline[rel] = hash
        void serial(save)
      } else if (fileIn(versionOf(index.current), rel) !== hash) schedule()
    },
    change(file, text) {
      const rel = relOf(file)
      if (!rel || !live.has(rel)) return false
      const hash = store(text)
      if (live.get(rel) === hash) return false
      live.set(rel, hash)
      schedule()
      return true
    },
    key() {
      return hashOf([...live].sort(([a], [b]) => a.localeCompare(b)).map(([rel, hash]) => `${rel}:${hash}`).join('\n'))
    },
    list() {
      return {
        current: index.current,
        pending: Boolean(timer),
        versions: index.versions.map(({ id, at, label, name, note, changed, from }) => ({ id, at, label, name, note, changed: changed ?? [], from })),
      }
    },
    checkout(id) {
      return serial(async () => {
        if (timer) {
          clearTimeout(timer)
          await record()
        }
        const version = versionOf(id)
        if (!version) throw new Error(`No version ${id}`)
        for (const [rel, hash] of live) {
          const want = fileIn(version, rel)
          if (!want || want === hash) continue
          const text = await readFile(join(blobs, want), 'utf8')
          live.set(rel, want)
          await writeFile(join(root, rel), text)
        }
        index.current = id
        await save()
        onChange()
        return api.list()
      })
    },
  }
  return api
}
