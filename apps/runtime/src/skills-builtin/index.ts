import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface BuiltinSkill { name: string; description: string; body: string }

const DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'office')

function parse(file: string): BuiltinSkill {
  const m = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(readFileSync(join(DIR, file), 'utf8'))
  if (!m) throw new Error(`skill có sẵn ${file} thiếu frontmatter`)
  const meta = (k: string) => new RegExp(`^${k}: (.+)$`, 'm').exec(m[1]!)?.[1]?.trim()
  const name = meta('name'), description = meta('description')
  if (!name || !description) throw new Error(`skill có sẵn ${file} thiếu name hoặc description`)
  return { name, description, body: `${m[2]!.trimEnd()}\n` }
}

/** Skill Office có sẵn (chỉnh từ dsh-skill-office, MIT), đọc từ các tệp .md lúc khởi động; mọi bot đều thấy. */
export const BUILTIN_SKILLS: BuiltinSkill[] = readdirSync(DIR).filter((f) => f.endsWith('.md')).map(parse).sort((a, b) => (a.name < b.name ? -1 : 1))
