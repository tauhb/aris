import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Lưới giữ cho trò chuyện mật (GĐ 3 đợt 4). Tin của cuộc mật chỉ người trong cuộc được đọc, không vào việc nền nào.
 * Test đỏ nghĩa là có chỗ mới đọc tin, hoặc có chỗ mới lọc loại thread kiểu "trừ ra": quyết định cuộc mật có được đi qua đó không,
 * rồi ghi một dòng lý do vào danh sách dưới đây. Tệp không còn đọc tin thì xoá dòng của nó.
 */
const ROOT = join(import.meta.dirname, '../../..')

const GETTERS = /\b(listMessages|listMessagesPage|listMessagesById|readMessage|lastMessages|runUserTexts|wakeTextOfRun|runSystemCards|runBotText|runLastBotText|runBotOutput|messagesTextUpTo|sessionMessagesText|decodeMessageRows|messageDecoder|waitingCardsOfRuns|waitingCardsOfThread|waitingCardsOfEndedRuns|runningSubagentCards|runningGoalCards|groupLines)\(/
const TABLE = /(?:from|[Jj]oin)\(\s*(?:schema\.)?message\b|\b(?:FROM|JOIN|from|join)\s+"?message"?\b(?!\s*[,}]\s)(?!\.)/
/** Loại thread viết dạng loại trừ trong câu truy vấn: loại mới (như 'sealed') mặc nhiên lọt qua. Ràng buộc trong src/schema không đọc dữ liệu nên bỏ. */
const EXCLUSION = /(?:notInArray|\bne)\(\s*(?:schema\.)?thread\.kind|(?:\b(?:th|ht|thread)\.kind|\bt\.kind\}?)\s*(?:<>|NOT IN|not in)/g

function sources(): Array<{ path: string; code: string }> {
  const dirs = [...readdirSync(join(ROOT, 'apps')).map((a) => join(ROOT, 'apps', a, 'src')), join(ROOT, 'packages/db/src')]
  return dirs.flatMap((dir) => {
    let names: string[]
    try { names = readdirSync(dir, { recursive: true, encoding: 'utf8' }) } catch { return [] }
    return names.filter((n) => /\.(ts|tsx|js)$/.test(n) && !n.includes('.test.')).map((n) => ({
      path: relative(ROOT, join(dir, n)),
      code: readFileSync(join(dir, n), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|import )/.test(l)).join('\n'),
    }))
  })
}

const OWN_CHAT = 'Thread lấy theo ownThread (chỉ chat thường của người gọi).'
const BY_ID = 'Chỉ đọc id, vai theo tin trên thẻ, qua RLS của người gọi; cuộc mật không có loại thẻ này.'
const INSIGHT = 'Nội dung đi qua hàm runUserTexts/runBot*: các hàm này bỏ tin mật.'
const GROUP = 'Chỉ chạy trên thread nhóm.'

