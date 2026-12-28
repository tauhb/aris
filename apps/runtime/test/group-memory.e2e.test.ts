import { afterAll, describe, expect, test } from 'vitest'
import { readMemory, writeMemory } from '@aris/db'
import { said, startGroupHarness } from './helpers/group-harness.ts'

const seed = (h: Awaited<ReturnType<typeof startGroupHarness>>) => h.db.transaction(async (tx) => {
  await writeMemory(tx, h.master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1', by: 'test', change: (items) => [...items, { id: 'aaaa', text: 'GHI-CHU-RIENG' }] })
  await writeMemory(tx, h.master, { spaceId: 's1', scope: 'shared', by: 'test', change: (items) => [...items, { id: 'bbbb', text: 'MEMORY-CHUNG' }] })
})
const ctxOf = (h: Awaited<ReturnType<typeof startGroupHarness>>, text: string) => JSON.stringify(h.mock.requests.find((r) => r.lastUserText === text)?.messages)

describe('space hai người', () => {
  let h: Awaited<ReturnType<typeof startGroupHarness>>
  afterAll(async () => { await h.close() })

  test('phiên nhóm không có ghi chú riêng, có memory chung; phiên riêng có cả hai', async () => {
    h = await startGroupHarness({ peopleInSpace: 2 })
    await seed(h)
    h.mock.script({ when: said('n1'), reply: { text: 'ok' } })
    h.mock.script({ when: said('r1'), reply: { text: 'ok' } })
    await h.done(await h.grp('b1', 'n1'))
    await h.done(await h.priv('b1', 'r1'))
    expect(ctxOf(h, 'n1')).toContain('MEMORY-CHUNG')
    expect(ctxOf(h, 'n1')).not.toContain('GHI-CHU-RIENG')
    expect(ctxOf(h, 'r1')).toContain('GHI-CHU-RIENG')
  })

  test.each([
    ['remember', { text: 'lén ghi' }],
    ['recall_memory', { scope: 'bot' }],
    ['open_work_update', { title: 'x' }],
  ])('%s trong phiên nhóm bị từ chối và bảo hỏi người dùng', async (tool, args) => {
    const ask = `thử ${tool}`
    h.mock.script({ when: said(ask), reply: { toolCall: { name: tool, args } } })
    h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes(ask), reply: { text: 'ok' } })
    await h.done(await h.grp('b1', ask))
    const req = h.mock.requests.findLast((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes(ask))
    expect(JSON.stringify(req?.messages)).toContain('nhóm có nhiều người')
    expect(JSON.stringify(req?.messages)).toContain('hỏi người dùng')
  })

  test('recall_memory không ghi scope chỉ trả memory chung', async () => {
    h.mock.script({ when: said('tìm lại'), reply: { toolCall: { name: 'recall_memory', args: {} } } })
    h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('tìm lại'), reply: { text: 'ok' } })
    await h.done(await h.grp('b1', 'tìm lại'))
    const req = JSON.stringify(h.mock.requests.findLast((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('tìm lại'))?.messages)
    expect(req).toContain('MEMORY-CHUNG')
    expect(req).not.toContain('GHI-CHU-RIENG')
  })

  // Agent con có recall_memory (CHILD_TOOLS) và mang khoá phiên của cha: con của phiên nhóm cũng không được đọc ghi chú riêng.
  test('agent con của phiên nhóm gọi recall_memory chỉ thấy memory chung', async () => {
    h.mock.script({ when: said('giao con'), reply: { toolCall: { name: 'subagent', args: { description: 'việc tìm', prompt: 'việc tìm' } } } })
    h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('việc tìm'), reply: { toolCall: { name: 'recall_memory', args: {} } } })
    await h.done(await h.grp('b1', 'giao con'))
    const childGot = () => h.mock.requests.findLast((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('việc tìm') && JSON.stringify(r.messages).includes('(Dữ liệu đã ghi'))
    await h.until(() => !!childGot())
    expect(JSON.stringify(childGot()?.messages)).toContain('MEMORY-CHUNG')
    expect(JSON.stringify(childGot()?.messages)).not.toContain('GHI-CHU-RIENG')
    // Chờ con xong hẳn để lượt nền của nó không lọt sang test sau.
    const cards = async () => (await h.msgs(h.threadId)).flatMap((m) => m.blocks).filter((b: any) => b.type === 'card' && b.card.kind === 'subagent' && b.card.task === 'việc tìm')
    await h.until(async () => (await cards()).some((b: any) => b.card.state === 'done'))
  })

  // Việc đang mở cũng là của riêng bot và nằm trong khối memory.durable: phiên nhóm nhiều người không được thấy dù việc mới tạo sau khi phiên nhóm đã nạp memory.
  test('việc đang mở của bot không vào khối memory của phiên nhóm, phiên riêng vẫn thấy', async () => {
    h.mock.script({ when: said('mở việc'), reply: { toolCall: { name: 'open_work_update', args: { title: 'VIEC-RIENG' } } } })
    h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('mở việc'), reply: { text: 'ok' } })
    await h.done(await h.priv('b1', 'mở việc'))
    h.mock.script({ when: said('r2'), reply: { text: 'ok' } })
    h.mock.script({ when: said('n5'), reply: { text: 'ok' } })
    await h.done(await h.priv('b1', 'r2'))
    await h.done(await h.grp('b1', 'n5'))
    // Tên việc đã nằm trong lời gọi tool của chính phiên riêng, nên phải xem khối memory chứ không chỉ tên việc.
    expect(ctxOf(h, 'r2')).toContain('## Việc đang làm')
    expect(ctxOf(h, 'n5')).not.toContain('VIEC-RIENG')
  })

  // Để cuối describe vì xoá dữ liệu mẫu. Tool không có tham số scope nên luật phải nằm ở vòng lặp theo phạm vi.
  test('forget_memory trong phiên nhóm chỉ xoá được memory chung', async () => {
    for (const [ask, id] of [['xoá riêng', 'aaaa'], ['xoá chung', 'bbbb']] as const) {
      h.mock.script({ when: said(ask), reply: { toolCall: { name: 'forget_memory', args: { id } } } })
      h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes(ask), reply: { text: 'ok' } })
      await h.done(await h.grp('b1', ask))
    }
    const [own, shared] = await h.db.transaction(async (tx) => [
      await readMemory(tx, h.master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }),
      await readMemory(tx, h.master, { spaceId: 's1', scope: 'shared' }),
    ])
    expect(own?.items.map((i) => i.id)).toEqual(['aaaa'])
    expect(shared?.items.map((i) => i.id)).toEqual([])
  })

  // Đối chứng cho luật trên: chặn memory riêng không được chặn lây sang memory chung. Để sau test xoá vì nó thêm một mục chung.
  test('save_shared_memory trong phiên nhóm vẫn ghi được memory chung', async () => {
    h.mock.script({ when: said('lưu chung'), reply: { toolCall: { name: 'save_shared_memory', args: { text: 'DA-DONG-Y-CHUNG' } } } })
    h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('lưu chung'), reply: { text: 'ok' } })
    await h.done(await h.grp('b1', 'lưu chung'))
    const shared = await h.db.transaction((tx) => readMemory(tx, h.master, { spaceId: 's1', scope: 'shared' }))
    expect(shared.items.map((i) => i.text)).toEqual(['DA-DONG-Y-CHUNG'])
  })
})

