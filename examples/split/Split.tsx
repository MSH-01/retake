import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { loop, mark } from 'retake-studio'
import '@fontsource-variable/geist'
import './split.css'

const ITEMS = [
  { name: 'Burrata, blood orange', qty: 1, price: 9.5 },
  { name: 'Cacio e pepe', qty: 2, price: 28 },
  { name: 'Negroni', qty: 3, price: 33 },
  { name: 'Tiramisu', qty: 1, price: 8.5 },
]
const TOTAL = ITEMS.reduce((sum, item) => sum + item.price, 0)
const SHARE = Math.floor((TOTAL / 3) * 100) / 100
const PEOPLE = [
  { name: 'You', initial: 'Y', tone: '#a8584a' },
  { name: 'Maya', initial: 'M', tone: '#3f8f80' },
  { name: 'Sam', initial: 'S', tone: '#5b6fc4' },
]
const STEPS: [number, number, string?][] = [
  [300, 1, 'receipt'],
  [2100, 2, 'split'],
  [3900, 3, 'pay'],
  [4060, 4],
  [5000, 5],
  [5700, 6, 'settled'],
  [6250, 7],
  [8000, 8, 'reset'],
]
const LENGTH = 8450

const pounds = (value: number) => `£${value.toFixed(2)}`

function Money({ value, duration = 700 }: { value: number; duration?: number }) {
  const [shown, setShown] = useState(value)
  const current = useRef(value)
  useEffect(() => {
    const from = current.current
    if (from === value) return
    const start = performance.now()
    let id = 0
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / duration)
      const next = from + (value - from) * (1 - Math.pow(1 - t, 3))
      current.current = next
      setShown(next)
      if (t < 1) id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [value, duration])
  return <span className="sp-money">{pounds(shown)}</span>
}

function Face({ person, size = 28 }: { person: (typeof PEOPLE)[number]; size?: number }) {
  return (
    <span className="sp-face" style={{ background: person.tone, width: size, height: size, fontSize: size * 0.42 }}>
      {person.initial}
    </span>
  )
}

export default function Split() {
  const [step, setStep] = useState(0)
  const [round, setRound] = useState(0)
  useEffect(() => {
    const timers = STEPS.map(([at, next, name]) =>
      setTimeout(() => {
        if (name) mark(name)
        setStep(next)
      }, at),
    )
    timers.push(
      setTimeout(() => {
        setStep(0)
        loop()
        setRound((n) => n + 1)
      }, LENGTH),
    )
    return () => timers.forEach(clearTimeout)
  }, [round])

  const shown = step >= 1 && step < 8
  const split = step >= 2
  const button = step < 3 ? 'idle' : step === 3 ? 'pressed' : step === 4 ? 'sending' : 'done'

  return (
    <div className="sp">
      <section className="sp-card" data-show={shown || undefined} data-leaving={step === 8 || undefined}>
        <header className="sp-head">
          <span className="sp-logo">N</span>
          <span className="sp-head-text">
            <strong>Nonna’s Kitchen</strong>
            <span>Fri 12 Dec · Table 4</span>
          </span>
        </header>

        <ul className="sp-items">
          {ITEMS.map((item, i) => (
            <li key={item.name} style={{ '--i': i } as CSSProperties}>
              <span className="sp-qty">{item.qty}×</span>
              <span className="sp-name">{item.name}</span>
              <span className="sp-price">{pounds(item.price)}</span>
            </li>
          ))}
        </ul>

        <div className="sp-total">
          <span>Total</span>
          <Money value={step >= 1 ? TOTAL : 0} duration={900} />
        </div>

        <div className="sp-people" data-show={split || undefined}>
          {PEOPLE.map((person, i) => {
            const paid = i === 0 || (i === 1 && step >= 6) || (i === 2 && step >= 7)
            return (
              <div key={person.name} className="sp-slot" style={{ '--i': i } as CSSProperties}>
                <div className="sp-clip">
              <div className="sp-person" data-paid={(i > 0 && paid) || undefined}>
                <span className="sp-avatar">
                  <Face person={person} />
                  <span className="sp-tick" aria-hidden="true">
                    <svg viewBox="0 0 12 12"><path d="M3 6.2l2 2 4-4.4" /></svg>
                  </span>
                </span>
                <span className="sp-person-name">{person.name}</span>
                <span className="sp-owes">
                  <Money value={split ? SHARE : TOTAL} duration={700} />
                  <span className="sp-status">{i === 0 ? 'Your share' : paid ? 'Paid' : 'Owes you'}</span>
                </span>
              </div>
                </div>
              </div>
            )
          })}
        </div>

        <div className="sp-action">
          <button type="button" className="sp-button" data-state={button} tabIndex={-1}>
            <span className="sp-fill" />
            <span className="sp-label" data-on={!split || undefined}>Split the bill</span>
            <span className="sp-label" data-on={(split && step < 4) || undefined}>Request {pounds(SHARE * 2)}</span>
            <span className="sp-label" data-on={step === 4 || undefined}>Requesting…</span>
            <svg className="sp-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 12.5l3.6 3.6 7.4-8.2" /></svg>
          </button>
        </div>
      </section>
    </div>
  )
}
