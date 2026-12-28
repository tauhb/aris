// Dựng thư mục của runner. Chỉ import node:* và dùng cú pháp xoá được kiểu: khi runner chạy bằng uid riêng, tệp này được chạy thẳng bằng `node` dưới uid đó.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface RunnerFiles { root: string; bridgeDir: string; patch: string }

/** Dựng lại profile aris-runner từ nguồn. Runner ghi được thư mục này nên không tin gì còn sót từ lần trước, và không chạy trình cài gói nào trong đó. */
export function writeRunnerFiles({ root, bridgeDir, patch }: RunnerFiles): void {
  const dshHome = join(root, 'dsh-home'), profileDir = join(dshHome, 'profiles', 'aris-runner')
  // cordis.patch.yml ở dsh-home đè lên patch của profile: bản runner tự đặt có thể bật lại tool đã tắt.
  for (const p of [profileDir, join(dshHome, 'cordis.patch.yml')]) rmSync(p, { recursive: true, force: true })
  for (const d of [join(profileDir, 'node_modules', '@aris'), ...['home', 'workspace', 'tmp'].map((n) => join(root, n))]) mkdirSync(d, { recursive: true, mode: 0o700 })
  cpSync(bridgeDir, join(profileDir, 'node_modules', '@aris', 'bridge'), { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'aris-runner-profile', private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@aris/bridge'] } } }, null, 2))
  writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
}

if (import.meta.main) writeRunnerFiles(JSON.parse(readFileSync(0, 'utf8')))
