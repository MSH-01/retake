import { useEffect, useImperativeHandle, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { shortSource, type Target } from './inspect'
import { SoundLane, type Audio, type Peaks } from './soundtrack'
import { AgentSetup, useAgents } from './connect'
import { ArchiveIcon, CheckIcon, ChevronExpandIcon, CloseIcon, ElementIcon, LoopIcon, MinusIcon, OpenIcon, PlusIcon, RenameIcon, SendIcon, TrashIcon } from './icons'
import { useMenu } from './menus'
import { SEND_KEYS } from './omnibar'

export type Layout = string
export type Beat = { name: string; at: number }
/** Where a clip sits in its composition: `at` is composition time; `in` and its beats are the clip's own. */
export type PlacedClip = { scene: string; at: number; in: number; length: number; beats: Beat[] }
export type Scan = { duration: number | null; beats: Beat[]; clips?: PlacedClip[]; height?: number; rough?: boolean }
export type Status = 'pending' | 'acknowledged' | 'resolved' | 'dismissed'
export type Message = { role: 'human' | 'agent'; content: string; at: string }
export type Note = {
  id: string
  scene: string
  layout: Layout
  beat: string | null
  offset: number
  at: number
  text: string
  status: Status
  thread: Message[]
  created: string
  updated: string
  resolvedBy?: 'human' | 'agent'
  target?: Target
}

const STATUS_LABEL: Record<Status, string> = { pending: 'Open', acknowledged: 'In progress', resolved: 'Resolved', dismissed: 'Dismissed' }
export const closed = (note: Note) => note.status === 'resolved' || note.status === 'dismissed'
export type Reported = { position: number; at: number }

export const FRAME = 1000 / 60

export const seconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`

const signed = (ms: number) => `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(2)}s`

export function beatAt(beats: Beat[], ms: number): Beat | null {
  let found: Beat | null = null
  for (const beat of beats) if (beat.at <= ms + 0.5) found = beat
  return found
}

export function timeOf(note: Note, scan: Scan | null) {
  const beat = note.beat && scan?.beats.find((b) => b.name === note.beat)
  return beat ? beat.at + note.offset : note.at
}

export function noteLabel(note: Note) {
  return note.beat ? `${note.beat} ${signed(note.offset)}` : 'before the first beat'
}

const notesUrl = (example: string, id?: string) => `/__retake/notes${id ? `/${encodeURIComponent(id)}` : ''}?scene=${encodeURIComponent(example)}`

async function call<T>(url: string, method: string, body?: object): Promise<T> {
  const response = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  if (!response.ok) throw new Error(`${method} ${url} failed: ${response.status}`)
  return response.json()
}

export async function loadNotes(example: string): Promise<Note[]> {
  const data = await call<{ notes?: Note[] }>(notesUrl(example), 'GET')
  return Array.isArray(data.notes) ? data.notes.map((note) => ({ ...note, scene: example })) : []
}

export const createNote = (example: string, note: Pick<Note, 'layout' | 'beat' | 'offset' | 'at' | 'target'> & { within?: string }) => call<Note>(notesUrl(example), 'POST', note).then((saved) => ({ ...saved, scene: example }))

export const patchNote = (example: string, id: string, patch: Partial<Pick<Note, 'text' | 'status' | 'at' | 'beat' | 'offset'>> & { reply?: string }) => call<Note>(notesUrl(example, id), 'PATCH', patch)

export const removeNote = (example: string, id: string) => call<{ ok: boolean }>(notesUrl(example, id), 'DELETE')

export type Proxy = {
  status: 'queued' | 'building' | 'ready' | 'failed'
  count: number
  fps: number
  start: number
  loops: boolean
  width: number
  height: number
  revision: string
  error?: string
}

export type Agent = { listening: boolean; requested: string | null; taken: string | null }

const agentUrl = (example: string) => `/__retake/agent?scene=${encodeURIComponent(example)}`
export const startAgent = (example: string) => call<Agent>(agentUrl(example), 'POST')

const waitingOnYou = (note: Note) => note.status === 'acknowledged' && note.thread.at(-1)?.role === 'agent'
export const workable = (note: Note) => Boolean(note.text.trim()) && (note.status === 'pending' || (note.status === 'acknowledged' && !waitingOnYou(note)))

export type StudioEvent = { agent?: boolean; export?: ExportState; scene?: string; proxy?: Proxy & { scene: string; layout: Layout }; proxyStale?: string; timeline?: { scene: string; layout: Layout; scan?: Scan; error?: boolean }; history?: boolean }

export type Version = { id: number; at: string; label: string; name?: string; note?: string; changed: string[]; from?: number }
export type History = { current: number; pending: boolean; versions: Version[] }

export const loadHistory = () => call<History>('/__retake/history', 'GET')
export const checkoutVersion = (id: number) => call<History>('/__retake/history', 'POST', { id })
export const nameVersion = (id: number, name: string) => call<History>('/__retake/history', 'PATCH', { id, name })

export function subscribeStudio(onEvent: (event: StudioEvent) => void) {
  const source = new EventSource('/__retake/events')
  source.onmessage = (event) => {
    try { onEvent(JSON.parse(event.data)) } catch {}
  }
  return () => source.close()
}

export async function loadScan(example: string, layout: Layout, variant: string): Promise<{ revision: number; scan: Scan | null; last?: Scan; reading?: boolean } | null> {
  const response = await fetch(`/__retake/scan?scene=${encodeURIComponent(example)}&layout=${layout}&variant=${encodeURIComponent(variant)}`)
  return response.ok ? response.json() : null
}

/** Has the server read a timeline that is too heavy for this tab. It arrives as an event; false if the server can't. */
export async function readScan(example: string, layout: Layout): Promise<boolean> {
  const response = await fetch(`/__retake/scan?scene=${encodeURIComponent(example)}&layout=${layout}&variant=`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: true }) })
  return response.ok && (await response.json()).reading
}

export function saveScan(example: string, layout: Layout, variant: string, revision: number, scan: Scan) {
  return fetch(`/__retake/scan?scene=${encodeURIComponent(example)}&layout=${layout}&variant=${encodeURIComponent(variant)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision, scan }),
  })
}

