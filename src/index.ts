const emit = (type: string, detail?: string) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(type, { detail }))
}

export function mark(name: string) {
  emit('retake:mark', name)
}

export function loop() {
  emit('retake:loop')
}

export function end() {
  emit('retake:end')
}
