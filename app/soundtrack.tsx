import { useEffect, useRef, useState } from 'react'
import type { Reported } from './studio'

export type Audio = { src: string; start: number; bpm: number | null; downbeat: number; volume: number; fadeOut: number }
export type Peaks = { rate: number; values: Float32Array }

const DRIFT = 0.1
const PEAK_RATE = 200

export function useSoundtrack(audio: Audio | null, { reported, active, speed, duration }: { reported: Reported; active: boolean; speed: number; duration: number | null }) {
  const element = useRef<HTMLAudioElement | null>(null)
  useEffect(() => {
    if (!audio) return
    const el = new window.Audio(audio.src)
    el.preload = 'auto'
    element.current = el
    return () => {
      el.pause()
      el.removeAttribute('src')
      el.load()
      element.current = null
    }
  }, [audio?.src])
  useEffect(() => {
    const el = element.current
    if (!el || !audio) return
    el.playbackRate = speed
    const scene = duration ? ((reported.position % duration) + duration) % duration : reported.position
    const level = () => {
      const now = scene + (active ? (performance.now() - reported.at) * speed : 0)
      const left = duration && audio.fadeOut > 0 ? (duration - now) / (audio.fadeOut * 1000) : 1
      el.volume = audio.volume * Math.max(0, Math.min(1, left))
    }
    level()
    const expected = audio.start + (scene + (active ? (performance.now() - reported.at) * speed : 0)) / 1000
    const inside = expected >= 0 && (!Number.isFinite(el.duration) || expected < el.duration)
    if (!active || !inside) {
      if (!el.paused) el.pause()
      return
    }
    if (el.paused || Math.abs(el.currentTime - expected) > DRIFT) el.currentTime = expected
    if (el.paused) el.play().catch(() => {})
    if (!duration || audio.fadeOut <= 0) return
    let frame = requestAnimationFrame(function tick() { level(); frame = requestAnimationFrame(tick) })
    return () => cancelAnimationFrame(frame)
  }, [reported, active, speed, duration, audio])
}

export function usePeaks(src: string | null) {
  const [peaks, setPeaks] = useState<Peaks | null>(null)
  useEffect(() => {
    setPeaks(null)
    if (!src) return
    let cancelled = false
    void (async () => {
      const data = await (await fetch(src)).arrayBuffer()
      const context = new OfflineAudioContext(1, 1, 44100)
      const buffer = await context.decodeAudioData(data)
      const step = Math.max(1, Math.round(buffer.sampleRate / PEAK_RATE))
      const values = new Float32Array(Math.ceil(buffer.length / step))
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const samples = buffer.getChannelData(channel)
        for (let i = 0; i < samples.length; i++) {
          const v = Math.abs(samples[i])
          const bucket = (i / step) | 0
          if (v > values[bucket]) values[bucket] = v
        }
      }
      if (!cancelled) setPeaks({ rate: buffer.sampleRate / step, values })
    })().catch(() => {})
    return () => { cancelled = true }
  }, [src])
  return peaks
}

export function beatTimes(audio: Audio, total: number) {
  if (!audio.bpm || audio.bpm <= 0) return []
  const period = 60000 / audio.bpm
  const first = (audio.downbeat - audio.start) * 1000
  const times: { at: number; bar: boolean }[] = []
  for (let k = Math.ceil(-first / period); first + k * period <= total; k++) times.push({ at: first + k * period, bar: ((k % 4) + 4) % 4 === 0 })
  return times
}

/** The soundtrack between `start` and `start + span`, the part of the timeline on screen. */
export function SoundLane({ audio, peaks, total, start, span }: { audio: Audio; peaks: Peaks | null; total: number; start: number; span: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = canvas.current
    if (!el || !width) return
    const ratio = devicePixelRatio || 1
    const height = el.clientHeight
    el.width = Math.round(width * ratio)
    el.height = Math.round(height * ratio)
    const context = el.getContext('2d')
    if (!context) return
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, width, height)
    const x = (ms: number) => ((ms - start) / span) * width
    for (const beat of beatTimes(audio, total)) {
      if (beat.at < start || beat.at > start + span) continue
      context.fillStyle = beat.bar ? 'rgb(0 0 0 / .22)' : 'rgb(0 0 0 / .08)'
      context.fillRect(Math.round(x(beat.at)), 0, 1, height)
    }
    if (!peaks) return
    context.fillStyle = 'rgb(0 0 0 / .32)'
    const middle = height / 2
    for (let px = 0; px < width; px++) {
      const from = Math.floor((audio.start + (start + (px / width) * span) / 1000) * peaks.rate)
      const to = Math.max(from + 1, Math.floor((audio.start + (start + ((px + 1) / width) * span) / 1000) * peaks.rate))
      let peak = 0
      for (let i = Math.max(0, from); i < Math.min(to, peaks.values.length); i++) if (peaks.values[i] > peak) peak = peaks.values[i]
      const h = Math.max(peak > 0 ? 1 : 0, peak * (height - 2))
      context.fillRect(px, middle - h / 2, 1, h)
    }
  }, [audio, peaks, total, width, start, span])
  return <canvas ref={canvas} className="st-audio" aria-hidden="true" />
}
