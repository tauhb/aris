import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../../..')

export async function ensureComposeDb(): Promise<{ ownerUrl: string; appUrl: string }> {
  execFileSync('docker', ['compose', '-f', resolve(ROOT, 'compose.yaml'), 'up', '-d', '--wait', 'postgres'], { stdio: 'inherit' })
  return {
    ownerUrl: 'postgres://postgres:aris@127.0.0.1:5442/aris',
    appUrl: 'postgres://aris_app:aris_app@127.0.0.1:5442/aris',
  }
}
