// release-e2e.sh: thêm một migration hỏng vào image thử, để kiểm nâng cấp dừng đúng chỗ.
import { readFileSync, writeFileSync } from 'node:fs'

const dir = '/app/packages/db/drizzle'
const journal = JSON.parse(readFileSync(`${dir}/meta/_journal.json`, 'utf8'))
const last = journal.entries.at(-1)
journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag: '9999_bad' })
writeFileSync(`${dir}/meta/_journal.json`, JSON.stringify(journal))
writeFileSync(`${dir}/9999_bad.sql`, 'create table half_done (id int);\n--> statement-breakpoint\nselect no_such_function();\n')
