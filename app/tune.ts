import { matchesLoosely, timingRules, timingsOf, type Target } from './inspect'

export type Group = {
  key: string
  selector: string
  kind: 'transition' | 'animation'
  label: string
  names: string[]
  duration: number
  delay: number
  easing: string
  progress: number | null
  on: string
  rule?: string
  file?: string
}
export type Tuned = { duration: number; delay: number; easing: string; bounce?: number }
export type Tune = { group: Group; value: Tuned; kept?: boolean; source?: string | null }

const collapse = (name: string) =>
  name.replace(/^border-(top|bottom)-(left|right)-radius$/, 'border-radius').replace(/^(margin|padding|inset|border)-(top|right|bottom|left)(-.*)?$/, '$1$3')

export function groupsOf(target: Target): Group[] {
  const groups = new Map<string, Group>()
  for (const motion of target.motion) {
    if (!motion.selector || typeof motion.duration !== 'number') continue
    if (motion.kind !== 'css transition' && motion.kind !== 'css animation') continue
    const kind = motion.kind === 'css transition' ? 'transition' : 'animation'
    const owner = motion.rule ? `rule:${motion.rule}` : motion.selector
    const key = kind === 'transition' ? `${owner}|t|${motion.duration}|${motion.delay}|${motion.easing}` : `${owner}|a|${motion.name}`
    const group = groups.get(key)
    if (group) {
      if (!group.names.includes(motion.name)) group.names.push(motion.name)
      if (group.progress === null) group.progress = motion.progress
      continue
    }
    groups.set(key, { key, selector: motion.selector, kind, label: '', names: [motion.name], duration: motion.duration, delay: motion.delay, easing: motion.easing, progress: motion.progress, on: motion.rule ? prettyRule(motion.rule) : motion.on, rule: motion.rule, file: motion.file })
  }
  return [...groups.values()].map((group) => ({ ...group, label: [...new Set(group.names.map(collapse))].join(', ') }))
}

export function prettyRule(rule: string) {
  const all = list_(rule).map((one) => one.replace(/^(:is\((?:[^()]|\([^()]*\))*\)\s*)+/, '').trim() || one)
  return all.length > 1 ? `${all[0]} +${all.length - 1}` : all[0]
}

export const untuned = (group: Group): Tuned => ({ duration: group.duration, delay: group.delay, easing: group.easing })
export const differs = (group: Group, value: Tuned) => value.duration !== group.duration || value.delay !== group.delay || squash(value.easing) !== squash(group.easing)

const squash = (value: string) => value.replace(/\s+/g, '')
const list_ = (value: string) => value.split(/,(?![^(]*\))/).map((part) => part.trim())
const toMs = (value: string) => (value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000)
const nth = <T,>(items: T[], index: number) => items[index % items.length]
const msList = (values: number[]) => values.map((value) => `${Math.round(value)}ms`).join(', ')

const LONGHANDS = {
  transition: ['transition-property', 'transition-duration', 'transition-delay', 'transition-timing-function'],
  animation: ['animation-name', 'animation-duration', 'animation-delay', 'animation-timing-function'],
} as const

function hostFor(doc: Document, selector: string) {
  for (const el of doc.querySelectorAll('#scene *')) if (matchesLoosely(el, selector)) return el
  return doc.getElementById('scene') ?? doc.body
}

function override(selector: string, kind: Group['kind'], timings: { props: string[]; durations: number[]; delays: number[]; easings: string[] }, tunes: Tune[], declared: (name: string) => boolean) {
  const hits = tunes.map(({ group }) => timings.props.map((prop, i) => (kind === 'animation' ? group.names.includes(prop) : Math.round(nth(timings.durations, i)) === group.duration && Math.round(nth(timings.delays, i)) === group.delay && squash(nth(timings.easings, i)) === squash(group.easing))))
  if (!hits.some((hit) => hit.some(Boolean))) return null
  const pick = <T,>(original: (i: number) => T, field: (value: Tuned) => T) => timings.props.map((_, i) => {
    const t = hits.findIndex((hit) => hit[i])
    return t >= 0 ? field(tunes[t].value) : original(i)
  })
  const durations = pick((i) => nth(timings.durations, i), (value) => value.duration)
  const delays = pick((i) => nth(timings.delays, i), (value) => value.delay)
  const easings = pick((i) => nth(timings.easings, i), (value) => value.easing)
  const changed = (index: number) => tunes.some(({ group, value }) => (index === 1 ? value.duration !== group.duration : index === 2 ? value.delay !== group.delay : index === 3 ? squash(value.easing) !== squash(group.easing) : false))
  const [nameProp, durationProp, delayProp, easingProp] = LONGHANDS[kind]
  const lines = [
    declared(nameProp) ? `${nameProp}: ${timings.props.join(', ')} !important;` : '',
    declared(durationProp) || changed(1) ? `${durationProp}: ${msList(durations)} !important;` : '',
    declared(delayProp) || changed(2) ? `${delayProp}: ${msList(delays)} !important;` : '',
    declared(easingProp) || changed(3) ? `${easingProp}: ${easings.join(', ')} !important;` : '',
  ].filter(Boolean)
  return `${selector} { ${lines.join(' ')} }`
}

