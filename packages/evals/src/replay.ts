import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { scanLeaks } from './leaks.ts'
import type { ReplayFile, Scenario, Step } from './types.ts'

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v)
}

const withoutReviewed = (r: ReplayFile) => { const { reviewed: _r, ...rest } = r; return rest }
const sha = (r: ReplayFile) => createHash('sha256').update(canonicalJson(withoutReviewed(r))).digest('hex')

export function sealReplay(r: ReplayFile, at = new Date().toISOString()): ReplayFile {
  return { ...r, reviewed: { at, sha256: sha(r) } }
}

export function verifyReplay(r: ReplayFile): string[] {
  const errs: string[] = []
  if (!r.reviewed) errs.push('chưa duyệt (thiếu reviewed)')
  else if (r.reviewed.sha256 !== sha(r)) errs.push('băm không khớp: tệp đã bị sửa sau khi duyệt')
  // Quét phần nội dung, loại hẳn dấu duyệt.
  const text = JSON.stringify(withoutReviewed(r))
  for (const l of scanLeaks(text)) errs.push(`rò rỉ loại ${l.kind} tại vị trí ${l.index} của tệp`)
  return errs
}

export function loadReplays(dir: string): ReplayFile[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.replay.json'))
    .map((e) => JSON.parse(readFileSync(join(dir, e.name), 'utf8')) as ReplayFile)
}

const HARNESS_NAMES = ['An', 'Binh', 'Chi']

export function replayToScenario(r: ReplayFile): Scenario {
  const order: string[] = []
  for (const t of r.turns) if ('model' in t && !order.includes(t.model.bot)) order.push(t.model.bot)
  if (order.length > 3) throw new Error('tệp phát lại có hơn 3 bot')
  const nameOf = new Map(order.map((b, i) => [b, HARNESS_NAMES[i]!]))
  const sub = (s: string) => [...nameOf.entries()].reduce((acc, [from, to]) => acc.split(from).join(to), s)
  const seen = new Map<string, number>()
  const steps: Step[] = r.turns.map((t) => {
    if ('say' in t) return { say: { text: sub(t.say.text) } }
    const bot = nameOf.get(t.model.bot)!
    const nth = (seen.get(bot) ?? 0) + 1
    seen.set(bot, nth)
    const calls = t.model.toolCalls?.map((c) => ({ name: c.name, args: JSON.parse(sub(JSON.stringify(c.args))) as Record<string, unknown> }))
    // v1: một turn model chỉ phát lại lời gọi tool đầu (eval:capture từ chối thread có nhiều lời gọi mỗi lượt).
    const reply = calls?.length ? { toolCall: calls[0]! } : { text: sub(t.model.text ?? '') }
    return { model: { match: { bot, nth }, reply } }
  })
  return {
    id: `replay-${r.name}`, title: `Phát lại: ${r.name}`, area: 'common', harness: 'group',
    ...(order.length === 3 ? { setup: { groupBots: ['Chi'] } } : {}),
    steps, expect: r.expect,
  }
}
