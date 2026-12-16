export type Theme = 'system' | 'light' | 'dark'

// index.html sets the same attribute before the first paint
const key = 'retake:theme'
const system = matchMedia('(prefers-color-scheme: dark)')

export function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {}
  return 'system'
}

let theme = readTheme()
const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (system.matches ? 'dark' : 'light') : theme }
system.addEventListener('change', apply)

export function setTheme(next: Theme) {
  theme = next
  try {
    if (next === 'system') localStorage.removeItem(key)
    else localStorage.setItem(key, next)
  } catch {}
  apply()
}
