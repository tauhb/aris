/** NC15b: giá có sẵn, USD / 1 triệu token (giọng: USD / 1.000 ký tự hoặc / phút). Admin công ty sửa và thêm ở bảng model_price. */
export interface ModelPrice { match: string[]; input: number; output: number; cacheRead?: number; cacheWrite?: number }
export interface VoicePrice { kind: string; perThousandChars?: number; perMinute?: number }

export const PRICES_AS_OF = '2026-11-25' // ngày lấy giá

export const BUILTIN_PRICES: ModelPrice[] = [
  // DeepSeek — https://api-docs.deepseek.com/quick_start/pricing
  // Lấy giá giờ cao điểm (thận trọng cho hạn mức). Giờ thấp điểm bằng một nửa: flash 0,003 / 0,15 / 0,6; v4-pro 0,022 / 0,66 / 1,98 (đệm / vào / ra).
  // Cao điểm: 01:00–04:00 và 06:00–10:00 UTC, thứ Hai–thứ Sáu, trừ ngày lễ Trung Quốc. Tên cũ deepseek-chat / deepseek-reasoner đã ngừng, không có giá.
  { match: ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'], input: 0.3, output: 1.2, cacheRead: 0.006 },
  { match: ['deepseek-v4-pro'], input: 1.32, output: 3.96, cacheRead: 0.044 },
  // Anthropic — https://platform.claude.com/docs/en/about-claude/pricing (cacheWrite = ghi đệm 5 phút; Haiku 5.5 lấy mức lời nhắc tới 100.000 token)
  { match: ['claude-fable-5-2'], input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  { match: ['claude-fable-5-1'], input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  { match: ['claude-fable-5'], input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  { match: ['claude-opus-5-5'], input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  { match: ['claude-opus-5'], input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: ['claude-opus-4-8'], input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: ['claude-opus-4-7'], input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: ['claude-opus-4-6'], input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: ['claude-opus-4-5'], input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: ['claude-sonnet-5-5'], input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  { match: ['claude-sonnet-5'], input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  { match: ['claude-sonnet-4-6'], input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: ['claude-sonnet-4-5'], input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: ['claude-haiku-5-5'], input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  { match: ['claude-haiku-4-5'], input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  // OpenAI — https://developers.openai.com/api/docs/pricing (mức chuẩn, ngữ cảnh ngắn)
  { match: ['gpt-6.2-astra'], input: 8, output: 40, cacheRead: 0.4 },
  { match: ['gpt-6.2-sol'], input: 2, output: 10, cacheRead: 0.1 },
  { match: ['gpt-6-astra'], input: 10, output: 50, cacheRead: 1 },
  { match: ['gpt-6.1-sol'], input: 2, output: 10, cacheRead: 0.1 },
  { match: ['gpt-6.1-terra'], input: 1, output: 5, cacheRead: 0.05 },
  { match: ['gpt-6-luna'], input: 0.1, output: 0.5, cacheRead: 0.01 },
  { match: ['gpt-6-sol'], input: 2, output: 10, cacheRead: 0.2 },
  { match: ['gpt-5.6-sol'], input: 4, output: 20, cacheRead: 0.4 },
  { match: ['gpt-5.6-terra'], input: 2, output: 12, cacheRead: 0.2 },
  { match: ['gpt-5.6-luna'], input: 0.2, output: 1.2, cacheRead: 0.02 },
  { match: ['gpt-5.5'], input: 5, output: 30, cacheRead: 0.5 },
  { match: ['gpt-5.4'], input: 2.5, output: 15, cacheRead: 0.25 },
  { match: ['gpt-5.4-mini'], input: 0.75, output: 4.5, cacheRead: 0.075 },
  { match: ['gpt-5.4-nano'], input: 0.2, output: 1.25, cacheRead: 0.02 },
  { match: ['gpt-5.2'], input: 1.75, output: 14, cacheRead: 0.175 },
  { match: ['gpt-5.1'], input: 1.25, output: 10, cacheRead: 0.125 },
  { match: ['gpt-5'], input: 1.25, output: 10, cacheRead: 0.125 },
  { match: ['gpt-5-mini'], input: 0.25, output: 2, cacheRead: 0.025 },
  { match: ['gpt-5-nano'], input: 0.05, output: 0.4, cacheRead: 0.005 },
  { match: ['gpt-4.1'], input: 2, output: 8, cacheRead: 0.5 },
  { match: ['gpt-4.1-mini'], input: 0.4, output: 1.6, cacheRead: 0.1 },
  { match: ['gpt-4o'], input: 2.5, output: 10, cacheRead: 1.25 },
  { match: ['gpt-4o-mini'], input: 0.15, output: 0.6, cacheRead: 0.075 },
  { match: ['o3'], input: 2, output: 8, cacheRead: 0.5 },
  { match: ['gpt-5.5-pro'], input: 30, output: 180 },
  { match: ['gpt-5.4-pro'], input: 30, output: 180 },
  { match: ['gpt-5.2-pro'], input: 21, output: 168 },
  { match: ['gpt-5-pro'], input: 15, output: 120 },
  { match: ['o3-pro'], input: 20, output: 80 },
  // Google Gemini — https://aistudio.google.com/docs/pricing (mức chuẩn, lời nhắc ≤ 200k). Lưu ý: gemini-4-carbon/argon tăng gấp đôi từ 2026-12-01; gemini-3.8-flash và 3.6-flash tăng gấp đôi từ 2027-01-01.
  { match: ['gemini-4-carbon'], input: 2, output: 10, cacheRead: 0.1 },
  { match: ['gemini-4-argon'], input: 2, output: 10, cacheRead: 0.1 },
  { match: ['gemini-4-neon'], input: 3, output: 15, cacheRead: 0.15 },
  { match: ['gemini-4-hydrogen'], input: 1.5, output: 7.5, cacheRead: 0.075 },
  { match: ['gemini-3.8-flash'], input: 0.75, output: 3.75, cacheRead: 0.075 },
  { match: ['gemini-3.6-flash'], input: 0.75, output: 3.75, cacheRead: 0.075 },
  { match: ['gemini-3.5-flash-lite'], input: 0.3, output: 2.5, cacheRead: 0.03 },
  { match: ['gemini-3.1-pro-preview'], input: 2, output: 12, cacheRead: 0.2 },
  { match: ['gemini-3.1-flash-lite'], input: 0.25, output: 1.5, cacheRead: 0.025 },
  { match: ['gemini-3-flash-preview'], input: 0.5, output: 3, cacheRead: 0.05 },
  { match: ['gemini-2.5-pro'], input: 1.25, output: 10, cacheRead: 0.125 },
  { match: ['gemini-2.5-flash'], input: 0.3, output: 2.5, cacheRead: 0.03 },
  { match: ['gemini-2.5-flash-lite'], input: 0.1, output: 0.4, cacheRead: 0.01 },
  // xAI — https://docs.x.ai/docs/models (lời nhắc < 200k token)
  { match: ['grok-4.7'], input: 2, output: 6, cacheRead: 0.5 },
  { match: ['grok-4.6'], input: 2, output: 6, cacheRead: 0.5 },
  { match: ['grok-4.5'], input: 2, output: 6, cacheRead: 0.3 },
  { match: ['grok-4.3'], input: 1.25, output: 2.5, cacheRead: 0.2 },
  { match: ['grok-4.20-0309-reasoning'], input: 1.25, output: 2.5, cacheRead: 0.2 },
  { match: ['grok-4.20-0309-non-reasoning'], input: 1.25, output: 2.5, cacheRead: 0.2 },
  { match: ['grok-4.20-multi-agent-0309'], input: 1.25, output: 2.5, cacheRead: 0.2 },
  // Zhipu GLM — https://docs.z.ai/guides/overview/pricing
  { match: ['glm-5.3'], input: 1.4, output: 4.4, cacheRead: 0.26 },
  { match: ['glm-5.3-flash'], input: 0.15, output: 0.5, cacheRead: 0.03 },
  { match: ['glm-5.3-flashx'], input: 0.37, output: 1.25, cacheRead: 0.075 },
  { match: ['glm-5.2'], input: 1.4, output: 4.4, cacheRead: 0.26 },
  { match: ['glm-5.1'], input: 1.4, output: 4.4, cacheRead: 0.26 },
  { match: ['glm-5'], input: 1, output: 3.2, cacheRead: 0.2 },
  { match: ['glm-4.7'], input: 0.6, output: 2.2, cacheRead: 0.11 },
  { match: ['glm-4.6'], input: 0.6, output: 2.2, cacheRead: 0.11 },
  { match: ['glm-4.7-flashx'], input: 0.07, output: 0.4, cacheRead: 0.01 },
  { match: ['glm-4.7-flash'], input: 0, output: 0, cacheRead: 0 },
  { match: ['glm-4.5'], input: 0.6, output: 2.2, cacheRead: 0.11 },
  { match: ['glm-4.5-x'], input: 2.2, output: 8.9, cacheRead: 0.45 },
  { match: ['glm-4.5-air'], input: 0.2, output: 1.1, cacheRead: 0.03 },
  { match: ['glm-4.5-airx'], input: 1.1, output: 4.5, cacheRead: 0.22 },
  { match: ['glm-4.5-flash'], input: 0, output: 0, cacheRead: 0 },
  { match: ['glm-4.6v'], input: 0.3, output: 0.9, cacheRead: 0.05 },
  { match: ['glm-4.5v'], input: 0.6, output: 1.8, cacheRead: 0.11 },
  // Qwen (Alibaba Model Studio, Singapore) — https://www.alibabacloud.com/help/en/model-studio/model-pricing (giá gốc, bậc token đầu tiên, chế độ không suy luận)
  { match: ['qwen4-max'], input: 1.5, output: 4.5 },
  { match: ['qwen3.8-max'], input: 2, output: 6 },
  { match: ['qwen3.7-max'], input: 2.5, output: 7.5 },
  { match: ['qwen-max'], input: 1.6, output: 6.4 },
  { match: ['qwen3.7-plus'], input: 0.4, output: 1.6 },
  { match: ['qwen3.6-plus'], input: 0.5, output: 3 },
  { match: ['qwen3.5-plus'], input: 0.4, output: 2.4 },
  { match: ['qwen-plus'], input: 0.4, output: 1.2 },
  { match: ['qwen3.8-flash'], input: 0.15, output: 0.47 },
  { match: ['qwen3.7-flash'], input: 0.03, output: 0.13 },
  { match: ['qwen3.6-flash'], input: 0.25, output: 1.5 },
  { match: ['qwen3.5-flash'], input: 0.1, output: 0.4 },
  { match: ['qwen-flash'], input: 0.05, output: 0.4 },
  { match: ['qwen3-coder-flash'], input: 0.3, output: 1.5 },
  { match: ['qwen3-vl-plus'], input: 0.2, output: 1.6 },
  // Moonshot (Kimi) — https://www.kimi.ai/blog/kimi-k3 (kimi-k3) và https://www.kimi.ai/resources/kimi-k3-1-pro-pricing (K3.1 Pro, cập nhật 18/11/2026).
  // Bảng ở https://platform.kimi.ai/docs/pricing/chat không tải được số. kimi-k3 chưa công bố giá ghi đệm nên để mặc định bằng giá vào.
  // Dòng K2 (kimi-k2.x) chưa xác nhận được giá, sắp ngừng cuối 12/2026: để chưa có giá. Fireworks đặt tên K3.1 Pro là kimi-k3p1-pro, cùng giá.
  { match: ['kimi-k3'], input: 3, output: 15, cacheRead: 0.3 },
  { match: ['kimi-k3.1-pro', 'kimi-k3p1-pro'], input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2 },
  { match: ['kimi-k3.1-pro-highspeed'], input: 4, output: 20, cacheRead: 0.2, cacheWrite: 4 },
  // Mistral — https://docs.mistral.ai/inference/pricing (mistral.ai/pricing/api chuyển về đây). Mã: mistral-large-4 / mistral-large-4-0 (trang model),
  // mistral-small-2603 (Model Selection Guide), -latest trỏ Large 4 / Small 4 (Function Calling). Codestral, Ministral 3, Medium, Magistral, Devstral:
  // chưa xác nhận được mã API hay giá trên trang chính thức nên để chưa có giá. Không thêm tên bỏ ngày ('mistral-small') để bản cũ không nhận nhầm giá.
  { match: ['mistral-large-4', 'mistral-large-4-0', 'mistral-large-latest'], input: 0.7, output: 2.1, cacheRead: 0.07 },
  { match: ['mistral-small-2603', 'mistral-small-latest'], input: 0.15, output: 0.6 },
  // Groq — https://console.groq.com/docs/models (giá chuẩn). llama-3.1-8b-instant, llama-3.3-70b-versatile, muse-spark-open và minimax-m2.7 ghi
  // "liên hệ" nên để chưa có giá. gpt-oss-120b cùng giá ở Together và Fireworks; giá đệm mỗi nơi một khác nên để mặc định bằng giá vào.
  { match: ['gpt-oss-120b'], input: 0.15, output: 0.6 },
  { match: ['gpt-oss-20b'], input: 0.075, output: 0.3 },
  { match: ['gpt-oss-safeguard-20b'], input: 0.075, output: 0.3 },
  { match: ['qwen3.8-27b'], input: 0.8, output: 4 },
  // Together — https://docs.together.ai/docs/serverless-models (giá chuẩn, tên model đầy đủ trên trang; khớp qua phần sau dấu / cuối).
  // Tên trùng hãng gốc đã có ở trên (kimi-k3, glm-5.3, qwen3.7-plus, qwen4-max...) dùng giá hãng gốc: một tên chỉ có một giá.
  // deepseek-v4-pro-0813 và deepseek-v4.1-flash-1017 bỏ hậu tố 4 số thành tên đã có. -fast (giá cao hơn) để chưa có giá.
  { match: ['deepseek-v4.1-flash', 'deepseek-v4p1-flash'], input: 0.3, output: 1.2 },
  { match: ['muse-spark-open-816b-a42b', 'muse-spark-open'], input: 1.25, output: 4.25 },
  { match: ['muse-glimmer-30b'], input: 0.35, output: 1.5 },
  { match: ['minimax-m3.1-flash'], input: 0.15, output: 0.6 },
  { match: ['nvidia-nemotron-3.5-super-vl'], input: 0.15, output: 0.5 },
  { match: ['qwen3.5-9b'], input: 0.17, output: 0.25 },
  { match: ['glimpse-1.0'], input: 0.6, output: 3 },
  { match: ['beam-1.0-501b-a23b'], input: 0.4, output: 1.2 },
  { match: ['ripple-65b-preview'], input: 0.2, output: 0.6 },
  { match: ['hy4'], input: 0.834, output: 2.501 },
  { match: ['inkling-2-small'], input: 0.3, output: 1 },
  { match: ['ternary-bonsai-27b'], input: 0, output: 0 },
  { match: ['tev1-4b-experimental'], input: 0.042, output: 0 },
  // Fireworks — https://fireworks.ai/pricing và https://docs.fireworks.ai/serverless/pricing (giá chuẩn, không phải US/Fast/Flex/Spot).
  // Fireworks viết dấu chấm thành "p" (glm-5p3); các tên đó gắn vào dòng cùng model ở trên khi cùng giá (kimi-k3p1-pro, deepseek-v4p1-flash).
  // Model tính theo cỡ tham số (không có tên trên bảng) và tên chỉ suy ra từ đường dẫn mà chưa thấy ở nguồn thứ hai: để chưa có giá.
  { match: ['glm-5p3'], input: 1.4, output: 4.4, cacheRead: 0.26 },
  { match: ['glm-5p3-flash'], input: 0.15, output: 0.5, cacheRead: 0.03 },
  { match: ['qwen3p8-max'], input: 2, output: 6, cacheRead: 0.25 },
  { match: ['minimax-m3'], input: 0.3, output: 1.2, cacheRead: 0.06 },
  { match: ['ember-1'], input: 3, output: 15, cacheRead: 0.3 },
]

export const VOICE_PRICES: VoicePrice[] = [
  // ElevenLabs — https://elevenlabs.io/pricing/api (TTS mô hình chuẩn 0,08 USD / 1.000 ký tự; Scribe batch 0,20 USD / giờ)
  { kind: 'elevenlabs', perThousandChars: 0.08, perMinute: 0.003333 },
  // OpenAI — https://openai.com/api/pricing (bảng giá công khai): tts-1 15 USD / 1 triệu ký tự = 0,015 USD / 1.000 ký tự; whisper-1 0,006 USD / phút.
  // Chưa xác nhận được: Aris gọi gpt-4o-mini-tts và gpt-4o-mini-transcribe (tính theo token, không theo ký tự), nên tạm dùng giá tts-1 / whisper-1 làm giá ước tính; admin sửa được.
  // FPT.AI và máy chủ tương thích OpenAI không có giá USD công khai: admin tự thêm ở Bảng giá → Giọng nói.
  { kind: 'openai', perThousandChars: 0.015, perMinute: 0.006 },
]

const DATE_SUFFIX = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/

/** Tên để thử theo thứ tự: tên đầy đủ (bỏ `<credId>/`), sau dấu `/` cuối, rồi đã bỏ hậu tố ngày. */
export function normalizeModel(ref: string): string[] {
  const slash = ref.indexOf('/')
  const full = (slash >= 0 ? ref.slice(slash + 1) : ref).trim().toLowerCase()
  const out = [full]
  const last = full.includes('/') ? full.slice(full.lastIndexOf('/') + 1) : full
  if (last !== full) out.push(last)
  const undated = last.replace(DATE_SUFFIX, '')
  if (undated !== last) out.push(undated)
  return out
}

const BY_NAME = new Map(BUILTIN_PRICES.flatMap((p) => p.match.map((m) => [m, p] as const)))
export function builtinPrice(ref: string): ModelPrice | undefined {
  for (const n of normalizeModel(ref)) { const p = BY_NAME.get(n); if (p) return p }
  return undefined
}
export const builtinVoicePrice = (kind: string) => VOICE_PRICES.find((v) => v.kind === kind)
