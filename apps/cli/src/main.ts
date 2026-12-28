import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Readable, Writable } from 'node:stream'
import { cmdLogin, cmdRun, cmdTeamApply, safeId } from './commands.ts'
import { loadConfig } from './config.ts'
import { CliError, EXIT } from './exit.ts'
import { ApiClient } from './http.ts'

const HELP = `aris: điều khiển aris bằng khoá API

  aris login --url <địa chỉ>         lưu địa chỉ và khoá (đọc khoá từ stdin)
  aris whoami                        khoá, space, người
  aris bots                          liệt kê bot
  aris run <bot> "<việc>" [--conversation ID] [--wait GIÂY] [--team] [--stream]
  aris runs get <id> | aris runs stop <id>
  aris new-session <conversationId> mở phiên mới cho một hội thoại
  aris team apply <tệp.md> [--dry-run]
  aris mcp                           chạy MCP server qua stdio (Claude Desktop, Cursor)

Thêm --json để in JSON. Biến môi trường: ARIS_URL, ARIS_API_KEY.
Mã thoát: 0 xong, 1 lượt hỏng, 2 sai cú pháp, 3 khoá/quyền, 4 chờ duyệt hết giờ, 5 hết giờ, 6 bị ngắt, 7 đội đã có một phần, 8 mạng/server.`

export async function main(argv: string[], io: { env: NodeJS.ProcessEnv; home: string; stdout: Writable; stderr: Writable; stdin: Readable; fetch?: typeof fetch }): Promise<number> {
  const json = argv.includes('--json')
  const args = argv.filter((a) => a !== '--json')
  const [cmd, ...rest] = args
  const make = (url: string, key: string) => new ApiClient({ url, key, fetch: io.fetch })
  try {
    if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { io.stdout.write(`${HELP}\n`); return cmd ? EXIT.ok : EXIT.usage }
    if (cmd === 'login') {
      // TTY thật: tắt hiện chữ khi dán khoá.
      const tty = io.stdin as Readable & { isTTY?: boolean; setRawMode?: (m: boolean) => void }
      const raw = Boolean(tty.isTTY && tty.setRawMode)
      if (raw) tty.setRawMode!(true)
      try { return await cmdLogin(rest, io, make) } finally { if (raw) tty.setRawMode!(false) }
    }
    const cfg = await loadConfig(io.env, io.home)
    const api = make(cfg.url, cfg.key)
    const out = (v: unknown, human: string) => io.stdout.write(`${json ? JSON.stringify(v) : human}\n`)
    switch (cmd) {
      case 'whoami': { const me = await api.get<any>('/v1/me'); out(me, `${me.user.name} · space ${me.space.name} · khoá ${me.key.prefix} (${me.key.level})`); return EXIT.ok }
      case 'bots': { const r = await api.get<any>('/v1/bots'); out(r, r.bots.map((b: any) => `${b.id}\t${b.name}`).join('\n')); return EXIT.ok }
      case 'run': return await cmdRun(api, rest, io, json)
      case 'runs': {
        const [sub, id] = rest
        if (!id || (sub !== 'get' && sub !== 'stop')) throw new CliError('Cách dùng: aris runs get|stop <id>', EXIT.usage)
        const rid = safeId(id, 'runId')
        if (sub === 'get') { const s = await api.get<any>(`/v1/runs/${rid}`); out(s, `${s.status}${s.output ? `\n${s.output}` : ''}`); return EXIT.ok }
        const r = await api.post<any>(`/v1/runs/${rid}/stop`); out(r, r.stopped ? 'Đã ngắt.' : 'Không có gì để ngắt.'); return EXIT.ok
      }
      case 'new-session': {
        if (!rest[0]) throw new CliError('Cách dùng: aris new-session <conversationId>', EXIT.usage)
        const r = await api.post<any>(`/v1/conversations/${safeId(rest[0], 'conversationId')}/new-session`); out(r, 'Đã mở phiên mới.'); return EXIT.ok
      }
      case 'team': {
        if (rest[0] !== 'apply') throw new CliError('Cách dùng: aris team apply <tệp.md> [--dry-run]', EXIT.usage)
        return await cmdTeamApply(api, rest.slice(1), io, json)
      }
      case 'mcp': { const { runMcp } = await import('./mcp.ts'); await runMcp(api); return EXIT.ok }
      default: throw new CliError(`Không có lệnh "${cmd}". Chạy "aris help".`, EXIT.usage)
    }
  } catch (e) {
    if (e instanceof CliError) { io.stderr.write(`${e.message}\n`); return e.code }
    if ((e as { code?: string }).code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || (e as { code?: string }).code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') { io.stderr.write(`${(e as Error).message}\n`); return EXIT.usage }
    io.stderr.write(`Lỗi: ${(e as Error).message}\n`); return EXIT.network
  }
}

// Chạy trực tiếp (tệp đã đóng gói, đổi tên hay symlink, hoặc `node src/main.ts`); vitest import thì không chạy.
const isDirect = (() => {
  try { return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isDirect) {
  const { homedir } = await import('node:os')
  main(process.argv.slice(2), { env: process.env, home: homedir(), stdout: process.stdout, stderr: process.stderr, stdin: process.stdin }).then((c) => { process.exitCode = c })
}
