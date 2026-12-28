// THROWAWAY: Spike A câu (c). Model giả, không gọi model thật.
// S1: thẻ đang chờ → SIGKILL runtime → khởi động lại → xem lượt, thẻ, session log; gửi lượt mới vào cùng session → model thấy gì, tool chạy mấy lần.
// S2: tool ĐANG chạy (đã duyệt) → SIGKILL runtime → lệnh có chạy tiếp không → sau restart model thấy gì.
// S3: thẻ chờ lâu hơn mọi hạn giờ khác (idle runner, lượt treo, stuck) đã thu nhỏ còn 15 s → chờ 75 s rồi duyệt → lượt có chạy tiếp không.
// Dùng: tsx scripts/spike-a/restart.ts <đường dẫn aris-hand>
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { eq } from '../../apps/runtime/node_modules/drizzle-orm/index.js'
import { schema } from '../../packages/db/src/index.ts'
import { seed, setupEnv, sleep } from './env.ts'

const HAND = process.argv[2]!
const e = await setupEnv()
const dataDir = mkdtempSync(join(tmpdir(), 'spike-a-restart-'))
const F = join(dataDir, 'so.txt')
const lines = (w: string) => (existsSync(F) ? readFileSync(F, 'utf8').split('\n').filter((l) => l === w).length : 0)
const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o))
const said = (t: string) => (r: { lastRole?: string; lastUserText: string }) => r.lastRole === 'user' && r.lastUserText === t

