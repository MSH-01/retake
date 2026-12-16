import { useEffect } from 'react'
import { end, mark } from 'retake-studio'
import './Intro.css'

const STEPS: [number, () => void][] = [
  [0, () => mark('title')],
  [1400, () => mark('line')],
  // Holds the last frame, then finishes
  [4000, end],
]

export default function Intro() {
  useEffect(() => {
    const timers = STEPS.map(([at, step]) => setTimeout(step, at))
    return () => timers.forEach(clearTimeout)
  }, [])
  return (
    <div className="intro">
      <h1 className="intro-title">Your video starts here</h1>
      <p className="intro-line">Pause on any frame and say what should change.</p>
    </div>
  )
}
