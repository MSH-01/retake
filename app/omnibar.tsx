import { useState, type KeyboardEvent } from 'react'
import { SearchIcon } from './icons'

/** `words` are extra things to match that aren't shown. `hint` sits at the end of the row, or `keys` when there's a shortcut. */
export type Command = { id: string; group: string; title: string; hint?: string; keys?: string; words?: string; run: () => void }

const mac = /mac|iphone|ipad/i.test(navigator.platform)

const held = (event: { metaKey: boolean; ctrlKey: boolean }) => (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)

/** ⌘Enter; Ctrl instead of ⌘ away from a Mac. */
export const SEND_KEYS = mac ? '⌘Enter' : 'Ctrl+Enter'
export const sendsNotes = (event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; isComposing: boolean }) =>
  held(event) && event.key === 'Enter' && !event.altKey && !event.shiftKey && !event.repeat && !event.isComposing

/** ⌘K or ⌘⇧P; Ctrl instead of ⌘ away from a Mac. */
export function opensOmnibar(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) {
  return held(event) && !event.altKey && event.key.toLowerCase() === (event.shiftKey ? 'p' : 'k')
}

// Every word typed has to be in there somewhere. A title that starts with it beats a word that does, and that beats the rest.
function score(command: Command, words: string[]) {
  const title = command.title.toLowerCase()
  const all = `${title} ${command.group} ${command.hint ?? ''} ${command.words ?? ''}`.toLowerCase()
  let total = 0
  for (const word of words) {
    if (!all.includes(word)) return 0
    total += title.startsWith(word) ? 4 : title.includes(` ${word}`) ? 3 : title.includes(word) ? 2 : 1
  }
  return total
}

function search(commands: Command[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const groups = new Map<string, { best: number; rows: { command: Command; score: number }[] }>()
  for (const command of commands) {
    const found = words.length ? score(command, words) : 1
    if (!found) continue
    const group = groups.get(command.group) ?? { best: 0, rows: [] }
    group.best = Math.max(group.best, found)
    group.rows.push({ command, score: found })
    groups.set(command.group, group)
  }
  return [...groups].sort((a, b) => b[1].best - a[1].best).map(([name, group]) => ({ name, commands: group.rows.sort((a, b) => b.score - a.score).map((row) => row.command) }))
}

const showModal = (dialog: HTMLDialogElement | null) => { if (dialog && !dialog.open) dialog.showModal() }
const reveal = (row: HTMLElement | null) => row?.scrollIntoView({ block: 'nearest' })

/** Everything the studio can do, by name. `typed` turns what's in the box into a command of its own, such as a time to go to. */
export function Omnibar({ commands, typed, onClose }: { commands: Command[]; typed: (query: string) => Command | null; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const own = typed(query.trim())
  const groups = [...(own ? [{ name: own.group, commands: [own] }] : []), ...search(commands, query)]
  const rows = groups.flatMap((group) => group.commands)
  const index = Math.min(active, rows.length - 1)
  const run = (command: Command, dialog: HTMLDialogElement) => {
    // Closed first: it hands focus back, which would shut a menu the command opens
    dialog.close()
    command.run()
  }
  const key = (event: KeyboardEvent<HTMLDialogElement>) => {
    // Nothing typed in here is a shortcut for the studio behind it
    event.stopPropagation()
    if (opensOmnibar(event)) { event.preventDefault(); event.currentTarget.close(); return }
    if (event.nativeEvent.isComposing) return
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step && rows.length) { event.preventDefault(); setActive((index + step + rows.length) % rows.length) }
    else if (event.key === 'Enter' && rows[index]) { event.preventDefault(); run(rows[index], event.currentTarget) }
  }
  return (
    <dialog className="ed-omni" ref={showModal} aria-label="Search scenes and actions" onKeyDown={key} onClose={onClose} onPointerDown={(event) => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <div className="ed-omni-box">
        <label>
          <SearchIcon />
          <input autoFocus role="combobox" aria-expanded aria-controls="ed-omni-list" aria-activedescendant={rows[index] && `ed-omni-${rows[index].id}`} aria-autocomplete="list" aria-label="Search" placeholder="Search, or type a time" spellCheck={false} autoComplete="off" value={query} onChange={(event) => { setQuery(event.target.value); setActive(0) }} />
        </label>
        <div className="ed-omni-list" id="ed-omni-list" role="listbox" aria-label="Results">
          {groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name}>
              <h3 aria-hidden="true">{group.name}</h3>
              <div role="presentation" className="ed-omni-rows">{group.commands.map((command) => {
                const at = rows.indexOf(command)
                return (
                  <div key={command.id} id={`ed-omni-${command.id}`} ref={at === index ? reveal : undefined} role="option" aria-selected={at === index} onPointerMove={() => { if (at !== index) setActive(at) }} onClick={(event) => run(command, event.currentTarget.closest('dialog')!)}>
                    <span>{command.title}</span>
                    {(command.keys ?? command.hint) && <small>{command.keys ?? command.hint}</small>}
                  </div>
                )
              })}</div>
            </div>
          ))}
          {!rows.length && <p>Nothing matches “{query.trim()}”</p>}
        </div>
      </div>
    </dialog>
  )
}
