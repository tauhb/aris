import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Mode } from '@aris/db'
import { TOOL_RISKS } from '@aris/contracts'
import { classify, summarize } from '../src/approvals/classify.ts'
import { riskOf } from '../src/approvals/risk.ts'
import { decide, floorReason, type Verdict } from '../src/approvals/policy.ts'

type Ctx = Parameters<typeof decide>[0]
const base = (o: Partial<Ctx>): Ctx => ({ mode: 'ask', spaceMin: 'never', rules: [], tainted: false, tool: 'shell', args: { command: 'ls' }, ...o })
const rule = (effect: 'allow' | 'block', tool: string, pattern: string | null = null) => ({ effect, tool, pattern })
const shell = (command: string) => ({ tool: 'shell', args: { command } })

afterEach(() => { vi.useRealTimers() })

describe('classify', () => {
  test.each([
    ['read_file', 'read'], ['list_files', 'read'], ['search_files', 'read'], ['browser_snapshot', 'read'], ['computer_observe', 'read'],
    ['recall_memory', 'read'], ['search_history', 'read'], ['read_history', 'read'], ['skill', 'read'],
    ['remember', 'internal'], ['forget_memory', 'internal'], ['open_work_update', 'internal'], ['ask_user', 'internal'], ['message_user', 'internal'], ['request_takeover', 'internal'],
    ['shell', 'write'], ['write_file', 'write'], ['edit_file', 'write'], ['attach_file', 'write'], ['browser_navigate', 'write'], ['browser_act', 'write'],
    ['computer_act', 'write'], ['launch_app', 'write'], ['open_path', 'write'], ['fill_secret', 'write'], ['save_shared_memory', 'write'],
    ['tool_la_hoac_moi', 'write'],
  ])('%s là %s', (tool, kind) => { expect(classify(tool)).toBe(kind) })

  // Tool có sẵn của dsh trong runner aris.
  test.each([
    ['todo_write', 'internal'], ['create_goal', 'internal'], ['update_goal', 'internal'], ['working_directory', 'internal'],
    ['get_goal', 'read'], ['list_agents', 'read'],
    ['subagent', 'internal'], ['subagent_fork', 'internal'], ['workflow', 'internal'], ['send_message', 'internal'], ['interrupt_agent', 'internal'],
    ['web_fetch', 'read'], ['web_search', 'read'],
  ])('dsh: %s là %s', (tool, kind) => { expect(classify(tool)).toBe(kind) })

  test('Ask: tool dsh nội bộ không hỏi, lượt bị nhiễm thì hỏi; web_fetch không hỏi', async () => {
    expect(await decide(base({ tool: 'subagent', args: { prompt: 'x' } }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool: 'todo_write', args: {}, tainted: true }))).toMatchObject({ verdict: 'ask', source: 'taint' })
    expect(await decide(base({ tool: 'web_fetch', args: { url: 'https://x' }, tainted: true, seenUrls: new Set(['https://x/']) }))).toMatchObject({ verdict: 'allow' })
  })
})

describe('shell có bí mật env', () => {
  const secretShell = { tool: 'shell', args: { command: 'echo $X', secrets: ['api/env'] } }
  test.each(['never', 'auto', 'ask'] as Mode[])('chế độ %s: luôn hỏi', async (mode) => {
    const auto = vi.fn(async () => 'allow' as const)
    expect(await decide(base({ ...secretShell, mode, auto }))).toMatchObject({ verdict: 'ask', source: 'mode', reason: expect.stringContaining('bí mật') })
    expect(auto).not.toHaveBeenCalled()
  })
  test('luật Cho phép và máy ngoài không bỏ qua được; Block vẫn thắng; nhiễm vẫn ghi nguồn nhiễm', async () => {
    expect(await decide(base({ ...secretShell, mode: 'never', rules: [rule('allow', 'shell')] }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ ...secretShell, mode: 'never', external: true }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ ...secretShell, mode: 'never', rules: [rule('allow', 'shell'), rule('block', 'shell')] }))).toMatchObject({ verdict: 'deny', source: 'rule' })
    expect(await decide(base({ ...secretShell, mode: 'never', tainted: true }))).toMatchObject({ verdict: 'ask', source: 'taint' })
  })
  test('không có bí mật thì theo chế độ như thường; giá trị lạ coi như có bí mật', async () => {
    expect(await decide(base({ tool: 'shell', args: { command: 'ls', secrets: [] }, mode: 'never' }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool: 'shell', args: { command: 'ls' }, mode: 'never' }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool: 'shell', args: { command: 'ls', secrets: 'api/env' }, mode: 'never' }))).toMatchObject({ verdict: 'ask' })
  })
})

