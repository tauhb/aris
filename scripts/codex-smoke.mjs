// Đo giao thức `codex app-server` thật: lượt có lệnh và thẻ duyệt, nối lại sau khi tắt tiến trình, dừng và lái giữa lượt, lấy mã đăng nhập.
// Không đọc file nào trong ~/.codex. Lượt thử lưu một phiên vào lịch sử Codex của máy, vì phải có phiên lưu lại mới thử được nối lại.
// Chạy: node scripts/codex-smoke.mjs <thư-mục-kết-quả>
import { spawn } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const out = process.argv[2]
if (!out) throw new Error('thiếu thư mục kết quả')
const work = mkdtempSync(join(tmpdir(), 'aris-codex-'))
const MODEL = 'gpt-6-luna'
const report = {}
const redact = (s) => s.replace(/"email":"[^"]*"/g, '"email":"***"').replace(/"accountId":"[^"]*"/g, '"accountId":"***"').replaceAll(work, '/workdir')

function start(env = process.env, sample = null) {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], { cwd: work, env, stdio: ['pipe', 'pipe', 'ignore'] })
  let id = 0
  const pending = new Map(), waiters = []
  let onRequest = () => ({})
  const send = (o) => { const line = JSON.stringify(o); if (sample) appendFileSync(sample, `> ${redact(line)}\n`); child.stdin.write(`${line}\n`) }
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (sample) appendFileSync(sample, `< ${redact(line)}\n`)
    const m = JSON.parse(line)
    if (m.method && m.id !== undefined) { send({ id: m.id, result: onRequest(m) }); return }
    if (m.id !== undefined) { pending.get(m.id)?.(m); pending.delete(m.id); return }
    for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.done(m) }
  })
  return {
    child,
    call: (method, params) => new Promise((resolve) => { id += 1; pending.set(id, resolve); send({ id, method, ...(params ? { params } : {}) }) }),
    notify: (method) => send({ method }),
    until: (test, ms = 120_000) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('quá giờ chờ sự kiện')), ms)
      waiters.push({ test, done: (m) => { clearTimeout(t); resolve(m) } })
    }),
    onRequest: (f) => { onRequest = f },
    stop: () => child.kill('SIGTERM'),
  }
}
const init = async (c) => { await c.call('initialize', { clientInfo: { name: 'aris_probe', title: 'Aris', version: '0' }, capabilities: { experimentalApi: true } }); c.notify('initialized') }
const text = (t) => [{ type: 'text', text: t }]
const threadParams = { model: MODEL, cwd: work, approvalPolicy: 'untrusted', sandbox: 'workspace-write', developerInstructions: 'Trả lời thật ngắn bằng tiếng Việt.' }
const save = () => writeFileSync(join(out, 'result.json'), redact(JSON.stringify(report, null, 1)))

// Lượt có lệnh và thẻ duyệt, ghi mẫu giao thức làm dữ liệu test.
let c = start(process.env, join(out, 'sample-turn.txt'))
await init(c)
const started = await c.call('thread/start', threadParams)
const threadId = started.result.thread.id
const asked = []
c.onRequest((m) => { asked.push(m.method); return { decision: 'accept' } })
await c.call('turn/start', { threadId, input: text('Chạy lệnh tạo file ten-file.txt có nội dung xin chào, rồi trả lời một câu.') })
const done = await c.until((m) => m.method === 'turn/completed')
report.turnWithCommand = { requests: asked, status: done.params.turn.status, error: done.params.turn.error }
save()
c.stop()
await new Promise((r) => c.child.once('exit', r))

// Nối lại sau khi tắt tiến trình: bot còn nhớ không.
c = start()
await init(c)
const resumed = await c.call('thread/resume', { threadId, ...threadParams })
report.resume = { ok: !!resumed.result, error: resumed.error ?? null }
await c.call('turn/start', { threadId, input: text('Tên file em vừa tạo là gì? Chỉ trả lời tên file.') })
let answer = ''
const collect = (m) => { if (m.method === 'item/completed' && m.params.item.type === 'agentMessage') answer = m.params.item.text; return m.method === 'turn/completed' }
await c.until(collect)
report.resume.answer = answer
const bad = await c.call('thread/resume', { threadId: '00000000-0000-7000-8000-000000000000', ...threadParams })
report.resumeUnknownSession = bad.error ?? 'không lỗi'
save()

// Dừng giữa lượt.
const firstDelta = () => c.until((m) => m.method === 'item/agentMessage/delta')
const t1 = await c.call('turn/start', { threadId, input: text('Viết 40 dòng thơ về biển, mỗi dòng một câu dài.') })
await firstDelta()
const int = await c.call('turn/interrupt', { threadId, turnId: t1.result.turn.id })
const interrupted = await c.until((m) => m.method === 'turn/completed')
report.dung = { result: int.error ?? 'ok', status: interrupted.params.turn.status }
save()

// Lái giữa lượt.
const t2 = await c.call('turn/start', { threadId, input: text('Viết 40 dòng thơ về núi, mỗi dòng một câu dài.') })
await firstDelta()
const steer = await c.call('turn/steer', { threadId, expectedTurnId: t2.result.turn.id, input: text('Đổi ý: dừng thơ, chỉ trả lời đúng chữ OK.') })
let steered = ''
await c.until((m) => { if (m.method === 'item/completed' && m.params.item.type === 'agentMessage') steered = m.params.item.text; return m.method === 'turn/completed' })
report.lai = { result: steer.error ?? 'ok', tail: steered.slice(-80) }
report.quota = (await c.call('account/rateLimits/read')).result?.rateLimits ?? null
save()
c.stop()

// Mã đăng nhập, bằng CODEX_HOME tạm để không đụng đăng nhập hiện tại. Không nhập mã: chỉ xem Aris lấy được gì.
const home = mkdtempSync(join(tmpdir(), 'aris-codex-home-'))
const l = start({ ...process.env, CODEX_HOME: home })
await init(l)
report.notSignedIn = (await l.call('account/read', { refreshToken: false })).result
const login = await l.call('account/login/start', { type: 'chatgptDeviceCode' })
report.signedIn = { keys: Object.keys(login.result ?? {}), type: login.result?.type, verificationUrl: login.result?.verificationUrl, error: login.error ?? null }
if (login.result?.loginId) report.huyDangNhap = (await l.call('account/login/cancel', { loginId: login.result.loginId })).result ?? null
l.stop()
await new Promise((r) => l.child.once('exit', r))
rmSync(home, { recursive: true, force: true })
save()
console.log('XONG')
process.exit(0)
