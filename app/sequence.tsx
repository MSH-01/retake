import { useSyncExternalStore, type ComponentType } from 'react'
import type { ClipSpec } from 'virtual:retake/scenes'
import type { ClockControl } from './clock'
import type { Beat, PlacedClip } from './studio'

const FRAME = 1000 / 60

/**
 * Plays a composition's clips one after another. Each is mounted at its cut, so it starts from its own beginning,
 * and gives way when it calls loop() or end(), reaches its out time, or goes quiet.
 *
 * Finding that a clip has gone quiet, and running one up to its in time, take clock time that isn't part of the
 * composition. `skip` gives that time back.
 */
export function createSequence({ clips, components, first, clock, elapsed, position, skip, wrap, beat, quietMs, maxMs }: {
  clips: ClipSpec[]
  components: ComponentType[]
  first: number
  clock: ClockControl
  elapsed: () => number
  position: () => number
  skip: (ms: number) => void
  wrap: () => void
  beat: (name: string) => void
  quietMs: number
  maxMs: number
}) {
  let index = first
  let cycle = 1
  let entered = ''
  let checked = ''
  let startedAt = 0
  let playing = false
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let placed: PlacedClip[] = []
  let finished: { duration: number; clips: PlacedClip[] } | null = null
  const listeners = new Set<() => void>()
  const key = () => `${cycle}-${index}`
  const local = () => elapsed() - startedAt
  const quiet = () => {
    const busy = clock.pending()
    return busy.timers === 0 && busy.frames === 0 && busy.animations === 0
  }

  // Called while the clip renders, before its own effects can mark a step. StrictMode renders twice.
  const enter = () => {
    if (entered === key()) return
    entered = key()
    startedAt = elapsed()
    playing = true
    running = clips[index].in > 0
    const clip = clips[index]
    placed[index] = { scene: clip.scene, at: position(), in: clip.in, length: 0, beats: [] }
    clearTimeout(timer)
    if (clip.out !== null) timer = setTimeout(cut, clip.out)
  }

  // From here until the next clip renders, anything the old one says is ignored
  function cut() {
    if (!playing) return
    playing = false
    clearTimeout(timer)
    placed[index].length = position() - placed[index].at
    if (index === clips.length - 1) {
      finished = { duration: position(), clips: placed }
      placed = []
      index = 0
      cycle += 1
      wrap()
    } else index += 1
    for (const listener of listeners) listener()
  }

  async function runUp() {
    const clip = clips[index]
    const now = entered
    const scene = document.getElementById('scene')
    // The cut can land inside a frame; keep what is left of that frame
    const target = clip.in + local()
    const from = elapsed()
    if (scene) scene.style.opacity = '0'
    try {
      while (target - local() > 0.01) {
        await clock.advance(Math.min(FRAME, target - local()))
        if (entered !== now || !playing) throw new Error(`The clip "${clip.scene}" ends before its in time, ${clip.in / 1000}s`)
      }
    } finally {
      if (scene) scene.style.opacity = ''
    }
    skip(elapsed() - from)
    running = false
    const current = placed[index].beats.at(-1)
    if (current) beat(current.name)
  }

  return {
    get result() { return finished },
    finish() {
      if (clips[index].out === null) cut()
    },
    /** Notes the step on its clip, and says whether it is also a step of the composition. */
    mark(name: string) {
      if (!playing) return false
      const step: Beat = { name, at: local() }
      const last = placed[index].beats.at(-1)
      if (last?.name !== name || last.at !== step.at) placed[index].beats.push(step)
      return !running
    },
    /** Run after every step of the clock. */
    async follow() {
      for (let guard = 0; guard <= clips.length; guard++) {
        const clip = clips[index]
        if (checked !== entered) {
          checked = entered
          if (document.querySelector('#scene .ss-stage')) throw new Error(`"${clip.scene}" is a Stageshow scene, which can't be a clip yet`)
          if (running) await runUp()
        }
        if (local() > maxMs) throw new Error(`The clip "${clip.scene}" has no end. Add loop() or end() to it, or give the clip an out time.`)
        if (!quiet()) return
        const from = elapsed()
        while (quiet() && elapsed() - from < quietMs) await clock.step(1)
        if (!quiet()) return
        if (from - startedAt < 1) throw new Error(`The clip "${clip.scene}" doesn't move, so it has no length. Give it an out time in retake.config.json.`)
        skip(elapsed() - from)
        cut()
        await clock.settle()
      }
    },
    RetakeSequence() {
      const now = useSyncExternalStore((listener) => { listeners.add(listener); return () => void listeners.delete(listener) }, key)
      return <RetakeClip key={now} enter={enter} Scene={components[Number(now.split('-')[1])]} />
    },
  }
}

function RetakeClip({ enter, Scene }: { enter: () => void; Scene: ComponentType }) {
  enter()
  return <Scene />
}
