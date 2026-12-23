import { Component, StrictMode, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { loaders, scenes } from 'virtual:retake/scenes'
import { installVirtualClock } from './clock'
import { createFrameDriver, createPlayback } from './playback'
import { createSequence } from './sequence'
import './runtime.css'

const QUIET_MS = 600
// A step that takes longer than this, on average over SLOW_STEPS, can't play live
const SLOW_STEP_MS = 40
const SLOW_STEPS = 24
// A rough scan moves this far at a time. Timers still fire when they should; only what the scene does per frame is coarser.
const ROUGH_MS = 200
const MAX_MS = 180000

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

class Boundary extends Component<{ children: ReactNode; onError: (message: string) => void }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(error: Error) {
    return { error: error.message }
  }
  componentDidCatch(error: Error) {
    this.props.onError(error.message)
  }
  render() {
    return this.state.error ? <p role="alert">This scene could not render: {this.state.error}</p> : this.props.children
  }
}

// A scan runs the whole scene as fast as it can, only for its timing. Left to draw, a canvas scene spends most of
// the scan on frames nobody sees, and a WebGL one queues hundreds at once, which can stall the GPU for the whole browser.
function skipDrawing() {
  for (const context of [window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D]) {
    if (!context) continue
    for (const name of ['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'drawImage', 'putImageData']) {
      Object.defineProperty(context.prototype, name, { configurable: true, writable: true, value: () => {} })
    }
  }
  for (const context of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!context) continue
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) {
      if (name in context.prototype) Object.defineProperty(context.prototype, name, { configurable: true, writable: true, value: () => {} })
    }
  }
}

// Browsers allow a page about 16 WebGL contexts, so the studio keeps fewer copies of a scene that uses them
let webgl = false
function watchContexts() {
  const native = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, type: string, options?: unknown) => RenderingContext | null
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
    if (type.includes('webgl')) webgl = true
    return native.call(this, type, options)
  } as typeof HTMLCanvasElement.prototype.getContext
}

function fakeReducedMotion() {
  const native = window.matchMedia.bind(window)
  window.matchMedia = (query: string) => {
    const list = native(query)
    if (!/prefers-reduced-motion\s*:\s*reduce/.test(query)) return list
    return Object.assign(Object.create(list), { matches: true, media: query }) as MediaQueryList
  }
}