describe('lượt bị nhiễm gọi mạng', () => {
  const seen = new Set(['https://anphat.test/', 'https://anphat.test/trang-2'])
  const web = (tool: string, url: string, o: Partial<Ctx> = {}) => decide(base({ tool, args: { url }, tainted: true, taintSource: 'web', seenUrls: seen, ...o }))
  test('web_fetch tới origin mới thì hỏi, ghi rõ có thể mang dữ liệu ra ngoài', async () => {
    const v = await web('web_fetch', 'https://ke-xau.example/a')
    expect(v).toMatchObject({ verdict: 'ask', source: 'taint' })
    expect(v.reason).toContain('mang dữ liệu ra ngoài')
  })
  test('web_fetch có query string thì hỏi, kể cả origin đã thấy', async () => {
    expect(await web('web_fetch', 'https://anphat.test/tim?q=bi-mat')).toMatchObject({ verdict: 'ask', source: 'taint' })
  })
  test('web_fetch đúng URL đã mở trong lượt thì vẫn là đọc', async () => {
    expect(await web('web_fetch', 'https://anphat.test/trang-2')).toMatchObject({ verdict: 'allow' })
    expect(await web('web_fetch', 'https://anphat.test/trang-2#muc-1')).toMatchObject({ verdict: 'allow' })
  })
  test('cùng origin nhưng path mới thì hỏi: path cũng mang được dữ liệu ra ngoài', async () => {
    expect(await web('web_fetch', 'https://anphat.test/bi-mat-123')).toMatchObject({ verdict: 'ask', source: 'taint' })
    expect(await web('browser_navigate', 'https://anphat.test/bi-mat-123')).toMatchObject({ verdict: 'ask', source: 'taint' })
  })
  test('cùng path nhưng query khác URL đã mở thì hỏi', async () => {
    expect(await web('web_fetch', 'https://anphat.test/trang-2?x=1', { seenUrls: new Set(['https://anphat.test/trang-2']) })).toMatchObject({ verdict: 'ask', source: 'taint' })
  })
  test('web_search ở lượt nhiễm luôn hỏi: câu tìm kiếm có thể chứa dữ liệu', async () => {
    const v = await decide(base({ tool: 'web_search', args: { query: 'bi mat' }, tainted: true, taintSource: 'web', mode: 'never', rules: [rule('allow', 'web_search')] }))
    expect(v).toMatchObject({ verdict: 'ask', source: 'taint' })
    expect(v.reason).toContain('mang dữ liệu ra ngoài')
  })
  test('URL hỏng hoặc thiếu thì hỏi', async () => {
    expect(await web('web_fetch', 'khong-phai-url')).toMatchObject({ verdict: 'ask', source: 'taint' })
    expect(await decide(base({ tool: 'web_fetch', args: {}, tainted: true, seenUrls: seen }))).toMatchObject({ verdict: 'ask', source: 'taint' })
  })
  test('browser_navigate tới origin mới thì hỏi ở mọi chế độ, cả máy ngoài và có luật Allow', async () => {
    const o = { mode: 'never' as Mode, external: true, rules: [rule('allow', 'browser_navigate')] }
    expect(await web('browser_navigate', 'https://ke-xau.example/?d=1', o)).toMatchObject({ verdict: 'ask', source: 'taint' })
  })
  test('lượt chưa nhiễm giữ nguyên: web_fetch, web_search là đọc', async () => {
    expect(await web('web_fetch', 'https://ke-xau.example/?d=1', { tainted: false })).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool: 'web_search', args: { query: 'x' } }))).toMatchObject({ verdict: 'allow' })
  })
})

describe('summarize', () => {
  test('lệnh, đường dẫn, origin', () => {
    expect(summarize('shell', { command: 'git status', cwd: '/x' })).toBe('git status')
    expect(summarize('request_secret', { name: 'github/dang-nhap', kind: 'login', origins: ['https://github.com', 'https://api.github.com'], reason: 'tạo release', fields: [{ label: 'Mật khẩu' }] })).toBe('github/dang-nhap · login · https://github.com')
    expect(summarize('request_secret', { name: 'api/luu', kind: 'env', envName: 'API_KEY' })).toBe('api/luu · env')
    expect(summarize('write_file', { path: '/home/a/ghi-chu.txt', content: 'nội dung dài' })).toBe('/home/a/ghi-chu.txt')
    // NC8b: thẻ duyệt publish_app ghi slug và tiêu đề (luật "Luôn cho phép" theo slug), không dán cả HTML hay danh sách tệp kèm.
    expect(summarize('publish_app', { slug: 'doanh-so-tuan-47', title: 'Doanh số tuần 47', html: '<h1>' + 'x'.repeat(5000), assets: ['logo.svg'] })).toBe('doanh-so-tuan-47 · Doanh số tuần 47')
    expect(summarize('publish_app', { slug: 'bang-gia', path: 'out/bang-gia.html' })).toBe('bang-gia')
    expect(summarize('browser_navigate', { url: 'https://anphat.test/cong-no?x=1' })).toBe('https://anphat.test')
  })
  test('che tham số bí mật, rút gọn ≤ 2 KiB', () => {
    const s = summarize('browser_act', { action: 'type', ref: 'e3', text: 'mat-khau-123', secret: true })
    expect(s).not.toContain('mat-khau-123')
    expect(summarize('http_request', { url: 'https://x', headers: { Authorization: 'x' }, apiKey: 'sk-abc', password: 'p@ss' })).not.toMatch(/sk-abc|p@ss/)
    expect(Buffer.byteLength(summarize('tool_la', { blob: 'ạ'.repeat(5000) }))).toBeLessThanOrEqual(2048)
  })
})

