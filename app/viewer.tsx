import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { scenes } from 'virtual:retake/scenes'
import { TunePanel, type Picked } from './dials'
import { describeTunes, groupsOf, rulesFor, untuned, type Group, type Tune, type Tuned } from './tune'
import { ExportMenu, type ExportOpener } from './export'
import { AgentBar, Cover, FRAME, NotesPanel, Timeline, Versions, beatAt, clipAt, closed, createNote, loadNotes, loadProxy, loadScan, patchNote, readScan, startAgent, saveScan, seconds, removeNote, subscribeStudio, timeOf, workable, type CoverApi, type Layout, type Note, type Placed, type Proxy, type Reported, type Scan } from './studio'
import { elementAt, inspect, labelOf, motionOf, startPicking, stopPicking, type Box, type Target } from './inspect'
import { usePeaks, useSoundtrack } from './soundtrack'
import { CameraIcon, ChevronLeftIcon, ChevronRightIcon, CommentIcon, DimIcon, ExpandIcon, GridIcon, NoteIcon, LoopIcon, PauseIcon, PlayIcon, ReduceIcon, SoundOffIcon, SoundOnIcon, TuneIcon } from './icons'
import '@fontsource-variable/geist-mono'
import './editor.css'
import { MoreMenu, SceneMenu } from './menus'
import { Omnibar, opensOmnibar, SEND_KEYS, sendsNotes, type Command } from './omnibar'
import { readTheme, setTheme } from './theme'
import { Logo } from './logo'

/** The composition a clip was opened from. `from` is where the clip's own 0s falls in it. */
type Parent = { name: string; index: number; from: number; at?: number; tall?: number }
type Place = { index: number; at: number; tall: number }

const SPEEDS = [1, 2, 0.25, 0.5]
const titleOf = (name: string) => scenes.find(scene => scene.name === name)?.title ?? name

function parentIn(params: URLSearchParams, scene: string): Parent | null {
  const name = params.get('in') ?? ''
  const index = Number(params.get('clip'))
  return scenes.find(item => item.name === name)?.clips?.[index]?.scene === scene ? { name, index, from: Number(params.get('from')) || 0 } : null
}

type Slot = { id: number; gen: number; src: string; at: number | null; ready: boolean }

// Tuning and mute settings saved when this was called cue.
for (const key of Object.keys(localStorage)) {
  if (!key.startsWith('cue:')) continue
  const renamed = `retake:${key.slice(4)}`
  if (localStorage.getItem(renamed) === null) localStorage.setItem(renamed, localStorage.getItem(key)!)
  localStorage.removeItem(key)
}

function readTunes(key: string): { tunes: Record<string, Tune>; picked: Picked | null } {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (saved && typeof saved.tunes === 'object') return { tunes: saved.tunes, picked: saved.picked ?? null }
  } catch {}
  return { tunes: {}, picked: null }
}
const PARK_EVERY = 3000
const MAX_PARKED = 12
// How long a scene's timeline may take to read in this tab before the server takes over
const SCAN_BUDGET = 1500
const MAX_PARKED_WEBGL = 3
// Below this many frames a second the recorded stills, at 30, look better than the scene itself
const SLOW_FPS = 24
const SLOW_AFTER = 800
// How far the stills must reach past the playhead before playing from them while they are still rendering
const STILLS_LEAD = 4000
const IDLE_MS = 1500
const WORST_GAP = 4500
const RELOAD_COST = 1500
const PROMOTE_MARGIN = 300
const LEAD_IN = 300
const HOLD = 500

/** Squares measured out from the centre, in the scene's own pixels. Lines stay one screen pixel wide. */
function Grid({ width, height, scale }: { width: number; height: number; scale: number }) {
  const cell = width > 800 ? 80 : 40
  return (
    <svg className="ed-grid" width={width} height={height} strokeWidth={1 / scale} aria-hidden="true">
      <pattern id="ed-grid" x={width / 2 - cell / 2} y={height / 2 - cell / 2} width={cell} height={cell} patternUnits="userSpaceOnUse"><path d={`M${cell / 2} 0V${cell}M0 ${cell / 2}H${cell}`} /></pattern>
      <rect width={width} height={height} fill="url(#ed-grid)" stroke="none" />
      <path d={`M${width / 2} 0V${height}M0 ${height / 2}H${width}`} />
    </svg>
  )
}

