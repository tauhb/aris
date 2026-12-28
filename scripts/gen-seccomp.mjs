// Sinh infra/computer/seccomp-chromium.json: profile seccomp mặc định của Docker
// cộng các syscall namespace Chromium cần cho sandbox của nó.
// Nguồn ghim: moby v28.5.2 dùng github.com/moby/profiles/seccomp v0.1.0.
//   URL:    https://raw.githubusercontent.com/moby/profiles/seccomp/v0.1.0/seccomp/default.json
//   sha256: 01536f1d1df938ae611eba20d6349e0de7a99b6ecdee1549427a0b01b8301e28
// Chạy: node scripts/gen-seccomp.mjs
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const URL = 'https://raw.githubusercontent.com/moby/profiles/seccomp/v0.1.0/seccomp/default.json'
const SHA256 = '01536f1d1df938ae611eba20d6349e0de7a99b6ecdee1549427a0b01b8301e28'
const EXTRA = ['clone', 'clone3', 'unshare', 'setns', 'chroot']

const res = await fetch(URL)
if (!res.ok) throw new Error(`tải ${URL} → ${res.status}`)
const text = await res.text()
const sha = createHash('sha256').update(text).digest('hex')
if (sha !== SHA256) throw new Error(`sha256 khác: ${sha}`)

const profile = JSON.parse(text)
// Bỏ các luật có điều kiện cho những syscall này, rồi cho phép không điều kiện (kể cả clone có CLONE_NEWUSER).
profile.syscalls = profile.syscalls
  .map((r) => ({ ...r, names: r.names.filter((n) => !EXTRA.includes(n)) }))
  .filter((r) => r.names.length > 0)
profile.syscalls.push({ names: EXTRA, action: 'SCMP_ACT_ALLOW', comment: 'aris: Chromium sandbox (user/pid namespace)' })

const out = resolve(import.meta.dirname, '../infra/computer/seccomp-chromium.json')
writeFileSync(out, `${JSON.stringify(profile, null, 2)}\n`)
console.log(`đã ghi ${out}`)
