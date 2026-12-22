import { useEffect, useRef, useState, type KeyboardEvent as Key, type ReactNode } from 'react'
import { scenes } from 'virtual:retake/scenes'
import { CheckIcon, ChevronExpandIcon, ChevronLeftIcon, DotsIcon } from './icons'
import { readTheme, setTheme, type Theme } from './theme'

/** Open state for a dropdown that closes on Escape, or when a press or the focus lands outside `box`. */
export function useMenu() {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    const elsewhere = (event: FocusEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    // Captured, so the same press doesn't also go back from a clip to its composition
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target as HTMLElement).matches('input:not([type=checkbox]), textarea')) return
      event.stopImmediatePropagation()
      setOpen(false)
    }
    // A press on the preview lands in its iframe, so all that shows here is the focus leaving
    const left = () => { if (document.activeElement?.tagName === 'IFRAME') setOpen(false) }
    window.addEventListener('blur', left)
    window.addEventListener('pointerdown', away)
    window.addEventListener('focusin', elsewhere)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('blur', left); window.removeEventListener('pointerdown', away); window.removeEventListener('focusin', elsewhere); window.removeEventListener('keydown', key, true) }
  }, [open])
  return { open, setOpen, box }
}

// Arrows move through the rows; Space and the arrows stay away from the playhead while the menu has focus
function moveFocus(event: Key<HTMLElement>) {
  if (event.key === 'Escape') return
  event.stopPropagation()
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  event.preventDefault()
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
  rows[(rows.indexOf(document.activeElement as HTMLElement) + step + rows.length) % rows.length]?.focus()
}

const inside = new Set(scenes.flatMap((scene) => scene.clips?.map((clip) => clip.scene) ?? []))
const listed = scenes.filter((scene) => scene.clips || !inside.has(scene.name))

/** Switches scene. Compositions list their clips under them, and a clip opens inside its composition. */
export function SceneMenu({ name, parent, onScene, onClip, onBack }: {
  name: string
  parent: { name: string; index: number } | null
  onScene: (name: string) => void
  onClip: (composition: string, index: number) => void
  onBack: () => void
}) {
  const { open, setOpen, box } = useMenu()
  const title = (key: string) => scenes.find((scene) => scene.name === key)?.title ?? key
  const row = (key: string, selected: boolean, pick: () => void, content: ReactNode, clip = false) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={selected} autoFocus={selected} data-clip={clip || undefined} onClick={() => { setOpen(false); if (!selected) pick() }}>
      {content}{selected && <CheckIcon />}
    </button>
  )
  return (
    <div className="ed-scenes" ref={box}>
      {parent && <button type="button" className="btn btn-secondary ed-icon" onClick={onBack} title={`Back to ${title(parent.name)} (Esc)`} aria-label={`Back to ${title(parent.name)}`}><ChevronLeftIcon /></button>}
      {scenes.length > 1
        ? <button type="button" className="btn btn-secondary ed-picker ed-scene" aria-haspopup="menu" aria-expanded={open} title="Switch scene" onClick={() => setOpen((value) => !value)}>
            {parent && <><em>{title(parent.name)}</em><i aria-hidden="true">/</i></>}<span>{title(name)}</span><ChevronExpandIcon />
          </button>
        : <span className="ed-scene-name">{title(name)}</span>}
      {open && (
        <div className="ed-scenes-menu" role="menu" aria-label="Scenes" onKeyDown={moveFocus}>
          {listed.map((scene) => [
            row(scene.name, !parent && scene.name === name, () => onScene(scene.name), <><span>{scene.title}</span>{scene.clips && <small>{scene.clips.length} clips</small>}</>),
            ...(scene.clips ?? []).map((clip, index) => row(
              `${scene.name}-${index}`,
              parent ? parent.name === scene.name && parent.index === index : false,
              () => onClip(scene.name, index),
              <><small>{index + 1}</small><span>{title(clip.scene)}</span></>,
              true,
            )),
          ])}
        </div>
      )}
    </div>
  )
}

/** Options that are rarely changed. The button stays lit while reduced motion is on. */
export function MoreMenu({ still, onStill, autoplay, onAutoplay }: { still: boolean; onStill: () => void; autoplay: boolean; onAutoplay: () => void }) {
  const { open, setOpen, box } = useMenu()
  const [, changed] = useState(0)
  const theme = readTheme()
  return (
    <div className="ed-more" ref={box}>
      <button type="button" className="btn ed-flat" aria-pressed={still || open} aria-haspopup="dialog" aria-expanded={open} aria-label="More" title={still ? 'More (on: reduced motion)' : 'More'} onClick={() => setOpen((value) => !value)}><DotsIcon /></button>
      {open && (
        <div className="ed-more-menu" role="dialog" aria-label="More">
          <div role="group" aria-label="Theme">
            <span>Theme</span>
            {(['system', 'light', 'dark'] satisfies Theme[]).map((key) => <button key={key} type="button" className="btn ed-flat" aria-pressed={theme === key} onClick={() => { setTheme(key); changed((n) => n + 1) }}>{key[0].toUpperCase() + key.slice(1)}</button>)}
          </div>
          <div role="group" aria-label="Autoplay">
            <span>Autoplay</span>
            {[false, true].map((on) => <button key={String(on)} type="button" className="btn ed-flat" aria-pressed={autoplay === on} onClick={() => { if (autoplay !== on) onAutoplay() }}>{on ? 'On' : 'Off'}</button>)}
          </div>
          <div role="group" aria-label="Reduced motion">
            <span>Reduced motion</span>
            {[false, true].map((on) => <button key={String(on)} type="button" className="btn ed-flat" aria-pressed={still === on} onClick={() => { if (still !== on) onStill() }}>{on ? 'On' : 'Off'}</button>)}
          </div>
        </div>
      )}
    </div>
  )
}
