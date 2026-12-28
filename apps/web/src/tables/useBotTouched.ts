import { useEffect, useRef, useState } from 'react'
import type { Row } from '@aris/contracts/tables'
import { isAutomated } from './format.ts'

const BOT_TINT_MS = 3000

/** Mã các dòng vừa bị bot sửa (phiên bản đổi và người sửa là bot hoặc workflow): nền pha màu nhấn 3 giây. */
export function useBotTouched(rows: Row[]): Set<string> {
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const seen = useRef<Map<string, number> | null>(null)
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([])
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  useEffect(() => {
    const prev = seen.current
    seen.current = new Map(rows.map((r) => [r.id, r.revision]))
    if (!prev) return
    const hit = rows.filter((r) => prev.has(r.id) && prev.get(r.id) !== r.revision && isAutomated(r.updatedBy)).map((r) => r.id)
    if (!hit.length) return
    setTouched((s) => new Set([...s, ...hit]))
    timers.current.push(setTimeout(() => setTouched((s) => { const n = new Set(s); hit.forEach((id) => n.delete(id)); return n }), BOT_TINT_MS))
  }, [rows])
  return touched
}
