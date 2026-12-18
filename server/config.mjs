import { existsSync, readdirSync, readFileSync, unwatchFile, watchFile } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const CONFIG = 'retake.config.json'

// Projects set up when this was called cue keep their config file, data folder and import.
export const configIn = (dir) => [CONFIG, 'cue.config.json'].map((name) => join(dir, name)).find((file) => existsSync(file))
export const dataFolder = (root) => (!existsSync(join(root, '.retake')) && existsSync(join(root, '.cue')) ? '.cue' : '.retake')

export const DEFAULT_WIDTHS = { desktop: 880, phone: 358 }

export function findRoot(from = process.env.RETAKE_ROOT || process.env.CUE_ROOT || process.cwd()) {
  let dir = resolve(from)
  while (true) {
    if (configIn(dir)) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

const validName = (name) => /^[a-z0-9-]+$/.test(name)

export async function loadConfig(root) {
  const raw = JSON.parse(await readFile(configIn(root) ?? join(root, CONFIG), 'utf8'))
  const scenes = new Map()
  const compositions = []
  for (const [name, value] of Object.entries(raw.scenes ?? {})) {
    if (!validName(name)) throw new Error(`Scene names are lowercase letters, digits and dashes: "${name}"`)
    const scene = typeof value === 'string' ? { entry: value } : value
    if (Array.isArray(scene.clips)) {
      compositions.push([name, scene])
      scenes.set(name, null)
      continue
    }
    if (typeof scene.entry !== 'string') throw new Error(`Scene "${name}" needs an entry file`)
    scenes.set(name, {
      name,
      title: scene.title ?? name,
      description: scene.description ?? '',
      entry: isAbsolute(scene.entry) ? scene.entry : join(root, scene.entry),
      widths: scene.widths ?? raw.widths ?? DEFAULT_WIDTHS,
      audio: audioOf(root, name, scene.audio),
      clips: null,
    })
  }
  for (const [name, scene] of compositions) {
    const clips = clipsOf(name, scene, scenes)
    scenes.set(name, {
      name,
      title: scene.title ?? name,
      description: scene.description ?? '',
      entry: null,
      widths: sharedWidths(name, clips, scenes),
      audio: audioOf(root, name, scene.audio),
      clips,
    })
  }
  if (!scenes.size) throw new Error(`${CONFIG} lists no scenes`)
  const alias = Object.entries(raw.alias ?? {}).map(([find, target]) => ({
    find: new RegExp(`^${find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)`),
    replacement: isAbsolute(target) ? target : join(root, target),
  }))
  return { root, scenes, alias, chrome: process.env.CHROME_PATH ?? raw.chrome ?? findChrome() }
}

// Times in the config are seconds, like a soundtrack's; from here on clips use milliseconds.
function clipsOf(name, scene, scenes) {
  if (scene.entry) throw new Error(`Composition "${name}" has both clips and an entry. Keep one.`)
  if (!scene.clips.length) throw new Error(`Composition "${name}" lists no clips`)
  return scene.clips.map((value) => {
    const clip = typeof value === 'string' ? { scene: value } : value
    if (!scenes.has(clip?.scene)) throw new Error(`Composition "${name}" uses a scene that doesn't exist: "${clip?.scene}"`)
    if (scenes.get(clip.scene) === null || scenes.get(clip.scene).clips) throw new Error(`"${clip.scene}" is a composition, so "${name}" can't use it as a clip`)
    for (const key of ['in', 'out']) if (clip[key] !== undefined && !(Number.isFinite(clip[key]) && clip[key] >= 0)) throw new Error(`"${clip.scene}" in "${name}": ${key} must be a time in seconds`)
    if (clip.out !== undefined && clip.out <= (clip.in ?? 0)) throw new Error(`"${clip.scene}" in "${name}": out must be after in`)
    return { scene: clip.scene, in: (clip.in ?? 0) * 1000, out: clip.out === undefined ? null : clip.out * 1000 }
  })
}

function sharedWidths(name, clips, scenes) {
  const [first, ...rest] = clips.map((clip) => scenes.get(clip.scene).widths)
  const widths = Object.fromEntries(Object.entries(first).filter(([layout, px]) => rest.every((other) => other[layout] === px)))
  if (!Object.keys(widths).length) throw new Error(`The clips in "${name}" have no width in common. Give their scenes the same widths.`)
  return widths
}

/** The scenes whose notes belong to this one: a composition's are kept on its clips. */
export const notedScenes = (config, name) => {
  const clips = config.scenes.get(name)?.clips
  return clips ? [...new Set(clips.map((clip) => clip.scene))] : [name]
}

/** Keeps config.scenes current, in place, as the file is edited. */
export function watchConfig(config, onChange = () => {}) {
  const file = configIn(config.root)
  if (!file) return () => {}
  const changed = async () => {
    try {
      const { scenes } = await loadConfig(config.root)
      config.scenes.clear()
      for (const [name, scene] of scenes) config.scenes.set(name, scene)
    } catch (error) {
      console.error(`[retake] kept the previous scenes: ${error.message}`)
      return
    }
    onChange()
  }
  watchFile(file, { interval: 500, persistent: false }, changed)
  return () => unwatchFile(file, changed)
}

function audioOf(root, name, value) {
  if (value === undefined || value === null) return null
  const audio = typeof value === 'string' ? { src: value } : value
  if (typeof audio.src !== 'string') throw new Error(`Scene "${name}" audio needs a src file`)
  const number = (key, fallback) => {
    if (audio[key] === undefined) return fallback
    if (!Number.isFinite(audio[key])) throw new Error(`Scene "${name}" audio.${key} must be a number`)
    return audio[key]
  }
  return {
    file: isAbsolute(audio.src) ? audio.src : join(root, audio.src),
    start: number('start', 0),
    bpm: number('bpm', null),
    downbeat: number('downbeat', 0),
    volume: Math.max(0, Math.min(1, number('volume', 1))),
    fadeOut: Math.max(0, number('fadeOut', 0)),
  }
}

export function projectPackage(root, name) {
  try {
    return dirname(createRequire(join(root, 'package.json')).resolve(`${name}/package.json`))
  } catch {
    return null
  }
}

export const cacheDir = (root) => join(root, 'node_modules', '.cache', 'retake')

const INSTALLED = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  // Built on Chromium and kept up to date, so they draw WebGL much faster than an old headless shell
  '/Applications/Helium.app/Contents/MacOS/Helium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
]

function expectedShell() {
  try {
    const dir = dirname(createRequire(import.meta.url).resolve('playwright-core'))
    const browsers = JSON.parse(readFileSync(join(dir, 'browsers.json'), 'utf8')).browsers
    return browsers.find((browser) => browser.name === 'chromium-headless-shell')?.revision ?? ''
  } catch {
    return ''
  }
}

function playwrightBrowsers() {
  const cache = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright') : process.platform === 'win32' ? join(homedir(), 'AppData', 'Local', 'ms-playwright') : join(homedir(), '.cache', 'ms-playwright')
  let names = []
  try {
    names = readdirSync(cache)
  } catch {
    return []
  }
  const wanted = `chromium_headless_shell-${expectedShell()}`
  const shells = names
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b === wanted) - Number(a === wanted) || b.localeCompare(a, undefined, { numeric: true }))
  return shells.flatMap((name) => {
    const dir = join(cache, name)
    try {
      return readdirSync(dir).map((sub) => join(dir, sub, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell'))
    } catch {
      return []
    }
  })
}

export function findChrome() {
  return [...INSTALLED, ...playwrightBrowsers()].find((path) => existsSync(path))
}

// Headless Chrome draws WebGL on the CPU unless told otherwise, which is tens of times slower and takes every core.
// 2D canvases are the other way round: they draw faster there without the GPU. Scenes run on their own clock, so
// nothing needs to wait for a display either.
const ANGLE = { darwin: 'metal', win32: 'd3d11' }[process.platform]
const CHROME_ARGS = [...(ANGLE && process.env.RETAKE_GPU !== '0' ? [`--use-angle=${ANGLE}`] : []), '--disable-accelerated-2d-canvas', '--disable-gpu-vsync', '--disable-frame-rate-limit']

export async function launchChrome(executablePath) {
  const { chromium } = await import('playwright-core')
  return chromium.launch({ executablePath, args: CHROME_ARGS })
}
