import { execFile } from 'node:child_process'
import { existsSync, readFileSync, watch } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { dataFolder } from './config.mjs'

const SETTLE_MS = 1200
// Binary files in versions from before git were stored as text, which spoilt them
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|mp3|wav|m4a|aac|ogg|opus|flac|mp4|webm|mov|woff2?|ttf|otf|glb|gltf|bin|wasm)$/i
// Never part of a version, whatever the project's .gitignore says
const EXCLUDE = ['node_modules', '/.retake/', '/.cue/', '.DS_Store', '*.tmp']
const AS = ['-c', 'user.name=Retake', '-c', 'user.email=retake@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false']

/**
 * Keeps a version of the project each time it settles after a change, as commits in a git repository of Retake's own
 * (`.retake/history/git`) whose work tree is the project. It follows the project's .gitignore and never touches the
 * project's own git. Going to a version checks its tree out, which also puts back deleted files and removes ones
 * added since. index.json holds what git doesn't: each version's label, name, note and commit.
 */
export function createHistory({ root, skip = [], labelOf = async () => null, onChange = () => {} }) {
  const dir = join(root, dataFolder(root), 'history')
  const gitDir = join(dir, 'git')
  const indexPath = join(dir, 'index.json')
  let index = { current: 1, versions: [] }
  let legacy = null
  try {
    const saved = JSON.parse(readFileSync(indexPath, 'utf8'))
    if (Array.isArray(saved.versions) && saved.versions.length) {
      if (saved.versions.every((version) => version.commit)) index = { current: saved.current, versions: saved.versions }
      else legacy = saved
    }
  } catch {}

  let timer = null
  let chain = Promise.resolve()
  const serial = (task) => (chain = chain.then(task, task))

  const git = (args, { input, env } = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile('git', [...AS, ...args], { cwd: root, env: Object.fromEntries(Object.entries({ ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: root, ...env }).filter(([, value]) => value !== undefined)), maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(new Error(error.code === 'ENOENT' ? 'Versions need git. Install it, then restart Retake.' : `git ${args[0]}: ${stderr.trim() || error.message}`))
        else resolve(stdout.trim())
      })
      if (input !== undefined) child.stdin.end(input)
    })

  const save = async () => {
    await mkdir(dir, { recursive: true })
    const temp = `${indexPath}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(index, null, 2)}\n`)
    await rename(temp, indexPath)
  }

  const versionOf = (id) => index.versions.find((version) => version.id === id)
  const treeOf = (commit) => git(['rev-parse', `${commit}^{tree}`])
  // The project as it is now, as a tree
  const snapshot = async () => {
    await git(['add', '--all', '--', '.'])
    return git(['write-tree'])
  }
  const commit = async (tree, parent, message) => git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message])
  // Each version keeps a ref, so git never throws away one that a newer version replaced
  const keep = (version) => git(['update-ref', `refs/retake/v${version.id}`, version.commit])

  const ready = (async () => {
    if (!existsSync(join(gitDir, 'HEAD'))) await git(['init', '--quiet', '--bare', gitDir], { env: { GIT_DIR: undefined, GIT_WORK_TREE: undefined } })
    await git(['config', 'core.bare', 'false'])
    const skipped = skip.map((path) => relative(root, path)).filter((path) => path && !path.startsWith('..')).map((path) => `/${path.split(sep).join('/')}/`)
    await mkdir(join(gitDir, 'info'), { recursive: true })
    await writeFile(join(gitDir, 'info', 'exclude'), `${[...EXCLUDE, ...skipped].join('\n')}\n`)
    if (index.versions.length) return
    const now = await snapshot()
    if (legacy) return migrate(now)
    const first = { id: 1, at: new Date().toISOString(), label: 'Original', commit: await commit(now, null, 'Original') }
    index = { current: 1, versions: [first] }
    await keep(first)
    await save()
  })()
  ready.catch((error) => console.warn(`[retake] versions are off: ${error.message}`))

  // Versions from before git held only the files loaded at the time. Each becomes today's project with those files
  // laid over it, which is as close as they can come.
  async function migrate(now) {
    const blobs = join(dir, 'blobs')
    const temp = join(dir, `migrate.${process.pid}.index`)
    const env = { GIT_INDEX_FILE: temp }
    const usable = ([rel, hash]) => hash && !BINARY.test(rel) && existsSync(join(blobs, hash))
    // Every old blob into git at once
    const hashes = [...new Set([legacy.baseline, ...legacy.versions.map((old) => old.files)].flatMap((files) => Object.entries(files).filter(usable).map(([, hash]) => hash)))]
    const shas = (await git(['hash-object', '-w', '--stdin-paths'], { input: hashes.map((hash) => join(blobs, hash)).join('\n') })).split('\n')
    const shaOf = new Map(hashes.map((hash, i) => [hash, shas[i]]))
    let parent = null
    const versions = []
    for (const old of legacy.versions) {
      await git(['read-tree', now], { env })
      const entries = Object.entries({ ...legacy.baseline, ...old.files }).filter(usable)
      if (entries.length) await git(['update-index', '--index-info'], { env, input: `${entries.map(([rel, hash]) => `100644 ${shaOf.get(hash)}\t${rel}`).join('\n')}\n` })
      const tree = await git(['write-tree'], { env })
      const { files: _, ...rest } = old
      const version = { ...rest, commit: await commit(tree, parent, old.label) }
      await keep(version)
      versions.push(version)
      parent = version.commit
    }
    await rm(temp, { force: true })
    index = { current: legacy.current, versions }
    await rename(indexPath, `${indexPath}.before-git`).catch(() => {})
    await save()
    // The old store isn't needed now, but stays in case
    console.log(`[retake] moved ${versions.length} versions into git`)
  }

  // Vite only watches what scenes load, so it misses new files, deleted ones and the config
  const outside = (file) => !file.startsWith(root + sep) || [`${sep}node_modules${sep}`, `${sep}.git${sep}`].some((part) => file.includes(part)) || file.startsWith(join(root, dataFolder(root)) + sep) || skip.some((path) => file.startsWith(path))
  let watcher = null
  try {
    watcher = watch(root, { recursive: true, persistent: false }, (_, name) => { if (name) api.change(join(root, String(name))) })
    watcher.on('error', () => {})
  } catch {}

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void serial(record), SETTLE_MS)
  }

  async function record() {
    clearTimeout(timer)
    timer = null
    await ready
    const current = versionOf(index.current)
    const tree = await snapshot()
    const before = await treeOf(current.commit)
    if (tree === before) return
    const changed = (await git(['diff', '--name-only', '--no-renames', before, tree])).split('\n').filter(Boolean)
    const note = await labelOf().catch(() => null)
    const last = index.versions.at(-1)
    const merge = note && last && last.id === index.current && last.note === note.id && last.id !== 1
    if (merge) {
      if (note.name && last.named !== note.name) Object.assign(last, { name: note.name, named: note.name })
      const from = versionOf(last.from)
      last.commit = await commit(tree, from?.commit ?? null, last.label)
      last.at = new Date().toISOString()
      last.changed = [...new Set([...(last.changed ?? []), ...changed])]
      await keep(last)
    } else {
      const label = note?.label ?? `Edited ${changed.map((rel) => basename(rel)).join(', ')}`
      const version = {
        id: last.id + 1,
        at: new Date().toISOString(),
        label,
        ...(note ? { note: note.id } : {}),
        ...(note?.name ? { name: note.name, named: note.name } : {}),
        from: index.current,
        changed,
        commit: await commit(tree, current.commit, label),
      }
      index.versions.push(version)
      index.current = version.id
      await keep(version)
    }
    await save()
    onChange()
  }

  const finish = async () => {
    await save()
    onChange()
  }

  const api = {
    ready,
    name(id, name) {
      return serial(async () => {
        await ready
        const version = versionOf(id)
        if (!version || id === 1) throw new Error(`No version ${id} to name`)
        version.name = name
        await finish()
        return api.list()
      })
    },
    nameNotes(notes) {
      return serial(async () => {
        await ready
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
    /** Something in the project changed on disk. */
    change(file) {
      if (outside(file.split('?')[0])) return false
      schedule()
      return true
    },
    /** Names the project as it is now: the same files give the same key, so a version's stills can be found again. */
    key() {
      return serial(async () => {
        await ready
        return snapshot()
      })
    },
    close() {
      watcher?.close()
      clearTimeout(timer)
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
        await ready
        // Whatever is on disk and not yet in a version goes into one first, so nothing is lost
        await record()
        const version = versionOf(id)
        if (!version) throw new Error(`No version ${id}`)
        // Writes the version's files and removes the ones it doesn't have; ignored files are left alone
        await git(['read-tree', '--reset', '-u', version.commit])
        index.current = id
        await save()
        onChange()
        return api.list()
      })
    },
  }
  return api
}