export async function boot(params: URLSearchParams) {
  document.documentElement.style.overflow = 'hidden'
  const still = params.get('still') === '1'
  if (still) fakeReducedMotion()
  if (params.has('scan')) skipDrawing()
  watchContexts()
  const nativeRaf = window.requestAnimationFrame.bind(window)
  const nativeCancelRaf = window.cancelAnimationFrame.bind(window)
  const realNow = performance.now.bind(performance)
  let wakeLayout = () => {}
  const clock = installVirtualClock({ onLayout: () => wakeLayout() })
  const startedAt = clock.now()
  let failed = false
  let failure = ''
  let sequence: ReturnType<typeof createSequence> | null = null
  let paused = false
  let reported = 0
  let ready = false
  let staticScene = false
  let placingScene = false
  let syncScene = () => {}
  let loop = 0
  let loopStart = 0
  let seeking = false
  let wanted = false
  let yielding = false
  let resume: (() => void) | null = null
  let stageshow = false
  let ended = false
  let endsAt: number | null = null
  let quietSince: number | null = null
  const waitTurn = () => (yielding ? new Promise<void>((resolve) => { resume = resolve }) : undefined)
  const beats: { loop: number; name: string; at: number }[] = []
  const loopStarts: number[] = []
  const elapsedNow = () => clock.now() - startedAt
  const position = () => elapsedNow() - loopStart
  const send = (extra = {}) =>
    parent.postMessage({ type: 'retake:status', frame: clock.frame, elapsed: elapsedNow(), position: position(), loop, staticScene, ended, webgl, ...extra }, location.origin)
  const fail = (error: unknown) => {
    if (failed) return
    failed = true
    failure = errorText(error)
    playback.set({ playing: false })
    driver.sync()
    send({ ready: false, error: errorText(error) })
  }
  const watchQuiet = () => {
    if (stageshow || sequence || ended || !ready) return
    const busy = clock.pending()
    const quiet = busy.timers === 0 && busy.frames === 0 && busy.animations === 0
    if (!quiet) {
      quietSince = null
      return
    }
    quietSince ??= position()
    if (position() - quietSince >= QUIET_MS || elapsedNow() > MAX_MS) finish(quietSince)
  }
  const finish = (at: number) => {
    if (ended) return
    ended = true
    endsAt = at
    send({ endedAt: at })
  }
  const report = () => {
    watchQuiet()
    if (ended && playback.isPlaying()) {
      paused = true
      playback.set({ playing: false })
      driver.sync()
      send()
      return
    }
    const now = realNow()
    if (paused || now - reported > 150) {
      send()
      reported = now
    }
  }
  // Every move of the clock goes through here, so a composition can cut when its clip is done
  const time = {
    fps: clock.fps,
    async step(frames = 1) {
      for (let i = 0; i < frames; i++) {
        await clock.step(1)
        await sequence?.follow()
      }
    },
    async advance(milliseconds: number) {
      await clock.advance(milliseconds)
      await sequence?.follow()
    },
    flushLayout: () => clock.flushLayout(),
  }
  const playback = createPlayback(time, { now: realNow, hidden: () => document.hidden, onFrame: report, onError: fail })
  const needsPlacement = () => placingScene || ((staticScene || !playback.isPlaying()) && clock.layoutPending)
  const driver = createFrameDriver({
    running: () => ready && !failed && !seeking && (needsPlacement() ? playback.isVisible() : !staticScene && playback.isPlaying()),
    request: nativeRaf,
    cancel: nativeCancelRaf,
    tick: async (timestamp) => {
      try {
        if (needsPlacement()) {
          await playback.place()
          syncScene()
        } else await playback.tick(timestamp)
      } catch (error) {
        fail(error)
      }
    },
  })
  wakeLayout = driver.sync
  document.addEventListener('visibilitychange', () => {
    playback.set({})
    driver.sync()
  })
  window.addEventListener('error', (event) => fail(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => fail(event.reason))
  const groundStyle = document.createElement('style')
  document.head.append(groundStyle)
  const tuneStyle = document.createElement('style')
  tuneStyle.id = 'retake-tune'
  document.head.append(tuneStyle)
  const setTune = (css: unknown) => {
    tuneStyle.textContent = typeof css === 'string' ? css : ''
  }
  try {
    setTune((parent as Window & { __retakeTune?: string }).__retakeTune)
  } catch {}
  const groundTarget = () => (stageshow ? '.ss-stage' : '#scene')
  let ground: unknown = params.get('ground')
  const setGround = (value: unknown) => {
    ground = value
    groundStyle.textContent = typeof value === 'string' && /^(#[0-9a-f]{3,8}|transparent)$/i.test(value) ? `${groundTarget()} { background: ${value} !important; }` : ''
  }
  setGround(ground)
  const sceneGround = () => {
    const target = document.querySelector(groundTarget())
    if (!target) return null
    groundStyle.disabled = true
    const color = getComputedStyle(target).backgroundColor
    groundStyle.disabled = false
    return color === 'rgba(0, 0, 0, 0)' ? null : color
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== parent || event.data?.type !== 'retake:control' || failed) return
    const data = event.data
    if ('tune' in data) {
      setTune(data.tune)
      return
    }
    if (typeof data.yield === 'boolean') {
      yielding = data.yield
      if (!yielding) {
        resume?.()
        resume = null
      }
      return
    }
    if (typeof data.playing === 'boolean') wanted = data.playing
    if (seeking) {
      playback.set({ visible: data.visible, speed: data.speed })
      if (Number.isFinite(data.seek)) goal = data.seek
      return
    }
    if (typeof data.playing === 'boolean') {
      if (ended && data.playing) {
        playback.set({ visible: data.visible, speed: data.speed })
        return
      }
      paused = !data.playing
    }
    if (data.step) paused = true
    playback.set({ playing: ended ? false : data.playing, visible: data.visible, speed: data.speed })
    if (Number.isFinite(data.seek)) {
      void seekTo(data.seek)
      return
    }
    if (data.step && !ended) void playback.step().then(() => send())
    else if (paused) send()
    driver.sync()
  })
  const hold = async () => {
    seeking = true
    paused = true
    playback.set({ playing: false })
    driver.sync()
    await playback.place()
  }
  const length = () => (loopStarts.length >= 2 ? loopStarts[1] - loopStarts[0] : ended ? endsAt : null)
  const started = () => !stageshow || loop >= 1 || clock.frame > 120
  let goal = 0
  const seekTo = async (target: number) => {
    goal = target
    const pass = loop
    await hold()
    let spent = 0
    let steps = 0
    let told = false
    try {
      for (let guard = 0; guard < 60 * 60 * 5 && !failed; guard++) {
        if (started() && position() >= goal) break
        if (loop > pass && (sequence || (params.has('frame') && pass > 0))) break
        if (ended && endsAt !== null && position() >= endsAt) break
        await waitTurn()
        const began = realNow()
        await time.step(1)
        watchQuiet()
        spent += realNow() - began
        if (++steps === SLOW_STEPS) {
          if (!told && spent / steps > SLOW_STEP_MS) send({ slow: told = true })
          spent = steps = 0
        }
      }
    } catch (error) {
      fail(error)
    }
    seeking = false
    if (wanted && !failed && !ended) {
      paused = false
      playback.set({ playing: true })
    }
    driver.sync()
    // For `retake frame`, which takes the last frame when asked for a time past the end
    if (length() !== null) document.documentElement.dataset.length = String(length())
    document.documentElement.dataset.seeked = String(Math.round(goal))
    send({ seeked: goal })
  }
  const scan = async () => {
    await hold()
    let duration: number | null = null
    const rough = params.has('rough')
    const budget = Number(params.get('budget')) || Infinity
    const began = realNow()
    try {
      for (let guard = 0; guard < (MAX_MS / 1000) * 60 * (clips?.length ?? 1) && !failed; guard++) {
        if (loop >= 2 || ended) break
        // Too heavy to read here without holding up the scene being watched: the studio has it read elsewhere
        if (realNow() - began > budget) {
          send({ overBudget: true })
          return
        }
        await (rough ? time.advance(ROUGH_MS) : time.step(1))
        watchQuiet()
      }
      if (sequence) duration = sequence.result?.duration ?? null
      else if (loop >= 2) duration = loopStarts[1] - loopStarts[0]
      else if (ended && endsAt !== null) duration = endsAt
    } catch (error) {
      fail(error)
    }
    const found = { duration, beats: beats.filter((beat) => beat.loop === 1).map(({ name, at }) => ({ name, at })), ...(sequence?.result ? { clips: sequence.result.clips, height: document.getElementById('scene')?.offsetHeight } : {}) }
    // For the server, when it is the one reading
    Object.assign(window, { __retakeScan: failed ? { error: failure } : { scan: found } })
    send({ scan: found })
  }
  const startLoop = (next: number, at = elapsedNow()) => {
    loop = next
    loopStart = at
    loopStarts.push(loopStart)
    quietSince = null
    send({ loopStarted: loop })
  }
  const addBeat = (name: string) => {
    // StrictMode runs effects twice, so a step marked on mount arrives twice
    const last = beats.at(-1)
    if (last?.name === name && last.loop === loop && last.at === position()) return
    beats.push({ loop, name, at: position() })
    send({ beat: name })
  }
  window.addEventListener('retake:mark', (event) => {
    const name = (event as CustomEvent<string>).detail
    if (typeof name !== 'string') return
    if (sequence && !sequence.mark(name)) return
    if (loop < 1) startLoop(1)
    addBeat(name)
  })
  window.addEventListener('retake:loop', () => {
    if (sequence) sequence.finish()
    else if (!stageshow) startLoop(loop + 1)
  })
  window.addEventListener('retake:end', () => {
    if (sequence) sequence.finish()
    else finish(position())
  })
  const name = params.get('embed') ?? ''
  const clips = scenes.find((scene) => scene.name === name)?.clips
  try {
    const load = loaders[name]
    if (!load) throw new Error(`No scene named ${name} in retake.config.json`)
    const modules = [await load()].flat() as { default?: ComponentType }[]
    const components = modules.map((module, i) => {
      if (!module.default) throw new Error(`${clips?.[i].scene ?? name} has no default export`)
      return module.default
    })
    if (clips) {
      // The studio can start at a later clip, saying where in the composition it begins
      const first = Math.min(Number(params.get('clip')) || 0, clips.length - 1)
      sequence = createSequence({
        clips,
        components,
        first,
        clock,
        elapsed: elapsedNow,
        position,
        skip: (ms) => { loopStart += ms },
        wrap: () => startLoop(loop + 1),
        beat: addBeat,
        quietMs: QUIET_MS,
        maxMs: MAX_MS,
      })
      startLoop(1, elapsedNow() - (first ? Number(params.get('from')) || 0 : 0))
    }
    const Scene = sequence?.RetakeSequence ?? components[0]
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <div id="scene" data-layout={params.get('layout') ?? undefined}>
          <Boundary onError={fail}>
            <Scene />
          </Boundary>
        </div>
      </StrictMode>,
    )
    await clock.settle()
    const scene = document.getElementById('scene')
    if (!scene) throw new Error('The scene did not mount')
    if (sequence) {
      // One frame for the whole composition, whatever each clip measures
      scene.style.height = `${Number(params.get('tall')) || scene.offsetHeight}px`
      scene.style.overflow = 'hidden'
      await sequence.follow()
    }
    stageshow = !sequence && Boolean(scene.querySelector('.ss-stage'))
    setGround(ground)
    if (!stageshow && loop < 1) startLoop(1)
    new ResizeObserver(() => send({ height: Math.ceil(scene.getBoundingClientRect().height) })).observe(scene)
    syncScene = () => {
      if (!stageshow) return driver.sync()
      const stages = [...scene.querySelectorAll('.ss-stage')]
      const next = stages.length > 0 && stages.every((stage) => stage.hasAttribute('data-still'))
      placingScene = stages.some((stage) => stage.hasAttribute('data-placing'))
      if (staticScene !== next) {
        staticScene = next
        playback.set({})
        send()
      }
      driver.sync()
    }
    if (stageshow) {
      let counted = false
      let firstMark: { name: string; at: number } | null = null
      new MutationObserver((records) => {
        const stage = scene.querySelector<HTMLElement>('.ss-stage')
        for (const record of records) {
          if (record.target !== stage) continue
          if (record.attributeName === 'data-loop' && stage.dataset.loop) {
            counted = true
            startLoop(Number(stage.dataset.loop))
          } else if (record.attributeName === 'data-mark' && stage.dataset.mark) {
            const name = stage.dataset.mark
            if (!counted) {
              if (!firstMark) firstMark = { name, at: position() }
              else if (name === firstMark.name && beats.some((beat) => beat.loop === loop && beat.name !== name)) startLoop(loop + 1, elapsedNow() - firstMark.at)
            }
            beats.push({ loop, name, at: position() })
            send({ beat: name })
          }
        }
      }).observe(scene, { subtree: true, attributes: true, attributeFilter: ['data-loop', 'data-mark'] })
      const first = scene.querySelector<HTMLElement>('.ss-stage')
      if (first?.dataset.loop) {
        counted = true
        loop = Number(first.dataset.loop)
        loopStarts.push(loopStart)
      } else startLoop(1)
      new MutationObserver(syncScene).observe(scene, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-still', 'data-placing'] })
    }
    ready = true
    syncScene()
    if (!failed) send({ ready: true, sceneGround: sceneGround() })
    if (params.has('proxy')) {
      await hold()
      Object.assign(window, {
        __studio: {
          state: () => ({ position: position(), loop, ended, frame: clock.frame, length: length() }),
          step: async (frames: number) => {
            for (let i = 0; i < frames && !failed && !ended; i++) {
              await time.step(1)
              watchQuiet()
            }
            if (failed) throw new Error(failure)
            return { position: position(), loop, ended, length: length() }
          },
        },
      })
    } else if (params.has('scan')) await scan()
    else if (params.has('seek')) await seekTo(Number(params.get('seek')))
  } catch (error) {
    fail(error)
    const message = document.createElement('p')
    message.setAttribute('role', 'alert')
    message.textContent = `This scene could not load: ${errorText(error)}`
    Object.assign(window, { __retakeScan: { error: errorText(error) } })
    document.getElementById('root')!.replaceChildren(message)
  }
}
