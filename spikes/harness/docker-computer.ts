import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SPIKES = resolve(import.meta.dirname, '..')
const run = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

export interface Computer {
  name: string; sshAlias: string; sshHome: string; helperHash: string; binDir: string
  exec(cmd: string): string; stop(): void; start(): void; remove(): void
}

export function startComputer(): Computer {
  const sshHome = join(SPIKES, '.tmp', 'ssh-home')
  const keyDir = join(sshHome, '.ssh')
  mkdirSync(keyDir, { recursive: true })
  const key = join(keyDir, 'id_ed25519')
  try { readFileSync(key) } catch { execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', key]) }
  copyFileSync(`${key}.pub`, join(SPIKES, 'computer', 'authorized_keys'))
  run(['build', '-t', 'aris/spike-computer', join(SPIKES, 'computer')])
  const name = `aris-spike-${Date.now()}`
  run(['run', '-d', '--name', name, '-p', '127.0.0.1::22', 'aris/spike-computer'])
  const port = run(['port', name, '22']).split(':').at(-1)!
  execFileSync('bash', ['-c', `for i in $(seq 1 30); do ssh-keyscan -p ${port} 127.0.0.1 >/dev/null 2>&1 && break; sleep 0.5; done`])
  const known = execFileSync('ssh-keyscan', ['-p', port, '127.0.0.1'], { encoding: 'utf8' })
  writeFileSync(join(keyDir, 'known_hosts'), known.replace(/^127\.0\.0\.1/gm, `[127.0.0.1]:${port}`))
  writeFileSync(join(keyDir, 'config'), [
    'Host aris-computer',
    '  HostName 127.0.0.1',
    `  Port ${port}`,
    '  User aris',
    `  IdentityFile ${key}`,
    `  UserKnownHostsFile ${join(keyDir, 'known_hosts')}`,
    '  StrictHostKeyChecking yes',
  ].join('\n') + '\n')
  // macOS ssh đọc config theo home của tài khoản, không theo $HOME: dùng wrapper có -F, đặt đầu PATH.
  const binDir = join(sshHome, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(binDir, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F ${join(keyDir, 'config')} "$@"\n`, { mode: 0o755 })
  const helperHash = run(['exec', name, 'sha256sum', '/opt/dsh-ssh/node_modules/@deepseek-ai/dsh-ssh/lib/helper.js']).split(' ')[0]
  return {
    name, sshAlias: 'aris-computer', sshHome, helperHash, binDir,
    exec: (cmd) => run(['exec', '-u', 'aris', name, 'bash', '-lc', cmd]),
    stop: () => { run(['stop', name]) },
    start: () => { run(['start', name]) },
    remove: () => { run(['rm', '-f', name]) },
  }
}
