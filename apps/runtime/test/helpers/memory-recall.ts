import { existsSync, readFileSync } from 'node:fs'
import { isExpired, type MemoryItem } from '@aris/db'
import { recallItems, type BookItem } from '../../src/memory-relevance.ts'

export const ANSWERED_GROUPS = ['full', 'no-accent', 'synonym-disjoint', 'synonym-name'] as const
export const UNRELATED_GROUPS = ['greeting', 'knowledge', 'office'] as const
export type RecallGroup = (typeof ANSWERED_GROUPS)[number] | (typeof UNRELATED_GROUPS)[number]

export interface RecallQuestion { id: string; group: RecallGroup; text: string; answer: `bot:${string}` | `shared:${string}` | null }
export interface RecallSet { today: string; bot: MemoryItem[]; shared: MemoryItem[]; questions: RecallQuestion[] }
export type RecallName = 'tuning' | 'scoring'

export const recallFile = (name: RecallName) => new URL(`../fixtures/memory-recall/${name}.json`, import.meta.url)
export const hasRecallSet = (name: RecallName) => existsSync(recallFile(name))
export const loadRecallSet = (name: RecallName): RecallSet => JSON.parse(readFileSync(recallFile(name), 'utf8')) as RecallSet

/** Mục mà `answer` trỏ tới; không có thì undefined. */
export function answerItem(set: RecallSet, answer: string): MemoryItem | undefined {
  const [book, id] = answer.split(':')
  return (book === 'bot' ? set.bot : book === 'shared' ? set.shared : []).find((i) => i.id === id)
}

/** Cách khớp của `recall_memory` trước GĐ 4 đợt 4: mọi từ của query có trong mục, giữ thứ tự trong sổ. */
export function recallBefore(query: string, items: BookItem[], today: Record<'bot' | 'shared', string>): BookItem[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((e) => terms.every((t) => e.item.text.toLowerCase().includes(t)) && !isExpired(e.item, today[e.book]))
}

/** Đo một cách khớp: câu có đáp án trả về đúng mục (`hit`), đứng trong 8 đầu (`top8`); câu không liên quan trả rỗng (`empty`). */
export function measureRecall(set: RecallSet, recall: typeof recallItems) {
  const items: BookItem[] = [...set.bot.map((item) => ({ book: 'bot' as const, item })), ...set.shared.map((item) => ({ book: 'shared' as const, item }))]
  const today = { bot: set.today, shared: set.today }
  const results = set.questions.map((q) => {
    const got = recall(q.text, items, today)
    const at = got.findIndex((e) => `${e.book}:${e.item.id}` === q.answer)
    return { id: q.id, group: q.group, answered: q.answer !== null, hit: at >= 0, top8: at >= 0 && at < 8, empty: !got.length }
  })
  const sum = (groups: readonly string[]) => {
    const r = results.filter((x) => groups.includes(x.group))
    return { total: r.length, hit: r.filter((x) => x.hit).length, top8: r.filter((x) => x.top8).length, empty: r.filter((x) => x.empty).length }
  }
  return { results, sum, answered: sum(ANSWERED_GROUPS), unrelated: sum(UNRELATED_GROUPS) }
}

/** In bảng trước/sau theo nhóm, trả số tổng để test so. */
export function compareRecall(set: RecallSet) {
  const before = measureRecall(set, recallBefore), after = measureRecall(set, recallItems)
  const lines = ANSWERED_GROUPS.map((g) => { const b = before.sum([g]), a = after.sum([g]); return `${g} (${a.total}): trúng ${b.hit} -> ${a.hit}, trong 8 đầu ${b.top8} -> ${a.top8}` })
  lines.push(`có đáp án (${after.answered.total}): trúng ${before.answered.hit} -> ${after.answered.hit}, trong 8 đầu ${before.answered.top8} -> ${after.answered.top8}`)
  lines.push(...UNRELATED_GROUPS.map((g) => `${g} (${after.sum([g]).total}): rỗng ${before.sum([g]).empty} -> ${after.sum([g]).empty}`))
  lines.push(`không liên quan (${after.unrelated.total}): rỗng ${before.unrelated.empty} -> ${after.unrelated.empty}`)
  console.log(lines.join('\n'))
  return { before, after }
}