const READERS: Record<string, string> = {
  'apps/api/src/activity.ts': BY_ID,
  'apps/api/src/apps/rpc.ts': BY_ID,
  'apps/api/src/bot-version-common.ts': BY_ID,
  'apps/api/src/budget/parked.ts': 'Chỉ xét người gọi có thấy tin của thẻ không (RLS), không đọc nội dung.',
  'apps/api/src/chat-share.ts': OWN_CHAT,
  'apps/api/src/drafts.ts': OWN_CHAT,
  'apps/api/src/fork.ts': OWN_CHAT,
  'apps/api/src/memory-review.ts': 'Thẻ memory_saved: cuộc mật không soát trí nhớ nên không có.',
  'apps/api/src/public/read.ts': 'Khoá API chỉ đọc thread kind bot và api.',
  'apps/api/src/public/run-stream.ts': 'Lượt tạo qua khoá API, không bao giờ thuộc cuộc mật.',
  'apps/api/src/ratings.ts': 'Chặn đánh giá thread sealed.',
  'apps/api/src/router.ts': 'Màn hình của người trong thread: thread đã kiểm quyền, cuộc mật chỉ qua ownSealedThread.',
  'apps/api/src/send.ts': 'Đường gửi của chính người trong thread.',
  'apps/api/src/skill-draft.ts': OWN_CHAT,
  'apps/api/src/today/routes.ts': 'Câu hỏi trả lời muộn của chính người được hỏi, trả lời vào đúng cuộc mật.',
  'apps/api/src/voice/routes.ts': 'Không đọc to tin mật (kiểm cột sealed).',
  'apps/api/src/waiting.ts': 'Chỉ lấy tên người xử lý thẻ chung; thẻ mật chỉ tới người của cuộc.',
  'apps/channels/src/member/relay.ts': 'Chỉ thread gắn với kênh ngoài.',
  'apps/runtime/src/approvals/auto.ts': 'runUserTexts bỏ tin mật; tool cần duyệt cũng bị chặn trong cuộc mật.',
  'apps/runtime/src/approvals/parking.ts': 'Đỗ và nối lại chính thẻ trong thread của nó.',
  'apps/runtime/src/backup/create.ts': 'Chỉ đếm số dòng.',
  'apps/runtime/src/backup/main.ts': 'Chỉ đếm số dòng.',
  'apps/runtime/src/bot-settings.ts': 'Thẻ đổi cài đặt bot: tool đó bị chặn trong cuộc mật.',
  'apps/runtime/src/bot-test/runner.ts': 'Chỉ thread chạy thử.',
  'apps/runtime/src/bots/group-router.ts': GROUP,
  'apps/runtime/src/bots/groups.ts': GROUP,
  'apps/runtime/src/bots/messages.ts': 'Nhắn bot khác bị chặn trong cuộc mật; runBot* bỏ tin mật.',
  'apps/runtime/src/done-guard.ts': 'Bỏ qua phiên mật; ' + INSIGHT,
  'apps/runtime/src/drafts-card.ts': 'Chỉ thread kind bot, chỉ đọc cột via.',
  'apps/runtime/src/guest/turns.ts': 'Chỉ thread khách của kênh.',
  'apps/runtime/src/handoff.ts': 'Chỉ gọi cho chat kind bot, api (privateChatOf); sessionMessagesText bỏ tin mật.',
  'apps/runtime/src/issue-work.ts': 'Chỉ thẻ chờ của lượt việc nền (thread kind work).',
  'apps/runtime/src/kb/gap-draft.ts': 'Cuộc mật không ghi lỗ hổng Kho; ' + INSIGHT,
  'apps/runtime/src/memory-review/review.ts': 'Từ chối thread sealed; ' + INSIGHT,
  'apps/runtime/src/proactive/nightly.ts': 'Chỉ REPORT_THREAD_KINDS (không có sealed).',
  'apps/runtime/src/proactive/sources.ts': 'Chỉ thread kind bot; decodeMessageRows bỏ tin mật.',
  'apps/runtime/src/projector.ts': 'Ghi và cập nhật thẻ trong chính thread của lượt; chữ lấy cho việc khác qua runUserTexts, wakeTextOfRun (bỏ tin mật).',
  'apps/runtime/src/routines/scheduler.ts': 'Chỉ lấy id tin hệ thống của lượt theo lịch (thread của người chạy, không phải cuộc mật), không đọc nội dung.',
  'apps/runtime/src/skill-draft.ts': 'API chỉ gọi cho chat thường; messagesTextUpTo bỏ tin mật.',
  'apps/runtime/src/suggest.ts': 'Chỉ thread kind bot.',
  'apps/runtime/src/supervisor.ts': 'Sang phiên mới, rẽ nhánh chỉ cho chat kind bot, api (privateChatOf); còn lại là thẻ của chính lượt.',
  'apps/runtime/src/workflows/steps/bot-task.ts': 'Chỉ thread việc của workflow; ' + INSIGHT,
  'packages/db/src/activity.ts': 'Chỉ lấy id tin đầu của lượt; danh sách lượt qua RLS.',
  'packages/db/src/bot-messages.ts': 'Chỉ lấy giờ tin người mới nhất để đếm lại mức nhắn bot, không đọc nội dung.',
  'packages/db/src/card-recipients.ts': 'Dừng trước khi thêm người nhận cho thẻ mật.',
  'packages/db/src/chat-sessions.ts': 'Chữ của phiên bỏ tin mật (insightRows).',
  'packages/db/src/group-route.ts': GROUP,
  'packages/db/src/group-taint.ts': GROUP,
  'packages/db/src/improvements.ts': 'Chỉ lượt thuộc INSIGHT_THREAD_KINDS và channel.',
  'packages/db/src/message-search.ts': 'messageDecoder trả null cho tin mật.',
  'packages/db/src/messages.ts': 'Nơi định nghĩa: hàm cho việc nền bỏ tin mật, hàm cho màn hình dựa vào RLS.',
  'packages/db/src/ratings-stats.ts': 'Bỏ tin mật khi lấy nội dung.',
  'packages/db/src/ratings.ts': 'Chặn đánh giá thread sealed; ratingHiddenSql chỉ để ẩn.',
  'packages/db/src/sealed.ts': 'Tính hạn và xoá cuộc mật, không đọc nội dung.',
  'packages/db/src/today-cards.ts': 'Thẻ mật chỉ cho đúng người của cuộc (lọc user_id).',
  'packages/db/src/waiting-cards.ts': 'Thẻ mật: thông báo một câu cố định, chỉ gửi người của cuộc.',
}
const EXCLUSIONS: Record<string, [count: number, reason: string]> = {
  'packages/db/src/improvements.ts': [1, 'notInArray trên INSIGHT_THREAD_KINDS + channel: sealed nằm ngoài nên bị loại.'],
  'packages/db/src/today-cards.ts': [4, 'Hộp "Chờ bạn": thẻ mật lọc theo user_id, thẻ chia sẻ loại hẳn sealed.'],
}

describe('lưới giữ trò chuyện mật', () => {
  const files = sources()

  it('mọi tệp đọc tin đều đã xét cho cuộc mật', () => {
    const found = files.filter((f) => GETTERS.test(f.code) || TABLE.test(f.code)).map((f) => f.path).sort()
    expect(found).toEqual(Object.keys(READERS).sort())
  })

  it('mọi chỗ lọc loại thread kiểu loại trừ đều đã xét cho cuộc mật', () => {
    const found = Object.fromEntries(files.filter((f) => !f.path.includes('/src/schema/')).map((f) => [f.path, f.code.match(EXCLUSION)?.length ?? 0] as const).filter(([, n]) => n > 0))
    expect(found).toEqual(Object.fromEntries(Object.entries(EXCLUSIONS).map(([path, [n]]) => [path, n])))
  })
})
