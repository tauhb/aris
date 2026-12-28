import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CORE_RECENT_DAYS } from '@aris/contracts'
import { foldVi, isExpired, MEMORY_LIMITS, renderMemory } from '@aris/db'
import { describe, expect, it } from 'vitest'
import { renderDurable } from '../src/memory.ts'
import { answerItem, ANSWERED_GROUPS, hasRecallSet, loadRecallSet, recallFile, UNRELATED_GROUPS, type RecallName, type RecallQuestion, type RecallSet } from './helpers/memory-recall.ts'

/** Người soát nhãn ghi SHA-256 của scoring.json vào đây; còn rỗng thì bỏ qua phép kiểm. */
const SCORING_SHA256: string = 'e5cf0e7fe32d9267fa78dcf863b2c0cfebb6f7e23e88503356e405ce9e33d51f'

/** Từ chức năng (còn dấu) không tính là "từ có nghĩa" khi so câu hỏi đồng nghĩa với mục đáp án. */
const STOP = new Set('anh chị em bạn mình tôi ơi ạ nhé nha với nè được không có của cho và thì mà ở về đến từ ra vào lên xuống này kia đó đấy ấy nào gì bao nhiêu mấy sao thế đâu khi lúc rồi chưa đã đang sẽ phải cần hay các những một để bị bởi như cùng còn lại nữa giùm giúp hỏi xem biết ai vậy là'.split(' '))

const words = (t: string) => t.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)
const meaningful = (t: string) => new Set(words(t.normalize('NFC')).filter((w) => !STOP.has(w.toLowerCase())).map(foldVi))
const shared = (q: string, item: string) => [...meaningful(q)].filter((w) => meaningful(item).has(w))
/** Âm tiết viết hoa (trừ chữ đầu câu): coi là tên riêng. */
const properNames = (t: string) => new Set(words(t).slice(1).filter((w) => /^\p{Lu}/u.test(w)).map(foldVi))

const counts = (qs: RecallQuestion[]) => Object.fromEntries([...ANSWERED_GROUPS, ...UNRELATED_GROUPS].map((g) => [g, qs.filter((q) => q.group === g).length]))

/** Các điều kiện chung cho cả hai tập. */
function commonChecks(load: () => RecallSet) {
  it('hai sổ đủ 300 mục, id không trùng, đúng giới hạn thật', () => {
    const set = load()
    expect(set.bot.length + set.shared.length).toBe(300)
    for (const items of [set.bot, set.shared]) {
      expect(new Set(items.map((i) => i.id)).size).toBe(items.length)
      expect(Buffer.byteLength(renderMemory(items, [], { meta: false }))).toBeLessThanOrEqual(MEMORY_LIMITS.doc)
      expect(items.filter((i) => i.text.length > MEMORY_LIMITS.item || /[\r\n]/.test(i.text))).toEqual([])
    }
  })

  it('mỗi sổ có khoảng 10% mục lõi và 5% hết hạn', () => {
    const set = load()
    const from = new Date(Date.parse(`${set.today}T00:00:00Z`) - CORE_RECENT_DAYS * 86_400_000).toISOString()
    for (const items of [set.bot, set.shared]) {
      const core = items.filter((i) => !isExpired(i, set.today) && (i.by?.startsWith('user:') || (i.at ?? '') >= from)).length / items.length
      const expired = items.filter((i) => isExpired(i, set.today)).length / items.length
      expect(core).toBeGreaterThanOrEqual(0.07)
      expect(core).toBeLessThanOrEqual(0.13)
      expect(expired).toBeGreaterThanOrEqual(0.03)
      expect(expired).toBeLessThanOrEqual(0.07)
    }
  })

  it('đáp án có thật, còn hạn, do bot ghi quá 14 ngày, nằm ngoài khối lõi', () => {
    const set = load()
    const state = (items: RecallSet['bot']) => ({ revision: 1, items, forgotten: [] })
    const block = renderDurable({ botName: 'Bot', bot: state(set.bot), shared: state(set.shared), openWork: [], today: { bot: set.today, shared: set.today } })
    expect(block.key.startsWith('c:')).toBe(true)
    const from = new Date(Date.parse(`${set.today}T00:00:00Z`) - CORE_RECENT_DAYS * 86_400_000).toISOString()
    for (const q of set.questions) {
      if (!q.answer) continue
      const item = answerItem(set, q.answer)
      expect(item, q.id).toBeDefined()
      expect(isExpired(item!, set.today), q.id).toBe(false)
      expect(item!.by?.startsWith('bot:'), q.id).toBe(true)
      expect(item!.at! < from, q.id).toBe(true)
      expect(block.text, q.id).not.toContain(`- [${item!.id}] ${item!.text}`)
    }
  })

  it('nhóm khớp đáp án, id và câu hỏi không trùng', () => {
    const { questions } = load()
    expect(new Set(questions.map((q) => q.id)).size).toBe(questions.length)
    expect(new Set(questions.map((q) => q.text)).size).toBe(questions.length)
    for (const q of questions) {
      expect([...ANSWERED_GROUPS, ...UNRELATED_GROUPS], q.id).toContain(q.group)
      expect((ANSWERED_GROUPS as readonly string[]).includes(q.group), q.id).toBe(q.answer !== null)
    }
  })
}

describe('tập chấm scoring.json', () => {
  const load = () => loadRecallSet('scoring' satisfies RecallName)
  commonChecks(load)

  it('60 câu đúng cơ cấu', () => {
    const { questions } = load()
    expect(questions).toHaveLength(60)
    expect(counts(questions)).toEqual({ full: 15, 'no-accent': 15, 'synonym-disjoint': 4, 'synonym-name': 6, greeting: 5, knowledge: 5, office: 10 })
  })

  it('câu đủ dấu, bỏ dấu, đồng nghĩa đúng như tên nhóm', () => {
    const set = load()
    for (const q of set.questions) {
      const plain = !/[\p{M}đĐ]/u.test(q.text.normalize('NFD'))
      if (q.group === 'no-accent') expect(plain, q.id).toBe(true)
      if (q.group === 'full') {
        expect(plain, q.id).toBe(false)
        expect(foldVi(answerItem(set, q.answer!)!.text), q.id).not.toContain(foldVi(q.text))
      }
      if (q.group === 'synonym-disjoint') expect(shared(q.text, answerItem(set, q.answer!)!.text), q.id).toEqual([])
      if (q.group === 'synonym-name') {
        const item = answerItem(set, q.answer!)!.text
        const common = shared(q.text, item)
        expect(common.length, q.id).toBeGreaterThan(0)
        expect(common.filter((w) => !properNames(item).has(w)), q.id).toEqual([])
      }
    }
  })

  it.skipIf(!SCORING_SHA256)('SHA-256 của tệp không đổi', () => {
    expect(createHash('sha256').update(readFileSync(recallFile('scoring'))).digest('hex')).toBe(SCORING_SHA256)
  })
})

describe.skipIf(!hasRecallSet('tuning'))('tập chỉnh tuning.json', () => {
  const load = () => loadRecallSet('tuning')
  commonChecks(load)

  it('40 câu: 27 có đáp án, 13 không liên quan, ít nhất 4 câu dài trên 500 ký tự', () => {
    const { questions } = load()
    expect(questions).toHaveLength(40)
    expect(questions.filter((q) => q.answer !== null)).toHaveLength(27)
    expect(questions.filter((q) => q.text.length > 500).length).toBeGreaterThanOrEqual(4)
  })
})