describe('space một người', () => {
  let h: Awaited<ReturnType<typeof startGroupHarness>>
  afterAll(async () => { await h.close() })

  test('phiên nhóm nạp ghi chú riêng bình thường', async () => {
    h = await startGroupHarness()
    await seed(h)
    h.mock.script({ when: said('n2'), reply: { text: 'ok' } })
    await h.done(await h.grp('b1', 'n2'))
    expect(ctxOf(h, 'n2')).toContain('GHI-CHU-RIENG')
  })

  // Bridge giữ khối memory theo khoá phiên, nên memory.changed của bot phải xoá cả khoá phiên riêng lẫn mọi khoá phiên nhóm của bot đó.
  test('ghi chú riêng đổi ở phiên riêng thì lượt sau của phiên nhóm thấy nội dung mới', async () => {
    h.mock.script({ when: said('ghi mới'), reply: { toolCall: { name: 'remember', args: { text: 'GHI-CHU-MOI' } } } })
    h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('ghi mới'), reply: { text: 'ok' } })
    await h.done(await h.priv('b1', 'ghi mới'))
    h.mock.script({ when: said('n3'), reply: { text: 'ok' } })
    await h.done(await h.grp('b1', 'n3'))
    expect(ctxOf(h, 'n3')).toContain('GHI-CHU-MOI')
  })
})
