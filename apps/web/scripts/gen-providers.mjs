// Sinh logo provider model từ @lobehub/icons-static-svg (MIT) cho web (TS) và bản vẽ (JS).
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkgDir = dirname(require.resolve('@lobehub/icons-static-svg/package.json'))
const version = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version

// id, tên hiển thị, file icon, host nhận diện (khớp đuôi tên miền), cổng mặc định của server tự host, URL mặc định, model gợi ý.
const LIST = [
  ['deepseek', 'DeepSeek', 'deepseek-color', ['api.deepseek.com'], [], 'https://api.deepseek.com/v1', ['deepseek-flash', 'deepseek-v4-pro']],
  ['openrouter', 'OpenRouter', 'openrouter', ['openrouter.ai'], [], 'https://openrouter.ai/api/v1', []],
  ['openai', 'OpenAI', 'openai', ['api.openai.com'], [], 'https://api.openai.com/v1', []],
  ['chatgpt', 'ChatGPT', 'openai', ['chatgpt.com'], [], 'https://chatgpt.com/backend-api/codex', []],
  ['anthropic', 'Anthropic', 'claude-color', ['api.anthropic.com'], [], 'https://api.anthropic.com/v1', []],
  ['gemini', 'Google Gemini', 'gemini-color', ['generativelanguage.googleapis.com'], [], 'https://generativelanguage.googleapis.com/v1beta/openai', []],
  ['qwen', 'Qwen (Alibaba)', 'qwen-color', ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'], [], 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', []],
  ['kimi', 'Moonshot (Kimi)', 'kimi-color', ['api.moonshot.ai', 'api.moonshot.cn'], [], 'https://api.moonshot.ai/v1', []],
  ['zhipu', 'Zhipu (GLM)', 'zhipu-color', ['open.bigmodel.cn', 'api.z.ai'], [], 'https://api.z.ai/api/paas/v4', []],
  ['mistral', 'Mistral', 'mistral-color', ['api.mistral.ai'], [], 'https://api.mistral.ai/v1', []],
  ['groq', 'Groq', 'groq', ['api.groq.com'], [], 'https://api.groq.com/openai/v1', []],
  ['xai', 'xAI', 'xai', ['api.x.ai'], [], 'https://api.x.ai/v1', []],
  ['together', 'Together AI', 'together-color', ['api.together.xyz'], [], 'https://api.together.xyz/v1', []],
  ['fireworks', 'Fireworks', 'fireworks-color', ['api.fireworks.ai'], [], 'https://api.fireworks.ai/inference/v1', []],
  ['azure', 'Azure OpenAI', 'azure-color', ['openai.azure.com'], [], '', []],
  ['ollama', 'Ollama', 'ollama', [], [11434], 'http://localhost:11434/v1', []],
  ['lmstudio', 'LM Studio', 'lmstudio', [], [1234], 'http://localhost:1234/v1', []],
  ['meta', 'Meta Muse', 'metaai-color', ['api.meta.ai'], [], 'https://api.meta.ai/v1', ['muse-spark-1.1']],
  // Gói cước dùng khoá riêng, địa chỉ đã thử 05/11/2026. Không gợi ý sẵn model: tên thật mỗi gói một khác, nút Kiểm tra lấy đúng danh sách theo khoá.
  // Hàng thứ tám là phần đầu đường dẫn, để phân biệt với API thường cùng tên miền.
  ['glm-plan', 'GLM Coding Plan', 'zhipu-color', ['api.z.ai', 'open.bigmodel.cn'], [], 'https://api.z.ai/api/coding/paas/v4', [], '/api/coding/'],
  ['kimi-plan', 'Kimi Code', 'kimi-color', ['api.kimi.com'], [], 'https://api.kimi.com/coding/v1', [], '/coding/'],
  ['minimax-plan', 'MiniMax Token Plan', 'minimax-color', ['api.minimax.io', 'api.minimaxi.com'], [], 'https://api.minimax.io/v1', [], '/'],
  ['bailian-plan', 'Aliyun Bailian Coding Plan', 'bailian-color', ['coding.dashscope.aliyuncs.com'], [], 'https://coding.dashscope.aliyuncs.com/v1', [], '/'],
  ['volcengine-plan', 'Volcengine Coding Plan', 'volcengine-color', ['ark.cn-beijing.volces.com'], [], 'https://ark.cn-beijing.volces.com/api/coding/v3', [], '/api/coding/'],
  ['opencode-plan', 'OpenCode Go', 'opencode', ['opencode.ai'], [], 'https://opencode.ai/zen/go/v1', [], '/zen/go/'],
  // Gói đăng nhập qua server: chỉ cần tên và logo, địa chỉ do API giữ.
  ['supergrok', 'SuperGrok', 'grok', [], [], '', []],
  ['copilot', 'GitHub Copilot', 'githubcopilot', [], [], '', []],
]

const clean = (svg) => svg
  .replace(/<title>.*?<\/title>/s, '')
  .replace(/\s(height|width|style)="[^"]*"/g, '')
  .replace('<svg ', '<svg aria-hidden="true" ')
  // Nét trắng cố định biến mất trên giao diện sáng (chữ K của Kimi): đổi theo màu chữ.
  .replace(/fill="(#fff(fff)?|white)"/gi, 'fill="currentColor"')

const rows = LIST.map(([id, label, file, hosts, ports, baseUrl, suggested, planPath]) => ({ id, label, hosts, ports, baseUrl, suggested, ...(planPath ? { planPath } : {}), svg: clean(readFileSync(join(pkgDir, 'icons', `${file}.svg`), 'utf8')) }))
const head = `// File sinh tự động bởi scripts/gen-providers.mjs, đừng sửa tay.\n// Logo provider lấy từ @lobehub/icons-static-svg ${version} (giấy phép MIT, https://github.com/lobehub/lobe-icons).\n`

writeFileSync(new URL('../src/lib/providers.gen.ts', import.meta.url),
  `${head}export interface ProviderDef { id: string; label: string; hosts: string[]; ports: number[]; baseUrl: string; suggested: string[]; /** Gói cước dùng khoá riêng: phần đầu đường dẫn phân biệt với API thường cùng tên miền. */ planPath?: string; svg: string }\nexport const PROVIDERS: ProviderDef[] = ${JSON.stringify(rows, null, 2)}\n`)
writeFileSync(new URL('../../../design/screens/providers.js', import.meta.url), `${head}window.PROVIDERS = ${JSON.stringify(rows)}\n`)
console.log(`${rows.length} provider`)
