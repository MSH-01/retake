import { useEffect, useImperativeHandle, useState, type ReactNode, type RefObject } from 'react'
import { CloseIcon } from './icons'
import { call, FRAME, proxyFrame, proxyIndex, seconds, subscribeStudio, type ExportState, type Layout, type PlacedClip, type Proxy } from './studio'

type Format = 'mp4' | 'gif' | 'png' | 'zip'
type Frame = 'first' | 'middle' | 'last'
export type ExportOpener = RefObject<((format?: Format) => void) | null>

// The largest side an MP4 can have and still play everywhere. The server holds exports to it too.
const MP4_SIDE = 4096

// Focus goes to the box rather than the first button, so nothing shows a focus ring before a key is pressed
const showModal = (dialog: HTMLDialogElement | null) => {
  if (!dialog || dialog.open) return
  dialog.showModal()
  dialog.querySelector<HTMLElement>('.ed-export-box')?.focus()
}

// Where in a clip each choice lands, in the comp's time. The last frame stops short of the next clip, in case they overlap.
function frameOf(clips: PlacedClip[], index: number, frame: Frame) {
  const clip = clips[index]
  const end = Math.min(clip.at + clip.length, clips[index + 1]?.at ?? Infinity) - FRAME
  const at = frame === 'first' ? clip.at : frame === 'middle' ? clip.at + (end - clip.at) / 2 : end
  return Math.max(0, Math.round(at))
}

type Props = {
  opener: ExportOpener
  /** Stops playback: a still is of the frame on screen */
  onStill: () => void
  example: string
  layout: Layout
  width: number
  height: number
  duration: number | null
  hasAudio: boolean
  disabled: boolean
  /** A comp's clips, for a still of each */
  clips?: PlacedClip[]
  proxy: Proxy | null
  look: () => { tune: string; at: number }
}

