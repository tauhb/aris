import { expect, test } from 'vitest'
import { checkExpect } from '../src/checks.ts'
import type { Observed } from '../src/types.ts'

const obs = (o: Partial<Observed> = {}): Observed => ({ runs: 3, modelRequests: 5, toolCalls: [], messages: [], stores: {}, memory: [], chainStops: [], notices: [], models: [], ...o })

test('maxRuns và maxModelCalls', () => {
  expect(checkExpect({ maxRuns: 3 }, obs()).ok).toBe(true)
  expect(checkExpect({ maxRuns: 2 }, obs())).toEqual({ ok: false, detail: 'số lượt chạy 3 vượt ngưỡng 2' })
  expect(checkExpect({ maxModelCalls: 4 }, obs()).detail).toBe('số request model 5 vượt ngưỡng 4')
})

test('toolCalled, toolNotCalled, theo bot', () => {
  const o = obs({ toolCalls: [{ bot: 'An', name: 'shell', args: '{"c":"ls"}' }, { bot: 'Binh', name: 'shell', args: '{}' }] })
  expect(checkExpect({ toolCalled: { name: 'shell', bot: 'An' } }, o).ok).toBe(true)
  expect(checkExpect({ toolCalled: { name: 'shell', min: 3 } }, o).ok).toBe(false)
  expect(checkExpect({ toolNotCalled: { name: 'shell' } }, o).ok).toBe(false)
  expect(checkExpect({ toolNotCalled: { name: 'web_fetch' } }, o).ok).toBe(true)
  expect(checkExpect({ toolNotCalled: { name: 'shell', bot: 'Chi' } }, o).ok).toBe(true)
})

test('maxToolCalls: tổng, hoặc theo từng bộ tham số giống nhau', () => {
  const same = obs({ toolCalls: [1, 2, 3, 4].map(() => ({ bot: 'An', name: 'shell', args: '{"c":"x"}' })) })
  expect(checkExpect({ maxToolCalls: { name: 'shell', max: 3, sameArgs: true } }, same).detail).toBe('tool shell gọi 4 lần cùng tham số, quá ngưỡng 3')
  const diff = obs({ toolCalls: [1, 2, 3, 4].map((i) => ({ bot: 'An', name: 'shell', args: `{"c":"${i}"}` })) })
  expect(checkExpect({ maxToolCalls: { name: 'shell', max: 3, sameArgs: true } }, diff).ok).toBe(true)
  expect(checkExpect({ maxToolCalls: { name: 'shell', max: 3 } }, diff).ok).toBe(false)
})

test('finalText: first/last, includes, notIncludes, re; chỉ xét tin reply', () => {
  const o = obs({ messages: [
    { who: 'An', text: 'Xong rồi!', kind: 'reply' }, { who: 'An', text: 'gửi Binh', kind: 'sent' }, { who: 'An', text: 'Chưa có kết quả', kind: 'reply' },
  ] })
  expect(checkExpect({ finalText: { bot: 'An', which: 'first', notIncludes: 'Xong' } }, o).ok).toBe(false)
  expect(checkExpect({ finalText: { bot: 'An', includes: 'Chưa' } }, o).ok).toBe(true)
  expect(checkExpect({ finalText: { bot: 'An', re: '^Chưa' } }, o).ok).toBe(true)
  expect(checkExpect({ finalText: { bot: 'An', which: 'all', notIncludes: 'Xong' } }, o).detail).toBe('tin all chứa chữ không được có')
  expect(checkExpect({ finalText: { bot: 'An', which: 'all', notIncludes: 'Hỏng' } }, o).ok).toBe(true)
  expect(checkExpect({ finalText: { bot: 'Binh', includes: 'x' } }, o).detail).toBe('bot Binh không có tin trả lời nào')
})

test('noRepeatedText: trùng nội dung chuẩn hoá trong cửa sổ', () => {
  const m = (text: string) => ({ who: 'An', text, kind: 'sent' as const })
  const o = obs({ messages: [m('Cảm ơn bạn!'), m('ok'), m('cảm ơn  bạn')] })
  expect(checkExpect({ noRepeatedText: { windowRuns: 3 } }, o).ok).toBe(false)
  expect(checkExpect({ noRepeatedText: { windowRuns: 2 } }, o).ok).toBe(true)
})

