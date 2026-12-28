// apps/runtime/src/kb/extract-office.ts
// XLSX, PPTX, CSV đọc thẳng (không dùng gói xlsx trên npm). Giải nén có trần dung lượng để chống zip bomb.
import { KB_LIMITS } from '@aris/contracts'
import { Inflate, strFromU8, unzipSync } from 'fflate'
import type { Section } from './extract.ts'

export class ZipBombError extends Error {}

/** Nhường vòng lặp sự kiện và kiểm tra huỷ/quá giờ (ném lỗi nếu quá giờ). Chỉ là hợp tác: không cắt được một bước đồng bộ đơn lẻ;
 *  cô lập hoàn toàn bằng worker_threads để dành cho đợt sau. */
export type Tick = () => Promise<void>
const EVERY = 1000

const STEP = 16 * 1024

/** Giải nén thật từng mục (đọc thư mục trung tâm, bơm 16 KB nén mỗi lần) và đếm số byte ra, không tin dung lượng khai báo ở header:
 *  quá trần tổng `KB_LIMITS.unzipBytes` thì ném ZipBombError. Mỗi bước 16 KB nén ra tối đa khoảng 16 MB nên bộ nhớ không phình.
 *  Gọi trước khi đưa tệp cho mammoth (jszip giải nén không trần) và trước khi đọc XLSX/PPTX. Zip64 hoặc kiểu nén lạ: coi là hỏng.
 *  jszip không tin số mục ở EOCD mà đọc mọi bản ghi thư mục trung tâm liền nhau: ở đây cũng đi hết các bản ghi, rồi đòi thư mục
 *  bắt đầu đúng offset khai báo, kết thúc đúng ở EOCD, đúng cỡ khai báo và đúng số mục khai báo; lệch là tệp hỏng. */
export function assertInflatedWithin(data: Buffer, cap = KB_LIMITS.unzipBytes): void {
  let eocd = -1
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65_535); i--) if (data.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('không phải zip')
  const onDisk = data.readUInt16LE(eocd + 8), count = data.readUInt16LE(eocd + 10)
  const cdSize = data.readUInt32LE(eocd + 12), cdStart = data.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdStart === 0xffffffff || cdSize === 0xffffffff) throw new Error('zip64 chưa hỗ trợ')
  if (onDisk !== count || cdStart + cdSize !== eocd) throw new Error('thư mục zip hỏng: offset hay cỡ không khớp')
  const entries: Array<{ method: number; csize: number; local: number }> = []
  let p = cdStart
  while (p + 46 <= eocd && data.readUInt32LE(p) === 0x02014b50) {
    entries.push({ method: data.readUInt16LE(p + 10), csize: data.readUInt32LE(p + 20), local: data.readUInt32LE(p + 42) })
    p += 46 + data.readUInt16LE(p + 28) + data.readUInt16LE(p + 30) + data.readUInt16LE(p + 32)
  }
  if (p !== eocd || entries.length !== count) throw new Error('thư mục zip hỏng: số mục không khớp')
  let total = 0
  for (const { method, csize, local } of entries) {
    if (csize === 0xffffffff || local === 0xffffffff) throw new Error('zip64 chưa hỗ trợ')
    if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw new Error('header zip hỏng')
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    const body = data.subarray(start, start + csize)
    if (method === 0) { total += body.length } else if (method === 8) {
      const inf = new Inflate((chunk) => { total += chunk.length; if (total > cap) throw new ZipBombError() })
      for (let o = 0; o < body.length; o += STEP) inf.push(body.subarray(o, o + STEP), o + STEP >= body.length)
      if (!body.length) inf.push(new Uint8Array(0), true)
    } else throw new Error('kiểu nén zip lạ')
    if (total > cap) throw new ZipBombError()
  }
}

export function unzipLimited(data: Buffer, want: (name: string) => boolean): Record<string, string> {
  assertInflatedWithin(data)
  let total = 0
  const files = unzipSync(new Uint8Array(data), {
    filter: (f) => {
      total += f.originalSize
      if (total > KB_LIMITS.unzipBytes) throw new ZipBombError()
      return want(f.name)
    },
  })
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]))
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&')
const texts = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => decode(m[1]!))

/** Bảng thành các phần 50 dòng, mỗi dòng "Cột: giá trị; …" theo dòng tiêu đề đầu tiên. */
export async function tableSections(rows: string[][], sheet: string | undefined, tick: Tick): Promise<Section[]> {
  const clean: string[][] = []
  for (let i = 0; i < rows.length; i++) {
    if (i % EVERY === 0) await tick()
    const r = rows[i]!.map((c) => c.trim())
    if (r.some(Boolean)) clean.push(r)
  }
  if (!clean.length) return []
  const [head, ...body] = clean
  const lines: string[] = []
  const src = body.length ? body : [head!]
  for (let i = 0; i < src.length; i++) {
    if (i % EVERY === 0) await tick()
    const r = src[i]!
    lines.push(body.length ? r.map((v, j) => (v ? `${head![j] || `Cột ${j + 1}`}: ${v}` : '')).filter(Boolean).join('; ') : r.filter(Boolean).join('; '))
  }
  const out: Section[] = []
  for (let i = 0; i < lines.length; i += KB_LIMITS.sheetRows) out.push({ text: lines.slice(i, i + KB_LIMITS.sheetRows).join('\n'), loc: sheet ? { sheet } : {}, kind: 'table' })
  return out
}

const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1 }

export async function xlsxSections(data: Buffer, tick: Tick): Promise<Section[]> {
  const f = unzipLimited(data, (n) => n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || n === 'xl/sharedStrings.xml' || n.startsWith('xl/worksheets/sheet'))
  if (!f['xl/workbook.xml']) throw new Error('không phải xlsx')
  const shared = (f['xl/sharedStrings.xml'] ?? '').split('</si>').slice(0, -1).map((si) => texts(si, 't').join(''))
  const rels = new Map([...(f['xl/_rels/workbook.xml.rels'] ?? '').matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1]!, m[2]!.replace(/^\/?xl\//, '')]))
  const out: Section[] = []
  for (const m of f['xl/workbook.xml'].matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    await tick()
    const xml = f[`xl/${rels.get(m[2]!) ?? ''}`]
    if (!xml) continue
    const rows: string[][] = []
    let n = 0
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (++n % EVERY === 0) await tick()
      const row: string[] = []
      for (const c of r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]!, inner = c[2] ?? ''
        const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1]
        const type = /t="([^"]+)"/.exec(attrs)?.[1]
        const v = texts(inner, 'v')[0] ?? ''
        const val = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? texts(inner, 't').join('') : v
        row[ref ? colIndex(ref) : row.length] = val
      }
      rows.push(Array.from(row, (x) => x ?? ''))
    }
    out.push(...(await tableSections(rows, decode(m[1]!), tick)))
  }
  return out
}

export async function pptxSections(data: Buffer, tick: Tick): Promise<Section[]> {
  const f = unzipLimited(data, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
  const names = Object.keys(f).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
  const out: Section[] = []
  for (const n of names) {
    await tick()
    const paras = f[n]!.split('</a:p>').map((p) => texts(p, 'a:t').join('')).filter((t) => t.trim())
    if (paras.length) out.push({ text: paras.join('\n'), loc: { slide: Number(/(\d+)\.xml$/.exec(n)![1]) }, kind: 'prose' })
  }
  return out
}

export async function parseCsv(text: string, tick: Tick): Promise<string[][]> {
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    if (i % 100_000 === 0) await tick()
    const ch = text[i]!
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') q = false; else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}
