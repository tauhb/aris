// Dựng bộ icon app/PWA từ public/brand/aris-mark.svg. Tự vẽ bằng Node (không cần trình duyệt), chỉ đọc đúng
// các hình có trong dấu này: <rect>, <ellipse> xoay, <path> (M C S H V Z tuyệt đối) và một clipPath.
// Chạy: node apps/web/scripts/gen-app-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const out = (name) => new URL(`../public/${name}`, import.meta.url)
const svg = readFileSync(out('brand/aris-mark.svg'), 'utf8')
const attr = (tag, name) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]
const rgb = (hex) => {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1)
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
}

/** Đường <path> thành đa giác. */
function polygon(d) {
  const points = []
  let x = 0, y = 0, cx = 0, cy = 0
  for (const [, cmd, rest] of d.matchAll(/([MCSHVZ])([^MCSHVZ]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number)
    const step = { M: 2, C: 6, S: 4, H: 1, V: 1, Z: 0 }[cmd]
    for (let i = 0; i < n.length; i += step) {
      if (cmd === 'C' || cmd === 'S') {
        const [x1, y1] = cmd === 'C' ? [n[i], n[i + 1]] : [2 * x - cx, 2 * y - cy]
        const [x2, y2, x3, y3] = n.slice(i + step - 4, i + step)
        for (let k = 1; k <= 64; k++) {
          const t = k / 64, u = 1 - t
          points.push([u ** 3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3, u ** 3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3])
        }
        cx = x2; cy = y2; x = x3; y = y3
      } else {
        if (cmd === 'H') x = n[i]
        else if (cmd === 'V') y = n[i]
        else [x, y] = [n[i], n[i + 1]]
        points.push([x, y])
      }
    }
  }
  return points
}
function inside(points, px, py) {
  let hit = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[i], [bx, by] = points[j]
    if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) hit = !hit
  }
  return hit
}

const clip = polygon(attr(/<clipPath[^>]*><path [^>]*>/.exec(svg)[0], 'd'))
// Hình theo đúng thứ tự vẽ, bỏ đường cắt; mỗi hình là (x, y) => có chứa điểm không.
const shapes = []
for (const [tag, kind] of svg.slice(svg.indexOf('</defs>')).matchAll(/<(rect|path|ellipse)\b[^>]*>/g)) {
  if (kind === 'rect') {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => Number(attr(tag, k)))
    shapes.push({ color: rgb(attr(tag, 'fill')), clipped: true, has: (px, py) => px >= x && px < x + w && py >= y && py < y + h })
  } else if (kind === 'path') {
    const p = polygon(attr(tag, 'd'))
    shapes.push({ color: rgb(attr(tag, 'fill')), clipped: true, has: (px, py) => inside(p, px, py) })
  } else {
    const [cx, cy, rx, ry] = ['cx', 'cy', 'rx', 'ry'].map((k) => Number(attr(tag, k)))
    const [deg, ox, oy] = /rotate\(([^)]*)\)/.exec(tag)[1].split(' ').map(Number)
    const cos = Math.cos((-deg * Math.PI) / 180), sin = Math.sin((-deg * Math.PI) / 180)
    shapes.push({ color: rgb('#ffffff'), has: (px, py) => {
      const qx = ox + (px - ox) * cos - (py - oy) * sin, qy = oy + (px - ox) * sin + (py - oy) * cos
      return ((qx - cx) / rx) ** 2 + ((qy - cy) / ry) ** 2 <= 1
    } })
  }
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  let c = 0xffffffff
  for (const b of body) c = CRC[(c ^ b) & 255] ^ (c >>> 8)
  const head = Buffer.alloc(4), tail = Buffer.alloc(4)
  head.writeUInt32BE(data.length); tail.writeUInt32BE((c ^ 0xffffffff) >>> 0)
  return Buffer.concat([head, body, tail])
}

/** Vẽ dấu (viewBox 64) ở giữa ảnh cạnh `size`, chiếm `scale` phần cạnh; khử răng cưa 4×4 điểm mỗi ô. */
function png(size, background, scale) {
  const unit = (size * scale) / 64, pad = (size - size * scale) / 2, bg = background ? rgb(background) : null
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0]
      let hits = 0
      for (let s = 0; s < 16; s++) {
        const px = (x + ((s % 4) + 0.5) / 4 - pad) / unit, py = (y + (Math.floor(s / 4) + 0.5) / 4 - pad) / unit
        const cut = inside(clip, px, py)
        const color = shapes.findLast((shape) => (cut || !shape.clipped) && shape.has(px, py))?.color ?? bg
        if (!color) continue
        hits++
        for (let k = 0; k < 3; k++) sum[k] += color[k]
      }
      const at = y * (size * 4 + 1) + 1 + x * 4
      if (hits) for (let k = 0; k < 3; k++) raw[at + k] = Math.round(sum[k] / hits)
      raw[at + 3] = Math.round((hits / 16) * 255)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// [tệp, cạnh, nền (null = trong suốt), phần cạnh mà dấu chiếm]
for (const [name, size, background, scale] of [
  ['icon-192.png', 192, null, 1],
  ['icon-512.png', 512, null, 1],
  ['icon-maskable-512.png', 512, '#d9e8e5', 0.72], // vùng an toàn của maskable là hình tròn 80%
  ['apple-touch-icon.png', 180, '#d9e8e5', 0.82], // iOS không nhận nền trong suốt
]) {
  writeFileSync(out(name), png(size, background, scale))
  console.log(name, size)
}
