// Dựng biểu tượng app từ linh vật Aris (apps/web/src/lib/mascots.ts). Chạy: pnpm --filter @aris/desktop icons
// Vẽ bằng canvas trong Electron (không cần thư viện), icns bằng iconutil của macOS, ico ghép PNG bằng tay.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'

const root = join(import.meta.dirname, '..')
const out = join(root, 'build')
const src = readFileSync(join(root, '..', 'web', 'src', 'lib', 'mascots.ts'), 'utf8')
const entry = src.slice(src.indexOf('"id": "aris"'))
const body = JSON.parse(`"${entry.match(/"body": "((?:[^"\\]|\\.)*)"/)[1]}"`)
const [shape, eyes] = [...body.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])
const color = body.match(/fill="(#[0-9A-Fa-f]{6})"/)[1]

// Chạy trong trang: trả data URL PNG.
function draw({ kind, size, shape, eyes, color }) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')
  if (kind === 'icon') {
    // Lưới biểu tượng macOS: tấm trắng bo góc 824/1024, linh vật giữa tấm.
    const m = (size * 100) / 1024, w = size - 2 * m, r = w * 0.2237
    g.fillStyle = '#ffffff'
    g.beginPath()
    g.roundRect(m, m, w, w, r)
    g.fill()
    const k = (w * 0.66) / 100
    g.translate(m + (w - 100 * k) / 2, m + (w - 100 * k) / 2 + w * 0.01)
    g.scale(k, k)
    g.fillStyle = color
    g.fill(new Path2D(shape))
    g.strokeStyle = '#ffffff'
    g.lineWidth = 8
    g.lineCap = 'round'
    g.stroke(new Path2D(eyes))
  } else if (kind === 'tray') {
    // Ảnh mẫu thanh menu: đen trên nền trong, mắt khoét trong suốt.
    g.scale(size / 100, size / 100)
    g.fillStyle = '#000000'
    g.fill(new Path2D(shape))
    g.globalCompositeOperation = 'destination-out'
    g.lineWidth = 10
    g.lineCap = 'round'
    g.stroke(new Path2D(eyes))
  } else {
    g.fillStyle = '#ff3b30'
    g.beginPath()
    g.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2)
    g.fill()
  }
  return c.toDataURL('image/png')
}

function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pngs.length, 4)
  let off = head.length
  pngs.forEach(({ size, buf }, i) => {
    const p = 6 + 16 * i
    head.writeUInt8(size >= 256 ? 0 : size, p)
    head.writeUInt8(size >= 256 ? 0 : size, p + 1)
    head.writeUInt16LE(1, p + 4)
    head.writeUInt16LE(32, p + 6)
    head.writeUInt32LE(buf.length, p + 8)
    head.writeUInt32LE(off, p + 12)
    off += buf.length
  })
  return Buffer.concat([head, ...pngs.map((p) => p.buf)])
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false })
  await w.loadURL('about:blank')
  const png = async (kind, size) => {
    const url = await w.webContents.executeJavaScript(`(${draw.toString()})(${JSON.stringify({ kind, size, shape, eyes, color })})`)
    return Buffer.from(url.split(',')[1], 'base64')
  }
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'icon.png'), await png('icon', 1024))
  writeFileSync(join(out, 'tray-Template.png'), await png('tray', 16))
  writeFileSync(join(out, 'tray-Template@2x.png'), await png('tray', 32))
  writeFileSync(join(out, 'badge.png'), await png('badge', 16))

  const set = join(out, 'icon.iconset')
  rmSync(set, { recursive: true, force: true })
  mkdirSync(set)
  for (const s of [16, 32, 128, 256, 512]) {
    writeFileSync(join(set, `icon_${s}x${s}.png`), await png('icon', s))
    writeFileSync(join(set, `icon_${s}x${s}@2x.png`), await png('icon', s * 2))
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', join(out, 'icon.icns')])
  rmSync(set, { recursive: true, force: true })

  const sizes = [16, 24, 32, 48, 64, 128, 256]
  writeFileSync(join(out, 'icon.ico'), ico(await Promise.all(sizes.map(async (size) => ({ size, buf: await png('icon', size) })))))
  app.quit()
})
