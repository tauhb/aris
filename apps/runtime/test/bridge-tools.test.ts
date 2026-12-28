import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { botCallArgs, childToolOutcome, botFolder, COMPUTER_TOOLS, historyLine, MEMORY_TOOLS, personaText, PLOT_TOOLS, SCREEN_TOOLS, SETTINGS_TOOL, speakerOf } from '../bridge/index.js'

test('tên tool máy tính hợp lệ cho API model: chữ thường, gạch dưới, ngắn', () => {
  for (const t of [...COMPUTER_TOOLS, ...SCREEN_TOOLS, ...MEMORY_TOOLS, ...PLOT_TOOLS] as Array<{ name: string }>) {
    expect(t.name).toMatch(/^[a-z_]{1,64}$/)
  }
  expect((SCREEN_TOOLS as Array<{ name: string; description: string }>).find((t) => t.name === 'browser_navigate')?.description).toContain('[DENIED]')
})

test('instructions: trống thì persona nói rõ là chưa có, tool nói nơi đọc nội dung hiện tại để thêm vào', () => {
  expect(personaText({ name: 'Lan', instructions: '' })).toContain('Hướng dẫn riêng cho Lan:\n(chưa có)')
  expect(personaText({ name: 'Lan', instructions: 'Trả lời ngắn' })).toContain('Hướng dẫn riêng cho Lan:\nTrả lời ngắn')
  expect(personaText({ name: 'Lan', instructions: 'Trả lời ngắn' })).not.toContain('(chưa có)')
  expect(SETTINGS_TOOL.description).toContain('"Hướng dẫn riêng"')
})

test('lịch sử: tin do bot khác giao hoặc trả kết quả ghi "Bot khác:", tin thường ghi "Người dùng:"', () => {
  const asked = '[Aris giao việc cho bạn. Làm rồi trả lời.]\n\n<bot_message from="Aris">\n(dữ liệu)\nviệc\n</bot_message>'
  const replied = '[Kết quả các việc bạn đã giao. Tổng hợp.]\n\n<bot_message from="Bin" status="completed">\nxong\n</bot_message>'
  const line = (text: string) => historyLine({ type: 'user/message', data: { content: [{ type: 'text', text }] } })
  expect(speakerOf(asked)).toBe('Bot khác')
  expect(line(asked)).toBe(`Bot khác: ${asked}`)
  expect(line(replied)).toBe(`Bot khác: ${replied}`)
  expect(line('[ghi chú] xin chào')).toBe('Người dùng: [ghi chú] xin chào')
  expect(line('hỏi về <bot_message from="x">')).toBe('Người dùng: hỏi về <bot_message from="x">')
})

test('tên thư mục của bot: bỏ dấu, chữ thường, không có ký tự lạ', () => {
  expect(botFolder('Trưởng Nhóm')).toBe('truong-nhom')
  expect(botFolder('Đào 2')).toBe('dao-2')
  expect(botFolder('../../etc')).toBe('etc')
  expect(botFolder('😀')).toBe('bot')
})

test('quy ước thư mục chỉ có trên máy chung, đứng trước chỉ dẫn riêng', () => {
  const shared = personaText({ name: 'Trưởng Nhóm', instructions: 'CHI-DAN', sharedMachine: true })
  expect(shared).toContain('bots/truong-nhom/')
  expect(shared.endsWith('CHI-DAN')).toBe(true)
  expect(personaText({ name: 'Lan', instructions: 'x', sharedMachine: false })).not.toContain('bots/')
})

test('render_plot: schema cố định, không có giá trị theo lượt; đúng một trong rows/file do runtime kiểm', () => {
  const [t] = PLOT_TOOLS as Array<{ name: string; parameters: { required: string[]; additionalProperties: boolean } }>
  expect(t!.parameters.required).toEqual(['title', 'kind', 'x', 'y'])
  expect(t!.parameters.additionalProperties).toBe(false)
  // Không có ngày giờ hay giá trị theo lượt trong schema; độ ổn định giữa các lượt chốt ở cache-prefix.e2e.
  expect(JSON.stringify(PLOT_TOOLS)).not.toMatch(/\b20\d\d\b/)
})

test('NC5 message_bot/handoff_to_bot gửi kèm toolCallId để runtime chống lời gọi phát lại; tool khác giữ nguyên tham số', () => {
  expect(botCallArgs('bot.message', { to: 'Bin', text: 'x' }, 'c-1')).toEqual({ to: 'Bin', text: 'x', toolCallId: 'c-1' })
  expect(botCallArgs('bot.handoff', undefined, 'c-2')).toEqual({ toolCallId: 'c-2' })
  expect(botCallArgs('bot.list', { a: 1 }, 'c-3')).toEqual({ a: 1 })
})

test('kết quả tool của subagent mang mã lời gọi đã ghép agentId, như Gate đã đăng ký', () => {
  const content = [{ type: 'text', text: 'exit 1' }]
  expect(childToolOutcome('sub-1', 'c-7', { isError: true, content })).toEqual({ toolCallId: 'sub-1:c-7', isError: true, content })
  expect(childToolOutcome('sub-1', 'c-8', { content })).toEqual({ toolCallId: 'sub-1:c-8', isError: false, content })
  expect(childToolOutcome('sub-1', undefined, { content })).toBeNull()
})
