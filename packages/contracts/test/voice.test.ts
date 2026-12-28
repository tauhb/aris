import { describe, expect, test } from 'vitest'
import { ModelEgressDenied, modelFetch, type ModelEgressPolicy } from '../src/model-egress.ts'
import { compatBase, FPT_VOICES, makeVoiceAdapter, OPENAI_VOICES, VoiceError, type VoiceFetch } from '../src/voice/index.ts'

const KEY = 'sk-bi-mat-1234'
interface Call { url: string; search?: string; init: RequestInit }

/** fetch giả: trả lần lượt các phản hồi theo hàm `reply`. */
function fake(reply: (c: Call, i: number) => Response | Promise<Response>) {
  const calls: Call[] = []
  const f: VoiceFetch = async (url, init, search) => { const c = { url, search, init }; calls.push(c); return reply(c, calls.length - 1) }
  return { f, calls }
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const mp3 = () => new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } })
const hdr = (c: Call, k: string) => new Headers(c.init.headers).get(k)

const expectCode = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(() => null, (x: unknown) => x)
  expect(e).toBeInstanceOf(VoiceError)
  expect((e as VoiceError).code).toBe(code)
  expect(String((e as Error).message)).not.toContain(KEY)
  expect(JSON.stringify(e)).not.toContain(KEY)
}

describe('OpenAI', () => {
  test('speak: đúng URL, khoá ở Bearer, thân JSON có model, giọng, mp3', async () => {
    const { f, calls } = fake(() => mp3())
    const a = makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: f })
    const out = await a.speak({ text: 'Xin chào', voiceId: 'nova' })
    expect(out.mime).toBe('audio/mpeg')
    expect(out.audio.subarray(0, 3).toString()).toBe('ID3')
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/speech')
    expect(hdr(calls[0]!, 'authorization')).toBe(`Bearer ${KEY}`)
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ model: 'gpt-4o-mini-tts', voice: 'nova', input: 'Xin chào', response_format: 'mp3' })
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal)
  })

  test('danh sách giọng cố định, không gọi mạng; transcribe gửi multipart có ngôn ngữ', async () => {
    const { f, calls } = fake(() => json({ text: ' chào em ' }))
    const a = makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: f })
    expect(await a.listVoices()).toBe(OPENAI_VOICES)
    expect(calls).toHaveLength(0)
    expect(await a.transcribe!({ audio: Buffer.from('webm'), mime: 'audio/webm;codecs=opus', lang: 'vi-VN' })).toBe('chào em')
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/transcriptions')
    const form = calls[0]!.init.body as FormData
    expect(form.get('language')).toBe('vi')
    expect(form.get('model')).toBe('gpt-4o-mini-transcribe')
    expect((form.get('file') as File).name).toBe('ghi-am.webm')
  })

  test('ánh xạ lỗi: 401 AUTH, 429 QUOTA, 400 BAD_INPUT, 503 UPSTREAM, quá giờ TIMEOUT, chặn mạng BLOCKED', async () => {
    for (const [status, code] of [[401, 'AUTH'], [403, 'AUTH'], [429, 'QUOTA'], [402, 'QUOTA'], [400, 'BAD_INPUT'], [503, 'UPSTREAM']] as const) {
      const a = makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: fake(() => json({ error: { message: `bad key ${KEY}` } }, status)).f })
      await expectCode(a.speak({ text: 'x', voiceId: 'nova' }), code)
    }
    const slow: VoiceFetch = (_u, init) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)))
    await expectCode(makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: slow, timeoutMs: 20 }).speak({ text: 'x', voiceId: 'nova' }), 'TIMEOUT')
    const denied: VoiceFetch = async () => { throw new ModelEgressDenied() }
    await expectCode(makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: denied }).check(), 'BLOCKED')
    const weird: VoiceFetch = async () => { throw new Error(`socket hang up https://x?key=${KEY}`) }
    await expectCode(makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: weird }).check(), 'UPSTREAM')
  })
})