const cases: Array<[string, Partial<Ctx>, Verdict['verdict'], string?]> = [
  ['Block thắng Allow', { ...shell('rm -rf data'), rules: [rule('allow', 'shell'), rule('block', 'shell', 'rm *')] }, 'deny', 'rule'],
  ['Block * chặn mọi tool', { tool: 'read_file', args: { path: '/etc/passwd' }, rules: [rule('block', '*', '/etc')] }, 'deny', 'rule'],
  ['Allow cho chạy ở Ask', { ...shell('git status'), rules: [rule('allow', 'shell', 'git status*')] }, 'allow', 'rule'],
  ['mẫu git status* không khớp lệnh nối', { ...shell('git status; rm -rf data'), rules: [rule('allow', 'shell', 'git status*')] }, 'ask', 'mode'],
  ['Allow theo đúng bản tóm tắt', { tool: 'write_file', args: { path: 'ghi-chu.txt', content: 'x' }, rules: [rule('allow', 'write_file', 'ghi-chu.txt')] }, 'allow', 'rule'],
  ['Allow theo thư mục', { tool: 'write_file', args: { path: '/home/a/docs/x.txt' }, rules: [rule('allow', 'write_file', '/home/a/docs')] }, 'allow', 'rule'],
  ['Allow theo site', { tool: 'browser_navigate', args: { url: 'https://anphat.test/a' }, rules: [rule('allow', 'browser_navigate', 'https://anphat.test')] }, 'allow', 'rule'],
  ['Allow của tool khác không áp', { ...shell('ls'), rules: [rule('allow', 'write_file')] }, 'ask', 'mode'],
  ['Never cho chạy shell', { ...shell('rm -rf data'), mode: 'never' }, 'allow', 'mode'],
  ['Never nhưng lượt bị nhiễm vẫn hỏi', { ...shell('rm -rf data'), mode: 'never', tainted: true }, 'ask', 'taint'],
  ['Allow không vượt được taint', { ...shell('git status'), tainted: true, rules: [rule('allow', 'shell')] }, 'ask', 'taint'],
  ['Ask cho chạy read_file', { tool: 'read_file', args: { path: 'a.txt' } }, 'allow'],
  ['Ask hỏi write_file', { tool: 'write_file', args: { path: 'a.txt', content: 'x' } }, 'ask', 'mode'],
  ['read_file ở lượt nhiễm vẫn chạy', { tool: 'read_file', args: { path: 'a.txt' }, tainted: true }, 'allow'],
  ['remember không hỏi ở Ask', { tool: 'remember', args: { text: 'x' } }, 'allow'],
  ['remember hỏi khi lượt bị nhiễm', { tool: 'remember', args: { text: 'x' }, tainted: true, mode: 'never' }, 'ask', 'taint'],
  ['save_skill không hỏi ở lượt sạch', { tool: 'save_skill', args: { name: 'a', description: 'd', body: 'b' } }, 'allow'],
  ['save_skill hỏi khi lượt bị nhiễm, kể cả Không hỏi', { tool: 'save_skill', args: { name: 'a', description: 'd', body: 'b' }, tainted: true, mode: 'never' }, 'ask', 'taint'],
  ['ask_user không hỏi kể cả lượt nhiễm', { tool: 'ask_user', args: { question: 'x' }, tainted: true }, 'allow'],
  ['message_user không hỏi kể cả lượt nhiễm', { tool: 'message_user', args: { text: 'x' }, tainted: true }, 'allow'],
  ['hard ở Never vẫn hỏi', { tool: 'update_bot_settings', args: { instructions: 'x' }, mode: 'never', hard: true }, 'ask'],
  ['hard có Allow vẫn hỏi', { tool: 'update_bot_settings', args: {}, hard: true, rules: [rule('allow', '*')] }, 'ask'],
  ['hard ở lượt nhiễm ghi nguồn nhiễm', { tool: 'update_bot_settings', args: { name: 'x' }, mode: 'never', hard: true, tainted: true }, 'ask', 'taint'],
  ['tool lạ xếp write nên hỏi', { tool: 'tool_moi_toanh', args: {} }, 'ask', 'mode'],
  ['space tối thiểu Ask, bot Never vẫn hỏi', { ...shell('ls'), mode: 'never', spaceMin: 'ask' }, 'ask', 'mode'],
  ['máy ngoài: không áp chế độ, để 2E lo', { ...shell('rm -rf data'), external: true }, 'allow'],
  ['máy ngoài: Block vẫn áp', { ...shell('rm -rf data'), external: true, rules: [rule('block', 'shell')] }, 'deny', 'rule'],
  ['máy ngoài: taint vẫn áp', { ...shell('ls'), external: true, tainted: true }, 'ask', 'taint'],
]

describe('decide', () => {
  test.each(cases)('%s', async (_name, o, verdict, source) => {
    const v = await decide(base(o))
    expect(v.verdict).toBe(verdict)
    if (source) expect(v).toMatchObject({ source })
    if (v.verdict === 'deny') expect(v.reason).toMatch(/chặn theo chính sách/)
  })

  test('lượt nhiễm ghi rõ nguồn trong lý do', async () => {
    const v = await decide(base({ ...shell('ls'), tainted: true, taintSource: 'web' }))
    expect(v).toMatchObject({ verdict: 'ask', source: 'taint', reason: 'Lượt này đã đọc nội dung từ web' })
  })

  const auto = (mode: Mode, fn: Ctx['auto']) => base({ tool: 'write_file', args: { path: 'bao-cao.txt' }, mode, auto: fn })

  test('Auto: model trả allow thì chạy, nhận đúng bản tóm tắt', async () => {
    const fn = vi.fn(async () => 'allow' as const)
    expect(await decide(auto('auto', fn))).toMatchObject({ verdict: 'allow', source: 'auto' })
    expect(fn).toHaveBeenCalledWith('bao-cao.txt')
  })
  test('Auto: model trả ask thì hỏi', async () => {
    expect(await decide(auto('auto', async () => 'ask'))).toMatchObject({ verdict: 'ask', source: 'auto' })
  })
  test('Auto: model ném lỗi thì hỏi', async () => {
    expect(await decide(auto('auto', async () => { throw new Error('mạng hỏng') }))).toMatchObject({ verdict: 'ask', source: 'auto' })
  })
  test('Auto: không có hàm auto thì hỏi', async () => {
    expect(await decide(auto('auto', undefined))).toMatchObject({ verdict: 'ask', source: 'auto' })
  })
  test('Auto: quá 10 giây thì hỏi', async () => {
    vi.useFakeTimers()
    const p = decide(auto('auto', () => new Promise(() => {})))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await p).toMatchObject({ verdict: 'ask', source: 'auto' })
  })
  test('Auto: read không gọi model', async () => {
    const fn = vi.fn(async () => 'ask' as const)
    expect((await decide(base({ tool: 'read_file', args: { path: 'a' }, mode: 'auto', auto: fn }))).verdict).toBe('allow')
    expect(fn).not.toHaveBeenCalled()
  })
  test('Auto: lượt nhiễm thì hỏi, không gọi model', async () => {
    const fn = vi.fn(async () => 'allow' as const)
    expect(await decide({ ...auto('auto', fn), tainted: true })).toMatchObject({ verdict: 'ask', source: 'taint' })
    expect(fn).not.toHaveBeenCalled()
  })
  test('bot Never, space tối thiểu Auto thì gọi model', async () => {
    expect(await decide({ ...auto('never', async () => 'ask'), spaceMin: 'auto' })).toMatchObject({ verdict: 'ask', source: 'auto' })
  })
})

