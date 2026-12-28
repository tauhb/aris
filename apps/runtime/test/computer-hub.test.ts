import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { ComputerHub, HandError } from '../src/computers/hub.ts'
import { handBin } from './hand-bin.ts'

let hub: ComputerHub
const kids: ChildProcess[] = []
beforeAll(async () => {
  hub = new ComputerHub({ verify: async (id, token) => id.startsWith('m') && token === 'dung', listen: '127.0.0.1:0', heartbeatMs: 300 })
  await hub.listen()
})
afterEach(() => { for (const k of kids.splice(0)) k.kill('SIGKILL') })
afterAll(async () => { await hub.close() })

function startHand(machineId: string, token = 'dung') {
  const root = mkdtempSync(join(tmpdir(), 'aris-hand-'))
  const k = spawn(handBin(), [], { env: { ...process.env, ARIS_HUB_URL: hub.url, ARIS_MACHINE_ID: machineId, ARIS_MACHINE_TOKEN: token, ARIS_ROOT: root }, stdio: 'ignore' })
  kids.push(k)
  return { k, root }
}

test('aris-hand kết nối, chạy lệnh, ghi file trong root', async () => {
  const { root } = startHand('m1')
  await hub.waitOnline('m1', 10_000)
  expect(hub.info('m1')?.caps).toEqual(expect.arrayContaining(['shell', 'fs', 'stream']))
  const r = await hub.call<{ stdout: string; exitCode: number }>('m1', 'shell.exec', { command: 'echo "xin chào" > chao.txt && cat chao.txt' }, 5000)
  expect(r).toMatchObject({ exitCode: 0, stdout: 'xin chào\n' })
  expect(readFileSync(join(root, 'chao.txt'), 'utf8')).toBe('xin chào\n')
})

test('sai token bị từ chối, máy không online', async () => {
  startHand('m2', 'sai')
  await expect(hub.waitOnline('m2', 1500)).rejects.toThrow()
  await expect(hub.call('m2', 'shell.exec', { command: 'true' }, 1000)).rejects.toMatchObject({ code: 'MACHINE_OFFLINE' })
})

test('máy chết giữa lệnh: lệnh đang chờ lỗi MACHINE_LOST ngay', async () => {
  const { k } = startHand('m3')
  await hub.waitOnline('m3', 10_000)
  const pending = hub.call('m3', 'shell.exec', { command: 'sleep 30' }, 60_000)
  setTimeout(() => k.kill('SIGKILL'), 300)
  const t0 = Date.now()
  await expect(pending).rejects.toMatchObject({ code: 'MACHINE_LOST' })
  expect(Date.now() - t0).toBeLessThan(3000)
  expect(hub.online('m3')).toBe(false)
})

test('máy không trả pong: hub cắt sau 2 nhịp và trả MACHINE_LOST', async () => {
  const ws = new WebSocket(hub.url, { autoPong: false })
  await new Promise((r) => ws.once('open', r))
  ws.send(JSON.stringify({ t: 'hello', machineId: 'm4', token: 'dung', version: 't', os: 'linux', arch: 'x', caps: ['shell'] }))
  await hub.waitOnline('m4', 2000)
  const pending = hub.call('m4', 'shell.exec', { command: 'true' }, 60_000)
  await expect(pending).rejects.toBeInstanceOf(HandError)
  await expect(pending).rejects.toMatchObject({ code: 'MACHINE_LOST' })
  ws.terminate()
})

test('lệnh quá thời hạn: TIMEOUT dù máy không trả lời', async () => {
  const ws = new WebSocket(hub.url)
  await new Promise((r) => ws.once('open', r))
  ws.send(JSON.stringify({ t: 'hello', machineId: 'm5', token: 'dung', version: 't', os: 'linux', arch: 'x', caps: ['shell'] }))
  await hub.waitOnline('m5', 2000)
  await expect(hub.call('m5', 'shell.exec', { command: 'true' }, 200)).rejects.toMatchObject({ code: 'TIMEOUT' })
  ws.terminate()
})

/** Máy giả: nhận hello rồi ghi lại mọi frame hub gửi, không tự trả lời. */
async function fakeMachine(machineId: string) {
  const ws = new WebSocket(hub.url)
  await new Promise((r) => ws.once('open', r))
  const frames: any[] = []
  ws.on('message', (raw) => { frames.push(JSON.parse(String(raw))) })
  ws.send(JSON.stringify({ t: 'hello', machineId, token: 'dung', version: 't', os: 'linux', arch: 'x', caps: ['shell'] }))
  await hub.waitOnline(machineId, 2000)
  return { ws, frames }
}
const until = async (cond: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)) }

