import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cacheDir, dataFolder } from './config.mjs'

export const STATUSES = ['pending', 'acknowledged', 'resolved', 'dismissed']

const normalise = (note) => ({
  ...note,
  status: STATUSES.includes(note.status) ? note.status : 'pending',
  thread: Array.isArray(note.thread) ? note.thread : [],
  updated: note.updated ?? note.created ?? new Date().toISOString(),
})

export const message = (role, content) => ({ role, content, at: new Date().toISOString() })

export function createStore(root, scenes) {
  const notesDir = join(root, dataFolder(root), 'notes')
  const info = join(cacheDir(root), 'studio.json')
  const valid = (name) => typeof name === 'string' && scenes.has(name)
  const notesPath = (name) => join(notesDir, `${name}.json`)

  async function readNotes(name) {
    if (!valid(name)) throw new Error(`No scene named ${name}`)
    try {
      const data = JSON.parse(await readFile(notesPath(name), 'utf8'))
      return (Array.isArray(data.notes) ? data.notes : []).map(normalise)
    } catch {
      return []
    }
  }

  async function writeNotes(name, notes) {
    await mkdir(notesDir, { recursive: true })
    const file = notesPath(name)
    const temp = `${file}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify({ scene: name, notes }, null, 2)}\n`)
    await rename(temp, file)
  }

  let queue = Promise.resolve()
  function updateNotes(name, change) {
    const run = queue.then(async () => {
      if (!valid(name)) throw new Error(`No scene named ${name}`)
      const notes = await readNotes(name)
      const result = await change(notes)
      await writeNotes(name, notes)
      return result
    })
    queue = run.catch(() => {})
    return run
  }

  async function allNotes() {
    const names = await readdir(notesDir).catch(() => [])
    const lists = await Promise.all(
      names
        .filter((file) => file.endsWith('.json') && valid(file.slice(0, -5)))
        .map(async (file) => {
          const scene = file.slice(0, -5)
          return (await readNotes(scene)).map((note) => ({ ...note, scene }))
        }),
    )
    return lists.flat()
  }

  async function findNote(id, scene) {
    const notes = scene ? (await readNotes(scene)).map((note) => ({ ...note, scene })) : await allNotes()
    const note = notes.find((candidate) => candidate.id === id)
    if (!note) throw new Error(`No note with id ${id}${scene ? ` in ${scene}` : ''}`)
    return note
  }

  function changeNote(scene, id, patch) {
    return updateNotes(scene, (notes) => {
      const note = notes.find((candidate) => candidate.id === id)
      if (!note) throw new Error(`No note with id ${id} in ${scene}`)
      Object.assign(note, patch(note), { updated: new Date().toISOString() })
      return { ...note, scene }
    })
  }

  return {
    notesDir,
    valid,
    readNotes,
    updateNotes,
    allNotes,
    findNote,
    changeNote,
    async writeInfo(value) {
      await mkdir(dirname(info), { recursive: true })
      await writeFile(info, `${JSON.stringify(value, null, 2)}\n`)
    },
    async readInfo() {
      try {
        return JSON.parse(await readFile(info, 'utf8'))
      } catch {
        return null
      }
    },
    exists: () => existsSync(notesDir),
  }
}
