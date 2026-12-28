import { preference } from './preference.ts'

/** Sáng, tối, theo máy (`aris.theme`). `data-theme` trên <html> luôn là giá trị đã phân giải. index.html làm cùng việc trước khi vẽ. */
export type ThemeChoice = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

/** Màu thanh trình duyệt = `--frame` của tokens.css. */
const BAR: Record<Theme, string> = { light: '#d9e8e5', dark: '#080d0c' }

const pref = preference<ThemeChoice, Theme>({
  key: 'aris.theme', choices: ['light', 'dark', 'system'], fallback: 'system', query: '(prefers-color-scheme: light)',
  resolve: (choice, prefersLight) => (choice === 'system' ? (prefersLight ? 'light' : 'dark') : choice),
  apply: (theme) => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[theme])
  },
})

export const setTheme = pref.set
export const toggleTheme = () => pref.set(pref.value() === 'dark' ? 'light' : 'dark')
export function useTheme(): { choice: ThemeChoice; theme: Theme } {
  const p = pref.use()
  return { choice: p.choice, theme: p.value }
}