function Viewer() {
  const initial = new URLSearchParams(location.search).get('scene')
  const [name, setName] = useState(scenes.some(e => e.name === initial) ? initial! : scenes[0].name)
  const selected = scenes.find(e => e.name === name)!
  const comp = selected.clips
  const sources = comp ? [...new Set(comp.map(clip => clip.scene))] : [name]
  const [parent, setParent] = useState(() => parentIn(new URLSearchParams(location.search), name))
  const widths = Object.entries(selected.widths)
  const [chosenLayout, setLayout] = useState(() => new URLSearchParams(location.search).get('layout') ?? widths[0][0])
  const layout: Layout = selected.widths[chosenLayout] ? chosenLayout : widths[0][0]
  const width = selected.widths[layout]
  const [ended, setEnded] = useState(false)
  const [still, setStill] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const motionOverride = useRef(false)
  const [autoplay, setAutoplay] = useState(() => { try { return localStorage.getItem('retake:autoplay') === '1' } catch { return false } })
  const autoplayRef = useRef(autoplay)
  autoplayRef.current = autoplay
  const [playing, setPlaying] = useState(autoplay)
  const [speed, setSpeed] = useState(1)
  // Plays the scene round again at its end, or stops there, whichever way the scene itself is written
  const [repeat, setRepeat] = useState(() => { try { return localStorage.getItem('retake:loop') !== '0' } catch { return true } })
  const repeatRef = useRef(repeat)
  repeatRef.current = repeat
  const [muted, setMuted] = useState(() => { try { return localStorage.getItem('retake:muted') === '1' } catch { return false } })
  const [height, setHeight] = useState(460)
  const [ready, setReady] = useState(false)
  const [staticScene, setStaticScene] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reported, setReported] = useState<Reported>({ position: 0, at: 0 })
  const position = useRef(0)
  const inFlight = useRef(false)
  const [scan, setScan] = useState<Scan | null>(null)
  const [scanRevision, setScanRevision] = useState<number | null>(null)
  const [scanEpoch, setScanEpoch] = useState(0)
  // Reads the timeline here however long it takes, when the server can't
  const [patient, setPatient] = useState(false)
  const [notes, setNotes] = useState<Note[]>([])
  const [notesFor, setNotesFor] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)
  const [proxy, setProxy] = useState<Proxy | null>(null)
  const [tunes, setTunes] = useState<Record<string, Tune>>(() => readTunes(`retake:tunes:${name}:${layout}`).tunes)
  const swap = useRef<number | null>(null)
  const playingRef = useRef(false)
  const proxyWanted = useRef<string | null>(null)
  const refetchProxy = useRef<(() => Promise<void>) | null>(null)
  const stillsTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const tunesRef = useRef(tunes)
  tunesRef.current = tunes
  playingRef.current = playing
  const tuneRules = useRef(new Map<string, string>())
  const appliedCss = useRef('')
  const [picked, setPicked] = useState<Picked | null>(() => readTunes(`retake:tunes:${name}:${layout}`).picked)
  const [tab, setTab] = useState<'notes' | 'tune'>('notes')
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [unlockedFor, setUnlockedFor] = useState<string | null>(null)
  const lockRef = useRef<{ start: number; end: number } | null>(null)
  const loopSlot = useRef<number | null>(null)
  const looping = useRef(false)
  const [tool, setTool] = useState<'comment' | 'tune'>('comment')
  const stills = still ? null : proxy
  // Scenes too heavy to play live here. They play from the recorded stills instead, once there are some.
  const [slow, setSlow] = useState<Record<string, boolean>>({})
  const pace = useRef<{ slot: number; at: number; frame: number; last: number } | null>(null)
  const [webgl, setWebgl] = useState(false)
  // While the stills are on screen the live scene is left where it was, at `liveAt`, and only catches up when needed
  const behind = useRef(false)
  const liveAt = useRef(0)
  const cover = useRef<CoverApi | null>(null)
  const [stageGround, setStageGround] = useState<string | null>(null)
  const frames = useRef(new Map<number, HTMLIFrameElement>())
  const canvasBox = useRef<HTMLDivElement>(null)
  const nextSlot = useRef(1)
  const liveId = useRef(0)
  const scanFrame = useRef<HTMLIFrameElement>(null)
  const visible = useRef(false)
  const transportDisabled = !ready || still || staticScene
  const extra = ''
  const scanned = useRef('')
  const base = `?embed=${name}&layout=${layout}&still=${still ? 1 : 0}`
  const landing = useRef<{ at: number; place?: Place } | null>(null)
  const placeAt = (ms: number) => {
    const clip = comp ? clipAt(scan?.clips, ms) : null
    return clip && scan?.height ? { index: clip.index, at: clip.at, tall: scan.height } : undefined
  }
  const jump = (ms: number, place = placeAt(ms)) => `${base}&seek=${Math.round(ms)}${place ? `&clip=${place.index}&from=${place.at}&tall=${place.tall}` : ''}`
  const [slots, setSlots] = useState<Slot[]>(() => [{ id: 0, gen: 0, src: base, at: null, ready: false }])
  const [seeks, setSeeks] = useState(0)
  const scanSource = `?embed=${name}&layout=${layout}&still=0&scan=1${patient ? '' : `&budget=${SCAN_BUDGET}`}`
  const proxyEnd = stills && stills.count > 0 ? (stills.status === 'ready' ? scan?.duration ?? stills.start + (stills.count * 1000) / stills.fps : stills.start + (stills.count * 1000) / stills.fps) : null
  const heavy = Boolean(slow[`${name}:${layout}`])
  const covered = (ms: number, lead = 0) => Boolean(stills && stills.count > 0 && (stills.status === 'ready' || (proxyEnd ?? 0) - ms > lead))
  const [picking, setPicking] = useState(false)
  const groups = useMemo(() => (picked ? groupsOf(picked.target) : []), [picked])
  const activeGroup = groups.find(group => group.key === activeKey) ?? groups[0] ?? null
  const lockId = picked && activeGroup ? `${picked.at}|${activeGroup.key}` : null
  const lockValue = activeGroup ? tunes[activeGroup.key]?.value ?? untuned(activeGroup) : null
  const lock = tab === 'tune' && picked && activeGroup && lockValue && scan?.duration && lockId !== unlockedFor && !still && !staticScene
    ? (() => {
        const start = Math.max(0, Math.round(picked.at - (activeGroup.progress ?? 0) * activeGroup.duration - activeGroup.delay - LEAD_IN))
        const end = Math.min(scan.duration - FRAME, start + LEAD_IN + lockValue.delay + lockValue.duration + HOLD)
        return { start, end, label: activeGroup.label }
      })()
    : null
  // Shown from the stills, playing or not. The lead only matters on the way in.
  const filmed = heavy && !staticScene && !lock && !picking && Boolean(scan?.duration) && covered(reported.position, behind.current ? 0 : STILLS_LEAD)
  const stillsRef = useRef(stills)
  stillsRef.current = stills
  const here = notes.filter(note => note.layout === layout)
  const placed: Placed[] = here.flatMap((note): Placed[] => {
    if (!comp) return [{ ...note, time: timeOf(note, scan) }]
    for (const clip of scan?.clips ?? []) {
      const at = timeOf(note, { duration: null, beats: clip.beats })
      if (clip.scene === note.scene && at >= clip.in - 1 && at <= clip.in + clip.length) return [{ ...note, time: clip.at + at - clip.in, clip: titleOf(clip.scene) }]
    }
    return []
  }).sort((a, b) => a.time - b.time)
  const report = (ms: number) => { position.current = ms; setReported({ position: ms, at: performance.now() }) }
  const promote = (slot: Slot, target: number, current: number, settled: boolean) => {
    const previous = liveId.current
    liveId.current = slot.id
    frames.current.get(previous)?.contentWindow?.postMessage({ type: 'retake:control', playing: false }, location.origin)
    const next = frames.current.get(slot.id)?.contentWindow
    next?.postMessage({ type: 'retake:control', yield: false }, location.origin)
    next?.postMessage({ type: 'retake:control', playing: false, speed, visible: visible.current, seek: target }, location.origin)
    setSlots(list => list.flatMap(s => s.id === slot.id ? [{ ...s, at: null }] : s.id === previous ? (ready ? [{ ...s, at: settled ? current : null, ready: settled }] : []) : [s]))
  }
  const reloadLive = (target: number) => {
    setReady(false)
    setSlots(list => list.map(s => s.id === liveId.current ? { ...s, gen: s.gen + 1, src: jump(target) } : s))
  }
  const warming = (data: object, all = false) => {
    for (const slot of slots) if (slot.id !== liveId.current && slot.id !== swap.current && slot.id !== loopSlot.current && (all || !slot.ready)) frames.current.get(slot.id)?.contentWindow?.postMessage({ type: 'retake:control', ...data }, location.origin)
  }
  const leaveLive = () => {
    if (behind.current) return
    behind.current = true
    liveAt.current = position.current
    inFlight.current = false
    send({ playing: false })
    send({ yield: true })
  }
  const seek = (ms: number, live = false) => {
    const end = scan?.duration ?? Infinity
    const locked = lockRef.current
    const target = Math.max(0, Math.min(locked ? Math.min(Math.max(ms, locked.start), locked.end) : ms, end - FRAME))
    if (!live && filmed && covered(target)) {
      leaveLive()
      setPlaying(false)
      setEnded(false)
      cover.current?.show(target)
      report(target)
      return
    }
    const current = behind.current ? liveAt.current : position.current
    if (behind.current) send({ yield: false })
    behind.current = false
    if (swap.current !== null) {
      const pending = swap.current
      swap.current = null
      setSlots(list => list.filter(s => s.id !== pending))
    }
    setPlaying(false)
    setEnded(false)
    cover.current?.show(target)
    report(target)
    const settled = !inFlight.current
    inFlight.current = true
    setSeeks(n => n + 1)
    const ahead = ready && target >= current ? target - current : Infinity
    const liveCost = Math.min(ahead, target - (placeAt(target)?.at ?? 0) + RELOAD_COST)
    const parked = slots.filter(s => s.id !== liveId.current && s.ready && s.at !== null && s.at <= target + 40).sort((a, b) => b.at! - a.at!)[0]
    if (parked && target - parked.at! + PROMOTE_MARGIN < liveCost) promote(parked, target, current, settled)
    else if (ahead <= liveCost) send({ seek: target })
    else reloadLive(target)
    warming({ yield: true })
  }
  const nameRef = useRef(name)
  nameRef.current = name
  const sourcesRef = useRef(sources)
  sourcesRef.current = sources
  const drafts = useRef(new Map<string, string>())
  const draftTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const merge = (list: Note[]) => list.map(note => drafts.current.has(note.id) ? { ...note, text: drafts.current.get(note.id)! } : note)
  const loadAll = () => Promise.all(sources.map(loadNotes)).then(lists => lists.flat())
  const refresh = () => loadAll().then(list => { if (nameRef.current === name) setNotes(merge(list)) })
  const sceneOf = (id: string) => notes.find(note => note.id === id)?.scene ?? name
  const upsert = (note: Note) => sourcesRef.current.includes(note.scene) && setNotes(list => list.some(n => n.id === note.id) ? list.map(n => n.id === note.id ? merge([note])[0] : n) : [...list, note])
  const addNote = async (target?: Target) => {
    const clip = comp ? clipAt(scan?.clips, position.current) : null
    if (comp && !clip) return
    setTab('notes')
    const at = clip ? position.current - clip.at + clip.in : position.current
    const beat = beatAt((clip ?? scan)?.beats ?? [], at)
    setPlaying(false)
    const note = await createNote(clip?.scene ?? name, { ...(clip ? { within: name } : {}), layout, beat: beat?.name ?? null, offset: Math.round(at - (beat?.at ?? 0)), at: Math.round(at), ...(target ? { target } : {}) })
    upsert(note)
    setFocusId(note.id)
    setFresh(note.id)
  }
  const editText = (id: string, text: string) => {
    const scene = sceneOf(id)
    drafts.current.set(id, text)
    setNotes(list => list.map(note => note.id === id ? { ...note, text } : note))
    clearTimeout(draftTimers.current.get(id))
    draftTimers.current.set(id, setTimeout(() => {
      void patchNote(scene, id, { text }).then(note => {
        if (drafts.current.get(id) === text) drafts.current.delete(id)
        upsert(note)
      })
    }, 400))
  }
  // Notes and replies still on their way to the server, which the agent has to wait for
  const writes = useRef(new Set<Promise<unknown>>())
  const writing = (write: Promise<unknown>) => {
    writes.current.add(write)
    return write.finally(() => writes.current.delete(write))
  }
  const submitText = (id: string, typed?: string) => {
    const note = notes.find(n => n.id === id)
    clearTimeout(draftTimers.current.get(id))
    setFocusId(null)
    setFresh(null)
    if (!note) return
    const text = typed ?? note.text
    if (!text.trim() && note.thread.length === 0) { deleteNote(id); return }
    void writing(patchNote(note.scene, id, { text }).then(saved => {
      if (drafts.current.get(id) === text) drafts.current.delete(id)
      upsert(saved)
    }))
  }
  const saveDrafts = () => Promise.all([...drafts.current].map(async ([id, text]) => {
    clearTimeout(draftTimers.current.get(id))
    const saved = await patchNote(sceneOf(id), id, { text })
    if (drafts.current.get(id) === text) drafts.current.delete(id)
    upsert(saved)
  }))
  const sendNotes = async () => {
    await Promise.all(writes.current)
    await saveDrafts()
    if (!(await loadAll()).some(workable)) return
    setView(null)
    setTab('notes')
    await startAgent(name)
  }
  const setStatus = (id: string, status: 'pending' | 'resolved') => void patchNote(sceneOf(id), id, { status }).then(upsert)
  const reply = (id: string, text: string) => void writing(patchNote(sceneOf(id), id, { reply: text }).then(upsert))
  const deleteNote = (id: string) => { const scene = sceneOf(id); setNotes(list => list.filter(note => note.id !== id)); void removeNote(scene, id) }
  const everyFrame = (data: object) => {
    for (const frame of [...frames.current.values(), scanFrame.current]) frame?.contentWindow?.postMessage({ type: 'retake:control', ...data }, location.origin)
  }
  const togglePlay = () => {
    if (ended && !playing) {
      if (filmed) { leaveLive(); setEnded(false); report(0); setPlaying(true) }
      else { seek(0); setTimeout(() => setPlaying(true), 60) }
      return
    }
    setPlaying(p => !p)
  }
  const send = (data: object) => frames.current.get(liveId.current)?.contentWindow?.postMessage({ type: 'retake:control', ...data }, location.origin)
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => { if (!motionOverride.current) setStill(preference.matches) }
    preference.addEventListener('change', change)
    return () => preference.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.data?.type !== 'retake:status') return
      if (event.source === scanFrame.current?.contentWindow) {
        if (event.data.error && comp) { setError(String(event.data.error)); setPlaying(false) }
        if (event.data.overBudget) {
          const revision = scanRevision
          setScanRevision(null)
          void readScan(name, layout).catch(() => false).then(reading => { if (!reading && nameRef.current === name) { setPatient(true); setScanRevision(revision) } })
        }
        if (event.data.scan) {
          setScan(event.data.scan)
          setScanRevision(null)
          if (scanRevision !== null && event.data.scan.duration) void saveScan(name, layout, extra, scanRevision, event.data.scan)
        }
        return
      }
      const slot = slots.find(s => frames.current.get(s.id)?.contentWindow === event.source)
      if (!slot) return
      if (event.data.slow) setSlow(list => ({ ...list, [`${name}:${layout}`]: true }))
      if (slot.id !== liveId.current) {
        if (event.data.error) setSlots(list => list.filter(s => s.id !== slot.id))
        else if (Number.isFinite(event.data.seeked) && swap.current === slot.id) {
          swap.current = null
          const stale = liveId.current
          const target = position.current
          inFlight.current = true
          promote({ ...slot, ready: true, at: event.data.position }, target, target, false)
          setSlots(list => list.filter(s => s.id !== stale))
          if (playing && !still) frames.current.get(slot.id)?.contentWindow?.postMessage({ type: 'retake:control', playing: true }, location.origin)
        }
        else if (Number.isFinite(event.data.seeked)) setSlots(list => list.map(s => s.id === slot.id && s.gen === slot.gen ? { ...s, ready: true, at: event.data.position } : s))
        else if (slot.ready && Number.isFinite(event.data.position) && event.data.position !== slot.at) setSlots(list => list.map(s => s.id === slot.id && s.gen === slot.gen ? { ...s, at: event.data.position } : s))
        return
      }
      if (Number.isFinite(event.data.seeked)) { inFlight.current = false; if (!behind.current) cover.current?.hide(); warming({ yield: playingRef.current }, true) }
      if (event.data.webgl) setWebgl(true)
      if (Number.isFinite(event.data.frame) && playing && scan && scanRevision === null && !inFlight.current && !behind.current) {
        const now = performance.now()
        const from = pace.current
        if (!from || from.slot !== slot.id || now - from.last > 1500 || event.data.frame < from.frame) pace.current = { slot: slot.id, at: now, frame: event.data.frame, last: now }
        else if (now - from.at >= SLOW_AFTER) {
          if (((event.data.frame - from.frame) * 1000) / (now - from.at) < SLOW_FPS) setSlow(list => ({ ...list, [`${name}:${layout}`]: true }))
          pace.current = { slot: slot.id, at: now, frame: event.data.frame, last: now }
        } else from.last = now
      } else pace.current = null
      if (Number.isFinite(event.data.position) && !inFlight.current && !behind.current) report(event.data.position)
      if (event.data.ended && !inFlight.current && !behind.current) {
        setEnded(true)
        setPlaying(false)
        if (repeatRef.current && playing && scan?.duration) { seek(0); setTimeout(() => setPlaying(true), 60) }
      }
      // A scene that loops by itself has just gone round: with looping off, stop on its last frame
      if (event.data.loopStarted > 1 && playing && !repeatRef.current && !inFlight.current && !behind.current && !lockRef.current && scan?.duration) {
        seek(scan.duration - FRAME)
        setEnded(true)
      }
      if (typeof event.data.staticScene === 'boolean') setStaticScene(event.data.staticScene)
      if (Number.isFinite(event.data.height)) setHeight(Math.max(1, event.data.height))
      if (event.data.error) { setError(String(event.data.error)); setReady(false); setPlaying(false) }
      else if (event.data.ready) { if (typeof event.data.sceneGround === 'string') setStageGround(event.data.sceneGround); setEnded(false); setReady(true); send({ playing: playing && !still && !filmed, speed, visible: visible.current }) }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [playing, speed, still, slots, scan, scanRevision, name, layout, extra, filmed])
  useEffect(() => { send({ playing: playing && !still && !filmed, speed }); if (playing && !inFlight.current && !filmed) cover.current?.hide(); if (!inFlight.current) warming({ yield: playing }, true) }, [playing, speed, still, filmed])
  // Plays from the stills
  useEffect(() => {
    if (!filmed || !playing) return
    leaveLive()
    let from = position.current
    let since = performance.now()
    let told = since
    let frame = requestAnimationFrame(function tick() {
      const now = performance.now()
      const end = scan!.duration!
      let ms = from + (now - since) * speed
      if (ms >= end) {
        if (!repeatRef.current) {
          cover.current?.show(end - FRAME)
          report(end - FRAME)
          setPlaying(false)
          setEnded(true)
          return
        }
        ms %= end
        from = ms
        since = now
        told = 0
      }
      cover.current?.show(ms, true)
      position.current = ms
      if (now - told > 150) { report(ms); told = now }
      frame = requestAnimationFrame(tick)
    })
    report(from)
    return () => { cancelAnimationFrame(frame); if (behind.current) report(position.current) }
  }, [filmed, playing, speed, scan])
  // Found to be heavy while still catching up: the stills have the frame already, so stop there
  useEffect(() => {
    if (!filmed || playing || behind.current || !inFlight.current) return
    leaveLive()
    cover.current?.show(position.current)
  }, [filmed])
  // Back to the live scene: to pick an element, or when the stills run out or no longer match it
  useEffect(() => {
    if (filmed || !behind.current) return
    seek(position.current, true)
    if (playing) setTimeout(() => setPlaying(true), 60)
  }, [filmed])
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting
      send({ visible: visible.current })
    })
    if (canvasBox.current) observer.observe(canvasBox.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    setReady(false); setStaticScene(false); setError(null)
    const url = new URL(location.href); url.searchParams.set('scene', name); url.searchParams.set('layout', layout)
    for (const [key, value] of Object.entries({ in: parent?.name, clip: parent?.index, from: parent?.from })) value === undefined ? url.searchParams.delete(key) : url.searchParams.set(key, String(value))
    history.replaceState(null, '', url)
  }, [name, still, layout])
  useEffect(() => {
    setStageGround(null)
    setWebgl(false)
  }, [name])
  const firstLayout = useRef(true)
  useEffect(() => {
    if (firstLayout.current) { firstLayout.current = false; return }
    const id = nextSlot.current++
    const land = landing.current
    landing.current = null
    liveId.current = id
    inFlight.current = land !== null
    behind.current = false
    pace.current = null
    cover.current?.hide()
    setReady(false)
    setSlots([{ id, gen: 0, src: land ? jump(land.at, land.place ?? { index: 0, at: 0, tall: 0 }) : base, at: null, ready: false }])
    report(land?.at ?? 0)
  }, [name, still, layout])
  useEffect(() => {
    let current = true
    // After an edit the old timeline stays up until the new one is read
    const key = `${name}:${layout}:${still}`
    if (scanned.current !== key) setScan(null)
    scanned.current = key
    setScanRevision(null)
    setPatient(false)
    void loadScan(name, layout, extra).then(cached => {
      if (!current || !cached) return
      if (cached.scan) setScan(cached.scan)
      // From before an edit: close enough to show until the new one is read
      else if (cached.last) setScan(from => from ?? { ...cached.last!, rough: true })
      if (!cached.scan && !cached.reading) setScanRevision(cached.revision)
    })
    return () => { current = false }
  }, [name, still, layout, scanEpoch])
  useEffect(() => {
    const duration = scan?.duration
    if (!duration || still || staticScene || !ready || playing || slots.some(s => s.id !== liveId.current && s.id !== loopSlot.current && !s.ready)) return
    const timer = setTimeout(() => {
      if (inFlight.current) return
      const parked = slots.filter(s => s.id !== liveId.current && s.id !== loopSlot.current && s.at !== null).sort((a, b) => a.at! - b.at!)
      // A heavy scene has its stills to show, and running copies of it would hold up the whole studio
      const most = heavy ? 1 : webgl ? MAX_PARKED_WEBGL : MAX_PARKED
      const every = Math.max(PARK_EVERY, duration / most)
      const marks = [-WORST_GAP, ...parked.map(s => s.at!), duration]
      let gap = -1
      for (let i = 1; i < marks.length; i++) if (marks[i] - Math.max(0, marks[i - 1]) > WORST_GAP && (gap < 0 || marks[i] - marks[i - 1] > marks[gap] - marks[gap - 1])) gap = i
      if (gap > 0 && parked.length < most) {
        const from = Math.max(0, marks[gap - 1])
        const at = marks[gap - 1] < 0 ? 0 : Math.round(from + Math.min(every, (marks[gap] - from) / 2))
        const id = nextSlot.current++
        setSlots(list => [...list, { id, gen: 0, src: jump(at), at: null, ready: false }])
        return
      }
      if (parked.length <= most) return
      let crowded = parked.length > 2 ? 1 : parked.length - 1
      for (let i = 2; i < parked.length; i++) if (parked[i].at! - parked[i - 1].at! < parked[crowded].at! - parked[crowded - 1].at!) crowded = i
      const drop = parked[crowded].id
      setSlots(list => list.filter(s => s.id !== drop))
    }, slots.length <= 1 ? 0 : IDLE_MS)
    return () => clearTimeout(timer)
  }, [scan, still, staticScene, ready, slots, seeks, playing, heavy, webgl])
  // Looping goes back to the start, so a copy waits there: wrapping round is then a swap, not a reload.
  // The copy that just played to the end is no use parked there, so it goes.
  useEffect(() => {
    const duration = scan?.duration
    if (!repeat || !duration || still || staticScene || !ready || lock || heavy) return
    const spare = slots.filter(s => s.id !== liveId.current && s.id !== loopSlot.current && s.id !== swap.current)
    const spent = spare.filter(s => s.ready && s.at !== null && s.at >= duration - 2 * FRAME)
    if (spent.length) { setSlots(list => list.filter(s => !spent.includes(s))); return }
    if (spare.some(s => (s.at !== null && s.at < FRAME) || (!s.ready && s.src === jump(0)))) return
    const timer = setTimeout(() => {
      if (inFlight.current) return
      const id = nextSlot.current++
      setSlots(list => [...list, { id, gen: 0, src: jump(0), at: null, ready: false }])
    }, playing ? 500 : 0)
    return () => clearTimeout(timer)
  }, [repeat, scan, still, staticScene, ready, slots, playing, heavy, lock])
  useEffect(() => {
    let current = true
    setNotesFor(null)
    drafts.current.clear()
    loadAll().then(list => { if (current) { setNotes(list); setNotesFor(name) } })
    return () => { current = false }
  }, [name])
  useEffect(() => {
    let current = true
    setProxy(null)
    const fetchProxy = () => {
      const tune = appliedCss.current
      proxyWanted.current = null
      return loadProxy(name, layout, tune).then(next => { if (current && next && tune === appliedCss.current) { proxyWanted.current = next.revision; setProxy(next) } })
    }
    refetchProxy.current = fetchProxy
    if (!Object.keys(tunesRef.current).length || appliedCss.current) void fetchProxy()
    const unsubscribe = subscribeStudio(event => {
      if (!current) return
      if (event.scene && sources.includes(event.scene) && !event.proxy) void refresh()
      if (event.timeline && event.timeline.scene === name && event.timeline.layout === layout) {
        if (event.timeline.scan) setScan(event.timeline.scan)
        else if (event.timeline.error) void loadScan(name, layout, extra).then(cached => { if (current && cached && !cached.reading) { setPatient(true); setScanRevision(cached.revision) } })
      }
      if (event.proxy && event.proxy.scene === name && event.proxy.layout === layout && event.proxy.revision === proxyWanted.current) setProxy(event.proxy)
      if (event.proxyStale) { setSlow({}); setParent(from => from && { ...from, tall: undefined }); void fetchProxy(); setScanEpoch(n => n + 1); setSlots(list => list.filter(s => s.id === liveId.current)); setTunes(t => Object.values(t).some(tune => tune.kept) ? Object.fromEntries(Object.entries(t).filter(([, tune]) => !tune.kept)) : t) }
    })
    return () => { current = false; unsubscribe() }
  }, [name, layout])
  useEffect(() => {
    if (!scan || scan.rough || notesFor !== name) return
    for (const note of notes) {
      if (note.layout !== layout) continue
      const clip = comp ? scan.clips?.find(clip => clip.scene === note.scene && clip.beats.some(beat => beat.name === note.beat)) : null
      if (comp && !clip) continue
      const at = Math.round(timeOf(note, clip ? { duration: null, beats: clip.beats } : scan))
      if (Math.abs(at - note.at) > 1) void patchNote(note.scene, note.id, { at }).then(upsert)
    }
  }, [scan, notesFor])
  useEffect(() => {
    const timer = setTimeout(() => {
      const doc = liveDoc()
      if (!doc) return
      const rules = tuneRules.current
      const owners = new Set(Object.values(tunes).map(tune => `${tune.group.kind}|${tune.group.rule ? `rule:${tune.group.rule}` : `#scene ${tune.group.selector}`}`))
      for (const key of [...rules.keys()]) if (!owners.has(key)) rules.delete(key)
      for (const [key, css] of rulesFor(doc, Object.values(tunes))) rules.set(key, css)
      const css = [...rules.values()].join('\n')
      if (css === appliedCss.current) return
      appliedCss.current = css
      ;(window as Window & { __retakeTune?: string }).__retakeTune = css
      everyFrame({ tune: css })
      setProxy(null)
      clearTimeout(stillsTimer.current)
      stillsTimer.current = setTimeout(() => void refetchProxy.current?.(), 900)
      const id = nextSlot.current++
      const at = Math.round(position.current)
      swap.current = id
      setSlots(list => [...list.filter(s => s.id === liveId.current), { id, gen: 0, src: jump(at), at: null, ready: false }])
    }, 160)
    return () => clearTimeout(timer)
  }, [tunes, ready])
  const tuneKey = `retake:tunes:${name}:${layout}`
  const loadedKey = useRef(tuneKey)
  useEffect(() => {
    const saved = readTunes(tuneKey)
    loadedKey.current = tuneKey
    setTunes(saved.tunes)
    setPicked(saved.picked)
  }, [tuneKey])
  useEffect(() => {
    if (loadedKey.current !== tuneKey) return
    try {
      if (Object.keys(tunes).length || picked) localStorage.setItem(tuneKey, JSON.stringify({ tunes, picked }))
      else localStorage.removeItem(tuneKey)
    } catch {}
  }, [tunes, picked, tuneKey])
  const setTune = (group: Group, value: Tuned | null) => setTunes(t => {
    const next = { ...t }
    if (value) next[group.key] = { group, value, source: picked?.target.source ?? t[group.key]?.source ?? null }
    else delete next[group.key]
    return next
  })
  const playTune = (group: Group, at: number) => {
    seek(Math.max(0, at - (group.progress ?? 0) * group.duration - group.delay - 300))
    setTimeout(() => setPlaying(true), 80)
  }
  lockRef.current = lock
  useEffect(() => {
    if (!lock) return
    const at = position.current
    if (at < lock.start || at > lock.end) seek(lock.start)
  }, [lockId, lock !== null])
  useEffect(() => {
    if (!lock || !playing || inFlight.current) return
    if (reported.position < lock.end) { looping.current = false; return }
    if (looping.current) return
    looping.current = true
    seek(lock.start)
    setTimeout(() => setPlaying(true), 60)
  }, [reported, playing, lock?.start, lock?.end])
  useEffect(() => {
    if (!lock || !ready) {
      if (loopSlot.current !== null) {
        const old = loopSlot.current
        loopSlot.current = null
        if (old !== liveId.current) setSlots(list => list.filter(s => s.id !== old))
      }
      return
    }
    const slot = slots.find(s => s.id === loopSlot.current)
    if (loopSlot.current === liveId.current || (loopSlot.current !== null && !slot)) loopSlot.current = null
    if (slot && slot.id !== liveId.current && (slot.at === null || Math.abs(slot.at - lock.start) <= 40)) return
    if (slot && slot.id !== liveId.current) setSlots(list => list.filter(s => s.id !== slot.id))
    const id = nextSlot.current++
    loopSlot.current = id
    setSlots(list => [...list, { id, gen: 0, src: jump(lock.start), at: null, ready: false }])
  }, [lock?.start, ready, slots])
  const sendTunes = async () => {
    const list = Object.values(tunes).filter(tune => !tune.kept)
    if (!list.length) return
    const at = picked?.at ?? position.current
    const beat = beatAt(scan?.beats ?? [], at)
    const note = await createNote(name, { layout, beat: beat?.name ?? null, offset: Math.round(at - (beat?.at ?? 0)), at: Math.round(at) })
    upsert(await patchNote(name, note.id, { text: describeTunes(list) }))
    await startAgent(name)
    setTunes(t => Object.fromEntries(Object.entries(t).map(([key, tune]) => [key, list.some(item => item.group.key === key) ? { ...tune, kept: true } : tune])))
  }
  const discardTunes = () => setTunes(t => Object.fromEntries(Object.entries(t).filter(([, tune]) => tune.kept)))
  const [hover, setHover] = useState<{ box: Box; label: string; motions: number } | null>(null)
  const motionCache = useRef<{ el: Element | null; count: number }>({ el: null, count: 0 })
  const [area, setArea] = useState({ width: 0, height: 0 })
  // 'big' fills the window with the preview; 'dim' leaves it in place and darkens everything else
  const [view, setView] = useState<'big' | 'dim' | null>(null)
  const big = view === 'big'
  const [grid, setGrid] = useState(() => { try { return localStorage.getItem('retake:grid') === '1' } catch { return false } })
  const [searching, setSearching] = useState(false)
  const openExport: ExportOpener = useRef(null)
  const toggleAutoplay = () => setAutoplay(on => { try { localStorage.setItem('retake:autoplay', on ? '0' : '1') } catch {} return !on })
  const toggleStill = () => { motionOverride.current = true; setStill(value => !value) }
  const toggleGrid = () => { try { localStorage.setItem('retake:grid', grid ? '0' : '1') } catch {} setGrid(!grid) }
  const toggleView = (next: 'big' | 'dim') => { setPicking(false); setView(view === next ? null : next) }
  const scale = !area.width ? 1 : big ? Math.min((area.width - 32) / width, (area.height - 88) / height) : Math.min(1, (area.width - 32) / width, (area.height - 32) / height)
  const liveDoc = () => frames.current.get(liveId.current)?.contentDocument ?? null
  useEffect(() => {
    const box = canvasBox.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setArea({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (picking) setPlaying(false)
    else {
      setHover(null)
      for (const frame of frames.current.values()) stopPicking(frame.contentDocument)
    }
  }, [picking])
  const openScene = (next: string, to: { parent?: Parent | null; at?: number; place?: Place } = {}) => {
    if (next === name) return
    void saveDrafts()
    landing.current = to.at === undefined ? null : { at: Math.max(0, to.at), place: to.place }
    if (to.at !== undefined || !autoplayRef.current) setPlaying(false)
    setPicking(false)
    setFocusId(null)
    if (scenes.find(scene => scene.name === next)?.clips) setTab('notes')
    setParent(to.parent ?? null)
    setProxy(null)
    setScan(null)
    setName(next)
  }
  const openClip = (index: number, ms: number) => {
    const clip = scan?.clips?.[index]
    if (!clip) return
    const inside = Math.max(0, Math.min(ms - clip.at, clip.length - FRAME))
    openScene(clip.scene, { at: clip.in + inside, parent: { name, index, from: clip.at - clip.in, at: clip.at, tall: scan?.height } })
  }
  // From the scene menu, where the composition may not be the one on screen. Its scan says where the clip falls, for the soundtrack and the way back.
  const openFrom = async (composition: string, index: number) => {
    const from = composition === name && scan ? scan : (await loadScan(composition, layout, '').catch(() => null))?.scan
    const clip = from?.clips?.[index]
    const next = scenes.find(scene => scene.name === composition)!.clips![index].scene
    const into = clip ? { name: composition, index, from: clip.at - clip.in, at: clip.at, tall: from?.height } : null
    if (next === name) setParent(into)
    else openScene(next, clip ? { at: clip.in, parent: into } : {})
  }
  const leaveClip = () => {
    if (!parent) return
    const spec = scenes.find(scene => scene.name === parent.name)!.clips![parent.index]
    const end = Math.min(spec.out ?? Infinity, scan?.duration ?? Infinity) - FRAME
    openScene(parent.name, {
      at: parent.from + Math.max(spec.in, Math.min(position.current, end)),
      place: parent.tall && parent.at !== undefined ? { index: parent.index, at: parent.at, tall: parent.tall } : undefined,
    })
  }
  const pickWith = (next: 'comment' | 'tune') => {
    if (comp && next === 'tune') {
      const clip = clipAt(scan?.clips, position.current)
      if (!clip) return
      openClip(clip.index, position.current)
    }
    if (picking && tool === next) { setPicking(false); return }
    setTool(next)
    setPicking(true)
  }
  const pointIn = (event: React.PointerEvent | React.MouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale }
  }
  const pickMove = (event: React.PointerEvent) => {
    const doc = liveDoc()
    if (!doc || inFlight.current) return setHover(null)
    startPicking(doc)
    const point = pointIn(event)
    const el = elementAt(doc, point.x, point.y)
    if (!el) return setHover(null)
    const r = el.getBoundingClientRect()
    if (motionCache.current.el !== el) motionCache.current = { el, count: groupsOf({ motion: motionOf(el) } as Target).length }
    const count = motionCache.current.count
    setHover({ box: { x: r.x, y: r.y, width: r.width, height: r.height }, label: labelOf(el), motions: count })
  }
  const pickClick = (event: React.MouseEvent) => {
    const doc = liveDoc()
    if (!doc || inFlight.current) return
    const point = pointIn(event)
    const el = elementAt(doc, point.x, point.y)
    if (!el) return
    const target = inspect(el, point)
    setPicking(false)
    if (tool === 'tune') {
      setPicked({ target, at: Math.round(position.current) })
      setTab('tune')
      return
    }
    void addNote(target)
  }
  // A clip opened from a composition plays its own stretch of the composition's soundtrack
  const audio = useMemo(() => {
    const whole = scenes.find(scene => scene.name === parent?.name)
    if (!parent || !whole?.audio) return selected.audio
    const ends = parent.index === whole.clips!.length - 1 && whole.clips![parent.index].out === null
    return { ...whole.audio, start: whole.audio.start + parent.from / 1000, fadeOut: ends ? whole.audio.fadeOut : 0 }
  }, [selected, parent])
  const peaks = usePeaks(audio?.src ?? null)
  useSoundtrack(audio, { reported, active: playing && ready && !still && !staticScene && !muted && !inFlight.current, speed, duration: scan?.duration ?? null })
  const pinned = placed.filter(note => note.target && (note.id === focusId || (!playing && Math.abs(note.time - reported.position) < 60)))
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (opensOmnibar(event)) { event.preventDefault(); omnibar(); return }
      // A note being typed has had its Enter by now, so it is already saving
      if (sendsNotes(event) && !document.querySelector('dialog[open]')) { event.preventDefault(); void sendNotes().catch(() => {}); return }
      const target = event.target as HTMLElement
      if (event.metaKey || event.ctrlKey || event.altKey || target.closest('input, textarea, select, [contenteditable]')) return
      if (event.key === 'Escape' && view) { event.preventDefault(); setView(null); return }
      if (view && /^[cnt]$/i.test(event.key)) setView(null)
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); toggleView('big') }
      else if (event.key.toLowerCase() === 'd') { event.preventDefault(); toggleView('dim') }
      else if (event.key.toLowerCase() === 'g') { event.preventDefault(); toggleGrid() }
      else if (event.key === ' ') { event.preventDefault(); if (!transportDisabled) togglePlay() }
      else if (event.key === 'Home' && !transportDisabled) { event.preventDefault(); seek(0) }
      else if (event.key === 'ArrowRight' && !transportDisabled) { event.preventDefault(); seek(position.current + (event.shiftKey ? 1000 : FRAME)) }
      else if (event.key === 'ArrowLeft' && !transportDisabled) { event.preventDefault(); seek(position.current - (event.shiftKey ? 1000 : FRAME)) }
      else if (event.key.toLowerCase() === 'n' && notesFor === name && !transportDisabled) { event.preventDefault(); void addNote() }
      else if (event.key.toLowerCase() === 'c' && notesFor === name && !transportDisabled) { event.preventDefault(); pickWith('comment') }
      else if (event.key.toLowerCase() === 't' && !transportDisabled) { event.preventDefault(); pickWith('tune') }
      else if (event.key.toLowerCase() === 'l') { event.preventDefault(); toggleRepeat() }
      else if (event.key.toLowerCase() === 'm' && audio) { event.preventDefault(); toggleMute() }
      else if (event.key === 'Escape' && picking) { event.preventDefault(); setPicking(false) }
      else if (event.key === 'Escape' && parent && !document.querySelector('[aria-haspopup][aria-expanded=true]')) { event.preventDefault(); leaveClip() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const toggleRepeat = () => setRepeat(on => { try { localStorage.setItem('retake:loop', on ? '0' : '1') } catch {} return !on })
  const toggleMute = () => setMuted(m => { try { localStorage.setItem('retake:muted', m ? '0' : '1') } catch {} return !m })
  const reading = !scan && !still && !staticScene
  const transport = <div className="ed-transport">
    {reading ? <span className="ed-reading">Reading the timeline…</span>
      : <output className="ed-time" aria-label="Current time">{((still || staticScene ? 0 : reported.position) / 1000).toFixed(2)}<span>/ {scan?.duration ? (scan.duration / 1000).toFixed(2) : '–'}s</span></output>}
    <div className="ed-group" role="toolbar" aria-label="Playback">
      <button type="button" disabled={transportDisabled} onClick={() => seek(position.current - FRAME)} title="Back one frame (←)" aria-label="Back one frame"><ChevronLeftIcon /></button>
      <button type="button" className="btn btn-primary ed-play" disabled={transportDisabled} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} title="Play / pause (Space)">{playing ? <PauseIcon /> : <PlayIcon />}</button>
      <button type="button" disabled={transportDisabled} onClick={() => seek(position.current + FRAME)} title="Forward one frame (→)" aria-label="Forward one frame"><ChevronRightIcon /></button>
    </div>
    <div className="ed-group" role="toolbar" aria-label="Playback options">
      <button type="button" className="ed-speed" data-on={speed !== 1 || undefined} disabled={transportDisabled} onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])} title="Change the playback speed" aria-label={`Playback speed ${speed}×`}>{speed}×</button>
      <button type="button" className="ed-toggle" aria-pressed={repeat} onClick={toggleRepeat} title={repeat ? 'On: plays again from the start (L)' : 'Off: stops at the end (L)'}><LoopIcon />Loop</button>
      <button type="button" className="ed-toggle" aria-pressed={autoplay} onClick={toggleAutoplay} title={autoplay ? 'On: plays as soon as a scene opens' : 'Off: scenes open paused'}><PlayIcon />Autoplay</button>
      {audio && <button type="button" onClick={toggleMute} title={muted ? 'Unmute the soundtrack (M)' : 'Mute the soundtrack (M)'} aria-label={muted ? 'Unmute' : 'Mute'}>{muted ? <SoundOffIcon /> : <SoundOnIcon />}</button>}
    </div>
  </div>
  const pendingTunes = Object.values(tunes).filter(tune => !tune.kept).length
  const tabs = <div className="ed-tabs" role="tablist" aria-label="Sidebar">
    <button type="button" role="tab" aria-selected={tab === 'notes'} onClick={() => setTab('notes')}>Notes<span>{placed.filter(note => note.status === 'pending' || note.status === 'acknowledged').length}</span></button>
    {!comp && <button type="button" role="tab" aria-selected={tab === 'tune'} onClick={() => setTab('tune')}>Tune{pendingTunes > 0 && <span data-live>{pendingTunes}</span>}</button>}
  </div>
  const changeLayout = (key: string) => { setProxy(null); setScan(null); setLayout(key) }
  const nextWidth = widths.length > 1 ? widths[(widths.findIndex(([key]) => key === layout) + 1) % widths.length] : null
  const size = <><span>{layout}</span> {width} × {Math.round(height)}{scale < 0.995 && <em>{Math.round(scale * 100)}%</em>}</>
  const omnibar = () => { setPicking(false); setSearching(true) }
  const commands = (): Command[] => {
    const list: Command[] = []
    const add = (group: string, id: string, title: string, run: () => void, rest: Partial<Command> = {}) => { list.push({ group, id, title, run, ...rest }) }
    const playable = !transportDisabled
    const noting = playable && notesFor === name
    if (parent) add('Scenes', 'back', `Back to ${titleOf(parent.name)}`, leaveClip, { keys: 'Esc' })
    for (const scene of scenes) {
      const owner = scene.clips ? undefined : scenes.find(whole => whole.clips?.some(clip => clip.scene === scene.name))
      if (scene.name !== name && scene.name !== parent?.name) add('Scenes', `scene-${scene.name}`, scene.title, () => owner ? void openFrom(owner.name, owner.clips!.findIndex(clip => clip.scene === scene.name)) : openScene(scene.name), { hint: owner ? owner.title : scene.clips ? `${scene.clips.length} clips` : undefined, words: `open ${scene.name}` })
    }
    if (playable) {
      add('Actions', 'play', playing ? 'Pause' : 'Play', togglePlay, { keys: 'Space' })
      add('Actions', 'start', 'Go to the start', () => seek(0), { keys: 'Home', words: 'restart beginning' })
    }
    if (noting) {
      add('Actions', 'comment', 'Comment on an element', () => { setView(null); pickWith('comment') }, { keys: 'C', words: 'pin' })
      add('Actions', 'note', 'Add a note', () => { setView(null); void addNote() }, { keys: 'N' })
    }
    if (playable) add('Actions', 'tune', 'Tune an element', () => { setView(null); pickWith('tune') }, { keys: 'T', words: 'animation easing duration' })
    if (notes.some(workable)) add('Actions', 'agent', 'Send notes to the agent', () => void sendNotes().catch(() => {}), { keys: SEND_KEYS, words: 'start claude codex' })
    if (playable) {
      add('Actions', 'export', 'Export video', () => openExport.current?.('mp4'), { words: 'render mp4 gif download save' })
      add('Actions', 'still', 'Export this frame', () => openExport.current?.('png'), { words: 'still image png screenshot picture download save' })
      if (scan?.clips?.length) add('Actions', 'stills', 'Export stills of every clip', () => { setView(null); openExport.current?.('zip') }, { words: 'precomp comp png zip images batch download save' })
    }
    add('Actions', 'loop', repeat ? 'Stop looping' : 'Loop playback', toggleRepeat, { keys: 'L', words: 'repeat replay' })
    if (audio) add('Actions', 'mute', muted ? 'Unmute the soundtrack' : 'Mute the soundtrack', toggleMute, { keys: 'M', words: 'sound audio' })
    if (playable) for (const value of [...SPEEDS].sort((a, b) => a - b)) if (value !== speed) add('Speed', `speed-${value}`, `${value}×`, () => setSpeed(value), { words: 'playback' })
    add('View', 'big', big ? 'Close the large preview' : 'Fill the window', () => toggleView('big'), { keys: 'F', words: 'fullscreen expand' })
    add('View', 'dim', view === 'dim' ? 'Stop darkening everything else' : 'Darken everything else', () => toggleView('dim'), { keys: 'D', words: 'dim focus' })
    add('View', 'grid', grid ? 'Hide grid' : 'Show grid', toggleGrid, { keys: 'G' })
    for (const [key, size] of widths) if (key !== layout) add('View', `layout-${key}`, `Switch to ${key}`, () => changeLayout(key), { hint: `${size} wide`, words: 'size layout resolution' })
    for (const theme of ['system', 'light', 'dark'] as const) if (theme !== readTheme()) add('View', `theme-${theme}`, `${theme[0].toUpperCase()}${theme.slice(1)} theme`, () => setTheme(theme), { words: 'mode appearance' })
    add('View', 'autoplay', autoplay ? 'Turn off autoplay' : 'Turn on autoplay', toggleAutoplay, { words: 'start play open' })
    add('View', 'motion', still ? 'Turn off reduced motion' : 'Turn on reduced motion', toggleStill)
    if (playable) {
      const beats = comp ? (scan?.clips ?? []).flatMap(clip => clip.beats.filter(beat => beat.at >= clip.in && beat.at <= clip.in + clip.length).map(beat => ({ name: beat.name, at: clip.at + beat.at - clip.in, clip: titleOf(clip.scene) }))) : (scan?.beats ?? []).map(beat => ({ ...beat, clip: '' }))
      beats.forEach((beat, index) => add('Moments', `beat-${index}`, beat.name, () => seek(beat.at), { hint: [beat.clip, seconds(beat.at)].filter(Boolean).join(' · '), words: 'go to step beat' }))
    }
    for (const note of placed) if (!closed(note) && note.text.trim()) add('Notes', `note-${note.id}`, note.text.trim().split('\n')[0], () => { setView(null); setTab('notes'); setFocusId(note.id); if (playable) seek(note.time) }, { hint: seconds(note.time), words: note.text })
    return list
  }
  // "3.5", "3.5s" or "1:03.5"
  const timeCommand = (query: string): Command | null => {
    const match = /^(?:(\d+):)?(\d+(?:\.\d*)?|\.\d+)s?$/.exec(query)
    const at = match ? (Number(match[1] ?? 0) * 60 + Number(match[2])) * 1000 : NaN
    return transportDisabled || !(at <= (scan?.duration ?? -1)) ? null : { id: 'time', group: 'Go to', title: seconds(at), run: () => seek(at) }
  }
  return <main className="ed" data-reduced-motion={still || undefined} data-picking={picking ? tool : undefined}>
    <header className="ed-bar">
      <div className="ed-bar-side">
        <Logo />
        <SceneMenu name={name} parent={parent} onScene={openScene} onClip={(composition, index) => void openFrom(composition, index)} onBack={leaveClip} />
        <Versions />
      </div>
      <div className="ed-bar-side ed-bar-end">
        <ExportMenu opener={openExport} example={name} layout={layout} width={width} height={height} duration={scan?.duration ?? null} hasAudio={Boolean(selected.audio)} disabled={transportDisabled} look={() => ({ tune: appliedCss.current, at: position.current })} onStill={() => setPlaying(false)} clips={scan?.clips} proxy={stills} />
      </div>
    </header>
    {view === 'dim' && <div className="ed-shade" onClick={() => setView(null)} />}
    <div className="ed-preview">
      <div className="ed-strip">
        <div className="ed-strip-start">
        {filmed && playing && <p className="ed-hint" title="This scene is too heavy to run live here, so this is its render, at 30 frames a second">Playing the render</p>}
        {picking && <p className="ed-hint">{tool === 'tune' ? 'Click an element to tune its animations' : 'Click an element to pin a note to it'} · Esc to cancel</p>}
        </div>
        {nextWidth
          ? <button type="button" className="ed-size" onClick={() => changeLayout(nextWidth[0])} title={`Switch to ${nextWidth[0]}, ${nextWidth[1]} wide`}>{size}</button>
          : <p className="ed-size">{size}</p>}
        <div className="ed-tools" role="toolbar" aria-label="View">
          <button type="button" className="btn ed-flat" disabled={transportDisabled} onClick={() => { setView(null); openExport.current?.('png') }} title="Export this frame as a PNG" aria-label="Export this frame"><CameraIcon /></button>
          <button type="button" className="btn ed-flat" aria-pressed={grid} onClick={toggleGrid} title={grid ? 'Hide grid (G)' : 'Show grid (G)'} aria-label="Grid"><GridIcon /></button>
          <button type="button" className="btn ed-flat" aria-pressed={view === 'dim'} onClick={() => toggleView('dim')} title="Darken everything else (D)" aria-label="Darken everything else"><DimIcon /></button>
          <button type="button" className="btn ed-flat" onClick={() => toggleView('big')} title="Fill the window (F)" aria-label="Fill the window"><ExpandIcon /></button>
          <MoreMenu still={still} onStill={toggleStill} />
        </div>
      </div>
      <div className="ed-rail" aria-orientation="vertical" role="toolbar" aria-label="Tools">
        <button className="btn ed-flat" aria-pressed={picking && tool === 'comment'} disabled={transportDisabled || notesFor !== name} onClick={() => pickWith('comment')} aria-label="Comment" title="Comment: pin a note to an element (C)"><CommentIcon /></button>
        <button className="btn ed-flat" disabled={transportDisabled || notesFor !== name} onClick={() => void addNote()} aria-label="Note" title="Note: about the whole moment (N)"><NoteIcon /></button>
        <button className="btn ed-flat" aria-pressed={picking && tool === 'tune'} disabled={transportDisabled} onClick={() => pickWith('tune')} aria-label="Tune" title="Tune: change an element's animations (T)"><TuneIcon /></button>
      </div>
    <section className="ed-stage" data-big={big || undefined} data-dim={view === 'dim' || undefined} ref={canvasBox} aria-label="Scene preview" onClick={event => { if (big && event.target === event.currentTarget) setView(null) }}>
      {big && <div className="ed-view">
        <button type="button" className="btn" aria-pressed={grid} onClick={toggleGrid} title={grid ? 'Hide grid (G)' : 'Show grid (G)'} aria-label="Grid"><GridIcon /></button>
        <button type="button" className="btn" onClick={() => setView(null)} title="Close (Esc)" aria-label="Close the large preview"><ReduceIcon /></button>
      </div>}
      <div className="ed-fit" style={{ width: width * scale, height: height * scale }}>
        <div className="ed-frame" style={{ width, height, transform: `scale(${scale})` }}>
          {slots.map(slot => {
            const isLive = slot.id === liveId.current
            return <iframe key={`${slot.id}-${slot.gen}`} data-slot={slot.id} ref={el => { if (el) frames.current.set(slot.id, el); else frames.current.delete(slot.id) }} className={isLive ? undefined : 'ed-parked'} title={isLive ? selected.title : `${selected.title} (parked)`} aria-hidden={isLive ? undefined : true} tabIndex={isLive ? undefined : -1} src={slot.src} style={{ height }} onLoad={event => { event.currentTarget.contentWindow?.addEventListener('keydown', pressed => { if (opensOmnibar(pressed)) { pressed.preventDefault(); omnibar() } else if (sendsNotes(pressed)) { pressed.preventDefault(); void sendNotes().catch(() => {}) } }); if (slot.id === liveId.current) send({ playing: playing && !still, speed, visible: visible.current }) }} />
          })}
          <Cover api={cover} example={name} layout={layout} proxy={stills} backdrop={stageGround} />
          {scanRevision !== null && !still && !staticScene && <iframe key={`scan-${name}-${layout}-${scanRevision}-${patient}`} ref={scanFrame} className="ed-scan" title="Timeline scan" aria-hidden="true" tabIndex={-1} src={scanSource} style={{ height }} />}
          {grid && <Grid width={width} height={height} scale={scale} />}
          <div className="ed-overlay" onPointerMove={picking ? pickMove : undefined} onPointerLeave={() => setHover(null)} onClick={picking ? pickClick : view && !transportDisabled ? togglePlay : undefined}>
            {picking && hover && <div className="ed-hover" style={{ left: hover.box.x, top: hover.box.y, width: hover.box.width, height: hover.box.height }}><span style={{ transform: `scale(${1 / scale})` }}>{hover.label}{tool === 'tune' && <em>{hover.motions ? `${hover.motions} to tune` : 'nothing to tune'}</em>}</span></div>}
            {!picking && !view && tab === 'notes' && pinned.map(note => note.target && <button key={note.id} type="button" className="st-marker ed-pin" data-element data-status={note.status} data-focus={note.id === focusId || undefined} style={{ left: note.target.point.x, top: note.target.point.y, transform: `translate(-50%, -100%) scale(${1 / scale})` }} onClick={() => setFocusId(note.id)}>{placed.indexOf(note) + 1}</button>)}
            {!picking && !view && tab === 'tune' && picked && (() => {
              try {
                const el = liveDoc()?.querySelector(`#scene ${picked.target.selector}`)
                if (!el) return null
                const r = el.getBoundingClientRect()
                return <div className="ed-outline" data-tune style={{ left: r.x, top: r.y, width: r.width, height: r.height }} />
              } catch { return null }
            })()}
            {!picking && !view && tab === 'notes' && focusId && (() => { const note = pinned.find(n => n.id === focusId); return note?.target ? <div className="ed-outline" style={{ left: note.target.box.x, top: note.target.box.y, width: note.target.box.width, height: note.target.box.height }} /> : null })()}
          </div>
        </div>
      </div>
      {error && <p className="ed-error" role="alert">Preview stopped: {error.replace(/\.$/, '')}. Fix the scene, then Replay.</p>}
    </section>
    </div>
    {tab === 'tune'
      ? <TunePanel head={tabs} picked={picked} tunes={tunes} active={activeGroup?.key ?? null} onActive={setActiveKey} onSet={setTune} onPlay={playTune} onSend={() => void sendTunes()} onDiscard={discardTunes} />
      : <NotesPanel head={tabs} foot={<AgentBar example={name} notes={notes} beforeStart={saveDrafts} />} notes={placed} others={notes.length - here.length} focusId={focusId} fresh={fresh} onFocus={setFocusId} onSeek={seek} onText={editText} onSubmit={submitText} onStatus={setStatus} onReply={reply} onDelete={deleteNote} />}
    <footer className="ed-dock">
      {transport}
      <Timeline key={name} titleOf={titleOf} onOpenClip={openClip} scan={scan} audio={audio} peaks={peaks} notes={placed} reported={reported} playing={playing && ready && !still} speed={speed} disabled={transportDisabled} focusId={focusId} proxyEnd={proxyEnd} lock={lock ? { ...lock, onUnlock: () => setUnlockedFor(lockId) } : null} onSeek={seek} onScrub={ms => { if (ms !== null) cover.current?.show(ms) }} onFocusNote={setFocusId} />
    </footer>
    {searching && <Omnibar commands={commands()} typed={timeCommand} onClose={() => setSearching(false)} />}
  </main>
}
export function mount() { createRoot(document.getElementById('root')!).render(<Viewer />) }
