// Preload chạy sandbox: không require được tệp tương đối, nên gộp preload-api vào preload thành dist/preload.cjs.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dirname, '..', 'dist')
const tmp = join(dir, '.preload')
const api = readFileSync(join(tmp, 'preload-api.js'), 'utf8')
const pre = readFileSync(join(tmp, 'preload.js'), 'utf8')
const req = /require\("\.\/preload-api\.js"\)/
if (!req.test(pre)) throw new Error('build-preload: không thấy require("./preload-api.js") trong preload.js')
const out = `"use strict";\nconst __preloadApi = (() => { const module = { exports: {} }; const exports = module.exports;\n${api}\nreturn module.exports; })();\n${pre.replace(req, '__preloadApi')}`
writeFileSync(join(dir, 'preload.cjs'), out)
rmSync(tmp, { recursive: true, force: true })