export function rulesFor(doc: Document, tunes: Tune[]): Map<string, string> {
  const out = new Map<string, string>()
  const style = doc.getElementById('retake-tune') as HTMLStyleElement | null
  if (style) style.disabled = true
  try {
    const owners = new Map<string, Tune[]>()
    for (const tune of tunes) {
      const owner = `${tune.group.kind}|${tune.group.rule ? `rule:${tune.group.rule}` : `#scene ${tune.group.selector}`}`
      owners.set(owner, [...(owners.get(owner) ?? []), tune])
    }
    for (const [owner, list] of owners) {
      const { kind, rule } = list[0].group
      if (rule) {
        const source = timingRules(doc).find((item) => item.selector === rule)?.rule
        if (!source) continue
        const timings = timingsOf(source, hostFor(doc, rule), kind)
        const shorthand = Boolean(source.style.getPropertyValue(kind))
        const css = override(rule, kind, timings, list, (name) => shorthand || Boolean(source.style.getPropertyValue(name)))
        if (css) out.set(owner, css)
        continue
      }
      const selector = `#scene ${list[0].group.selector}`
      let el: Element | null = null
      try {
        el = doc.querySelector(selector)
      } catch {}
      if (!el) continue
      const computed = getComputedStyle(el)
      const timings =
        kind === 'transition'
          ? { props: list_(computed.transitionProperty), durations: list_(computed.transitionDuration).map(toMs), delays: list_(computed.transitionDelay).map(toMs), easings: list_(computed.transitionTimingFunction) }
          : { props: list_(computed.animationName), durations: list_(computed.animationDuration).map(toMs), delays: list_(computed.animationDelay).map(toMs), easings: list_(computed.animationTimingFunction) }
      const css = override(selector, kind, timings, list, () => true)
      if (css) out.set(owner, css)
    }
  } finally {
    if (style) style.disabled = false
  }
  return out
}

export function springEasing(bounce: number) {
  const zeta = Math.max(0.08, 1 - bounce)
  const points: string[] = []
  const steps = 48
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    let x: number
    if (zeta < 1) {
      const omega = 6.9 / zeta
      const damped = omega * Math.sqrt(1 - zeta * zeta)
      x = 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + ((zeta * omega) / damped) * Math.sin(damped * t))
    } else {
      x = 1 - Math.exp(-9 * t) * (1 + 9 * t)
    }
    points.push(i === steps ? '1' : String(Math.round(x * 1000) / 1000))
  }
  return `linear(${points.join(', ')})`
}

const KEYWORDS: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
  linear: [0, 0, 1, 1],
}

export function bezierOf(easing: string): [number, number, number, number] | null {
  const trimmed = easing.trim()
  if (KEYWORDS[trimmed]) return KEYWORDS[trimmed]
  const match = trimmed.match(/^cubic-bezier\(([^)]*)\)$/)
  if (!match) return null
  const values = match[1].split(',').map(Number)
  return values.length === 4 && values.every(Number.isFinite) ? (values as [number, number, number, number]) : null
}

export function samplesOf(easing: string): number[] | null {
  const match = easing.trim().match(/^linear\((.*)\)$/)
  if (!match) return null
  const values = list_(match[1]).map((part) => parseFloat(part))
  return values.every(Number.isFinite) ? values : null
}

const round = (value: number) => Math.round(value * 100) / 100
export const bezier = ([a, b, c, d]: number[]) => `cubic-bezier(${round(a)}, ${round(b)}, ${round(c)}, ${round(d)})`

const NAMED: Record<string, string> = {
  'cubic-bezier(0.23,1,0.32,1)': 'ease out',
  'cubic-bezier(0.65,0,0.35,1)': 'ease in-out',
}

export function easingName(value: Tuned) {
  if (value.bounce !== undefined) return `spring ${value.bounce.toFixed(2)}`
  if (KEYWORDS[value.easing.trim()]) return value.easing.trim()
  if (NAMED[squash(value.easing)]) return NAMED[squash(value.easing)]
  const curve = bezierOf(value.easing)
  if (curve) return bezier(curve).replace('cubic-bezier', 'bezier')
  return samplesOf(value.easing) ? 'custom curve' : value.easing
}

export function describeTunes(tunes: Tune[]) {
  const lines = tunes.map(({ group, value, source }) => {
    const changes: string[] = []
    if (value.duration !== group.duration) changes.push(`duration ${group.duration}ms → ${value.duration}ms`)
    if (value.delay !== group.delay) changes.push(`delay ${group.delay}ms → ${value.delay}ms`)
    if (squash(value.easing) !== squash(group.easing)) changes.push(`easing ${group.easing} → ${value.bounce !== undefined ? `a spring, bounce ${value.bounce.toFixed(2)}: ${value.easing}` : value.easing}`)
    const file = group.file ? ` in ${group.file.replace(/^.*?\/(src|app|examples|components)\//, '$1/')}` : source ? ` (picked on ${source})` : ''
    const where = group.rule ? `the CSS rule \`${list_(group.rule).map((one) => one.replace(/^(:is\((?:[^()]|\([^()]*\))*\)\s*)+/, '').trim()).join(', ')}\`${file}` : `\`${group.selector.split(' > ').pop()}\`${file}`
    return `- ${where}, ${group.kind} on ${group.label}: ${changes.join('; ')}`
  })
  return `Apply ${tunes.length === 1 ? 'this timing' : `these ${tunes.length} timings`}, tuned in the studio:\n${lines.join('\n')}`
}
