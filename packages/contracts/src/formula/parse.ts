import { varsIn, type VarRef } from '../varrefs.ts'
import { foldFn, isKnownFn, suggestFn } from './names.ts'

export { foldFn }

export type BinOp = '+' | '-' | '*' | '/' | '%' | '^' | '&' | '=' | '<>' | '<' | '<=' | '>' | '>='
export type Node =
  | { t: 'num'; v: number; at: number } | { t: 'str'; v: string; at: number } | { t: 'bool'; v: boolean; at: number }
  | { t: 'var'; ref: VarRef; at: number } | { t: 'field'; key: string; at: number }
  | { t: 'un'; op: '-'; a: Node; at: number } | { t: 'bin'; op: BinOp; a: Node; b: Node; at: number }
  | { t: 'call'; fn: string; args: Node[]; at: number }

export class FormulaError extends Error {
  constructor(message: string, public at: number) { super(message) }
}

export const FORMULA_LIMITS = { nodes: 500, depth: 32, ops: 10_000, text: 65_536, list: 1000, src: 2000 }

type Tok = { k: 'num' | 'str' | 'var' | 'field' | 'id' | 'op' | 'end'; v: string; at: number; ref?: VarRef }

const isDigit = (c: string) => c >= '0' && c <= '9'
const isMark = (c: string) => c >= '̀' && c <= 'ͯ'
const isIdStart = (c: string) => c === '_' || c.toLowerCase() !== c.toUpperCase() || isMark(c)
const isIdChar = (c: string) => isIdStart(c) || isDigit(c)

function lex(src: string, from: number): Tok[] {
  const out: Tok[] = []
  let i = from
  while (i < src.length) {
    const c = src[i]!
    if (/\s/.test(c)) { i++; continue }
    const at = i
    if (isDigit(c)) {
      while (i < src.length && isDigit(src[i]!)) i++
      if (src[i] === '.' && isDigit(src[i + 1] ?? '')) { i++; while (i < src.length && isDigit(src[i]!)) i++ }
      out.push({ k: 'num', v: src.slice(at, i), at })
    } else if (c === '"') {
      let s = ''
      i++
      for (;;) {
        if (i >= src.length) throw new FormulaError('Chuỗi chưa đóng nháy kép.', at)
        if (src[i] === '"') { if (src[i + 1] === '"') { s += '"'; i += 2; continue } i++; break }
        s += src[i++]
      }
      out.push({ k: 'str', v: s, at })
    } else if (c === '{' && src[i + 1] === '{') {
      const end = src.indexOf('}}', i)
      if (end < 0) throw new FormulaError('Biến chưa đóng }}.', at)
      const inner = src.slice(i + 2, end)
      if (inner.length > 300 || inner.includes('{') || inner.includes('}')) throw new FormulaError('Biến viết sai.', at)
      const raw = src.slice(i, end + 2)
      const vs = varsIn(raw)
      if (vs.length !== 1 || vs[0]!.raw !== raw) throw new FormulaError('Biến viết sai.', at)
      out.push({ k: 'var', v: raw, at, ref: vs[0]! })
      i = end + 2
    } else if (c === '[') {
      const end = src.indexOf(']', i)
      const key = end < 0 ? '' : src.slice(i + 1, end).trim()
      if (end < 0) throw new FormulaError('Thiếu dấu ] đóng.', at)
      if (!key) throw new FormulaError('Tên trường trong [ ] đang trống.', at)
      out.push({ k: 'field', v: key, at })
      i = end + 1
    } else if (isIdStart(c)) {
      while (i < src.length && isIdChar(src[i]!)) i++
      out.push({ k: 'id', v: src.slice(at, i), at })
    } else {
      const two = src.slice(i, i + 2)
      if (two === '<>' || two === '<=' || two === '>=') { out.push({ k: 'op', v: two, at }); i += 2 }
      else if ('+-*/%^&=<>();'.includes(c)) { out.push({ k: 'op', v: c, at }); i++ }
      else throw new FormulaError(`Ký tự lạ "${String.fromCodePoint(src.codePointAt(i)!)}".`, at)
    }
  }
  out.push({ k: 'end', v: '', at: src.length })
  return out
}

const CMP = new Set(['=', '<>', '<', '<=', '>', '>='])

