declare module 'virtual:retake/scenes' {
  export type ClipSpec = { scene: string; in: number; out: number | null }
  export type SceneInfo = {
    name: string
    title: string
    description: string
    entry: string | null
    widths: Record<string, number>
    clips: ClipSpec[] | null
    audio: { src: string; start: number; bpm: number | null; downbeat: number; volume: number; fadeOut: number } | null
  }
  export const scenes: SceneInfo[]
  export const loaders: Record<string, () => Promise<unknown>>
}