test('tóm tắt schedule_*: mô tả lịch theo múi giờ được truyền, mặc định giờ Việt Nam; luật khớp theo cùng múi giờ', async () => {
  const args = { name: 'Tin sáng', trigger: { kind: 'schedule', every: 'day', at: '07:00' } }
  expect(summarize('schedule_create', args)).toBe('Tin sáng · Mỗi ngày lúc 07:00')
  const tokyo = summarize('schedule_create', args, 'Asia/Tokyo')
  expect(tokyo).toBe('Tin sáng · Mỗi ngày lúc 07:00 (giờ Asia/Tokyo)')
  const ctx = { mode: 'ask' as const, spaceMin: 'never' as const, tainted: false, tool: 'schedule_create', args, timezone: 'Asia/Tokyo' }
  expect(await decide({ ...ctx, rules: [{ id: 'r', effect: 'block', tool: 'schedule_create', pattern: tokyo, scope: 'bot', botId: 'b1' }] as never })).toMatchObject({ verdict: 'deny' })
})

describe('mức duyệt sàn của lượt do bot khác giao', () => {
  test('bot ở chế độ Không hỏi nhận việc từ chuỗi Hỏi: thao tác ghi vẫn hỏi', async () => {
    expect(await decide(base({ ...shell('rm a'), mode: 'never', floor: 'ask' }))).toMatchObject({ verdict: 'ask', source: 'mode' })
  })
  test('máy ngoài: sàn vẫn áp cho thao tác ghi, chỉ khi có sàn', async () => {
    const ext = { ...shell('rm a'), external: true, mode: 'never' as Mode }
    expect(await decide(base({ ...ext, floor: 'ask' }))).toMatchObject({ verdict: 'ask', source: 'mode' })
    expect(await decide(base({ ...ext, floor: 'ask', rules: [rule('allow', 'shell')] }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ ...ext, floor: 'ask', rules: [rule('block', 'shell')] }))).toMatchObject({ verdict: 'deny' })
    expect(await decide(base({ ...ext, floor: 'auto', auto: async () => 'ask' }))).toMatchObject({ verdict: 'ask', source: 'auto' })
    expect(await decide(base({ ...ext, floor: 'auto', auto: async () => 'allow' }))).toMatchObject({ verdict: 'allow', source: 'auto' })
    expect(await decide(base({ ...ext, floor: 'auto', rules: [rule('allow', 'shell')] }))).toMatchObject({ verdict: 'allow', source: 'rule' })
    // Không có sàn, hoặc sàn Không hỏi: như cũ, để 2E lo dù bot ở Hỏi.
    expect(await decide(base({ ...ext, mode: 'ask', floor: 'never' }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ ...ext, mode: 'ask', floor: null }))).toMatchObject({ verdict: 'allow' })
    // Chế độ của bot vẫn do 2E lo: bot ở Hỏi, sàn Tự động thì không hỏi thêm ở aris khi model đã cho phép.
    expect(await decide(base({ ...ext, mode: 'ask', floor: 'auto', auto: async () => 'allow' }))).toMatchObject({ verdict: 'allow' })
    // Đọc thì như trên sandbox: sàn không chặn.
    expect(await decide(base({ tool: 'read_file', args: { path: '/a' }, external: true, floor: 'ask' }))).toMatchObject({ verdict: 'allow' })
  })
  test('sàn lỏng hơn bot thì giữ mức của bot', async () => {
    expect(await decide(base({ ...shell('rm a'), mode: 'ask', floor: 'never' }))).toMatchObject({ verdict: 'ask' })
  })
  test('sàn Hỏi: luật Cho phép của bot nhận không áp dụng, luật Chặn vẫn áp dụng', async () => {
    const allow = [rule('allow', 'shell')], block = [rule('block', 'shell')]
    expect(await decide(base({ ...shell('ls'), mode: 'never', floor: 'ask', rules: allow }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ ...shell('ls'), mode: 'never', floor: 'ask', rules: block }))).toMatchObject({ verdict: 'deny' })
  })

  test.each([['remember', { text: 'x' }], ['forget_memory', { id: 'm1' }], ['open_work_update', { title: 't' }], ['save_skill', { name: 'a', description: 'd', body: 'b' }]])('sàn Hỏi: %s ghi lâu dài nên phải hỏi; không có sàn thì giữ nguyên', async (tool, args) => {
    expect(await decide(base({ tool, args, mode: 'never', floor: 'ask' }))).toMatchObject({ verdict: 'ask', source: 'mode' })
    expect(await decide(base({ tool, args, mode: 'never', floor: 'ask', rules: [rule('allow', tool)] }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ tool, args, mode: 'never', floor: 'ask', rules: [rule('block', tool)] }))).toMatchObject({ verdict: 'deny' })
    expect(await decide(base({ tool, args, mode: 'ask' }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool, args, mode: 'ask', floor: 'never' }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool, args, mode: 'ask', floor: 'auto' }))).toMatchObject({ verdict: 'allow' })
  })

  test('tool nội bộ khác không bị sàn Hỏi chặn', async () => {
    expect(await decide(base({ tool: 'ask_user', args: { question: 'q' }, floor: 'ask' }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ tool: 'message_bot', args: { to: 'A', text: 't' }, floor: 'ask' }))).toMatchObject({ verdict: 'allow' })
  })

  test('hard kèm lý do riêng: luôn hỏi ở Không hỏi, có luật Cho phép cũng hỏi', async () => {
    const a = { tool: 'schedule_create', args: {}, mode: 'never' as const, hard: true, hardReason: 'lý do riêng', rules: [rule('allow', 'schedule_create')] }
    expect(await decide(base(a))).toMatchObject({ verdict: 'ask', source: 'mode', reason: 'lý do riêng' })
    expect(await decide(base({ tool: 'remind_me', args: {}, mode: 'never', hard: true }))).toMatchObject({ verdict: 'ask', reason: 'Đổi cài đặt bot luôn cần duyệt' })
  })

  test('sàn Tự động: bot ở Không hỏi vẫn qua approval model; bot ở Hỏi thì vẫn hỏi', async () => {
    const auto = vi.fn(async () => 'allow' as const)
    expect(await decide(base({ ...shell('rm a'), mode: 'never', floor: 'auto', auto }))).toMatchObject({ verdict: 'allow', source: 'auto' })
    expect(auto).toHaveBeenCalledTimes(1)
    expect(await decide(base({ ...shell('rm a'), mode: 'never', floor: 'auto' }))).toMatchObject({ verdict: 'ask', source: 'auto' })
    expect(await decide(base({ ...shell('rm a'), mode: 'ask', floor: 'auto', auto }))).toMatchObject({ verdict: 'ask', source: 'mode' })
    expect(auto).toHaveBeenCalledTimes(1)
    // Sàn Tự động không phải sàn Hỏi: luật Cho phép của bot vẫn có tác dụng.
    expect(await decide(base({ ...shell('rm a'), mode: 'never', floor: 'auto', rules: [rule('allow', 'shell')] }))).toMatchObject({ verdict: 'allow', source: 'rule' })
  })
  test('không có sàn: hành vi cũ', async () => {
    expect(await decide(base({ ...shell('ls'), mode: 'ask', rules: [rule('allow', 'shell')] }))).toMatchObject({ verdict: 'allow' })
    expect(await decide(base({ ...shell('ls'), mode: 'never' }))).toMatchObject({ verdict: 'allow' })
  })
})

