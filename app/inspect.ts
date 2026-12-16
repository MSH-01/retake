export type Box = { x: number; y: number; width: number; height: number }

export type Motion = {
  on: string
  selector?: string
  rule?: string
  file?: string
  kind: string
  name: string
  duration: number | string
  delay: number
  easing: string
  iterations: number
  progress: number | null
  keyframes: Record<string, string | number | null>[]
}

export type Target = {
  selector: string
  tag: string
  text: string
  name: string | null
  components: string[]
  source: string | null
  sources: string[]
  box: Box
  point: { x: number; y: number }
  styles: Record<string, string>
  motion: Motion[]
}

const SKIP_COMPONENTS = new Set(['Boundary', 'StrictMode', 'Fragment', 'Suspense', 'RetakeClip', 'RetakeSequence'])
const STYLE_KEYS = ['opacity', 'transform', 'color', 'background-color', 'border-radius', 'box-shadow', 'font-size', 'font-weight', 'line-height', 'width', 'height', 'filter', 'clip-path']
const DEFAULTS = new Set(['none', 'normal', 'auto', 'rgba(0, 0, 0, 0)', '0px', '1', 'matrix(1, 0, 0, 1, 0, 0)'])
const SOURCE = 'data-retake-source'
const PICKING = 'retake-picking'

const clip = (value: string, length: number) => (value.length > length ? `${value.slice(0, length - 1)}…` : value)
const round = (n: number) => Math.round(n * 10) / 10
const sample = <T,>(list: T[], count: number) => (list.length <= count ? list : Array.from({ length: count }, (_, i) => list[Math.round((i * (list.length - 1)) / (count - 1))]))

export function startPicking(doc: Document) {
  if (doc.getElementById(PICKING)) return
  const style = doc.createElement('style')
  style.id = PICKING
  style.textContent = '#scene * { pointer-events: auto !important; cursor: crosshair !important; } .ss-cursor, .ss-cursor * { pointer-events: none !important; }'
  doc.head.append(style)
}

export function stopPicking(doc: Document | null | undefined) {
  doc?.getElementById(PICKING)?.remove()
}

export function elementAt(doc: Document, x: number, y: number): Element | null {
  const scene = doc.getElementById('scene')
  for (const el of doc.elementsFromPoint(x, y)) {
    if (!scene?.contains(el) || el === scene) continue
    if (el.closest('.ss-cursor')) continue
    return el
  }
  return null
}

function describeNode(el: Element) {
  const classes = [...el.classList].filter((name) => !/^(css|sc|jsx)-/.test(name)).slice(0, 2)
  let part = el.tagName.toLowerCase() + (el.id ? `#${el.id}` : '') + classes.map((name) => `.${CSS.escape(name)}`).join('')
  const parent = el.parentElement
  if (parent) {
    const alike = [...parent.children].filter((child) => child.tagName === el.tagName && classes.every((name) => child.classList.contains(name)))
    if (alike.length > 1) part += `:nth-of-type(${[...parent.children].filter((child) => child.tagName === el.tagName).indexOf(el) + 1})`
  }
  return part
}

export function selectorOf(el: Element) {
  const parts: string[] = []
  let node: Element | null = el
  while (node && node.id !== 'scene' && parts.length < 6) {
    parts.unshift(describeNode(node))
    node = node.parentElement
  }
  return parts.join(' > ')
}

function fiberOf(el: Element): any {
  const key = Object.keys(el).find((name) => name.startsWith('__reactFiber$'))
  return key ? (el as any)[key] : null
}

function componentName(type: any): string | null {
  if (!type || typeof type === 'string') return null
  if (typeof type === 'function') return type.displayName || type.name || null
  if (typeof type === 'object') return type.displayName || componentName(type.render) || componentName(type.type)
  return null
}

export function componentsOf(el: Element) {
  const names: string[] = []
  let fiber = fiberOf(el)
  while (fiber && names.length < 8) {
    const name = componentName(fiber.type)
    if (name === 'Boundary') break
    if (name && !SKIP_COMPONENTS.has(name) && names[names.length - 1] !== name) names.push(name)
    fiber = fiber.return
  }
  return names
}

function sourcesOf(el: Element) {
  const found: string[] = []
  const files = new Set<string>()
  let node: Element | null = el.closest(`[${SOURCE}]`)
  while (node && found.length < 4) {
    const where = node.getAttribute(SOURCE)!
    const file = where.replace(/:\d+:\d+$/, '')
    if (!files.has(file) || found.length === 0) {
      found.push(where)
      files.add(file)
    }
    node = node.parentElement?.closest(`[${SOURCE}]`) ?? null
  }
  return found
}

function stylesOf(el: Element) {
  const computed = el.ownerDocument.defaultView!.getComputedStyle(el)
  const out: Record<string, string> = {}
  for (const key of STYLE_KEYS) {
    const value = computed.getPropertyValue(key)
    if (value && !DEFAULTS.has(value)) out[key] = clip(value, 120)
  }
  return out
}