export async function loadProxy(example: string, layout: Layout, tune = ''): Promise<Proxy | null> {
  const url = `/__retake/proxy?scene=${encodeURIComponent(example)}&layout=${layout}`
  const response = await (tune ? fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tune }) }) : fetch(url))
  return response.ok ? response.json() : null
}

export function proxyIndex(proxy: Proxy | null, ms: number) {
  if (!proxy || proxy.count === 0) return null
  const index = Math.round(((ms - proxy.start) * proxy.fps) / 1000)
  if (index < 0) return 0
  if (index >= proxy.count) return proxy.status === 'ready' ? proxy.count - 1 : null
  return index
}

export const proxyFrame = (example: string, layout: Layout, proxy: Proxy, index: number) =>
  `/__retake/proxy?scene=${encodeURIComponent(example)}&layout=${layout}&revision=${proxy.revision}&frame=${index}`

export type CoverApi = { show: (ms: number, playing?: boolean) => void; hide: () => void }

// Stills kept in memory, and how many to have decoded ahead of the playhead
const KEPT_STILLS = 240
const STILLS_AHEAD = 12

export function Cover({ api, example, layout, proxy, backdrop }: { api: RefObject<CoverApi | null>; example: string; layout: Layout; proxy: Proxy | null; backdrop: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const images = useRef({ key: '', list: new Map<number, { image: HTMLImageElement; ready: Promise<void>; done: boolean }>() })
  // Counts calls to show, so a still that loads late can't cover a newer one
  const turn = useRef({ asked: 0, drawn: 0, showing: false })
  useImperativeHandle(api, () => {
    const load = (index: number) => {
      const key = `${example}:${layout}:${proxy!.revision}`
      const cache = images.current
      if (cache.key !== key) { cache.key = key; cache.list = new Map() }
      const kept = cache.list.get(index)
      if (kept) {
        cache.list.delete(index)
        cache.list.set(index, kept)
        return kept
      }
      const image = new Image()
      image.src = proxyFrame(example, layout, proxy!, index)
      const still = { image, done: false, ready: image.decode().then(() => { still.done = true }, () => { cache.list.delete(index) }) }
      cache.list.set(index, still)
      if (cache.list.size > KEPT_STILLS) cache.list.delete(cache.list.keys().next().value!)
      return still
    }
    const hide = () => {
      turn.current.showing = false
      if (canvas.current) canvas.current.hidden = true
    }
    const draw = (image: HTMLImageElement, order: number) => {
      const el = canvas.current
      if (!el || !turn.current.showing || order < turn.current.drawn) return
      turn.current.drawn = order
      if (el.width !== image.naturalWidth) el.width = image.naturalWidth
      if (el.height !== image.naturalHeight) el.height = image.naturalHeight
      const context = el.getContext('2d')
      context?.clearRect(0, 0, el.width, el.height)
      context?.drawImage(image, 0, 0)
      el.hidden = false
    }
    const show = (ms: number, playing = false) => {
      const index = proxyIndex(proxy, ms)
      if (index === null) { hide(); return }
      const order = ++turn.current.asked
      turn.current.showing = true
      const still = load(index)
      if (still.done) draw(still.image, order)
      else void still.ready.then(() => { if (still.done) draw(still.image, order) })
      if (playing) for (let i = 1; i <= STILLS_AHEAD && index + i < proxy!.count; i++) load(index + i)
    }
    return { show, hide }
  }, [proxy, example, layout])
  return <canvas ref={canvas} className="pg-proxy" hidden aria-hidden="true" style={backdrop ? { background: backdrop } : undefined} />
}

function usePlayhead(reported: Reported, playing: boolean, speed: number) {
  const [now, setNow] = useState(reported.position)
  useEffect(() => {
    setNow(reported.position)
    if (!playing) return
    let id = 0
    const tick = () => {
      setNow(reported.position + (performance.now() - reported.at) * speed)
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [reported, playing, speed])
  return now
}

/** A note at its time in the scene on screen. In a composition, `clip` says which clip it belongs to. */
export type Placed = Note & { time: number; clip?: string }

export function clipAt(clips: PlacedClip[] | undefined, ms: number) {
  let found = 0
  clips?.forEach((clip, i) => { if (clip.at <= ms + 0.5) found = i })
  return clips?.length ? { ...clips[found], index: found } : null
}

// The closest the timeline zooms in: half a second across
const MIN_SPAN = 500
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

function rulerSteps(total: number): [number, number] {
  if (total <= 1000) return [100, 20]
  if (total <= 2500) return [200, 50]
  if (total <= 6000) return [500, 100]
  if (total <= 15000) return [1000, 250]
  if (total <= 40000) return [2000, 500]
  if (total <= 90000) return [5000, 1000]
  if (total <= 180000) return [10000, 2000]
  return [30000, 5000]
}

export function Timeline({
  scan,
  notes,
  reported,
  playing,
  speed,
  disabled,
  focusId,
  proxyEnd,
  lock,
  audio,
  peaks,
  titleOf,
  onSeek,
  onScrub,
  onFocusNote,
  onOpenClip,
}: {
  scan: Scan | null
  audio: Audio | null
  peaks: Peaks | null
  proxyEnd: number | null
  lock: { start: number; end: number; label: string; onUnlock: () => void } | null
  onScrub: (ms: number | null) => void
  notes: Placed[]
  reported: Reported
  playing: boolean
  speed: number
  disabled: boolean
  focusId: string | null
  onSeek: (ms: number) => void
  onFocusNote: (id: string) => void
  titleOf: (scene: string) => string
  onOpenClip: (index: number, ms: number) => void
}) {
  const clipLane = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const overview = useRef<HTMLDivElement>(null)
  const grab = useRef<number | null>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const live = usePlayhead(reported, playing, speed)
  const duration = scan?.duration ?? null
  const total = duration ?? Math.max(10000, Math.ceil((live + 4000) / 5000) * 5000)
  const wrapped = duration ? ((live % duration) + duration) % duration : live
  const position = drag ?? Math.min(wrapped, total)
  // The part on screen. `zoomed` is what was asked for; it's kept in range here, as the length can still change
  const [zoomed, setZoomed] = useState<{ start: number; span: number } | null>(null)
  const span = Math.min(zoomed?.span ?? total, total)
  const start = clamp(zoomed?.start ?? 0, 0, total - span)
  const isZoomed = span < total
  // Several wheel events can land before the next render, and each has to build on the last
  const latest = useRef({ start, span })
  latest.current = { start, span }
  const look = (nextStart: number, nextSpan: number) => {
    const kept = clamp(nextSpan, Math.min(MIN_SPAN, total), total)
    latest.current = { start: clamp(nextStart, 0, total - kept), span: kept }
    setZoomed(kept >= total ? null : latest.current)
  }
  // `at` stays where it is on screen
  const zoomBy = (factor: number, at: number) => {
    const now = latest.current
    const next = clamp(now.span / factor, Math.min(MIN_SPAN, total), total)
    look(at - ((at - now.start) / now.span) * next, next)
  }
  const zoomAtPlayhead = (factor: number) => zoomBy(factor, position >= start && position <= start + span ? position : start + span / 2)
  const shows = (ms: number) => ms >= start && ms <= start + span
  const share = (ms: number) => (ms - start) / span
  const pct = (ms: number) => `${share(ms) * 100}%`
  // A bar is cut to the part on screen, so its name stays readable when it starts off the left edge
  const bar = (from: number, to: number) => {
    const left = Math.max(from, start)
    const right = Math.min(to, start + span)
    return right > left ? { left: pct(left), width: `calc(${((right - left) / span) * 100}% - 2px)` } : null
  }
  const beats = scan?.beats ?? []
  const segments = beats.map((beat, i) => ({ ...beat, to: beats[i + 1]?.at ?? total }))
  const current = beatAt(beats, position)
  const clips = scan?.clips
  const currentClip = clipAt(clips, position)?.index
  const [major, minor] = rulerSteps(span)
  const firstTick = Math.ceil(start / minor)
  const ticks = Array.from({ length: Math.floor((start + span) / minor) - firstTick + 1 }, (_, i) => (firstTick + i) * minor)

  const msAt = (clientX: number) => {
    const box = track.current!.getBoundingClientRect()
    return latest.current.start + clamp((clientX - box.left) / box.width, 0, 1) * latest.current.span
  }

  // Keeps up with the playhead, unless it was already out of sight because you scrolled away from it
  const lastPosition = useRef(position)
  useEffect(() => {
    const before = lastPosition.current
    lastPosition.current = position
    if (!isZoomed || drag !== null || before === position || shows(position)) return
    if (!shows(before) && Math.abs(position - before) <= 200) return
    const past = share(position)
    // Turns the page while playing, nudges for a step just over the edge, and centres anything further
    if (playing) look(position - span * 0.08, span)
    else if (past > -0.1 && past < 1.1) look(position - span * (past < 0 ? 0.02 : 0.98), span)
    else look(position - span / 2, span)
  }, [position])

  const wheel = useRef<(event: WheelEvent) => void>(() => {})
  const keys = useRef<(event: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    wheel.current = (event) => {
      const box = track.current!.getBoundingClientRect()
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        zoomBy(Math.exp(-clamp(event.deltaY, -40, 40) * 0.01), msAt(event.clientX))
      } else if (isZoomed) {
        event.preventDefault()
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
        setHover(null)
        look(latest.current.start + (delta / box.width) * latest.current.span, latest.current.span)
      }
    }
    keys.current = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
      if (event.key === '=' || event.key === '+') zoomAtPlayhead(1.5)
      else if (event.key === '-') zoomAtPlayhead(1 / 1.5)
      else if (event.key === '0') setZoomed(null)
    }
  })
  useEffect(() => {
    const el = root.current!
    // Not passive, so a pinch zooms the timeline and not the page
    const onWheel = (event: WheelEvent) => wheel.current(event)
    const onKey = (event: KeyboardEvent) => keys.current(event)
    el.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    return () => { el.removeEventListener('wheel', onWheel); window.removeEventListener('keydown', onKey) }
  }, [])

  // Dragging past either end carries on scrolling
  const pointer = useRef(0)
  const edge = useRef<(elapsed: number) => void>(() => {})
  useEffect(() => {
    edge.current = (elapsed) => {
      const box = track.current!.getBoundingClientRect()
      const past = pointer.current < box.left ? pointer.current - box.left : Math.max(0, pointer.current - box.right)
      if (!past || !isZoomed) return
      const next = clamp(start + (clamp(past, -60, 60) / 60) * span * (elapsed / 1000), 0, total - span)
      if (next === start) return
      look(next, span)
      const ms = past < 0 ? next : next + span
      setDrag(ms)
      onScrub(ms)
    }
  })
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    let last = performance.now()
    let id = requestAnimationFrame(function step(now) {
      edge.current(clamp(now - last, 0, 100))
      last = now
      id = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(id)
  }, [dragging])
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointer.current = event.clientX
    const ms = msAt(event.clientX)
    setDrag(ms)
    onScrub(ms)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    pointer.current = event.clientX
    const ms = msAt(event.clientX)
    setHover(ms)
    if (drag === null) return
    setDrag(ms)
    onScrub(ms)
  }
  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (drag === null) return
    onSeek(msAt(event.clientX))
    setDrag(null)
  }

  const open = (event: MouseEvent<HTMLDivElement>) => {
    const lane = clipLane.current?.getBoundingClientRect()
    // Even mid-seek: the double-click's own first click may have reloaded the preview
    if (!lane || event.clientY < lane.top || event.clientY > lane.bottom) return
    const ms = msAt(event.clientX)
    const clip = clipAt(clips, ms)
    if (clip) onOpenClip(clip.index, ms)
  }

  const overviewAt = (clientX: number) => {
    const box = overview.current!.getBoundingClientRect()
    return ((clientX - box.left) / box.width) * total
  }

  return (
    <div className="st-timeline" ref={root} data-zoomed={isZoomed || undefined} data-disabled={disabled || undefined} data-clips={clips ? true : undefined}>
      <div className="st-lanes">
        <div className="st-zoom" role="group" aria-label="Timeline zoom">
          <button type="button" disabled={!isZoomed} onClick={() => zoomAtPlayhead(1 / 1.5)} title="Zoom out (−), or 0 to fit it all" aria-label="Zoom out"><MinusIcon /></button>
          <button type="button" disabled={span <= MIN_SPAN} onClick={() => zoomAtPlayhead(1.5)} title="Zoom in (+), or pinch or ⌘-scroll on the timeline" aria-label="Zoom in"><PlusIcon /></button>
        </div>
        {clips && <span aria-hidden="true">Clips</span>}
        <span aria-hidden="true">Beats</span>
        <span aria-hidden="true">Notes</span>
        {audio && <span aria-hidden="true">Sound</span>}
      </div>
      <div className="st-track" ref={track} onPointerDown={down} onPointerMove={move} onPointerUp={up} onDoubleClick={open} onPointerLeave={() => setHover(null)} onPointerCancel={() => { setDrag(null); onScrub(null) }}>
        <div className="st-ruler">
          {ticks.map((ms) => (
            <span key={ms} className="st-tick" data-major={ms % major === 0 || undefined} style={{ left: pct(ms) }}>
              {ms % major === 0 && ms < start + span * 0.985 && <span className="st-tick-label">{ms / 1000}s</span>}
            </span>
          ))}
          {proxyEnd !== null && <span className="st-proxied" style={{ width: `${clamp(share(proxyEnd), 0, 1) * 100}%` }} />}
        </div>
        {clips && (
          <div className="st-clips" ref={clipLane}>
            {clips.map((clip, i) => bar(clip.at, clip.at + clip.length) && (
              <div key={i} className="st-clip" data-current={i === currentClip || undefined} style={bar(clip.at, clip.at + clip.length)!} title={`${titleOf(clip.scene)} · ${seconds(clip.length)} · double-click to open`}>
                <span>{titleOf(clip.scene)}</span>
                <button
                  type="button"
                  aria-label={`Open ${titleOf(clip.scene)}`}
                  title="Open this clip"
                  onPointerDown={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onClick={() => onOpenClip(i, i === currentClip ? position : clip.at)}
                >
                  <OpenIcon />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="st-beats">
          {segments.map((segment, i) => bar(segment.at, segment.to) && (
            <span
              key={`${segment.name}-${i}`}
              className="st-beat"
              data-current={current?.at === segment.at || undefined}
              style={bar(segment.at, segment.to)!}
              title={`${segment.name} · ${seconds(segment.at)}`}
            >
              <span>{segment.name}</span>
            </span>
          ))}
        </div>
        <div className="st-pins">
          {notes.map((note, i) => shows(note.time) && (
            <button
              key={note.id}
              type="button"
              className="st-marker st-pin"
              data-element={note.target ? true : undefined}
              data-focus={note.id === focusId || undefined}
              data-status={note.status}
              style={{ left: pct(note.time) }}
              title={note.text || 'Empty note'}
              aria-label={`Note ${i + 1}: ${note.text || 'empty'}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                onFocusNote(note.id)
                onSeek(note.time)
              }}
            >
              {i + 1}
            </button>
          ))}
        </div>
        {audio && <SoundLane audio={audio} peaks={peaks} total={total} start={start} span={span} />}
        {lock && (
          <>
            <span className="st-lock-dim" style={{ left: 0, width: `${clamp(share(lock.start), 0, 1) * 100}%` }} />
            <span className="st-lock-dim" style={{ left: `${clamp(share(lock.end), 0, 1) * 100}%`, right: 0 }} />
            <span className="st-lock" style={{ left: pct(lock.start), width: `${((lock.end - lock.start) / span) * 100}%` }} />
            <span className="st-lock-tag" style={share(lock.end) < 0.8 ? { left: `${Math.max(0, share(lock.end)) * 100}%` } : { right: `${clamp(1 - share(lock.start), 0, 0.8) * 100}%` }} title={`Looping ${lock.label}, ${seconds(lock.start)} to ${seconds(lock.end)}`}>
              <LoopIcon />
              <span>{lock.label}</span>
              <button
                type="button"
                aria-label="Stop looping this animation"
                title="Stop looping"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={lock.onUnlock}
              >
                <CloseIcon />
              </button>
            </span>
          </>
        )}
        {hover !== null && drag === null && !disabled && (
          <div className="st-ghost" style={{ left: pct(hover) }}>
            <span className="st-head-time" style={{ transform: `translateX(-${share(hover) * 100}%)` }}>{seconds(hover)}</span>
          </div>
        )}
        <div className="st-playhead" style={{ left: pct(position) }}>
          {drag !== null && <span className="st-head-time" style={{ transform: `translateX(-${share(position) * 100}%)` }}>{seconds(position)}</span>}
        </div>
      </div>
      {isZoomed && (
        <div
          className="st-overview"
          ref={overview}
          title="Drag to move along, double-click to fit it all"
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            const ms = overviewAt(event.clientX)
            grab.current = shows(ms) ? ms - start : span / 2
            look(ms - grab.current, span)
          }}
          onPointerMove={(event) => { if (grab.current !== null) look(overviewAt(event.clientX) - grab.current, span) }}
          onPointerUp={() => { grab.current = null }}
          onPointerCancel={() => { grab.current = null }}
          onDoubleClick={() => setZoomed(null)}
        >
          <span style={{ left: `${(start / total) * 100}%`, width: `${(span / total) * 100}%` }} />
          <i style={{ left: `${(position / total) * 100}%` }} />
        </div>
      )}
    </div>
  )
}

export function NotesPanel({
  head,
  foot,
  notes,
  others,
  focusId,
  fresh,
  onFocus,
  onSeek,
  onText,
  onSubmit,
  onStatus,
  onReply,
  onDelete,
}: {
  head?: ReactNode
  foot?: ReactNode
  notes: Placed[]
  others: number
  focusId: string | null
  fresh: string | null
  onFocus: (id: string | null) => void
  onSeek: (ms: number) => void
  onText: (id: string, text: string) => void
  onSubmit: (id: string, text?: string) => void
  onStatus: (id: string, status: 'pending' | 'resolved') => void
  onReply: (id: string, text: string) => void
  onDelete: (id: string) => void
}) {
  const [showClosed, setShowClosed] = useState(false)
  const open = notes.filter((note) => !closed(note))
  const shown = showClosed ? notes : open
  const hidden = notes.length - open.length
  return (
    <aside className="st-notes" aria-label="Review notes">
      <header className="st-notes-head">
        {head ?? <h2>Notes</h2>}
        {!head && <span>{open.length} open</span>}
        {hidden > 0 && (
          <button type="button" className="btn ed-flat st-filter" aria-pressed={showClosed} aria-label="Resolved notes" title={`${showClosed ? 'Hide' : 'Show'} ${hidden} resolved`} onClick={() => setShowClosed((value) => !value)}>
            <ArchiveIcon />
          </button>
        )}
      </header>
      {shown.length > 0 && (
        <ol className="st-list">
          {shown.map((note) => (
            <NoteItem
              key={note.id}
              number={notes.indexOf(note) + 1}
              note={note}
              focused={note.id === focusId}
              fresh={note.id === fresh}
              onToggle={() => onFocus(note.id === focusId ? null : note.id)}
              onSeek={() => {
                onFocus(note.id)
                onSeek(note.time)
              }}
              onText={(text) => onText(note.id, text)}
              onSubmit={(text) => onSubmit(note.id, text)}
              onStatus={(status) => onStatus(note.id, status)}
              onReply={(text) => onReply(note.id, text)}
              onDelete={() => onDelete(note.id)}
            />
          ))}
        </ol>
      )}
      {others > 0 && <p className="st-others">{others} more at other widths</p>}
      {foot}
    </aside>
  )
}

function motionLine(target: Target) {
  return target.motion.map((motion) => {
    const name = motion.name ? ` ${motion.name}` : ''
    const progress = motion.progress === null ? '' : ` · ${Math.round(motion.progress * 100)}%`
    return `${motion.kind}${name} · ${motion.duration}ms ${motion.easing}${progress}${motion.on === 'this element' ? '' : ` · on ${motion.on}`}`
  })
}

const when = (iso: string) => {
  const date = new Date(iso)
  const today = new Date().toDateString() === date.toDateString()
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return today ? `Today ${time}` : `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`
}

function Attachment({ target }: { target: Target }) {
  const [open, setOpen] = useState(false)
  const where = shortSource(target.source)
  return (
    <button type="button" className="st-attach" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <span className="st-attach-icon" aria-hidden="true">
        <ElementIcon />
      </span>
      <span className="st-attach-text">
        <span className="st-attach-name">{target.components[0] ?? target.tag}{target.text ? ` · “${target.text}”` : ''}</span>
        <span className="st-attach-meta">{[where, target.motion.length ? `${target.motion.length} animation${target.motion.length > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ')}</span>
      </span>
      {open && (
        <span className="st-attach-detail">
          <code>{target.selector}</code>
          {motionLine(target).map((line, i) => (
            <code key={i}>{line}</code>
          ))}
        </span>
      )}
    </button>
  )
}

function Composer({ placeholder, autoFocus, onSend }: { placeholder: string; autoFocus?: boolean; onSend: (text: string) => void }) {
  const [value, setValue] = useState('')
  const send = () => {
    if (!value.trim()) return
    onSend(value.trim())
    setValue('')
  }
  return (
    <div className="st-composer">
      <textarea
        rows={1}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            send()
          }
        }}
      />
      <button type="button" className={`btn st-send ${value.trim() ? 'btn-primary' : ''}`} aria-label="Send" title="Send (Enter)" disabled={!value.trim()} onClick={send}>
        <SendIcon />
      </button>
    </div>
  )
}

function NoteItem({
  number,
  note,
  focused,
  fresh,
  onToggle,
  onSeek,
  onText,
  onSubmit,
  onStatus,
  onReply,
  onDelete,
}: {
  number: number
  note: Placed
  focused: boolean
  fresh: boolean
  onToggle: () => void
  onSeek: () => void
  onText: (text: string) => void
  onSubmit: (text?: string) => void
  onStatus: (status: 'pending' | 'resolved') => void
  onReply: (text: string) => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  const item = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (focused) item.current?.scrollIntoView({ block: 'nearest' })
    else setEditing(false)
  }, [focused])
  const empty = !note.text.trim()
  return (
    <li ref={item} className="st-note" data-focus={focused || undefined} data-status={note.status}>
      <div className="st-note-row" onClick={onToggle}>
        <span className="st-marker" data-status={note.status} data-focus={focused || undefined} data-element={note.target ? true : undefined} title={STATUS_LABEL[note.status]}>{number}</span>
        <div className="st-note-main">
          {editing ? (
            <textarea
              className="st-note-edit"
              aria-label="Edit note"
              value={note.text}
              autoFocus
              onClick={(event) => event.stopPropagation()}
              onFocus={(event) => event.currentTarget.setSelectionRange(note.text.length, note.text.length)}
              onChange={(event) => onText(event.target.value)}
              onBlur={() => setEditing(false)}
              onKeyDown={(event) => {
                if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Escape') {
                  event.preventDefault()
                  setEditing(false)
                  onSubmit()
                }
              }}
            />
          ) : (
            <button type="button" className="st-note-text" aria-expanded={focused}>{note.text.trim() || <em>New note</em>}</button>
          )}
          <span className="st-note-meta">
            {waitingOnYou(note) ? <b data-state="asking">Needs your answer</b> : note.status !== 'pending' && note.status !== 'resolved' && <b data-state={note.status}>{STATUS_LABEL[note.status]}</b>}
            <span title={noteLabel(note)}>{[note.clip ?? note.beat, focused && when(note.created)].filter(Boolean).join(' · ')}</span>
          </span>
        </div>
        <button
          type="button"
          className="st-note-time"
          title="Go to this moment"
          onClick={(event) => {
            event.stopPropagation()
            onSeek()
          }}
        >
          {seconds(note.time)}
        </button>
      </div>
      {focused && (
        <div className="st-chat">
          {note.target && <Attachment target={note.target} />}
          {note.thread.map((entry, i) => (
            <div key={i} className="st-msg" data-role={entry.role}>
              <span className="st-msg-who">{entry.role === 'agent' ? 'Agent' : 'You'}<time>{when(entry.at)}</time></span>
              <p>{entry.content}</p>
            </div>
          ))}
          {empty ? (
            <Composer placeholder="What should change here?" autoFocus={fresh || !!note.target} onSend={(text) => { onText(text); onSubmit(text) }} />
          ) : (note.thread.length > 0 || note.status !== 'pending') && (
            <Composer placeholder={waitingOnYou(note) ? 'Answer the agent…' : closed(note) ? 'Reply to send it back…' : 'Reply…'} onSend={onReply} />
          )}
        </div>
      )}
      {focused && (
        <div className="st-note-actions">
          {empty ? <span /> : closed(note) ? (
            <button type="button" className="btn ed-flat" onClick={() => onStatus('pending')}>Reopen</button>
          ) : (
            <>
              <button type="button" className="btn ed-flat" onClick={() => onStatus('resolved')}><CheckIcon />Resolve</button>
              <button type="button" className="btn ed-flat" aria-pressed={editing} onMouseDown={(event) => event.preventDefault()} onClick={() => setEditing((value) => !value)} title="Edit note" aria-label="Edit note"><RenameIcon /></button>
            </>
          )}
          <button type="button" className="btn ed-flat st-delete" onClick={onDelete} title="Delete note" aria-label="Delete note"><TrashIcon /></button>
        </div>
      )}
    </li>
  )
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const fileName = (path: string) => path.split('/').pop() ?? path

const PROMPT = 'Watch my retake notes'
const PICKUP_MS = 60000

export function AgentBar({ example, notes, beforeStart }: { example: string; notes: Note[]; beforeStart: () => Promise<unknown> }) {
  const [agent, setAgent] = useState<Agent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout>
    setAgent(null)
    setError(null)
    const refresh = () =>
      call<Agent>(agentUrl(example), 'GET')
        .then((next) => {
          if (!current) return
          setAgent(next)
          clearTimeout(timer)
          const left = next.taken ? Date.parse(next.taken) + PICKUP_MS - Date.now() : 0
          if (left > 0) timer = setTimeout(refresh, left + 50)
        })
        .catch(() => {})
    void refresh()
    const unsubscribe = subscribeStudio((event) => { if (event.agent) void refresh() })
    return () => { current = false; clearTimeout(timer); unsubscribe() }
  }, [example])
  const ready = notes.filter(workable)
  const working = notes.filter((note) => note.status === 'acknowledged' && !waitingOnYou(note)).length
  const asking = notes.filter(waitingOnYou).length
  const waiting = Boolean(agent?.requested)
  const picked = Boolean(agent?.taken && Date.now() - Date.parse(agent.taken) < PICKUP_MS && ready.some((note) => note.updated <= agent.taken!))
  const active = !waiting && (working > 0 || picked)
  const added = notes.filter((note) => note.status === 'pending' && note.text.trim() && !(picked && note.updated <= agent!.taken!)).length
  const setup = useAgents()
  const run = async (action: () => Promise<Agent>) => {
    setError(null)
    try { setAgent(await action()) } catch { setError('Could not reach Retake. Is it still running?') }
  }
  const start = () => run(async () => { await beforeStart(); return startAgent(example) })
  const status = error
    ?? (waiting ? (agent?.listening ? 'Handing over…' : 'Waiting for an agent')
      : active ? `Agent working${working ? ` on ${working} note${working > 1 ? 's' : ''}` : ''}`
      : asking ? `${asking} note${asking > 1 ? 's need' : ' needs'} your answer`
      : agent?.listening ? 'Listening' : null)
  return (
    <footer className="st-agent">
      <header className="st-agent-head">
        <h3>Agents</h3>
        {status && <p className="st-agent-status" role="status" title={status} data-state={error ? 'error' : active ? 'working' : agent?.listening ? 'listening' : undefined}>{status}</p>}
      </header>
      <AgentSetup {...setup} />
      {waiting && !agent?.listening && !setup.added && (
        <p className="st-agent-help">
          Tell your agent “{PROMPT}”.
          <button type="button" onClick={() => void navigator.clipboard.writeText(PROMPT).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})}>{copied ? 'Copied' : 'Copy'}</button>
        </p>
      )}
      {waiting
        ? <button type="button" className="btn ed-flat" onClick={() => void run(() => call<Agent>(agentUrl(example), 'DELETE'))}>Cancel</button>
        : active && !added
          ? <button type="button" className="btn ed-flat" title="If the agent stopped early, hand it the unfinished notes again" onClick={() => void start()}>Send again</button>
          : <button type="button" className="btn ed-flat" disabled={!ready.length} title={`Hand your notes to your agent (${SEND_KEYS})`} onClick={() => void start()}>{active ? 'Send new notes' : 'Start agent'}{ready.length > 0 && <span>{active ? added : ready.length}</span>}</button>}
    </footer>
  )
}

export type ExportState = { id: string; scene: string; layout: Layout; format: 'mp4' | 'gif' | 'png'; status: 'rendering' | 'encoding' | 'ready' | 'failed' | 'cancelled'; done: number; total: number | null; file: string; path: string; error?: string } | null

// The largest side an MP4 can have and still play everywhere. The server holds exports to it too.
const MP4_SIDE = 4096

export function ExportMenu({ opener, onStill, example, layout, width, height, duration, hasAudio, disabled, look }: { opener: RefObject<((still?: boolean) => void) | null>; onStill: () => void; example: string; layout: Layout; width: number; height: number; duration: number | null; hasAudio: boolean; disabled: boolean; look: () => { tune: string; at: number } }) {
  const { open, setOpen, box } = useMenu()
  const [state, setState] = useState<ExportState>(null)
  const [error, setError] = useState<string | null>(null)
  const [format, setFormat] = useState<'mp4' | 'gif' | 'png'>('mp4')
  const [fps, setFps] = useState(60)
  const [videoScale, setVideoScale] = useState(2)
  const [stillScale, setStillScale] = useState(3)
  const still = format === 'png'
  const scales = [1, 2, 3].filter((n) => n === 1 || format !== 'mp4' || Math.max(width, height) * n <= MP4_SIDE)
  const scale = still ? stillScale : Math.min(videoScale, scales.at(-1)!)
  // A still is of the frame on screen, so playback stops on it
  const pick = (next: typeof format) => { if (next === 'png') onStill(); setFormat(next) }
  useImperativeHandle(opener, () => (asStill) => { if (asStill) pick('png'); else if (still) pick('mp4'); setOpen(true) })
  const [sound, setSound] = useState(true)
  useEffect(() => {
    let current = true
    void call<{ export: ExportState }>('/__retake/export', 'GET').then((data) => { if (current) setState(data.export) }).catch(() => {})
    const unsubscribe = subscribeStudio((event) => { if (event.export) setState(event.export) })
    return () => { current = false; unsubscribe() }
  }, [])
  const busy = state?.status === 'rendering' || state?.status === 'encoding'
  const percent = state?.total ? Math.min(99, Math.floor((state.done / state.total) * 100)) : null
  const progress = state?.status === 'encoding' ? 'Finishing the file…' : percent !== null ? `Rendering ${percent}%` : `Rendering frame ${state?.done ?? 0}`
  const start = async () => {
    setError(null)
    if (still) onStill()
    const response = await fetch('/__retake/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scene: example, layout, format, fps: format === 'gif' ? 20 : still ? 60 : fps, scale, sound: hasAudio && sound, duration, ...look() }),
    }).catch(() => null)
    const data = await response?.json().catch(() => null)
    if (response?.ok && data) setState(data.export)
    else setError(data?.error ?? 'Could not reach Retake. Is it still running?')
  }
  const choice = <T extends string | number>(label: string, value: T, options: [T, string][], set: (value: T) => void) => (
    <div className="ed-export-row">
      <span>{label}</span>
      <div className="ed-segment" role="group" aria-label={label}>{options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => set(key)}>{text}</button>)}</div>
    </div>
  )
  return (
    <div className="ed-export" ref={box}>
      <button type="button" className="btn btn-primary ed-export-button" aria-expanded={open} aria-haspopup="dialog" disabled={disabled && !busy} onClick={() => setOpen((value) => !value)} title="Export this scene as a video, GIF or still">
        {busy ? (percent !== null ? `Exporting ${percent}%` : 'Exporting…') : 'Export'}
      </button>
      {open && (
        <div className="ed-export-menu" role="dialog" aria-label="Export">
          {busy ? (
            <>
              <p role="status">{progress}</p>
              <progress max={state.total ?? undefined} value={state.status === 'encoding' ? state.total ?? undefined : state.total ? Math.min(state.done, state.total) : undefined} />
              <button type="button" className="btn btn-secondary" onClick={() => void call('/__retake/export', 'DELETE').catch(() => {})}>Cancel</button>
            </>
          ) : (
            <>
              {choice('Format', format, [['mp4', 'MP4'], ['gif', 'GIF'], ['png', 'Still']], pick)}
              {format === 'mp4' && choice('Frame rate', fps, [[60, '60'], [30, '30']], setFps)}
              {choice('Scale', scale, scales.map((n) => [n, `${n}×`]), still ? setStillScale : setVideoScale)}
              {hasAudio && format === 'mp4' && <label className="ed-export-row">Soundtrack<input type="checkbox" role="switch" className="ed-switch" checked={sound} onChange={(event) => setSound(event.target.checked)} /></label>}
              <p className="ed-export-spec">{Math.round(width * scale)} × {Math.round(height * scale)}{still ? ` · at ${seconds(look().at)}` : duration ? ` · ${seconds(duration)}` : ''}<small>{still ? 'The frame on screen as a lossless PNG, including unsent tuning.' : 'Exports what you see, including unsent tuning.'}</small></p>
              <button type="button" className="btn btn-primary" onClick={() => void start()}>{still ? 'Export still' : `Export ${format.toUpperCase()}`}</button>
              {(error || state?.status === 'failed') && <p className="ed-export-error" role="alert">{error ?? state?.error}</p>}
              {state?.status === 'ready' && (
                <div className="ed-export-done">
                  <span title={state.path}>{state.file}</span>
                  <a href={`/__retake/export?file=${encodeURIComponent(state.id)}`} download={state.file}>Download</a>
                  <small>Saved in {state.path?.slice(0, -state.file!.length - 1)}</small>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function Versions() {
  const [history, setHistory] = useState<History | null>(null)
  const { open, setOpen, box } = useMenu()
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<number | null>(null)
  const previous = useRef<number | null>(null)
  useEffect(() => { if (!open) setRenaming(null) }, [open])
  useEffect(() => {
    let current = true
    const refresh = () => loadHistory().then(next => { if (current) setHistory(next) }).catch(() => {})
    void refresh()
    const unsubscribe = subscribeStudio(event => { if (event.history) void refresh() })
    return () => { current = false; unsubscribe() }
  }, [])
  const go = async (id: number | undefined) => {
    if (!history || id === undefined || id === history.current || busy) return
    previous.current = history.current
    setBusy(true)
    try { setHistory(await checkoutVersion(id)) } catch {} finally { setBusy(false) }
  }
  const versions = history?.versions ?? []
  const index = versions.findIndex(version => version.id === history?.current)
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (event.metaKey || event.ctrlKey || event.altKey || target.closest('input, textarea, select, [contenteditable]')) return
      if (event.key === '[') { event.preventDefault(); void go(versions[index - 1]?.id) }
      else if (event.key === ']') { event.preventDefault(); void go(versions[index + 1]?.id) }
      else if (event.key === "'" && previous.current !== null) { event.preventDefault(); void go(previous.current) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  if (!history || index < 0) return null
  const version = versions[index]
  const rename = async (id: number, name: string) => {
    setRenaming(null)
    try { setHistory(await nameVersion(id, name)) } catch {}
  }
  return <div className="ed-versions" ref={box} data-busy={busy || undefined}>
    <button type="button" className="btn btn-secondary ed-picker ed-version" aria-expanded={open} aria-haspopup="listbox" aria-label={`Version ${index + 1}: ${version.name || version.label}`} title={`${version.name || version.label} ([ and ] step through versions)`} onClick={() => setOpen(o => !o)}>v{index + 1}<ChevronExpandIcon /></button>
    {open && <div className="ed-versions-menu" role="listbox" aria-label="Versions">
      {versions.map((item, i) => ({ item, i })).reverse().map(({ item, i }) =>
        <div key={item.id} role="option" tabIndex={0} aria-selected={item.id === history.current} className="ed-version-row" onClick={() => { if (renaming === item.id) return; void go(item.id); setOpen(false) }} onKeyDown={e => { if (e.key === 'Enter' && renaming !== item.id) { void go(item.id); setOpen(false) } }}>
          <span className="ed-version-n">v{i + 1}</span>
          <span className="ed-version-text">
            {renaming === item.id
              ? <input className="ed-version-input" autoFocus defaultValue={item.name || item.label} aria-label="Version name" maxLength={60} onClick={e => e.stopPropagation()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') void rename(item.id, e.currentTarget.value); if (e.key === 'Escape') setRenaming(null) }} onBlur={e => void rename(item.id, e.currentTarget.value)} />
              : <span>{item.name || item.label}</span>}
            {item.name && item.note && <small className="ed-version-ask">“{item.label}”</small>}
            <small>{item.changed.length ? item.changed.map(fileName).join(', ') : 'Where Retake started'} · {clock(item.at)}</small>
          </span>
          {item.id === history.current ? <span className="ed-version-check"><CheckIcon /></span> : <span />}
          {item.id !== versions[0].id && renaming !== item.id ? <button className="ed-version-edit" title="Rename" aria-label={`Rename v${i + 1}`} onClick={e => { e.stopPropagation(); setRenaming(item.id) }}><RenameIcon /></button> : <span />}
        </div>)}
      <p className="ed-versions-help"><kbd>[</kbd><kbd>]</kbd> step <kbd>'</kbd> flip to the last one</p>
    </div>}
  </div>
}