test('message_bot không cần thẻ, trừ lượt nhiễm; list_bots chỉ đọc', async () => {
  expect(classify('list_bots')).toBe('read')
  expect(classify('read_bot_message')).toBe('read')
  expect(classify('message_bot')).toBe('internal')
  expect(classify('handoff_to_bot')).toBe('internal')
  expect(classify('pass')).toBe('internal')
  expect(await decide(base({ tool: 'pass', args: {}, tainted: true, taintSource: 'web' }))).toMatchObject({ verdict: 'allow' })
  expect(await decide(base({ tool: 'message_bot', args: { to: 'B', text: 'x' } }))).toMatchObject({ verdict: 'allow' })
  expect(await decide(base({ tool: 'message_bot', args: { to: 'B', text: 'x' }, mode: 'never', tainted: true, taintSource: 'web' }))).toMatchObject({ verdict: 'ask', source: 'taint' })
})

describe('câu giải thích mức sàn', () => {
  test('sàn chặt hơn chế độ của bot thì nêu tên bot giao và chế độ', () => {
    expect(floorReason({ mode: 'never', spaceMin: 'never', floor: 'ask', from: 'Aris', bot: 'Mai' }))
      .toBe('Việc do Aris giao, Mai đang ở chế độ Không hỏi nhưng việc này chạy theo chế độ Hỏi nên thao tác này cần bạn duyệt')
  })
  test('không có sàn, sàn lỏng hơn, hoặc chế độ của space đã chặt bằng sàn thì không có câu này', () => {
    expect(floorReason({ mode: 'never', spaceMin: 'never', floor: null, from: 'A', bot: 'M' })).toBeNull()
    expect(floorReason({ mode: 'ask', spaceMin: 'never', floor: 'never', from: 'A', bot: 'M' })).toBeNull()
    expect(floorReason({ mode: 'never', spaceMin: 'ask', floor: 'ask', from: 'A', bot: 'M' })).toBeNull()
  })
})