function signatureOf(node: Element) {
  const classes = [...node.classList].filter((name) => !/^(css|sc|jsx)-/.test(name)).slice(0, 2)
  if (!classes.length && !node.id) return selectorOf(node)
  return node.tagName.toLowerCase() + (node.id ? `#${CSS.escape(node.id)}` : '') + classes.map((name) => `.${CSS.escape(name)}`).join('')
}

const MAX_MOTIONS = 24

const sameProperty = (declared: string, running: string) => declared === running || declared === 'all' || running.replace(/-(top|bottom|left|right)(?=-|$)/g, '') === declared

function runningOf(node: Element, on: string): Motion[] {
  return node.getAnimations().flatMap((animation) => {
    const effect = animation.effect as KeyframeEffect | null
    if (!effect) return []
    const timing = effect.getTiming()
    const computed = effect.getComputedTiming()
    const kind = 'animationName' in animation ? 'css animation' : 'transitionProperty' in animation ? 'css transition' : 'web animation'
    const name = 'animationName' in animation ? String((animation as CSSAnimation).animationName) : 'transitionProperty' in animation ? String((animation as CSSTransition).transitionProperty) : animation.id || ''
    return [{
      on,
      selector: signatureOf(node),
      kind,
      name,
      duration: typeof timing.duration === 'number' ? Math.round(timing.duration) : String(timing.duration),
      delay: Math.round(timing.delay ?? 0),
      easing: timing.easing ?? 'linear',
      iterations: timing.iterations ?? 1,
      progress: typeof computed.progress === 'number' ? Math.round(computed.progress * 100) / 100 : null,
      keyframes: sample(effect.getKeyframes(), 8).map(({ composite, computedOffset, easing, ...frame }) =>
        Object.fromEntries(
          Object.entries({ ...frame, ...(easing && easing !== 'linear' ? { easing } : {}) }).map(([key, value]) => [key, typeof value === 'string' ? clip(value, 100) : (value as number | null)]),
        ),
      ),
    }]
  })
}

function nearby(el: Element, scene: Element | null) {
  const nodes: [Element, string][] = [[el, 'this element']]
  const queue = [...el.children]
  for (let seen = 0; queue.length && seen < 80; seen++) {
    const node = queue.shift()!
    if (node.closest('.ss-cursor')) continue
    nodes.push([node, signatureOf(node)])
    queue.push(...node.children)
  }
  let node = el.parentElement
  for (let depth = 0; node && node !== scene && depth < 6; depth++) {
    nodes.push([node, signatureOf(node)])
    node = node.parentElement
  }
  return nodes
}

export function motionOf(el: Element, scene: Element | null = el.ownerDocument.getElementById('scene')): Motion[] {
  const list: Motion[] = []
  const add = (motion: Motion) => {
    if (list.length >= MAX_MOTIONS) return
    if (list.some((item) => item.selector === motion.selector && item.rule === motion.rule && item.kind === motion.kind && item.name === motion.name)) return
    list.push(motion)
  }
  const nodes = nearby(el, scene)
  const ruled = nodes.flatMap(([node, on]) => declaredOf(node, on))
  for (const motion of nodes.flatMap(([node, on]) => runningOf(node, on))) {
    const match = ruled.find((item) => item.selector === motion.selector && item.kind === motion.kind && item.duration === motion.duration && item.delay === motion.delay && item.easing.replace(/\s/g, '') === motion.easing.replace(/\s/g, '') && sameProperty(item.name, motion.name))
    if (match) {
      if (match.progress === null) match.progress = motion.progress
      continue
    }
    add(motion)
  }
  ruled.forEach(add)
  return list
}

const parts = (value: string) => value.split(/,(?![^(]*\))/).map((part) => part.trim())
const toMs = (value: string) => Math.round(value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000)

export type Timings = { props: string[]; durations: number[]; delays: number[]; easings: string[] }

export type TimingRule = { rule: CSSStyleRule; selector: string }

const cssRules = new WeakMap<Document, { count: number; rules: TimingRule[] }>()
const TIMED = ['transition', 'transition-duration', 'transition-property', 'transition-timing-function', 'animation', 'animation-name', 'animation-duration']

const nest = (selector: string, parent: string | null) =>
  !parent ? selector : parts(selector).map((one) => (one.includes('&') ? one.replace(/&/g, `:is(${parent})`) : `:is(${parent}) ${one}`)).join(', ')

