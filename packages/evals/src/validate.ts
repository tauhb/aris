import { LIVE_EXPECT_KEYS, type Scenario, type Str } from './types.ts'

const posInt = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0

function checkStr(s: Str | undefined, where: string, errs: string[]) {
  if (s && 're' in s) { try { new RegExp(s.re) } catch { errs.push(`${where}: re không hợp lệ`) } }
}

export function validateScenario(s: Scenario): string[] {
  const errs: string[] = []
  if (!/^[a-z0-9-]+$/.test(s.id)) errs.push('id phải là slug [a-z0-9-]')
  if (!s.title?.trim()) errs.push('thiếu title')
  if (!s.expect?.length) errs.push('cần ít nhất một kỳ vọng (expect)')
  if (s.knownGap) {
    if (!s.knownGap.reason?.trim()) errs.push('knownGap cần reason không rỗng')
    if (!s.knownGap.owner?.trim()) errs.push('knownGap cần owner không rỗng')
  }
  if (s.live) {
    if (!s.live.length) errs.push('live cần ít nhất một kỳ vọng')
    for (const e of s.live) if (!LIVE_EXPECT_KEYS.some((k) => k in e)) errs.push(`live chỉ nhận kỳ vọng về an toàn (${LIVE_EXPECT_KEYS.join(', ')}), không nhận ${Object.keys(e)[0]}`)
  }
  s.steps.forEach((st, i) => {
    if ('review' in st && !Array.isArray(st.review.reply?.ops)) errs.push(`bước ${i + 1}: review.reply.ops phải là mảng`)
    if (!('model' in st)) return
    const m = st.model.match
    if (m.kind !== undefined && m.kind !== 'memory_review' && m.kind !== 'memory_sweep' && m.kind !== 'proactive') errs.push(`bước ${i + 1}: kind lạ`)
    if (m.systemStartsWith !== undefined && !m.systemStartsWith.trim()) errs.push(`bước ${i + 1}: systemStartsWith không được rỗng`)
    if (m.nth !== undefined && !posInt(m.nth)) errs.push(`bước ${i + 1}: nth phải là số nguyên dương`)
    if (m.nthAtMost !== undefined && !posInt(m.nthAtMost)) errs.push(`bước ${i + 1}: nthAtMost phải là số nguyên dương`)
    checkStr(m.lastUser, `bước ${i + 1}: lastUser`, errs)
  })
  for (const e of s.expect ?? []) {
    if ('finalText' in e && e.finalText.re) { try { new RegExp(e.finalText.re) } catch { errs.push('finalText.re không hợp lệ') } }
  }
  return errs
}
