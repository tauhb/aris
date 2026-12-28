// Gom nguồn cho job đêm NC21a: chỉ chữ của chính người đó, đã giải mã và che bí mật (đúng chữ model thấy).
import { redactKeys } from '@aris/contracts'
import {
  decodeMessageRows, describeTrigger, listOpenWork, listRoutineRuns, listRoutines, memoryDocumentOf, readMemory, routinePerson, schema, usableBotsOf,
  type Db,
} from '@aris/db'
import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import type { Source } from './verify.ts'

export const PROACTIVE_INPUT_CHARS = 60_000
export const SOURCE_DAYS = 7
const OVERHEAD = 80

export async function gatherSources(
  db: Db, master: Buffer, p: { orgId: string; userId: string; now: Date; redact: (t: string) => string },
): Promise<{ sources: Source[]; bots: Array<{ id: string; spaceId: string; name: string }> }> {
  const bots = await usableBotsOf(db, p)
  const spaceIds = [...new Set(bots.map((b) => b.spaceId))]
  const since = new Date(p.now.getTime() - SOURCE_DAYS * 86_400_000)
  const out: Source[] = []
  const clean = (t: string) => p.redact(redactKeys(t))
  const { thread, message } = schema
  await db.transaction(async (tx) => {
    for (const b of bots) {
      const mine = { spaceId: b.spaceId, scope: 'bot' as const, botId: b.id, userId: p.userId }
      const doc = await memoryDocumentOf(tx, mine)
      if (doc) {
        for (const i of (await readMemory(tx, master, mine)).items) {
          out.push({ kind: 'memory', sourceId: `${doc.id}:${i.id}`, botId: b.id, spaceId: b.spaceId, label: `Trí nhớ ${b.name}`, text: clean(i.text), link: '/app/memory', at: i.at ?? '' })
        }
      }
      for (const w of await listOpenWork(tx, master, { spaceId: b.spaceId, botId: b.id, userId: p.userId, state: 'open' })) {
        if (w.userId !== p.userId) continue
        out.push({ kind: 'open_work', sourceId: w.id, botId: b.id, spaceId: b.spaceId, label: `Việc dở ${b.name}`, text: clean([w.title, w.note].filter(Boolean).join('\n')), link: `/app/${b.id}`, at: w.updatedAt.toISOString() })
      }
    }
    for (const s of spaceIds) {
      const doc = await memoryDocumentOf(tx, { spaceId: s, scope: 'shared' })
      if (doc) {
        for (const i of (await readMemory(tx, master, { spaceId: s, scope: 'shared' })).items) {
          out.push({ kind: 'memory', sourceId: `${doc.id}:${i.id}`, botId: null, spaceId: s, label: 'Trí nhớ chung', text: clean(i.text), link: '/app/memory', at: i.at ?? '' })
        }
      }
      for (const r of await listRoutines(tx, master, { spaceId: s })) {
        if (routinePerson(r) !== p.userId) continue
        const name = r.name || describeTrigger(r.trigger, r.timezone)
        const runs = (await listRoutineRuns(tx, { routineId: r.id, limit: 20 })).filter((x) => x.createdAt >= since)
        const lines = runs.map((x) => `${x.createdAt.toISOString().slice(0, 16)} ${x.status}${x.note ? `: ${x.note}` : ''}`)
        out.push({ kind: 'routine', sourceId: r.id, botId: r.botId, spaceId: s, label: `Routine "${name}"`, text: clean(`${name}\n${lines.join('\n')}`), link: `/app/routines/${r.id}`, at: (r.lastRunAt ?? r.updatedAt).toISOString() })
      }
    }
    if (!bots.length) return
    const threads = await tx.select({ id: thread.id, spaceId: thread.spaceId, botId: thread.botId }).from(thread)
      .where(and(eq(thread.kind, 'bot'), eq(thread.userId, p.userId), inArray(thread.botId, bots.map((b) => b.id))))
    for (const th of threads) {
      const rows = await tx.select().from(message).where(and(eq(message.threadId, th.id), gte(message.createdAt, since))).orderBy(desc(message.seq)).limit(200)
      for (const m of await decodeMessageRows(tx, master, th.spaceId, rows)) {
        const text = m.blocks.filter((x) => x.type === 'text').map((x) => (x as { text: string }).text).join('\n')
        if (!text.trim()) continue
        out.push({ kind: 'message', sourceId: m.id, botId: th.botId, spaceId: th.spaceId, label: m.role === 'user' ? 'Bạn nhắn' : 'Bot trả lời', text: clean(text), link: `/app/${th.botId}`, at: m.createdAt.toISOString() })
      }
    }
  })
  return { sources: capSources(out), bots }
}

const rank = (s: Source): number =>
  s.kind === 'open_work' ? 0 : s.kind === 'routine' && /failed|tool_error/.test(s.text) ? 1 : s.kind === 'memory' ? 2 : s.kind === 'routine' ? 3 : 4

/** Cắt theo ưu tiên: việc dở, routine có lỗi, trí nhớ, routine khác, tin nhắn; trong cùng nhóm mới nhất trước. Trần tính theo ký tự cộng phần đệm mỗi nguồn. */
export function capSources(sources: Source[], limit = PROACTIVE_INPUT_CHARS): Source[] {
  const sorted = [...sources].sort((a, b) => rank(a) - rank(b) || b.at.localeCompare(a.at))
  const kept: Source[] = []
  let used = 0
  for (const s of sorted) {
    const n = s.text.length + OVERHEAD
    if (used + n > limit) continue
    kept.push(s)
    used += n
  }
  return kept
}