export function timingRules(doc: Document): TimingRule[] {
  const cached = cssRules.get(doc)
  if (cached && cached.count === doc.styleSheets.length) return cached.rules
  const rules: TimingRule[] = []
  const view = doc.defaultView
  const walk = (list: CSSRuleList, parent: string | null) => {
    for (const rule of list) {
      if (rule.constructor.name === 'CSSStyleRule' || 'selectorText' in rule) {
        const style = rule as CSSStyleRule
        const selector = nest(style.selectorText, parent)
        if (TIMED.some((name) => style.style.getPropertyValue(name))) rules.push({ rule: style, selector })
        if (style.cssRules?.length) walk(style.cssRules, selector)
      } else if ('media' in rule && 'cssRules' in rule) {
        if (view?.matchMedia((rule as CSSMediaRule).media.mediaText).matches) walk((rule as CSSMediaRule).cssRules, parent)
      } else if ('cssRules' in rule && !('name' in rule && 'appendRule' in rule)) {
        walk((rule as CSSGroupingRule).cssRules, parent)
      }
    }
  }
  for (const sheet of doc.styleSheets) {
    if ((sheet.ownerNode as Element | null)?.id === 'retake-tune') continue
    try {
      walk(sheet.cssRules, null)
    } catch {}
  }
  cssRules.set(doc, { count: doc.styleSheets.length, rules })
  return rules
}

const loosen = (selector: string) =>
  selector
    .split(/(\s*[>+~]\s*|\s+)/)
    .map((part, i) => {
      if (i % 2) return part
      const bare = part.replace(/::?[a-z-]+(\((?:[^()]|\([^()]*\))*\))?/gi, '').replace(/\[[^\]]*\]/g, '')
      return bare || '*'
    })
    .join('')

export function fileOf(rule: CSSStyleRule) {
  const owner = rule.parentStyleSheet?.ownerNode
  return owner && 'getAttribute' in owner ? (owner as Element).getAttribute('data-vite-dev-id') ?? undefined : undefined
}

export function timingsOf(rule: CSSStyleRule, host: Element, kind: 'transition' | 'animation'): Timings {
  const probe = host.ownerDocument.createElement('i')
  probe.style.display = 'none'
  const names = kind === 'transition' ? ['transition', 'transition-property', 'transition-duration', 'transition-delay', 'transition-timing-function'] : ['animation', 'animation-name', 'animation-duration', 'animation-delay', 'animation-timing-function']
  for (const name of names) {
    const value = rule.style.getPropertyValue(name)
    if (value) probe.style.setProperty(name, value)
  }
  host.append(probe)
  try {
    const computed = getComputedStyle(probe)
    return kind === 'transition'
      ? { props: parts(computed.transitionProperty), durations: parts(computed.transitionDuration).map(toMs), delays: parts(computed.transitionDelay).map(toMs), easings: parts(computed.transitionTimingFunction) }
      : { props: parts(computed.animationName), durations: parts(computed.animationDuration).map(toMs), delays: parts(computed.animationDelay).map(toMs), easings: parts(computed.animationTimingFunction) }
  } finally {
    probe.remove()
  }
}

export function matchesLoosely(node: Element, selector: string) {
  return parts(selector).some((one) => {
    try {
      return node.matches(loosen(one))
    } catch {
      return false
    }
  })
}

function declaredOf(node: Element, on: string): Motion[] {
  const found: Motion[] = []
  for (const { rule, selector } of timingRules(node.ownerDocument)) {
    if (!matchesLoosely(node, selector)) continue
    for (const kind of ['transition', 'animation'] as const) {
      const timings = timingsOf(rule, node, kind)
      timings.props.forEach((name, i) => {
        const duration = timings.durations[i % timings.durations.length]
        if (name === 'none' || !duration) return
        found.push({ on, selector: signatureOf(node), rule: selector, file: fileOf(rule), kind: kind === 'transition' ? 'css transition' : 'css animation', name, duration, delay: timings.delays[i % timings.delays.length], easing: timings.easings[i % timings.easings.length], iterations: 1, progress: null, keyframes: [] })
      })
    }
  }
  return found
}

export function inspect(el: Element, point: { x: number; y: number }): Target {
  const rect = el.getBoundingClientRect()
  const sources = sourcesOf(el)
  return {
    selector: selectorOf(el),
    tag: el.tagName.toLowerCase(),
    text: clip((el.textContent ?? '').replace(/\s+/g, ' ').trim(), 120),
    name: el.closest('[data-target]')?.getAttribute('data-target') ?? null,
    components: componentsOf(el),
    source: sources[0] ?? null,
    sources,
    box: { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) },
    point: { x: round(point.x), y: round(point.y) },
    styles: stylesOf(el),
    motion: motionOf(el, el.ownerDocument.getElementById('scene')),
  }
}

export function labelOf(el: Element) {
  const component = componentsOf(el)[0]
  const node = describeNode(el).replace(/:nth-of-type\(\d+\)/, '')
  return component ? `${component} · ${node}` : node
}

export function shortSource(source: string | null) {
  if (!source) return null
  const [file, line] = source.split(':')
  return `${file.split('/').pop()}:${line}`
}
