import { useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { shortSource, type Target } from './inspect'
import { bezier, bezierOf, differs, easingName, groupsOf, samplesOf, springEasing, untuned, type Group, type Tune, type Tuned } from './tune'
import { CloseIcon, PlayIcon } from './icons'

const PRESETS: [string, string][] = [
  ['Ease out', 'cubic-bezier(0.23, 1, 0.32, 1)'],
  ['Ease in-out', 'cubic-bezier(0.65, 0, 0.35, 1)'],
  ['Ease', 'ease'],
  ['Linear', 'linear'],
]

export type Picked = { target: Target; at: number }

type PanelProps = {
  head: ReactNode
  picked: Picked | null
  tunes: Record<string, Tune>
  onSet: (group: Group, value: Tuned | null) => void
  onPlay: (group: Group, at: number) => void
  onSend: () => void
  onDiscard: () => void
  active: string | null
  onActive: (key: string) => void
}

export function TunePanel({ head, picked, tunes, active, onActive, onSet, onPlay, onSend, onDiscard }: PanelProps) {
  const groups = useMemo(() => (picked ? groupsOf(picked.target) : []), [picked])
  const list = Object.values(tunes)
  const pending = list.filter((tune) => !tune.kept)
  const sent = list.length - pending.length
  const target = picked?.target
  const current = groups.find((group) => group.key === active) ?? groups[0]
  return (
    <aside className="st-notes st-tune" aria-label="Tune">
      <header className="st-notes-head">{head}</header>
      <div className="st-tune-body">
        {!target ? (
          <div className="st-tune-empty">
            <svg viewBox="0 0 48 32" aria-hidden="true">
              <path d="M4 28 C 20 28, 18 4, 44 4" />
            </svg>
            <strong>Pick something to tune</strong>
            <p>
              Press <kbd>T</kbd> and click an element in the scene. Its animations show up here to dial in, and your changes collect below until you send them to your agent.
            </p>
          </div>
        ) : (
          <>
            <div className="st-tune-target">
              <strong>{target.components[0] ?? target.tag}</strong>
              <span>{[target.text ? `“${target.text.slice(0, 32)}”` : null, shortSource(target.source)].filter(Boolean).join(' · ')}</span>
            </div>
            {groups.length ? (
              <>
                <section className="st-section">
                  <h3>
                    Animations <span>{groups.length}</span>
                  </h3>
                  <ul className="st-motions" role="listbox" aria-label="Animations">
                    {groups.map((group) => {
                      const tune = tunes[group.key]
                      const value = tune?.value ?? untuned(group)
                      const selected = group.key === current?.key
                      return (
                        <li
                          key={group.key}
                          role="option"
                          aria-selected={selected}
                          tabIndex={0}
                          data-changed={(tune && !tune.kept) || undefined}
                          onClick={() => onActive(group.key)}
                          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onActive(group.key))}
                        >
                          <Thumb easing={value.easing} />
                          <span className="st-motion-name" title={`${group.label} on ${prettyOn(group.on)}`}>
                            {group.label}
                            <small>{prettyOn(group.on)}</small>
                          </span>
                          <span className="st-motion-time">{value.duration}ms</span>
                        </li>
                      )
                    })}
                  </ul>
                </section>
                {current && <Inspector key={current.key} group={current} tune={tunes[current.key]} onChange={(value) => onSet(current, differs(current, value) ? value : null)} onPlay={() => onPlay(current, picked.at)} />}
              </>
            ) : (
              <p className="st-dials-none">Nothing on, inside or around this element animates with CSS, so there is nothing to tune. Leave a comment instead.</p>
            )}
          </>
        )}
      </div>
      {(pending.length > 0 || sent > 0) && (
      <footer className="st-tray">
        <div className="st-tray-head">
          <strong>Changes{pending.length > 0 && <span className="st-count">{pending.length}</span>}</strong>
          {sent > 0 && <em>{sent} sent, waiting for your agent</em>}
        </div>
        {pending.length > 0 ? (
          <ul className="st-tray-list">
            {pending.map((tune) => (
              <li key={tune.group.key}>
                <span className="st-tray-name">
                  {tune.group.label}
                  <small>{prettyOn(tune.group.on)}</small>
                </span>
                <span className="st-tray-diff">{diffOf(tune)}</span>
                <button type="button" aria-label={`Remove the change to ${tune.group.label}`} title="Remove" onClick={() => onSet(tune.group, null)}>
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="st-tray-actions">
          <button type="button" className="btn ed-flat" disabled={!pending.length} onClick={onDiscard}>
            Discard
          </button>
          <button type="button" className="btn ed-flat" disabled={!pending.length} onClick={onSend}>
            Send to agent
          </button>
        </div>
      </footer>
      )}
    </aside>
  )
}

function prettyOn(on: string) {
  return on === 'this element' ? 'this element' : on.replace(/:is\(([^()]*)\)/g, '$1')
}

function diffOf({ group, value }: Tune) {
  const parts: string[] = []
  if (value.duration !== group.duration) parts.push(`${group.duration} → ${value.duration}ms`)
  if (value.delay !== group.delay) parts.push(`delay ${group.delay} → ${value.delay}ms`)
  const before = easingName(untuned(group))
  const after = easingName(value)
  if (before !== after) parts.push(`${before} → ${after}`)
  return parts.join(' · ')
}

function Inspector({ group, tune, onChange, onPlay }: { group: Group; tune?: Tune; onChange: (value: Tuned) => void; onPlay: () => void }) {
  const value = tune?.value ?? untuned(group)
  const spring = value.bounce !== undefined
  const changed = Boolean(tune && differs(group, value))
  const flat = value.easing.replace(/\s/g, '')
  const curve = bezierOf(value.easing)
  return (
    <section className="st-section st-inspector" data-changed={changed || undefined}>
      <h3>
        <span className="st-inspector-name">
          {group.label}
          <small>{prettyOn(group.on)}</small>
        </span>
        {changed && (
          <button type="button" className="btn btn-ghost st-reset" onClick={() => onChange(untuned(group))}>
            Reset
          </button>
        )}
      </h3>
      <div className="st-modes" role="group" aria-label="Easing type">
        <button type="button" aria-pressed={!spring} onClick={() => spring && onChange({ ...value, bounce: undefined, easing: PRESETS[0][1] })}>
          Curve
        </button>
        <button type="button" aria-pressed={spring} onClick={() => !spring && onChange({ ...value, bounce: 0.25, easing: springEasing(0.25) })}>
          Spring
        </button>
      </div>
      {spring ? <Plot easing={value.easing} /> : <Curve easing={value.easing} onChange={(easing) => onChange({ ...value, bounce: undefined, easing })} />}
      {!spring && (
        <div className="st-presets" role="group" aria-label="Presets">
          {PRESETS.map(([label, easing]) => (
            <button key={label} type="button" aria-pressed={flat === easing.replace(/\s/g, '')} onClick={() => onChange({ ...value, bounce: undefined, easing })}>
              <Thumb easing={easing} />
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="st-fields">
        {spring ? (
          <Field label="Bounce" value={value.bounce ?? 0} min={0} max={0.8} step={0.05} format={(n) => n.toFixed(2)} onChange={(bounce) => onChange({ ...value, bounce, easing: springEasing(bounce) })} />
        ) : (
          curve && <BezierField curve={curve} onChange={(next) => onChange({ ...value, bounce: undefined, easing: bezier(next) })} />
        )}
        <Field label="Duration" value={value.duration} min={0} max={Math.max(2000, group.duration * 2)} step={10} unit="ms" onChange={(duration) => onChange({ ...value, duration })} />
        <Field label="Delay" value={value.delay} min={0} max={Math.max(1000, group.delay * 2)} step={10} unit="ms" onChange={(delay) => onChange({ ...value, delay })} />
      </div>
      <button type="button" className="btn btn-secondary st-play" onClick={onPlay}>
        <PlayIcon />
        Preview in the scene
      </button>
    </section>
  )
}

function Field({ label, value, min, max, step, unit = '', format, onChange }: { label: string; value: number; min: number; max: number; step: number; unit?: string; format?: (n: number) => string; onChange: (n: number) => void }) {
  const shown = format ? format(value) : String(value)
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = Number.parseFloat(draft)
    if (Number.isFinite(n)) onChange(Math.max(min, Math.round(n / step) * step))
    setDraft(null)
  }
  return (
    <div className="st-field">
      <span>{label}</span>
      <label className="st-input">
        <input
          aria-label={label}
          inputMode="decimal"
          value={draft ?? shown}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') (setDraft(null), e.currentTarget.blur())
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              onChange(Math.max(min, value + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)))
            }
          }}
        />
        {unit && <em>{unit}</em>}
      </label>
      <input type="range" aria-label={`${label} slider`} min={min} max={max} step={step} value={Math.min(max, value)} style={{ '--fill': `${((Math.min(max, value) - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  )
}

function BezierField({ curve, onChange }: { curve: [number, number, number, number]; onChange: (curve: [number, number, number, number]) => void }) {
  const shown = curve.map((n) => Number(n.toFixed(2))).join(', ')
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const parts = draft.split(/[\s,]+/).filter(Boolean).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite)) onChange([Math.min(1, Math.max(0, parts[0])), parts[1], Math.min(1, Math.max(0, parts[2])), parts[3]])
    setDraft(null)
  }
  return (
    <div className="st-field st-field-wide">
      <span>Bezier</span>
      <label className="st-input">
        <input aria-label="Bezier" value={draft ?? shown} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      </label>
    </div>
  )
}

function pointsOf(easing: string): [number, number][] {
  const curve = bezierOf(easing)
  if (curve) {
    const [x1, y1, x2, y2] = curve
    const at = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3
    return Array.from({ length: 25 }, (_, i) => [at(i / 24, x1, x2), at(i / 24, y1, y2)])
  }
  const samples = samplesOf(easing) ?? [0, 1]
  return samples.map((v, i) => [i / Math.max(1, samples.length - 1), v])
}

function Thumb({ easing }: { easing: string }) {
  const points = pointsOf(easing)
  const low = Math.min(0, ...points.map((p) => p[1]))
  const high = Math.max(1, ...points.map((p) => p[1]))
  return (
    <svg className="st-thumb" viewBox="0 0 24 16" aria-hidden="true">
      <polyline points={points.map(([x, y]) => `${2 + x * 20},${2 + ((high - y) / (high - low)) * 12}`).join(' ')} />
    </svg>
  )
}

const LOW = -0.35
const HIGH = 1.35
const SIZE = 100
const WIDE = 220
const yOf = (v: number) => ((HIGH - v) / (HIGH - LOW)) * SIZE
const vOf = (y: number) => HIGH - (y / SIZE) * (HIGH - LOW)

function Frame({ children, onPointerMove, onPointerUp, box }: { children: React.ReactNode; onPointerMove?: (e: PointerEvent<SVGSVGElement>) => void; onPointerUp?: () => void; box?: React.RefObject<SVGSVGElement | null> }) {
  return (
    <svg ref={box} className="st-curve" viewBox={`-8 -4 ${WIDE + 16} ${SIZE + 8}`} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <line x1={0} y1={yOf(0)} x2={WIDE} y2={yOf(0)} className="st-curve-guide" />
      <line x1={0} y1={yOf(1)} x2={WIDE} y2={yOf(1)} className="st-curve-guide" />
      <line x1={0} y1={yOf(0)} x2={WIDE} y2={yOf(1)} className="st-curve-diag" />
      {children}
    </svg>
  )
}

function Plot({ easing }: { easing: string }) {
  const samples = samplesOf(easing) ?? []
  const points = samples.map((v, i) => `${(i / Math.max(1, samples.length - 1)) * WIDE},${yOf(v)}`).join(' ')
  return (
    <Frame>
      <polyline points={points} className="st-curve-line" />
    </Frame>
  )
}

function Curve({ easing, onChange }: { easing: string; onChange: (easing: string) => void }) {
  const box = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState<0 | 1 | null>(null)
  const curve = bezierOf(easing)
  if (!curve) {
    return (
      <div className="st-curve-custom">
        <Plot easing={easing} />
        <span>A custom curve. Pick a preset to edit it.</span>
      </div>
    )
  }
  const [x1, y1, x2, y2] = curve
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (drag === null || !box.current) return
    const rect = box.current.getBoundingClientRect()
    const scale = (WIDE + 16) / rect.width
    const x = Math.min(1, Math.max(0, ((e.clientX - rect.left) * scale - 8) / WIDE))
    const y = Math.min(HIGH, Math.max(LOW, vOf((e.clientY - rect.top) * scale - 4)))
    onChange(bezier(drag === 0 ? [x, y, x2, y2] : [x1, y1, x, y]))
  }
  const handle = (index: 0 | 1, x: number, y: number, ax: number, ay: number) => (
    <g>
      <line x1={ax * WIDE} y1={yOf(ay)} x2={x * WIDE} y2={yOf(y)} className="st-curve-arm" />
      <circle
        cx={x * WIDE}
        cy={yOf(y)}
        r={4}
        className="st-curve-handle"
        onPointerDown={(e) => {
          e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId)
          setDrag(index)
        }}
      />
    </g>
  )
  return (
    <Frame box={box} onPointerMove={move} onPointerUp={() => setDrag(null)}>
      <path d={`M0 ${yOf(0)} C ${x1 * WIDE} ${yOf(y1)}, ${x2 * WIDE} ${yOf(y2)}, ${WIDE} ${yOf(1)}`} className="st-curve-line" />
      {handle(0, x1, y1, 0, 0)}
      {handle(1, x2, y2, 1, 1)}
    </Frame>
  )
}
