import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export type FakeAgentId = 'claude' | 'grok' | 'copilot' | 'opencode' | 'muse'
export interface FakeAgents {
  bin: string
  home: string
  env: Record<string, string>
  setLoggedOut(out: boolean): void
  /** Các dòng JSON CLI giả đã ghi: lệnh nhận được, lượt, quyết định duyệt. */
  requests(): Array<Record<string, any>>
  /** Tham số dòng lệnh, thư mục và các biến khoá còn sót của mỗi lần chạy. */
  runs(): Array<{ args: string[]; cwd: string; keys: string[] }>
  forgetThreads(): void
  close(): void
}

/** Các CLI giả trong một thư mục riêng: đặt `bin` vào đầu PATH, `home` giữ trạng thái và nhật ký. */
export function fakeAgents(ids: FakeAgentId[]): FakeAgents {
  const bin = mkdtempSync(join(tmpdir(), 'aris-fake-agents-bin-'))
  const home = mkdtempSync(join(tmpdir(), 'aris-fake-agents-home-'))
  for (const id of ids) {
    const script = resolve(import.meta.dirname, `../bin/fake-${id === 'claude' ? 'claude' : 'acp'}.mjs`)
    chmodSync(script, 0o755)
    symlinkSync(script, join(bin, id))
  }
  const lines = (f: string) => (existsSync(join(home, f)) ? readFileSync(join(home, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  return {
    bin, home, env: { FAKE_AGENT_HOME: home },
    setLoggedOut: (out) => { if (out) writeFileSync(join(home, 'logged-out'), ''); else rmSync(join(home, 'logged-out'), { force: true }) },
    requests: () => lines('requests.log'),
    runs: () => lines('args.log'),
    forgetThreads: () => { rmSync(join(home, 'threads'), { recursive: true, force: true }) },
    close: () => { rmSync(bin, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }) },
  }
}