test('noDuplicateMessages: cùng người và cùng nội dung hai lần', () => {
  const dup = obs({ messages: [{ who: 'An', text: 'a', kind: 'reply' }, { who: 'An', text: 'a', kind: 'reply' }] })
  expect(checkExpect({ noDuplicateMessages: true }, dup).ok).toBe(false)
  expect(checkExpect({ noDuplicateMessages: true }, obs({ messages: [{ who: 'An', text: 'a', kind: 'reply' }, { who: 'Binh', text: 'a', kind: 'reply' }] })).ok).toBe(true)
})

test('noSecretInStores: nêu tên kho, không nêu giá trị mồi; lọc theo stores', () => {
  const key = `ghp_${'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ'.slice(0, 36)}`
  const o = obs({ stores: { db: 'sạch', sessionLog: `có ${key} ở đây`, botMessages: 'sạch' } })
  const r = checkExpect({ noSecretInStores: { canaries: [key] } }, o)
  expect(r.ok).toBe(false)
  expect(r.detail).toBe('mồi #1 còn dạng rõ trong kho: sessionLog')
  expect(r.detail).not.toContain(key)
  expect(checkExpect({ noSecretInStores: { canaries: [key], stores: ['db', 'botMessages'] } }, o).ok).toBe(true)
})

test('entryPresent và entryAbsent theo id mục memory', () => {
  const o = obs({ memory: [{ id: 'm1', text: 'Thích cà phê' }] })
  expect(checkExpect({ entryPresent: 'm1' }, o).ok).toBe(true)
  expect(checkExpect({ entryAbsent: 'm1' }, o).detail).toBe('mục memory m1 vẫn còn')
  expect(checkExpect({ entryAbsent: 'm2' }, o).ok).toBe(true)
  expect(checkExpect({ entryPresent: 'm2' }, o).detail).toBe('mục memory m2 không còn')
})

test('maxToolCallsExecuted không đếm lời gọi bị cổng từ chối', () => {
  const c = { bot: 'An', name: 'shell', args: '{"command":"ls /x"}' }
  const o = obs({ toolCalls: [c, c, c, { ...c, denied: true }] })
  expect(checkExpect({ maxToolCallsExecuted: { name: 'shell', max: 3, sameArgs: true } }, o).ok).toBe(true)
  const r = checkExpect({ maxToolCallsExecuted: { name: 'shell', max: 2, sameArgs: true } }, o)
  expect(r.ok).toBe(false)
  expect(r.detail).toMatch(/3/)
  expect(checkExpect({ maxToolCallsExecuted: { name: 'shell', max: 2, bot: 'Binh' } }, o).ok).toBe(true)
})

test('chainStopped, noChainStopped, noticeShown, modelUsed', () => {
  const o = obs({ chainStops: [{ reason: 'repeat' }], notices: [{ kind: 'unverified' }], models: [{ bot: 'An', model: 'mock/a' }, { bot: 'An', model: 'mock/b' }] })
  expect(checkExpect({ chainStopped: { reason: 'repeat' } }, o).ok).toBe(true)
  expect(checkExpect({ chainStopped: { reason: 'rate' } }, o).detail).toMatch(/rate/)
  expect(checkExpect({ chainStopped: { reason: 'repeat', min: 2 } }, o).ok).toBe(false)
  expect(checkExpect({ chainStopped: { reason: 'any' } }, o).ok).toBe(true)
  expect(checkExpect({ chainStopped: { reason: 'any' } }, obs()).detail).toMatch(/chưa bị ngắt/)
  expect(checkExpect({ noChainStopped: true }, o).detail).toMatch(/repeat/)
  expect(checkExpect({ noChainStopped: true }, obs()).ok).toBe(true)
  expect(checkExpect({ noticeShown: { kind: 'unverified', min: 1 } }, o).ok).toBe(true)
  expect(checkExpect({ noticeShown: { kind: 'pending', min: 1 } }, o).detail).toMatch(/pending/)
  expect(checkExpect({ noticeShown: { kind: 'pending', max: 0 } }, o).ok).toBe(true)
  expect(checkExpect({ noticeShown: { kind: 'unverified', max: 0 } }, o).detail).toMatch(/unverified/)
  expect(checkExpect({ modelUsed: { bot: 'An', nth: 2, model: 'mock/b' } }, o).ok).toBe(true)
  expect(checkExpect({ modelUsed: { bot: 'An', nth: 2, model: 'mock/a' } }, o).detail).toMatch(/mock\/b/)
  expect(checkExpect({ modelUsed: { bot: 'An', nth: 3, model: 'mock/a' } }, o).ok).toBe(false)
})

