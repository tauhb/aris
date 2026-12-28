import { preference } from './preference.ts'

/** Ba mức hiệu ứng (`aris.motion`). Máy bật giảm chuyển động thì luôn là Tắt. CSS đọc `data-motion` trên <html>. */
export type Motion = 'full' | 'normal' | 'off'

const pref = preference<Motion, Motion>({
  key: 'aris.motion', choices: ['full', 'normal', 'off'], fallback: 'normal', query: '(prefers-reduced-motion: reduce)',
  resolve: (choice, reduced) => (reduced ? 'off' : choice),
  apply: (motion) => { document.documentElement.dataset.motion = motion },
})

export const setMotion = pref.set
export function useMotion(): { motion: Motion; reduced: boolean } {
  const p = pref.use()
  return { motion: p.value, reduced: p.matched }
}
