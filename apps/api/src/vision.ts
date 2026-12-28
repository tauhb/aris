/** Đoán model có thị giác theo tên; người dùng sửa được sau (2C). Đã đo: deepseek-flash nhận ảnh, deepseek-v4-pro bỏ ảnh. */
export function guessVision(modelId: string): boolean {
  if (/v4-pro|reasoner|embed|whisper|tts/i.test(modelId)) return false
  return /flash|gpt-4o|gpt-4\.1|gpt-5|claude|gemini|vl\b|-vl|vision|pixtral|llava|grok-4/i.test(modelId)
}