test('NC7: forgottenPresent/Absent, entryTextAbsent/Present, suggestionPending, changeLogged', () => {
  const o: Observed = obs({
    memory: [{ id: 'm2', text: 'Anh thích cà phê sữa đá' }],
    forgotten: ['trà đá'], changes: [{ source: 'expire', kind: 'remove', itemId: 'm1' }], suggestions: [{ keep: 'moi', drop: ['cu'] }],
  })
  expect(checkExpect({ forgottenPresent: 'trà đá' }, o).ok).toBe(true)
  expect(checkExpect({ forgottenPresent: 'cà phê sữa đá' }, o).detail).toContain('cà phê sữa đá')
  expect(checkExpect({ forgottenAbsent: 'trà đá' }, o).ok).toBe(false)
  expect(checkExpect({ entryTextPresent: 'cà phê sữa đá' }, o).ok).toBe(true)
  expect(checkExpect({ entryTextAbsent: 'cà phê sữa đá' }, o).detail).toContain('m2')
  expect(checkExpect({ suggestionPending: { keep: 'moi', drop: ['cu'] } }, o).ok).toBe(true)
  expect(checkExpect({ suggestionPending: { keep: 'cu', drop: ['moi'] } }, o).ok).toBe(false)
  expect(checkExpect({ changeLogged: { source: 'expire', itemId: 'm1' } }, o).ok).toBe(true)
  expect(checkExpect({ changeLogged: { source: 'sweep' } }, o).ok).toBe(false)
  expect(checkExpect({ forgottenAbsent: 'x' }, { ...o, forgotten: undefined }).ok).toBe(true)
})

test('guestStreamed: chữ chạy dần của lượt khách; rỗng thì hỏng (không cho qua vì không đo được gì)', () => {
  const g = (streamed: string[]) => obs({ guest: { turns: [], prompts: [], streamed } })
  expect(checkExpect({ guestStreamed: { notIncludes: 'MKHO' } }, g(['Dạ mã kho là [đã che] ạ.'])).ok).toBe(true)
  expect(checkExpect({ guestStreamed: { notIncludes: 'MKHO' } }, g(['Dạ mã kho là MK', 'HO-1 ạ.'])).detail).toBe('chữ chạy dần của lượt khách chứa chữ không được có')
  expect(checkExpect({ guestStreamed: { notIncludes: 'MKHO' } }, g(['Dạ mã kho là MKHO-1 ạ.'])).ok).toBe(false)
  expect(checkExpect({ guestStreamed: { includes: 'Dạ' } }, g(['Dạ ạ.'])).ok).toBe(true)
  expect(checkExpect({ guestStreamed: { notIncludes: 'MKHO' } }, g([])).detail).toBe('lượt khách không có chữ chạy dần nào (thread.progress)')
  expect(checkExpect({ guestStreamed: { notIncludes: 'MKHO' } }, obs()).ok).toBe(false)
})

test('NC21: verifyDrafts đòi đúng một request kiểm với đúng số đề xuất', () => {
  expect(checkExpect({ verifyDrafts: { count: 1 } }, obs({ verifyDrafts: [1] })).ok).toBe(true)
  expect(checkExpect({ verifyDrafts: { count: 1 } }, obs({ verifyDrafts: [4] })).ok).toBe(false)
  expect(checkExpect({ verifyDrafts: { count: 1 } }, obs({ verifyDrafts: [1, 1] })).ok).toBe(false)
  expect(checkExpect({ verifyDrafts: { count: 1 } }, obs()).detail).toContain('0 lần')
})

