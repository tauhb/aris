import { gzipSync } from 'node:zlib'

export interface TarSpec { path: string; text?: string; data?: Buffer; type?: 'file' | 'dir' | 'symlink' | 'hardlink'; target?: string; /** Đường dẫn dài hơn 100 byte: pax (mặc định, như GitHub) hay GNU `L`. */ long?: 'pax' | 'gnu' }

const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)])
function header(name: string, size: number, type: string, link = ''): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116)
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
  h.write('00000000000\0', 136)
  h.write('        ', 148)
  h.write(type, 156)
  h.write(link, 157, 100, 'utf8')
  h.write('ustar\0', 257); h.write('00', 263)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return h
}
function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  let len = Buffer.byteLength(body) + 1
  while (Buffer.byteLength(`${len}${body}`) !== len) len++
  return Buffer.from(`${len}${body}`)
}

/** Dựng tarball .tar.gz như GitHub (đường dẫn dài dùng pax header). Chỉ cho test: không có checksum hay quyền thật. */
export function makeTarGz(entries: TarSpec[]): Buffer {
  const parts: Buffer[] = []
  for (const e of entries) {
    if (Buffer.byteLength(e.path) > 100) {
      if (e.long === 'gnu') { const n = Buffer.from(`${e.path}\0`, 'utf8'); parts.push(header('././@LongLink', n.length, 'L'), pad(n)) }
      else { const rec = paxRecord('path', e.path); parts.push(header('PaxHeader', rec.length, 'x'), pad(rec)) }
    }
    const type = e.type === 'dir' ? '5' : e.type === 'symlink' ? '2' : e.type === 'hardlink' ? '1' : '0'
    const data = type === '0' ? (e.data ?? Buffer.from(e.text ?? '', 'utf8')) : Buffer.alloc(0)
    parts.push(header(e.path.slice(0, 100), data.length, type, e.target ?? ''))
    if (data.length) parts.push(pad(data))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}
