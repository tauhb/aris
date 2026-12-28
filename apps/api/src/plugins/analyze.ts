import { createHash } from 'node:crypto'
import { normalizeSkillName, parseFrontmatter, SKILL_LIMITS } from '@aris/db'
import { PluginSourceError } from './github.ts'

export interface PluginSkill { path: string; name: string; description: string; body: string; hash: string; renamedFrom?: string }
export interface PluginMcp { path: string; name: string; url: string; transport: 'http' | 'sse' }
export interface PluginSkipped { path: string; reason: string }
export type PluginAnalysis =
  | { kind: 'marketplace'; plugins: Array<{ name: string; description: string; pick: string | null; reason: string | null }> }
  | { kind: 'plugin'; root: string; name: string; version: string; description: string; skills: PluginSkill[]; mcp: PluginMcp[]; skipped: PluginSkipped[] }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const json = (s: string | undefined): unknown => { if (s === undefined) return undefined; try { return JSON.parse(s) as unknown } catch { return undefined } }
const join = (...p: string[]) => p.filter(Boolean).join('/')
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s)
/** Tệp cấu hình (plugin.json, .mcp.json, marketplace.json) lớn hơn mức này thì không đọc, ghi vào danh sách bỏ qua. */
export const MANIFEST_MAX_BYTES = 1024 * 1024
const MANIFEST_TOO_BIG = 'Tệp cấu hình quá 1 MB'

/** `<plugin>-<tên>` (cắt 64), còn trùng thì `-2`, `-3`… (R12). */
export function prefixedName(plugin: string, name: string, used: Set<string>): string {
  const base = cut(`${plugin}-${name}`, SKILL_LIMITS.name).replace(/-+$/, '')
  let out = base
  for (let i = 2; used.has(out); i++) out = `${cut(base, SKILL_LIMITS.name - String(i).length - 1).replace(/-+$/, '')}-${i}`
  return out
}

/** Đường dẫn trong marketplace (./plugins/x) thành đường dẫn tương đối từ gốc; ngoài repo hay có `..`: null. */
function localPath(source: unknown, root: string): string | null {
  const s = str(source)
  if (!s || !s.startsWith('./') && s !== '.') return null
  const parts = s.replace(/^\.\/?/, '').split('/').filter(Boolean)
  if (parts.some((x) => x === '..' || x === '.')) return null
  return join(root, ...parts)
}

/**
 * Phân tích plugin đã tải (chỉ chữ của .md và .json, không chạy gì). Bảng của spec §C: plugin.json (tên, phiên bản, mô tả), skills/<thư mục>/SKILL.md,
 * commands/*.md, .mcp.json server http/sse; MCP stdio, agents/, hooks/, tệp khác bỏ qua kèm lý do; marketplace.json thì trả danh sách để chọn.
 * `taken`: tên skill đã có của người cài (hay của công ty khi cài cho công ty); trùng thì thêm tiền tố `<tên-plugin>-`.
 */