export function parseFormula(src: string): Node {
  if (src.length > FORMULA_LIMITS.src) throw new FormulaError(`Công thức dài quá ${FORMULA_LIMITS.src} ký tự.`, FORMULA_LIMITS.src)
  let start = 0
  while (start < src.length && /\s/.test(src[start]!)) start++
  if (src[start] === '=') start++
  const toks = lex(src, start)
  let p = 0
  let nodes = 0
  let rec = 0
  const peek = () => toks[p]!
  const isOp = (v: string) => peek().k === 'op' && peek().v === v

  const mk = <T extends Node>(n: T): T => {
    if (++nodes > FORMULA_LIMITS.nodes) throw new FormulaError(`Công thức quá ${FORMULA_LIMITS.nodes} nút.`, n.at)
    return n
  }
  const enter = (at: number) => { if (++rec > FORMULA_LIMITS.depth) throw new FormulaError(`Công thức lồng quá ${FORMULA_LIMITS.depth} tầng.`, at) }
  const leave = () => { rec-- }

  function binLevel(ops: string[], next: () => Node): Node {
    let a = next()
    while (peek().k === 'op' && ops.includes(peek().v)) {
      const t = toks[p++]!
      const b = next()
      a = mk({ t: 'bin', op: t.v as BinOp, a, b, at: t.at })
    }
    return a
  }
  const cmp = (): Node => binLevel([...CMP], concat)
  const concat = (): Node => binLevel(['&'], add)
  const add = (): Node => binLevel(['+', '-'], mul)
  const mul = (): Node => binLevel(['*', '/', '%'], unary)
  function unary(): Node {
    if (isOp('-')) {
      const t = toks[p++]!
      enter(t.at)
      const a = unary()
      leave()
      return mk({ t: 'un', op: '-', a, at: t.at })
    }
    return pow()
  }
  function pow(): Node {
    const a = atom()
    if (isOp('^')) {
      const t = toks[p++]!
      enter(t.at)
      const b = unary()
      leave()
      return mk({ t: 'bin', op: '^', a, b, at: t.at })
    }
    return a
  }
  function atom(): Node {
    const t = toks[p]!
    switch (t.k) {
      case 'num': {
        p++
        const v = Number(t.v)
        if (!Number.isFinite(v)) throw new FormulaError('Số quá lớn.', t.at)
        return mk({ t: 'num', v, at: t.at })
      }
      case 'str': p++; return mk({ t: 'str', v: t.v, at: t.at })
      case 'var': p++; return mk({ t: 'var', ref: t.ref!, at: t.at })
      case 'field': p++; return mk({ t: 'field', key: t.v, at: t.at })
      case 'id': {
        p++
        const f = foldFn(t.v)
        if (isOp('(')) {
          if (!isKnownFn(f)) {
            const s = f === 'DUNG' || f === 'SAI' ? undefined : suggestFn(f)
            const shown = t.v.length > 40 ? `${t.v.slice(0, 40)}…` : t.v
            throw new FormulaError(`Hàm lạ "${shown}".${s ? ` Có phải ý anh là ${s}?` : ''}`, t.at)
          }
          p++
          enter(t.at)
          const args: Node[] = []
          if (!isOp(')')) {
            for (;;) {
              args.push(cmp())
              if (isOp(';')) { p++; continue }
              break
            }
          }
          if (!isOp(')')) throw new FormulaError('Thiếu dấu ) đóng hàm.', peek().at)
          p++
          leave()
          return mk({ t: 'call', fn: f, args, at: t.at })
        }
        if (f === 'DUNG') return mk({ t: 'bool', v: true, at: t.at })
        if (f === 'SAI') return mk({ t: 'bool', v: false, at: t.at })
        throw new FormulaError(`Chữ "${t.v}" không phải giá trị. Chữ phải đặt trong nháy kép, biến trong {{ }}.`, t.at)
      }
      case 'op':
        if (t.v === '(') {
          p++
          enter(t.at)
          const e = cmp()
          if (!isOp(')')) throw new FormulaError('Thiếu dấu ) đóng.', peek().at)
          p++
          leave()
          return e
        }
        throw new FormulaError(`Thiếu giá trị trước "${t.v}".`, t.at)
      default:
        throw new FormulaError('Công thức thiếu giá trị ở cuối.', t.at)
    }
  }

  if (peek().k === 'end') throw new FormulaError('Công thức trống.', peek().at)
  const root = cmp()
  if (peek().k !== 'end') throw new FormulaError(`Thừa "${peek().v}" sau công thức.`, peek().at)
  return root
}
