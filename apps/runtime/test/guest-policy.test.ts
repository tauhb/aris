import { expect, test } from 'vitest'
import { GUEST_TOOL_NAMES, guestCallAllowed, guestVerdict } from '../src/guest/policy.ts'

test('chỉ tool khách được chạy; ngoài danh sách thì từ chối', () => {
  for (const t of GUEST_TOOL_NAMES) expect(guestVerdict(t, { docsOnly: false, peers: 1 }).verdict).toBe('allow')
  for (const t of ['shell', 'read_file', 'remember', 'recall_memory', 'find_tool', 'use_tool', 'message_bot', 'subagent', 'skill', 'schedule_create', 'save_skill', 'list_voices', 'search_history', 'todo_write', 'create_goal'])
    expect(guestVerdict(t, { docsOnly: false })).toEqual({ verdict: 'deny', reason: 'Không có tool này khi trả lời khách.' })
})

test('"Chỉ theo tài liệu" bỏ web_search, web_fetch; ngoài lượt khách thì từ chối hết', () => {
  expect(guestVerdict('web_search', { docsOnly: true }).verdict).toBe('deny')
  expect(guestVerdict('web_fetch', { docsOnly: true }).verdict).toBe('deny')
  expect(guestVerdict('read_customer_doc', { docsOnly: true }).verdict).toBe('allow')
  expect(guestVerdict('read_customer_doc', undefined).verdict).toBe('deny')
})

test('lời gọi bridge: chỉ cửa duyệt, che bí mật, thẻ tìm kiếm, giọng, tool khách', () => {
  for (const c of ['approval.check', 'run.taint', 'run.inheritTaint', 'secrets.redact', 'search.card', 'voice.speak', 'guest.docs.list', 'guest.docs.read', 'guest.file.send', 'guest.handoff', 'guest.pass']) expect(guestCallAllowed(c)).toBe(true)
  for (const c of ['memory.durable', 'shell', 'read_file', 'voice.list', 'group.read', 'skills.list', 'skills.read', 'plot.render', 'bot.message', 'connectors.use']) expect(guestCallAllowed(c)).toBe(false)
})

test('6E3: pass_to_bot chỉ khi phòng có bot khác', () => {
  expect(guestVerdict('pass_to_bot', { docsOnly: false, peers: 1 }).verdict).toBe('allow')
  expect(guestVerdict('pass_to_bot', { docsOnly: false })).toEqual({ verdict: 'deny', reason: 'Nhóm này không có bot khác để chuyển.' })
  expect(guestVerdict('pass_to_bot', { docsOnly: true, peers: 2 }).verdict).toBe('allow')
})