describe('find_tool, use_tool (kết nối)', () => {
  const send = { key: 'cn-gmail:send_message', kind: 'write' as const, label: 'Gmail', account: 'lan@x.vn', title: 'Gửi thư' }
  const search = { ...send, key: 'cn-gmail:search_messages', kind: 'read' as const, title: 'Tìm thư' }
  const args = (to: string) => ({ name: 'gmail.send_message', args: { to, subject: 'Báo giá', body: 'b'.repeat(400), api_key: 'k-bi-mat' } })

  test('find_tool là đọc; use_tool theo loại của thao tác, không tra được là ghi, chỉ tên sai cú pháp (null) là đọc', () => {
    expect(classify('find_tool')).toBe('read')
    expect(classify('use_tool', search)).toBe('read')
    expect(classify('use_tool', send)).toBe('write')
    expect(classify('use_tool')).toBe('write')
    expect(classify('use_tool', null)).toBe('read')
  })

  test('thẻ: nguồn · thao tác · tài khoản, người nhận, tiêu đề, thân cắt 120 ký tự, khoá bí mật bị che', () => {
    const s = summarize('use_tool', args('khach@y.vn'), undefined, send)
    expect(s.startsWith('Gmail · Gửi thư · từ lan@x.vn · tới khach@y.vn · tiêu đề: Báo giá · nội dung: ')).toBe(true)
    expect(s).toContain(`${'b'.repeat(120)}…`)
    expect(s).not.toContain('b'.repeat(121))
    expect(s).not.toContain('k-bi-mat')
  })

  test('đọc trên lượt nhiễm chạy không hỏi; ghi trên lượt nhiễm hỏi kể cả chế độ Không hỏi', async () => {
    expect(await decide(base({ mode: 'never', tainted: true, taintSource: 'kết nối Gmail', tool: 'use_tool', args: { name: 'gmail.search_messages' }, op: search }))).toEqual({ verdict: 'allow' })
    expect(await decide(base({ mode: 'never', tainted: true, taintSource: 'kết nối Gmail', tool: 'use_tool', args: args('a@b.vn'), op: send }))).toMatchObject({ verdict: 'ask', source: 'taint' })
  })

  test('luật Cho phép theo nguồn và thao tác: khớp mọi tham số, không khớp thao tác khác hay nguồn khác cùng tên hiển thị', async () => {
    const rules = [rule('allow', 'use_tool', 'cn-gmail:send_message')]
    // Nguồn khác có slug trùng (gmail.send_message) nhưng id khác: không được tự cho phép.
    expect(await decide(base({ rules, tool: 'use_tool', args: args('a@b.vn'), op: { ...send, key: 'cn-khac:send_message' } }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ rules: [rule('allow', 'use_tool', 'gmail.send_message')], tool: 'use_tool', args: args('a@b.vn'), op: send }))).toMatchObject({ verdict: 'ask' })
    expect(await decide(base({ rules, tool: 'use_tool', args: args('a@b.vn'), op: send }))).toMatchObject({ verdict: 'allow', source: 'rule' })
    expect(await decide(base({ rules, tool: 'use_tool', args: args('khac@c.vn'), op: send }))).toMatchObject({ verdict: 'allow', source: 'rule' })
    expect(await decide(base({ rules, tool: 'use_tool', args: { name: 'gmail.delete_message' }, op: { ...send, key: 'cn-gmail:delete_message' } }))).toMatchObject({ verdict: 'ask' })
  })

  describe('ghi trên kết nối riêng (R14): chỉ luật do chính người sở hữu đặt, chế độ lỏng vẫn hỏi', () => {
    const mine = { ...send, owner: 'u2', ownerName: 'Lan' }
    const by = (effect: 'allow' | 'block', pattern: string | null, createdBy: string, tool = 'use_tool') => ({ effect, tool, pattern, createdBy })
    const lan = (o: Partial<Ctx>) => decide(base({ tool: 'use_tool', args: args('a@b.vn'), op: mine, ...o }))

    test('luật "Luôn cho phép" của chủ bot (dạng thường hay dạng của Lan) không cho gửi từ Gmail riêng của Lan', async () => {
      expect(await lan({ rules: [by('allow', 'cn-gmail:send_message', 'u1')] })).toMatchObject({ verdict: 'ask' })
      expect(await lan({ rules: [by('allow', 'cn-gmail:send_message@u2', 'u1')] })).toMatchObject({ verdict: 'ask' })
      expect(await lan({ rules: [by('allow', null, 'u1'), by('allow', null, 'u1', '*')] })).toMatchObject({ verdict: 'ask' })
      // Luật của người khác cho kết nối riêng của chính họ: không áp cho Lan.
      expect(await lan({ rules: [by('allow', 'cn-gmail:send_message@u3', 'u3')] })).toMatchObject({ verdict: 'ask' })
    })

    test('luật của chính Lan cho kết nối của Lan: tự cho phép; dạng thường (không gắn người) không tính', async () => {
      expect(await lan({ rules: [by('allow', 'cn-gmail:send_message@u2', 'u2')] })).toMatchObject({ verdict: 'allow', source: 'rule' })
      expect(await lan({ mode: 'never', rules: [by('allow', 'cn-gmail:send_message@u2', 'u2')] })).toMatchObject({ verdict: 'allow', source: 'rule' })
      expect(await lan({ rules: [by('allow', 'cn-gmail:send_message', 'u2')] })).toMatchObject({ verdict: 'ask' })
      // Thao tác khác của cùng kết nối: không khớp.
      expect(await lan({ args: { name: 'gmail.delete_message' }, op: { ...mine, key: 'cn-gmail:delete_message' }, rules: [by('allow', 'cn-gmail:send_message@u2', 'u2')] })).toMatchObject({ verdict: 'ask' })
      // Sàn Hỏi vẫn thắng luật Cho phép như cũ; nhiễm vẫn hỏi.
      expect(await lan({ floor: 'ask', rules: [by('allow', 'cn-gmail:send_message@u2', 'u2')] })).toMatchObject({ verdict: 'ask' })
      expect(await lan({ tainted: true, rules: [by('allow', 'cn-gmail:send_message@u2', 'u2')] })).toMatchObject({ verdict: 'ask', source: 'taint' })
    })

    test('luật Chặn của bất kỳ ai vẫn áp, dạng thường hay dạng gắn người', async () => {
      expect(await lan({ rules: [by('allow', 'cn-gmail:send_message@u2', 'u2'), by('block', 'cn-gmail:send_message', 'u1')] })).toMatchObject({ verdict: 'deny', source: 'rule' })
      expect(await lan({ rules: [by('block', 'cn-gmail:send_message@u2', 'u1')] })).toMatchObject({ verdict: 'deny', source: 'rule' })
    })

    test.each(['never', 'auto'] as Mode[])('chế độ %s (của bot, của space hay sàn kế thừa) vẫn hỏi, không gọi approval model', async (m) => {
      const auto = vi.fn(async () => 'allow' as const)
      expect(await lan({ mode: m, auto })).toMatchObject({ verdict: 'ask', source: 'mode' })
      expect(await lan({ mode: 'never', spaceMin: m, auto })).toMatchObject({ verdict: 'ask', source: 'mode' })
      // Chuỗi bot cùng chủ: sàn kế thừa Không hỏi/Tự động không làm lỏng.
      expect(await lan({ mode: m, floor: m, auto })).toMatchObject({ verdict: 'ask', source: 'mode' })
      expect(auto).not.toHaveBeenCalled()
    })

    test('đọc trên kết nối riêng không đổi: không hỏi', async () => {
      expect(await decide(base({ mode: 'ask', tool: 'use_tool', args: { name: 'gmail.search_messages' }, op: { ...search, owner: 'u2' } }))).toEqual({ verdict: 'allow' })
    })

    test('kết nối dùng chung giữ luật cũ: luật của chủ bot, Không hỏi, Tự động đều cho qua', async () => {
      expect(await decide(base({ tool: 'use_tool', args: args('a@b.vn'), op: send, rules: [by('allow', 'cn-gmail:send_message', 'u1')] }))).toMatchObject({ verdict: 'allow', source: 'rule' })
      expect(await decide(base({ mode: 'never', tool: 'use_tool', args: args('a@b.vn'), op: send }))).toMatchObject({ verdict: 'allow', source: 'mode' })
      expect(await decide(base({ mode: 'auto', tool: 'use_tool', args: args('a@b.vn'), op: send, auto: async () => 'allow' }))).toMatchObject({ verdict: 'allow', source: 'auto' })
      // Luật dạng gắn người không áp cho kết nối dùng chung.
      expect(await decide(base({ tool: 'use_tool', args: args('a@b.vn'), op: send, rules: [by('allow', 'cn-gmail:send_message@u2', 'u2')] }))).toMatchObject({ verdict: 'ask' })
    })
  })
})

