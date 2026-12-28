// Sinh src/lib/mascots.ts từ design/screens/mascots.js (bộ linh vật của aris-agent).
import { readFileSync, writeFileSync } from 'node:fs'
const src = readFileSync(new URL('../../../design/screens/mascots.js', import.meta.url), 'utf8')
const window = {}
new Function('window', src)(window)
const rows = window.MASCOTS.map(({ id, shape, role, color, body }) => ({ id, shape, role, color, body }))
writeFileSync(new URL('../src/lib/mascots.ts', import.meta.url),
  `// Tệp sinh bởi scripts/gen-mascots.mjs từ design/screens/mascots.js. Đừng sửa tay.\n` +
  `export interface MascotDef { id: string; shape: string; role: string; color: string; body: string }\n` +
  `export const MASCOTS: ReadonlyArray<MascotDef> = ${JSON.stringify(rows, null, 2)}\n`)
console.log(`đã sinh ${rows.length} linh vật`)
