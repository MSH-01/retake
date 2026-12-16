const emit = (type, detail) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(type, { detail }))
}

export const mark = (name) => emit('retake:mark', name)
export const loop = () => emit('retake:loop')
export const end = () => emit('retake:end')
