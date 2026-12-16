/** Names the step that starts now. Notes are pinned to steps, so they survive retiming. */
export function mark(name: string): void
/** The scene starts over from here. Its length is the time between two of these. */
export function loop(): void
/** The scene is finished. Call it after a pause to hold the last frame. */
export function end(): void