describe('Tương thích OpenAI', () => {
  test('địa chỉ gốc bỏ / và /v1; model cũ; danh sách giọng lấy từ server', async () => {
    expect(compatBase('https://tts.vd.vn/v1/')).toBe('https://tts.vd.vn')
    const { f, calls } = fake((c) => c.url.endsWith('/voices') ? json({ voices: ['af_bella', { id: 'vi_lan', name: 'Lan' }] }) : mp3())
    const a = makeVoiceAdapter({ kind: 'openai_compat', apiKey: KEY, baseUrl: 'https://tts.vd.vn/v1', fetch: f })
    expect(await a.listVoices()).toEqual([{ id: 'af_bella', name: 'af_bella' }, { id: 'vi_lan', name: 'Lan' }])
    await a.speak({ text: 'a', voiceId: 'vi_lan' })
    expect(calls[1]!.url).toBe('https://tts.vd.vn/v1/audio/speech')
    expect(JSON.parse(String(calls[1]!.init.body)).model).toBe('tts-1')
  })

  test('server không có danh sách giọng thì dùng tên người dùng nhập; khoá sai thì báo AUTH', async () => {
    const a = makeVoiceAdapter({ kind: 'openai_compat', apiKey: KEY, baseUrl: 'https://tts.vd.vn', voices: [' lan ', ''], fetch: fake(() => json({}, 404)).f })
    expect(await a.listVoices()).toEqual([{ id: 'lan', name: 'lan' }])
    await a.check()
    const b = makeVoiceAdapter({ kind: 'openai_compat', apiKey: KEY, baseUrl: 'https://tts.vd.vn', fetch: fake(() => json({}, 401)).f })
    await expectCode(b.listVoices(), 'AUTH')
    await expectCode(b.check(), 'AUTH')
  })

  test('thiếu địa chỉ thì không tạo được', () => {
    expect(() => makeVoiceAdapter({ kind: 'openai_compat', apiKey: KEY, fetch: fake(() => mp3()).f })).toThrow(VoiceError)
  })

  test('đi qua modelFetch thật: địa chỉ nội bộ bị chặn trước khi gọi', async () => {
    let hit = false
    const p = { internalHosts: [], fetch: async () => { hit = true; return mp3() } } as unknown as ModelEgressPolicy
    const f = ((url: string, init: RequestInit, search?: string) => modelFetch(url, init as never, p, search)) as unknown as VoiceFetch
    for (const baseUrl of ['http://10.0.0.5', 'https://127.0.0.1', 'https://localhost', 'https://169.254.169.254']) {
      await expectCode(makeVoiceAdapter({ kind: 'openai_compat', apiKey: KEY, baseUrl, fetch: f }).speak({ text: 'a', voiceId: 'v' }), 'BLOCKED')
    }
    expect(hit).toBe(false)
  })
})

describe('ElevenLabs', () => {
  test('giọng, đọc (khoá ở xi-api-key, query do aris đặt), nhận giọng Scribe', async () => {
    const { f, calls } = fake((c) => {
      if (c.url.endsWith('/v1/voices')) return json({ voices: [{ voice_id: 'v1', name: 'Mai', labels: { gender: 'female', accent: 'vietnamese' } }, { name: 'thiếu id' }, { voice_id: 'me', name: 'Tôi', category: 'professional', is_owner: true }, { voice_id: 'lib', name: 'Thư viện', category: 'professional', is_owner: false }, { voice_id: 'cl', name: 'Nhân bản', category: 'cloned' }] })
      if (c.url.endsWith('/speech-to-text')) return json({ text: 'xin chào' })
      return mp3()
    })
    const a = makeVoiceAdapter({ kind: 'elevenlabs', apiKey: KEY, fetch: f })
    expect(await a.listVoices()).toEqual([
      { id: 'v1', name: 'Mai', gender: 'female', accent: 'vietnamese' },
      { id: 'me', name: 'Tôi', own: true }, { id: 'lib', name: 'Thư viện' }, { id: 'cl', name: 'Nhân bản', own: true },
    ])
    expect(hdr(calls[0]!, 'xi-api-key')).toBe(KEY)
    await a.speak({ text: 'Chào', voiceId: 'v/1', lang: 'vi-VN' })
    expect(calls[1]!.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/v%2F1')
    expect(calls[1]!.search).toBe('output_format=mp3_44100_128')
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ text: 'Chào', model_id: 'eleven_v4', language_code: 'vi' })
    expect(await a.transcribe!({ audio: Buffer.from('x'), mime: 'audio/mp4', lang: 'en-US' })).toBe('xin chào')
    const form = calls[2]!.init.body as FormData
    expect(form.get('model_id')).toBe('scribe_v2')
    expect(form.get('language_code')).toBe('en')
  })
})