test('signal đã abort từ trước: reject CANCELLED, không gửi gì xuống máy', async () => {
  const { ws, frames } = await fakeMachine('m6')
  const ac = new AbortController(); ac.abort()
  await expect(hub.call('m6', 'shell.exec', { command: 'true' }, 5000, ac.signal)).rejects.toMatchObject({ code: 'CANCELLED' })
  await new Promise((r) => setTimeout(r, 100))
  expect(frames.filter((f) => f.t === 'call' || f.t === 'cancel')).toEqual([])
  ws.terminate()
})

test('abort lúc đang chờ: gửi frame cancel đúng id, reject CANCELLED ngay, kết quả đến muộn bị bỏ qua', async () => {
  const { ws, frames } = await fakeMachine('m7')
  const ac = new AbortController()
  const p = hub.call('m7', 'shell.exec', { command: 'sleep 30' }, 60_000, ac.signal)
  const assertion = expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
  await until(() => frames.some((f) => f.t === 'call'))
  const call = frames.find((f) => f.t === 'call')
  const t0 = Date.now()
  ac.abort()
  await assertion
  expect(Date.now() - t0).toBeLessThan(1000)
  await until(() => frames.some((f) => f.t === 'cancel'))
  expect(frames.filter((f) => f.t === 'cancel')).toEqual([{ t: 'cancel', id: call.id }])
  // Kết quả đến muộn của lời gọi đã huỷ không làm hỏng lời gọi sau.
  const next = hub.call('m7', 'shell.exec', { command: 'true' }, 5000)
  ws.send(JSON.stringify({ t: 'result', id: call.id, ok: true, result: { muon: true } }))
  await until(() => frames.filter((f) => f.t === 'call').length === 2)
  const second = frames.filter((f) => f.t === 'call')[1]
  ws.send(JSON.stringify({ t: 'result', id: second.id, ok: true, result: { dung: true } }))
  await expect(next).resolves.toEqual({ dung: true })
  ws.terminate()
})

test('lời gọi xong thì không còn gắn listener vào signal', async () => {
  const { ws, frames } = await fakeMachine('m8')
  const ac = new AbortController()
  const p = hub.call('m8', 'shell.exec', { command: 'true' }, 5000, ac.signal)
  await until(() => frames.some((f) => f.t === 'call'))
  ws.send(JSON.stringify({ t: 'result', id: frames.find((f) => f.t === 'call').id, ok: true, result: {} }))
  await p
  ac.abort()
  await new Promise((r) => setTimeout(r, 100))
  expect(frames.some((f) => f.t === 'cancel')).toBe(false)
  ws.terminate()
})

test('hand thật: abort giữa lệnh dài thì tiến trình trên máy chết trong vài giây', async () => {
  const { root } = startHand('m9')
  await hub.waitOnline('m9', 10_000)
  const pidFile = join(root, 'pid'), childFile = join(root, 'child')
  const ac = new AbortController()
  const p = hub.call('m9', 'shell.exec', { command: `echo $$ > ${pidFile}; sleep 61 & echo $! > ${childFile}; wait` }, 60_000, ac.signal)
  const assertion = expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
  await until(() => existsSync(childFile) && readFileSync(childFile, 'utf8').trim() !== '', 5000)
  const pids = [pidFile, childFile].map((f) => Number(readFileSync(f, 'utf8').trim()))
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  expect(pids.every(alive)).toBe(true)
  ac.abort()
  await assertion
  await until(() => pids.every((x) => !alive(x)), 5000)
  expect(pids.map(alive)).toEqual([false, false])
})

test('máy sandbox không mở được luồng CLI và không báo có CLI nào', async () => {
  startHand('m-agent')
  await hub.waitOnline('m-agent', 10_000)
  await expect(hub.openStream('m-agent', { botId: 'b1', kind: 'agent', agent: 'codex' })).rejects.toMatchObject({ code: 'DENIED' })
  const r = await hub.call<{ agents: Array<{ id: string; found: boolean }>; policyBlocks: boolean }>('m-agent', 'agent.detect', {}, 10_000)
  expect(r.agents.map((x) => x.id)).toEqual(['codex', 'claude', 'grok', 'copilot', 'opencode', 'muse'])
  expect(r.agents.every((x) => !x.found)).toBe(true)
  expect(r.policyBlocks).toBe(false)
})

test('tra cứu máy lỗi (mất DB): đóng kết nối để aris-hand thử lại, không làm sập runtime', async () => {
  const down = new ComputerHub({ verify: async () => { throw new Error('getaddrinfo ENOTFOUND postgres') }, listen: '127.0.0.1:0' })
  await down.listen()
  try {
    const ws = new WebSocket(down.url)
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', machineId: 'm1', token: 'dung' })))
    expect(await new Promise<number>((r) => ws.on('close', (code) => r(code)))).toBe(1011)
  } finally { await down.close() }
})