describe('lưới chặn shell', () => {
  const base = { mode: 'never' as const, spaceMin: 'never' as const, rules: [], tainted: false, tool: 'shell' }
  test('Không hỏi vẫn hỏi lệnh nguy hiểm, lý do không chứa lệnh', async () => {
    const v = await decide({ ...base, args: { command: 'sudo rm -rf /var/lib/postgresql' } })
    expect(v).toEqual({ verdict: 'ask', source: 'shell_guard', reason: 'Lệnh nguy hiểm · Xoá thư mục hệ thống', guard: 'danger' })
  })
  test('luật Cho phép không cho qua', async () => {
    const v = await decide({ ...base, rules: [{ effect: 'allow', tool: 'shell', pattern: null }], args: { command: 'rm -rf /' } })
    expect(v.verdict).toBe('ask')
  })
  test('luật Chặn vẫn đứng trước', async () => {
    const v = await decide({ ...base, rules: [{ effect: 'block', tool: 'shell', pattern: null }], args: { command: 'rm -rf /' } })
    expect(v.verdict).toBe('deny')
  })
  test('approval model không được gọi', async () => {
    let called = false
    const v = await decide({ ...base, mode: 'auto', auto: async () => { called = true; return 'allow' }, args: { command: 'rm -rf "$X"' } })
    expect(v).toMatchObject({ verdict: 'ask', source: 'shell_guard', guard: 'unreadable' }); expect(called).toBe(false)
  })
  test('máy ngoài vẫn hỏi', async () => {
    const v = await decide({ ...base, external: true, args: { command: 'mkfs.ext4 /dev/sda1' } })
    expect(v).toMatchObject({ verdict: 'ask', source: 'shell_guard' })
  })
  test('command không phải chuỗi thì không đọc hết', async () => {
    expect(await decide({ ...base, args: { command: 42 } })).toMatchObject({ verdict: 'ask', guard: 'unreadable' })
  })
  test('lệnh sạch đi tiếp như cũ', async () => {
    expect(await decide({ ...base, args: { command: 'ls -la' } })).toEqual({ verdict: 'allow', source: 'mode' })
  })
  test('cwd của tool shell vào lưới', async () => {
    expect(await decide({ ...base, args: { command: 'rm -rf *', cwd: '/' } })).toMatchObject({ verdict: 'ask', source: 'shell_guard', reason: 'Lệnh nguy hiểm · Xoá toàn bộ ổ đĩa' })
    expect(await decide({ ...base, args: { command: 'rm -rf *', cwd: '/Users/an/proj' } })).toEqual({ verdict: 'allow', source: 'mode' })
    // Thiếu cwd: thư mục làm việc là home.
    expect(await decide({ ...base, args: { command: 'rm -rf *' } })).toMatchObject({ verdict: 'ask', source: 'shell_guard', reason: 'Lệnh nguy hiểm · Xoá thư mục home' })
  })
  test('lượt nhiễm, có sàn hay máy ngoài có sàn: lưới vẫn đứng trước', async () => {
    expect(await decide({ ...base, tainted: true, taintSource: 'web', args: { command: 'rm -rf ~' } })).toMatchObject({ verdict: 'ask', source: 'shell_guard', guard: 'danger' })
    expect(await decide({ ...base, floor: 'ask', external: true, args: { command: 'rm -rf /' } })).toMatchObject({ verdict: 'ask', source: 'shell_guard' })
  })
})