describe('FPT.AI', () => {
  const ok = (asyncUrl = 'https://file.fpt.ai/tts/a.mp3?sig=1') => json({ error: 0, async: asyncUrl, request_id: 'r' })

  test('gửi văn bản thô, khoá ở tiêu đề; chờ tệp sẵn sàng rồi tải (query tách riêng)', async () => {
    const sleeps: number[] = []
    const { f, calls } = fake((c, i) => i === 0 ? ok() : i < 3 ? new Response('', { status: 404 }) : mp3())
    const a = makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: f, sleep: async (ms) => { sleeps.push(ms) } })
    expect(a.canListen).toBe(false)
    expect(a.transcribe).toBeUndefined()
    expect(await a.listVoices()).toBe(FPT_VOICES)
    const out = await a.speak({ text: 'Bản tin sáng', voiceId: 'banmai' })
    expect(out.audio.subarray(0, 3).toString()).toBe('ID3')
    expect(calls[0]!.url).toBe('https://api.fpt.ai/hmi/tts/v5')
    expect(hdr(calls[0]!, 'api-key')).toBe(KEY)
    expect(hdr(calls[0]!, 'voice')).toBe('banmai')
    expect(calls[0]!.init.body).toBe('Bản tin sáng')
    expect(calls[1]!.url).toBe('https://file.fpt.ai/tts/a.mp3')
    expect(calls[1]!.search).toBe('sig=1')
    expect(hdr(calls[1]!, 'api-key')).toBeNull()
    expect(sleeps).toEqual([1000, 1000])
  })

  test('chờ quá hạn thì TIMEOUT; lỗi hãng (error ≠ 0) BAD_INPUT; 401 AUTH', async () => {
    let now = 0
    const realNow = Date.now
    Date.now = () => now
    try {
      const a = makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fptWaitMs: 5000, fetch: fake((_c, i) => i === 0 ? ok() : new Response('', { status: 403 })).f, sleep: async (ms) => { now += ms } })
      await expectCode(a.speak({ text: 'abc', voiceId: 'banmai' }), 'TIMEOUT')
    } finally { Date.now = realNow }
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: fake(() => json({ error: 1, message: 'invalid' })).f }).check(), 'BAD_INPUT')
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: fake(() => json({}, 401)).f }).check(), 'AUTH')
  })

  test('URL tải không phải https hoặc nội bộ thì bị chặn', async () => {
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: fake(() => ok('http://file.fpt.ai/a.mp3')).f }).speak({ text: 'abc', voiceId: 'banmai' }), 'BLOCKED')
    let downloads = 0
    const p = { internalHosts: [], lookup: async () => ['203.0.113.9'], fetch: async (url: string) => { if (url.includes('api.fpt.ai')) return ok('https://127.0.0.1/a.mp3'); downloads++; return mp3() } } as unknown as ModelEgressPolicy
    const f = ((url: string, init: RequestInit, search?: string) => modelFetch(url, init as never, p, search)) as unknown as VoiceFetch
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: f }).speak({ text: 'abc', voiceId: 'banmai' }), 'BLOCKED')
    expect(downloads).toBe(0)
  })

  test('host tải lạ bị chặn; giọng lạ BAD_INPUT; lỗi thật khi tải dừng ngay không chờ; chỉ một tiêu đề khoá', async () => {
    for (const bad of ['https://evil.example/a.mp3', 'https://fpt.ai.evil.example/a.mp3', 'https://file.fpt.ai:8443/a.mp3']) {
      await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: fake(() => ok(bad)).f }).speak({ text: 'abc', voiceId: 'banmai' }), 'BLOCKED')
    }
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: fake(() => ok()).f }).speak({ text: 'abc', voiceId: 'x\r\nhost: a' }), 'BAD_INPUT')
    const sleeps: number[] = []
    const { f, calls } = fake((_c, i) => i === 0 ? ok('https://s3-ap-southeast-1.amazonaws.com/text2speech-v4/a.mp3') : new Response('', { status: 500 }))
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: f, sleep: async (ms) => { sleeps.push(ms) } }).speak({ text: 'abc', voiceId: 'banmai' }), 'UPSTREAM')
    expect(sleeps).toEqual([])
    expect([...new Headers(calls[0]!.init.headers).values()].filter((v) => v === KEY)).toHaveLength(1)
    expect([...new Headers(calls[1]!.init.headers).values()].some((v) => v.includes(KEY))).toBe(false)
  })

  test('tải về trang lỗi (HTML/XML) dù 200 thì UPSTREAM, không trả như mp3', async () => {
    const { f } = fake((_c, i) => i === 0 ? ok() : new Response('<Error/>', { status: 200, headers: { 'content-type': 'application/xml' } }))
    await expectCode(makeVoiceAdapter({ kind: 'fpt', apiKey: KEY, fetch: f }).speak({ text: 'abc', voiceId: 'banmai' }), 'UPSTREAM')
  })
})