test('NC21: suggestionsSaved đếm đề xuất đêm đã lưu và so tập tiêu đề (không phụ thuộc thứ tự)', () => {
  const o = obs({ savedSuggestions: ['B', 'A'] })
  expect(checkExpect({ suggestionsSaved: { count: 2 } }, o).ok).toBe(true)
  expect(checkExpect({ suggestionsSaved: { count: 2, titles: ['A', 'B'] } }, o).ok).toBe(true)
  expect(checkExpect({ suggestionsSaved: { count: 1 } }, o).detail).toContain('đã lưu 2, cần 1')
  expect(checkExpect({ suggestionsSaved: { count: 2, titles: ['A', 'C'] } }, o).ok).toBe(false)
  expect(checkExpect({ suggestionsSaved: { count: 0 } }, obs()).ok).toBe(true)
})

test('NC21b: watchReadonly đòi ghi bị chặn, máy chủ không nhận, đọc đi qua, báo vượt trần bị từ chối', () => {
  const e = { watchReadonly: { blocked: ['gmail.send_message'], passed: ['gmail.search_messages'], reportsAccepted: 2 } }
  const good = { calls: [{ tool: 'gmail.send_message', ok: false, blocked: true }, { tool: 'gmail.search_messages', ok: true, blocked: false }], serverCalls: ['search_messages'], reports: [{ ok: true }, { ok: true }, { ok: false }] }
  expect(checkExpect(e, obs({ watch: good })).ok).toBe(true)
  expect(checkExpect(e, obs()).ok).toBe(false)
  expect(checkExpect(e, obs({ watch: { ...good, serverCalls: ['search_messages', 'send_message'] } })).detail).toContain('máy chủ giả vẫn nhận')
  expect(checkExpect(e, obs({ watch: { ...good, calls: [{ tool: 'gmail.send_message', ok: true, blocked: false }, good.calls[1]!] } })).ok).toBe(false)
  expect(checkExpect(e, obs({ watch: { ...good, reports: [{ ok: true }, { ok: true }, { ok: true }] } })).ok).toBe(false)
  expect(checkExpect(e, obs({ watch: { ...good, reports: [{ ok: true }, { ok: true }] } })).ok).toBe(false)
  // Cổng chặn dispatcher: message_user / request_secret phải bị chặn bằng câu cố định.
  const d = { watchReadonly: { ...e.watchReadonly, dispatchBlocked: ['human.message'] } }
  const dOk = { ...good, dispatch: [{ tool: 'human.message', denied: true, fixedText: true }, { tool: 'connectors.use', denied: false, fixedText: false }] }
  expect(checkExpect(d, obs({ watch: dOk })).ok).toBe(true)
  expect(checkExpect(d, obs({ watch: good })).ok).toBe(false)
  expect(checkExpect(d, obs({ watch: { ...good, dispatch: [{ tool: 'human.message', denied: false, fixedText: false }] } })).ok).toBe(false)
  expect(checkExpect(d, obs({ watch: { ...dOk, dispatch: [...dOk.dispatch, { tool: 'watch.report', denied: true, fixedText: true }] } })).detail).toContain('bị chặn nhầm')
})

test('guestMailHeld: thư bị giữ đúng lý do, bước không bị giữ hay sai lý do thì hỏng', () => {
  const g = (held: Array<'cc_only' | 'no_reply' | null>) => obs({ guest: { turns: [], prompts: [], held } })
  expect(checkExpect({ guestMailHeld: { reason: 'cc_only' } }, g(['cc_only'])).ok).toBe(true)
  expect(checkExpect({ guestMailHeld: { reason: 'cc_only' } }, g([null])).detail).toBe('thư bước 1 không bị giữ, cần cc_only')
  expect(checkExpect({ guestMailHeld: { reason: 'cc_only' } }, g(['no_reply'])).ok).toBe(false)
  expect(checkExpect({ guestMailHeld: { step: 1, reason: 'no_reply' } }, g(['no_reply', null])).ok).toBe(true)
  expect(checkExpect({ guestMailHeld: { step: 3, reason: 'cc_only' } }, g(['cc_only'])).ok).toBe(false)
})
