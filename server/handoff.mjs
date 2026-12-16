import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cacheDir } from './config.mjs'

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

export const awaitingAnswer = (note) => note.status === 'acknowledged' && note.thread.at(-1)?.role === 'agent'
export const workable = (note) => Boolean(note.text.trim()) && (note.status === 'pending' || (note.status === 'acknowledged' && !awaitingAnswer(note)))

export function createHandoff(root) {
  const dir = join(cacheDir(root), 'agent')
  const waiting = (scene) => join(dir, `${scene}.request`)
  const taken = (scene) => join(dir, `${scene}.taken`)
  const listener = join(dir, `${process.pid}.listener`)
  const listening = new Map()
  mkdirSync(dir, { recursive: true })

  const timeOf = (file) => {
    try {
      return readFileSync(file, 'utf8') || new Date(statSync(file).mtimeMs).toISOString()
    } catch {
      return null
    }
  }

  const publish = () => {
    if (listening.size) writeFileSync(listener, JSON.stringify([...listening.values()]))
    else rmSync(listener, { force: true })
  }

  return {
    async request(scene) {
      const temp = join(dir, `${scene}.${process.pid}.tmp`)
      await writeFile(temp, new Date().toISOString())
      await rename(temp, waiting(scene))
    },
    cancel: (scene) => rm(waiting(scene), { force: true }),
    requested: (scene) => timeOf(waiting(scene)),
    // rename() succeeds for one caller only, so two sessions never take the same request
    async take(scene) {
      try {
        await rename(waiting(scene), taken(scene))
      } catch {
        return false
      }
      await writeFile(taken(scene), new Date().toISOString())
      return true
    },
    listen(scene = null) {
      const key = Symbol()
      listening.set(key, scene)
      publish()
      return () => {
        listening.delete(key)
        publish()
      }
    },
    state(scene) {
      let listeners = 0
      for (const file of readdirSync(dir)) {
        if (!file.endsWith('.listener')) continue
        if (!alive(Number.parseInt(file, 10))) {
          rmSync(join(dir, file), { force: true })
          continue
        }
        try {
          listeners += JSON.parse(readFileSync(join(dir, file), 'utf8')).filter((name) => name === null || name === scene).length
        } catch {}
      }
      return { listening: listeners > 0, requested: timeOf(waiting(scene)), taken: timeOf(taken(scene)) }
    },
    watch: (onChange) => watch(dir, (_, file) => onChange(file ? String(file) : '')),
  }
}