describe('Thân phản hồi', () => {
  test('âm thanh quá cỡ thì UPSTREAM; thân chậm quá giờ thì TIMEOUT', async () => {
    const big = new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)) } }), { headers: { 'content-type': 'audio/mpeg' } })
    await expectCode(makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: fake(() => big).f }).speak({ text: 'a', voiceId: 'nova' }), 'UPSTREAM')
    const slowBody: VoiceFetch = async (_u, init) => new Response(new ReadableStream({
      start(c) { c.enqueue(new Uint8Array([1])); init.signal!.addEventListener('abort', () => c.error(init.signal!.reason)) },
    }), { headers: { 'content-type': 'audio/mpeg' } })
    await expectCode(makeVoiceAdapter({ kind: 'openai', apiKey: KEY, fetch: slowBody, timeoutMs: 30 }).speak({ text: 'a', voiceId: 'nova' }), 'TIMEOUT')
  })

  test('ElevenLabs: 401 AUTH, 429 QUOTA', async () => {
    await expectCode(makeVoiceAdapter({ kind: 'elevenlabs', apiKey: KEY, fetch: fake(() => json({}, 401)).f }).check(), 'AUTH')
    await expectCode(makeVoiceAdapter({ kind: 'elevenlabs', apiKey: KEY, fetch: fake(() => json({}, 429)).f }).speak({ text: 'a', voiceId: 'v' }), 'QUOTA')
  })
})

test('sortVoices: giọng của tài khoản, rồi tiếng Việt (có dấu, đ, hay hãng ghi vi), rồi theo tên', async () => {
  const { sortVoices } = await import('../src/voice/index.ts')
  const out = sortVoices([
    { id: 'z', name: 'Zed' }, { id: 'r', name: 'Roger' }, { id: 'd', name: 'Đông' }, { id: 'h', name: 'Thu Hà' },
    { id: 'l', name: 'Lan', language: 'vi' }, { id: 'me', name: 'Hoàng Bá Tầu', own: true }, { id: 'a', name: 'Adam' },
  ])
  expect(out.map((v) => v.id)).toEqual(['me', 'd', 'l', 'h', 'a', 'r', 'z'])
})