describe('mức "Chỉ việc rủi ro"', () => {
  const risky = (o: Partial<Ctx>) => decide(base({ mode: 'risky', ...o }))
  const verdictOf = async (o: Partial<Ctx>) => (await risky(o)).verdict

  test('lượt sạch: nhãn Rủi ro thì hỏi, còn lại chạy', async () => {
    for (const r of TOOL_RISKS) {
      const want = riskOf(r.tool, {}).risk === 'risky' ? 'ask' : 'allow'
      expect(await verdictOf({ tool: r.tool, args: {} }), r.tool).toBe(want)
    }
    expect(await verdictOf({ tool: 'tool_moi', args: {} })).toBe('ask')
  })
  test('thẻ nói lý do rủi ro; việc chạy luôn ghi nguồn mode', async () => {
    expect(await risky(shell('git push'))).toMatchObject({ verdict: 'ask', source: 'mode', reason: 'Lệnh shell gửi ra ngoài, nguy hiểm hoặc dùng bí mật' })
    expect(await risky(shell('ls'))).toEqual({ verdict: 'allow', source: 'mode' })
  })
  test('lượt nhiễm: việc Thường hỏi, việc An toàn chạy', async () => {
    for (const r of TOOL_RISKS.filter((x) => !x.byArgs && x.risk === 'normal')) expect(await risky({ tool: r.tool, args: {}, tainted: true }), r.tool).toMatchObject({ verdict: 'ask', source: 'taint' })
    // handoff chỉ có ở lượt khách, đi đường danh sách trắng riêng.
    for (const r of TOOL_RISKS.filter((x) => x.risk === 'safe' && x.tool !== 'handoff')) expect(await verdictOf({ tool: r.tool, args: {}, tainted: true }), r.tool).toBe('allow')
  })
  test('thứ tự các lớp đứng trước không đổi', async () => {
    expect(await verdictOf({ ...shell('ls'), rules: [rule('block', 'shell')] })).toBe('deny')
    expect(await risky({ ...shell('rm -rf /'), rules: [rule('allow', 'shell')] })).toMatchObject({ verdict: 'ask', source: 'shell_guard' })
    expect(await verdictOf({ tool: 'spawn_bot', args: {}, hard: true, rules: [rule('allow', 'spawn_bot')] })).toBe('ask')
    expect(await verdictOf({ tool: 'shell', args: { command: 'ls', secrets: ['K'] }, rules: [rule('allow', 'shell')] })).toBe('ask')
    expect(await risky({ ...shell('git push'), rules: [rule('allow', 'shell')] })).toEqual({ verdict: 'allow', source: 'rule' })
    const op = { key: 'c:create_draft', kind: 'write' as const, label: 'Gmail', account: 'a', title: 't', connectorKind: 'google_gmail', opName: 'create_draft', owner: 'u9' }
    expect(await verdictOf({ tool: 'use_tool', args: { name: 'gmail.create_draft', args: {} }, op })).toBe('ask')
    expect(await verdictOf({ tool: 'remind_me', args: {}, hard: true })).toBe('ask')
  })
  test('sàn và mức space', async () => {
    expect(await verdictOf({ mode: 'never', floor: 'risky', ...shell('git push') })).toBe('ask')
    expect(await verdictOf({ mode: 'never', floor: 'risky', ...shell('ls') })).toBe('allow')
    expect(await verdictOf({ floor: 'ask', ...shell('ls') })).toBe('ask')
    const auto = vi.fn(async () => 'allow' as const)
    expect(await verdictOf({ mode: 'auto', floor: 'risky', auto, ...shell('git push') })).toBe('ask')
    expect(auto).not.toHaveBeenCalled()
    expect(await verdictOf({ mode: 'never', spaceMin: 'risky', tool: 'computer_act', args: {} })).toBe('ask')
  })
  test('máy ngoài: chỉ sàn mới làm cửa này hỏi', async () => {
    expect(await verdictOf({ external: true, floor: 'risky', ...shell('git push') })).toBe('ask')
    expect(await verdictOf({ external: true, floor: 'risky', ...shell('ls') })).toBe('allow')
    expect(await verdictOf({ external: true, ...shell('git push') })).toBe('allow')
  })
  test('thêm dòng theo kích hoạt của bảng', async () => {
    expect(await verdictOf({ tool: 'add_rows', args: {}, tableTriggers: false })).toBe('allow')
    expect(await verdictOf({ tool: 'add_rows', args: {}, tableTriggers: true })).toBe('ask')
    expect(await verdictOf({ tool: 'add_rows', args: {} })).toBe('ask')
  })
})

test('GĐ 4: open_work_update có due vẫn là ghi trong Aris; lượt nhiễm thì hỏi', async () => {
  const args = { title: 't', due: '2026-12-02T09:00:00Z' }
  expect(riskOf('open_work_update', args)).toEqual(riskOf('open_work_update', { title: 't' }))
  expect(await decide(base({ tool: 'open_work_update', args }))).toMatchObject({ verdict: 'allow' })
  expect(await decide(base({ tool: 'open_work_update', args, tainted: true }))).toMatchObject({ verdict: 'ask', source: 'taint' })
})