export function analyzePlugin(p: { files: Map<string, string>; others: string[]; symlinks: string[]; root: string; repoName: string; taken: Set<string>; pick?: string | null }): PluginAnalysis {
  let root = p.root.replace(/^\/+|\/+$/g, '')
  const big: PluginSkipped[] = []
  /** Đọc JSON cấu hình; quá 1 MB thì bỏ qua kèm lý do (một lần mỗi tệp). */
  const manifestJson = (path: string): unknown => {
    const text = p.files.get(path)
    if (text === undefined) return undefined
    if (Buffer.byteLength(text, 'utf8') > MANIFEST_MAX_BYTES) { if (!big.some((b) => b.path === path)) big.push({ path, reason: MANIFEST_TOO_BIG }); return undefined }
    return json(text)
  }
  const market = manifestJson(join(root, '.claude-plugin/marketplace.json'))
  if (isObj(market) && Array.isArray(market.plugins)) {
    const plugins = market.plugins.filter(isObj).map((x) => {
      const pick = localPath(x.source, root)
      return { name: cut(str(x.name), 100) || 'plugin', description: cut(str(x.description), 300), pick, reason: pick === null ? 'Nguồn ngoài repo, chưa hỗ trợ' : null }
    })
    if (p.pick === undefined || p.pick === null) return { kind: 'marketplace', plugins }
    const hit = plugins.find((x) => x.pick !== null && x.pick === p.pick)
    if (!hit) throw new PluginSourceError('Plugin chọn không có trong marketplace')
    root = hit.pick!
  }
  const under = (f: string) => (root ? f.startsWith(`${root}/`) : true)
  const rel = (f: string) => (root ? f.slice(root.length + 1) : f)
  const manifestPath = p.files.has(join(root, '.claude-plugin/plugin.json')) ? join(root, '.claude-plugin/plugin.json') : join(root, 'plugin.json')
  const manifest = manifestJson(manifestPath)
  const m = isObj(manifest) ? manifest : {}
  const name = normalizeSkillName(str(m.name)) || normalizeSkillName(p.repoName) || 'plugin'
  const used = new Set<string>()
  const skills: PluginSkill[] = [], mcp: PluginMcp[] = [], skipped: PluginSkipped[] = big
  const consumed = new Set<string>([join(root, '.claude-plugin/plugin.json'), join(root, 'plugin.json'), join(root, '.mcp.json'), join(root, '.claude-plugin/marketplace.json')])

  const addSkill = (path: string, rawName: string, text: string) => {
    consumed.add(path)
    const fm = parseFrontmatter(text)
    const original = normalizeSkillName(fm.name ?? '') || normalizeSkillName(rawName) || 'skill'
    if (!fm.body) { skipped.push({ path: original, reason: 'Thân trống' }); return }
    if (fm.body.length > SKILL_LIMITS.body) { skipped.push({ path: original, reason: 'Thân quá 20.000 ký tự' }); return }
    const description = cut(fm.description ?? '', SKILL_LIMITS.description)
    const clash = p.taken.has(original) || used.has(original)
    const finalName = clash ? prefixedName(name, original, new Set([...p.taken, ...used])) : original
    used.add(finalName)
    const hash = createHash('sha256').update(`${original}\n${description}\n${fm.body}`).digest('hex')
    skills.push({ path, name: finalName, description, body: fm.body, hash, ...(clash ? { renamedFrom: original } : {}) })
  }
  const files = [...p.files.keys()].filter(under).sort()
  for (const f of files) { const r = /^skills\/([^/]+)\/SKILL\.md$/.exec(rel(f)); if (r) addSkill(f, r[1]!, p.files.get(f)!) }
  for (const f of files) { const r = /^commands\/(.+)\.md$/.exec(rel(f)); if (r) addSkill(f, r[1]!.replaceAll('/', '-'), p.files.get(f)!) }

  // Gộp bằng spread (tạo thuộc tính riêng), không Object.assign: khoá `__proto__` trong JSON không đổi được prototype.
  const mcpFile = manifestJson(join(root, '.mcp.json'))
  const servers: Obj = { ...(isObj(m.mcpServers) ? m.mcpServers : {}), ...(isObj(mcpFile) ? (isObj(mcpFile.mcpServers) ? mcpFile.mcpServers : mcpFile) : {}) }
  for (const [key, cfg] of Object.entries(servers)) {
    if (!isObj(cfg)) continue
    if (cfg.command !== undefined) { skipped.push({ path: key, reason: 'MCP stdio' }); continue }
    // Thiếu `type` coi là http (như Claude Code); có mà không phải http/sse (ví dụ `ws`) thì bỏ qua.
    if (cfg.type !== undefined && cfg.type !== 'http' && cfg.type !== 'sse') { skipped.push({ path: key, reason: 'Kiểu MCP chưa hỗ trợ' }); continue }
    const transport = cfg.type === 'sse' ? 'sse' : 'http'
    const url = str(cfg.url)
    if (!url) { skipped.push({ path: key, reason: 'Thiếu địa chỉ MCP' }); continue }
    if (url.includes('${')) { skipped.push({ path: key, reason: 'Địa chỉ dùng biến môi trường' }); continue }
    // `headers` có mặt dưới mọi dạng (kể cả {} hay chuỗi) đều coi là cần header riêng.
    if (cfg.headers !== undefined) { skipped.push({ path: key, reason: 'Cần header riêng' }); continue }
    if (!url.startsWith('https://')) { skipped.push({ path: key, reason: 'Chỉ nhận MCP https' }); continue }
    mcp.push({ path: `.mcp.json#${key}`, name: key, url, transport })
  }
  const all = [...files, ...p.others.filter(under)]
  if (all.some((f) => rel(f).startsWith('agents/'))) skipped.push({ path: 'agents', reason: 'Agent' })
  if (all.some((f) => rel(f).startsWith('hooks/')) || m.hooks !== undefined) skipped.push({ path: 'hooks', reason: 'Hook' })
  for (const s of p.symlinks.filter(under)) skipped.push({ path: rel(s), reason: 'Symlink, không theo' })
  const rest = all.filter((f) => !consumed.has(f) && !rel(f).startsWith('agents/') && !rel(f).startsWith('hooks/')).length
  if (rest) skipped.push({ path: `${rest} tệp khác`, reason: 'Không phải skill hay MCP' })
  return { kind: 'plugin', root, name, version: cut(str(m.version), 40), description: cut(str(m.description), 300), skills, mcp, skipped }
}