/** The Export button, and the dialog it opens with every setting */
export function ExportMenu({ opener, onStill, example, layout, width, height, duration, hasAudio, disabled, clips, proxy, look }: Props) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<ExportState>(null)
  const [error, setError] = useState<string | null>(null)
  const [format, setFormat] = useState<Format>('mp4')
  const [fps, setFps] = useState(60)
  const [videoScale, setVideoScale] = useState(2)
  const [stillScale, setStillScale] = useState(3)
  const [sound, setSound] = useState(true)
  const [frame, setFrame] = useState<Frame>('last')
  const [picked, setPicked] = useState<Record<number, boolean>>({})
  const [at, setAt] = useState(0)
  const canClips = Boolean(clips?.length)
  const kind = format === 'zip' && !canClips ? 'png' : format
  const still = kind === 'png' || kind === 'zip'
  const scales = [1, 2, 3].filter((n) => n === 1 || kind !== 'mp4' || Math.max(width, height) * n <= MP4_SIDE)
  const scale = still ? stillScale : Math.min(videoScale, scales.at(-1)!)
  const chosen = (clips ?? []).flatMap((clip, i) => (picked[i] === false ? [] : [{ clip, i }]))
  const pick = (next: Format) => { if (next === 'png' || next === 'zip') { onStill(); setAt(look().at) } setFormat(next) }
  const show = (next?: Format) => { setError(null); if (next) pick(next); else setAt(look().at); setOpen(true) }
  useImperativeHandle(opener, () => (next) => show(next))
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
    const shots = kind === 'zip' ? chosen.map(({ clip, i }) => ({ at: frameOf(clips!, i, frame), name: `${String(i + 1).padStart(2, '0')}-${clip.scene}` })) : undefined
    try {
      const data = await call<{ export: ExportState }>('/__retake/export', 'POST', { scene: example, layout, format: kind, fps: kind === 'gif' ? 20 : still ? 60 : fps, scale, sound: hasAudio && sound, duration, ...look(), shots })
      setState(data.export)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not reach Retake. Is it still running?') }
  }
  const segment = <T extends string | number>(label: string, value: T, options: [T, string][], set: (value: T) => void) => (
    <div className="ed-segment" role="group" aria-label={label}>{options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} disabled={busy} onClick={() => set(key)}>{text}</button>)}</div>
  )
  const row = (label: string, control: ReactNode) => <div className="ed-export-row"><span>{label}</span>{control}</div>
  const formats: [Format, string][] = [['mp4', 'MP4'], ['gif', 'GIF'], ['png', 'Still'], ...(canClips ? [['zip', 'Every clip'] as [Format, string]] : [])]
  const size = `${Math.round(width * scale)} × ${Math.round(height * scale)}`
  const spec = kind === 'zip' ? `${chosen.length} ${chosen.length === 1 ? 'PNG' : 'PNGs'} · ${size}` : kind === 'png' ? `${size} PNG · at ${seconds(at)}` : `${size} ${kind.toUpperCase()}${duration ? ` · ${seconds(duration)}` : ''}`
  const action = kind === 'zip' ? `Export ${chosen.length} ${chosen.length === 1 ? 'still' : 'stills'}` : kind === 'png' ? 'Export still' : `Export ${kind.toUpperCase()}`
  const note = kind === 'zip' ? 'A zip with a PNG of each clip, taken in one pass through the comp.' : kind === 'png' ? 'The frame on screen as a lossless PNG.' : 'Exactly what you see in the preview.'
  return (
    <>
      <button type="button" className="btn btn-primary ed-export-button" aria-haspopup="dialog" aria-expanded={open} disabled={disabled && !busy} onClick={() => show()} title="Export this scene as a video, GIF or stills">
        {busy ? (percent !== null ? `Exporting ${percent}%` : 'Exporting…') : 'Export'}
      </button>
      {open && (
        <dialog className="ed-export-dialog" data-wide={kind === 'zip' || undefined} ref={showModal} aria-label="Export" onClose={() => setOpen(false)} onPointerDown={(event) => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
          <div className="ed-export-box" tabIndex={-1}>
            <header>
              <h2>Export</h2>
              <span>{example} · {layout}</span>
              <button type="button" className="btn ed-flat" aria-label="Close" onClick={() => setOpen(false)}><CloseIcon /></button>
            </header>
            <div className="ed-export-settings">
              {row('Format', segment('Format', kind, formats, pick))}
              {kind === 'mp4' && row('Frame rate', segment('Frame rate', fps, [[60, '60 fps'], [30, '30 fps']], setFps))}
              {row('Scale', segment('Scale', scale, scales.map((n) => [n, `${n}×`]), still ? setStillScale : setVideoScale))}
              {kind === 'zip' && row('Frame of each clip', segment('Frame of each clip', frame, [['first', 'First'], ['middle', 'Middle'], ['last', 'Last']], setFrame))}
              {hasAudio && kind === 'mp4' && <label className="ed-export-row"><span>Soundtrack</span><input type="checkbox" role="switch" className="ed-switch" checked={sound} disabled={busy} onChange={(event) => setSound(event.target.checked)} /></label>}
            </div>
            {kind === 'zip' && clips && (
              <>
                <div className="ed-export-clips-head">
                  <span>Clips</span>
                  <button type="button" className="ed-export-toggle" disabled={busy} onClick={() => setPicked(chosen.length === clips.length ? Object.fromEntries(clips.map((_, i) => [i, false])) : {})}>{chosen.length === clips.length ? 'Select none' : 'Select all'}</button>
                </div>
                <ul className="ed-export-clips">
                  {clips.map((clip, i) => {
                    const time = frameOf(clips, i, frame)
                    const index = proxy ? proxyIndex(proxy, time) : null
                    const on = picked[i] !== false
                    return (
                      <li key={`${clip.scene}-${i}`}>
                        <label data-picked={on || undefined}>
                          <input type="checkbox" checked={on} disabled={busy} onChange={() => setPicked((list) => ({ ...list, [i]: !on }))} />
                          <span className="ed-export-thumb" style={{ aspectRatio: `${width} / ${height}` }}>{proxy && index !== null && <img src={proxyFrame(example, layout, proxy, index)} alt="" loading="lazy" />}</span>
                          <span className="ed-export-name"><b>{String(i + 1).padStart(2, '0')}</b>{clip.scene}<small>{seconds(time)}</small></span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
            <footer>
              <p className="ed-export-spec">{spec}<small>{note} Includes unsent tuning.</small></p>
              {busy ? (
                <>
                  <span className="ed-export-progress" role="status">{progress}<progress max={state.total ?? undefined} value={state.status === 'encoding' ? state.total ?? undefined : state.total ? Math.min(state.done, state.total) : undefined} /></span>
                  <button type="button" className="btn btn-secondary" onClick={() => void call('/__retake/export', 'DELETE').catch(() => {})}>Cancel</button>
                </>
              ) : (
                <button type="button" className="btn btn-primary" disabled={kind === 'zip' && !chosen.length} onClick={() => void start()}>{action}</button>
              )}
            </footer>
            {(error || state?.status === 'failed') && <p className="ed-export-error" role="alert">{error ?? state?.error}</p>}
            {!busy && state?.status === 'ready' && (
              <div className="ed-export-done">
                <span title={state.path}>{state.file}<small>Saved in {state.path?.slice(0, -state.file.length - 1)}</small></span>
                <a className="btn btn-secondary" href={`/__retake/export?file=${encodeURIComponent(state.id)}`} download={state.file}>Download</a>
              </div>
            )}
          </div>
        </dialog>
      )}
    </>
  )
}