interface Child { p: ChildProcess; pid: number; kill(): void; events: Array<Record<string, any>>; send(c: Record<string, unknown>): void; wait(f: (ev: Record<string, any>) => boolean, ms?: number): Promise<Record<string, any>> }
function startChild(extra: Record<string, string> = {}): Promise<Child> {
  const p = spawn(join(import.meta.dirname, '../../apps/runtime/node_modules/.bin/tsx'), [join(import.meta.dirname, 'restart-child.ts')], {
    env: { ...process.env, SPIKE_DB: e.t.ownerUrl, SPIKE_MASTER: e.master.toString('hex'), SPIKE_DATA: dataDir, SPIKE_GATEWAY: e.mock.url, SPIKE_HAND: HAND, ...extra },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const events: Array<Record<string, any>> = []
  const waiters: Array<{ f: (ev: Record<string, any>) => boolean; res: (ev: Record<string, any>) => void }> = []
  createInterface({ input: p.stdout! }).on('line', (l) => {
    if (!l.startsWith('@@')) return
    const ev = JSON.parse(l.slice(2)); events.push(ev)
    for (const w of [...waiters]) if (w.f(ev)) { waiters.splice(waiters.indexOf(w), 1); w.res(ev) }
  })
  let err = ''
  p.stderr!.on('data', (d) => { err = (err + d).slice(-4000) })
  const c: Child = {
    p, pid: 0, kill: () => { try { process.kill(c.pid, 'SIGKILL') } catch {} ; p.kill('SIGKILL') }, events, send: (o) => p.stdin!.write(`${JSON.stringify(o)}\n`),
    wait: (f, ms = 60_000) => new Promise((res, rej) => {
      const hit = events.find(f); if (hit) return res(hit)
      const t = setTimeout(() => rej(new Error(`hết giờ chờ sự kiện; stderr: ${err.slice(-1500)}`)), ms)
      waiters.push({ f, res: (ev) => { clearTimeout(t); res(ev) } })
    }),
  }
  return c.wait((ev) => ev.ev === 'ready').then((ev) => { c.pid = ev.pid; return c })
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const waitingCard = (c: Child, from: number) => c.wait((ev) => ev.ev === 'card' && ev.card.kind === 'tool-approval' && ev.card.state === 'waiting' && c.events.indexOf(ev) >= from)
const runRow = async (id: string) => (await e.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]
const waitRun = async (id: string, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const r = await runRow(id); if (r && (r.status === 'completed' || r.status === 'failed')) return r }
  return runRow(id)
}
/** Sự kiện của session log dsh (jsonl) của phiên b1, bỏ phần nội dung dài. */
function sessionTail(n = 12) {
  const root = join(dataDir, 'runners', 's1', 'dsh-home', 'sessions')
  const files = readdirSync(root, { recursive: true }).map(String).filter((f) => /bot-b1~0023[^/]*\/session\..*jsonl(\.zstd)?$/.test(f)).sort()
  const evs = files.flatMap((f) => { const raw = readFileSync(join(root, f)); let txt = ''; try { txt = (f.endsWith('.zstd') ? zstdDecompressSync(raw) : raw).toString('utf8') } catch (x) { txt = '' } ; return txt }).join('\n').trim().split('\n').map((l: string) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  return evs.slice(-n).map((x: any) => {
    const d = x.data ?? {}
    const txt = d.message?.content?.find?.((b: any) => b.type === 'text')?.text
    return [x.type, d.reason?.kind ?? d.error?.code ?? d.name ?? (txt ? String(txt).slice(0, 90) : '')].filter(Boolean).join(' · ')
  })
}
/** Lời gọi model cuối cùng cho câu `text`: các tin role tool mà model thấy. */
const toolMsgsSeen = (text: string) => {
  const r = [...e.mock.requests].reverse().find((q) => q.lastUserText === text)
  return r ? r.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content).slice(0, 200)) : []
}
export const listSessionFiles = () => readdirSync(join(dataDir, 'runners', 's1', 'dsh-home', 'sessions'), { recursive: true }).map(String)
const dshPids = () => { try { return execFileSync('pgrep', ['-f', `${dataDir}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number) } catch { return [] } }

const children: Child[] = []
try {
  await seed(e, 1, 'ask')
  e.mock.script({ when: said('ghi sổ'), reply: { toolCall: { name: 'shell', args: { command: `echo dong >> ${F}` } } } })
  e.mock.script({ when: said('tiếp tục'), reply: { toolCall: { name: 'shell', args: { command: `echo dong >> ${F}` } } } })
  e.mock.script({ when: said('ghi chậm'), reply: { toolCall: { name: 'shell', args: { command: `sleep 4; echo cham >> ${F}` } } } })
  e.mock.script({ when: said('ghi sổ dài'), reply: { toolCall: { name: 'shell', args: { command: `echo long >> ${F}` } } } })

  // ---------- S1 ----------
  const a = await startChild(); children.push(a)
  a.send({ cmd: 'prompt', runId: 'r1', text: 'ghi sổ' })
  const c1 = await waitingCard(a, 0)
  a.send({ cmd: 'runner' }); const runner = (await a.wait((ev) => ev.ev === 'runner')).runner as { pid: number }
  const [dec1] = await e.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, c1.card.id))
  log({ files: listSessionFiles().slice(0, 30) })
  log({ s: 'S1', step: 'thẻ đang chờ', cardId: c1.card.id, decision: { verdict: dec1?.verdict, toolCallId: dec1?.toolCallId, runId: dec1?.runId }, run: (await runRow('r1'))?.status, sessionTail: sessionTail(8) })
  const kill = Date.now(); a.kill()
  let gone = -1
  const psOf = (pid: number) => { try { return execFileSync('ps', ['-o', 'pid=,ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim().slice(0, 160) } catch { return '' } }
  log({ s: 'S1', step: 'runner trước khi giết', ps: psOf(runner.pid) })
  for (let i = 0; i < 300; i++) { if (!alive(runner.pid)) { gone = Date.now() - kill; break } if (i === 50) log({ s: 'S1', step: 'runner sau 5 s', ps: psOf(runner.pid) }); await sleep(100) }
  log({ s: 'S1', step: 'đã SIGKILL runtime', runnerPid: runner.pid, runnerExitAfterMs: gone, leftoverPids: dshPids() })
  const b0 = Date.now()
  const b = await startChild(); children.push(b)
  await sleep(4000)
  const r1 = await runRow('r1')
  b.send({ cmd: 'answer', cardId: c1.card.id, decision: 'once' })
  const ans = await b.wait((ev) => (ev.ev === 'answered' || ev.ev === 'error') && (ev.cardId === c1.card.id || ev.cmd === 'answer'))
  const [dec1b] = await e.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, c1.card.id))
  log({ s: 'S1', step: 'sau khởi động lại', bootMs: Date.now() - b0, run: { status: r1?.status, error: r1?.error }, cardEvents: b.events.filter((x) => x.ev === 'card').map((x) => `${x.card.state}/${x.card.cancelReason ?? ''}`),
    answerOldCard: ans.ev === 'error' ? `lỗi: ${ans.message}` : 'được', decisionAfter: { verdict: dec1b?.verdict, source: dec1b?.source }, linesDong: lines('dong'), sessionTail: sessionTail(8) })
  // Gửi lượt mới vào cùng session: dsh nối lại session từ log.
  let from = b.events.length
  b.send({ cmd: 'prompt', runId: 'r2', text: 'tiếp tục' })
  const c2 = await waitingCard(b, from).catch(async (x) => {
    b.send({ cmd: 'runner' }); await sleep(500)
    log({ s: 'S1', step: 'KHÔNG ra thẻ cho lượt mới', err: String(x).slice(0, 300), r2: await runRow('r2'), lastEvents: b.events.slice(-6), sessionTail: sessionTail(10), files: listSessionFiles().slice(0, 30) })
    throw x
  })
  log({ s: 'S1', step: 'lượt mới sau restart', modelSawToolResults: toolMsgsSeen('tiếp tục'), sessionTail: sessionTail(10), newCard: c2.card.id !== c1.card.id })
  b.send({ cmd: 'answer', cardId: c2.card.id, decision: 'once' })
  const r2 = await waitRun('r2')
  log({ s: 'S1', step: 'duyệt thẻ mới', r2: r2?.status, linesDong: lines('dong') })

  // ---------- S2 ----------
  from = b.events.length
  b.send({ cmd: 'prompt', runId: 'r3', text: 'ghi chậm' })
  const c3 = await waitingCard(b, from)
  b.send({ cmd: 'answer', cardId: c3.card.id, decision: 'once' })
  await sleep(1500) // lệnh đã bắt đầu (sleep 4)
  b.send({ cmd: 'runner' }); const runner2 = (await b.wait((ev) => ev.ev === 'runner' && b.events.indexOf(ev) > from)).runner as { pid: number }
  b.kill()
  await sleep(6000)
  log({ s: 'S2', step: 'SIGKILL lúc lệnh đang chạy', runnerAlive: alive(runner2.pid), linesCham: lines('cham'), leftoverPids: dshPids(), sessionTail: sessionTail(8) })
  const c = await startChild({ SPIKE_IDLE_MS: '15000', SPIKE_TURN_MS: '15000', SPIKE_STUCK_MS: '15000' }); children.push(c)
  await sleep(4000)
  c.send({ cmd: 'prompt', runId: 'r4', text: 'tiếp tục 2' })
  const r4 = await waitRun('r4')
  log({ s: 'S2', step: 'lượt mới sau restart', r3: (await runRow('r3'))?.status, r4: r4?.status, modelSawToolResults: toolMsgsSeen('tiếp tục 2'), linesCham: lines('cham'), sessionTail: sessionTail(10) })

  // ---------- S3 ----------
  from = c.events.length
  c.send({ cmd: 'prompt', runId: 'r5', text: 'ghi sổ dài' })
  const c5 = await waitingCard(c, from)
  const t5 = Date.now()
  await sleep(75_000)
  c.send({ cmd: 'runner' }); const runner3 = (await c.wait((ev) => ev.ev === 'runner' && c.events.indexOf(ev) > from)).runner
  const mid = await runRow('r5')
  c.send({ cmd: 'answer', cardId: c5.card.id, decision: 'once' })
  const r5 = await waitRun('r5')
  log({ s: 'S3', step: 'chờ 75 s (hạn giờ khác = 15 s) rồi duyệt', waitedMs: Date.now() - t5, runWhileWaiting: mid?.status, runnerStillUp: !!runner3, r5: r5?.status, r5error: r5?.error, linesLong: lines('long'),
    cardStates: c.events.filter((x) => x.ev === 'card' && x.card.id === c5.card.id).map((x) => x.card.state) })
} finally {
  for (const ch of children) if (ch.p.exitCode === null && ch.p.signalCode === null) { ch.send({ cmd: 'close' }); await Promise.race([new Promise((r) => ch.p.once('exit', r)), sleep(15_000)]); if (ch.p.exitCode === null) ch.kill() }
  await sleep(3000)
  log({ step: 'dọn', leftoverPids: dshPids() })
  await e.mock.close(); await e.end(); await e.t.drop()
  console.log(`# đã dọn: runtime con, model giả, DB ${e.t.name}`)
}
