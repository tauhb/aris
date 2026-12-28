import { describe, expect, it } from 'vitest'
import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES, NOTIFY_LIMITS, notificationType } from '../src/notification-types.ts'

describe('loại thông báo', () => {
  it('danh sách loại', () => {
    expect(NOTIFICATION_TYPES.map((t) => t.code)).toEqual(['card.approval', 'card.question', 'card.secret', 'card.connection', 'card.takeover', 'card.budget', 'workflow.approval', 'computer.lost', 'backup.problem', 'budget.warning', 'budget.exceeded', 'budget.unpriced', 'today.briefing', 'today.watch_urgent', 'kb.sync_failed', 'kb.weekly_review', 'routine.table_rate_limited', 'workflow.failing', 'workflow.person_left', 'workflow.message', 'issue.work_done', 'promise.overdue'])
  })
  it('model chưa có giá: thông tin, chỉ trong app, không bắt buộc (đổi theo anh 25/11/2026)', () => {
    expect(notificationType('budget.unpriced')).toMatchObject({ severity: 'info', mandatoryInApp: false, defaultChannels: ['in_app'], group: 'Ngân sách' })
  })
  it('chạm trần là nghiêm trọng, bắt buộc trong app', () => {
    expect(notificationType('budget.exceeded')).toMatchObject({ severity: 'critical', mandatoryInApp: true, defaultChannels: ['in_app', 'email'], group: 'Ngân sách' })
  })
  it('sắp chạm trần là cảnh báo, không bắt buộc', () => {
    expect(notificationType('budget.warning')).toMatchObject({ severity: 'warning', mandatoryInApp: false })
  })
  it('Máy: mất kết nối gửi cùng nhịp Cần bạn, nối lại trước giờ gửi thì thôi', () => {
    expect(notificationType('computer.lost')).toMatchObject({ group: 'Máy', severity: 'warning', defaultChannels: ['in_app', 'push', 'chat', 'email'], delaySec: { push: 45, chat: 45, email: 600 }, skipWhenResolved: true })
  })

  it('Cần bạn: thẻ bot và workflow chờ duyệt báo sớm, xử lý rồi thì thôi', () => {
    for (const code of ['card.approval', 'card.question', 'card.secret', 'card.connection', 'card.takeover', 'workflow.approval']) {
      expect(notificationType(code)).toMatchObject({ group: 'Cần bạn', severity: 'warning', mandatoryInApp: true, defaultChannels: ['in_app', 'push', 'chat', 'email'], delaySec: { push: 45, chat: 45, email: 600 }, skipWhenResolved: true })
    }
  })
  it('loại lạ thì undefined', () => { expect(notificationType('x.y')).toBeUndefined() })
  it('kênh và giới hạn', () => {
    expect(NOTIFICATION_CHANNELS).toEqual(['in_app', 'push', 'email', 'chat'])
    expect(NOTIFY_LIMITS).toEqual({ title: 120, body: 500, actions: 2, page: 30 })
  })
  it('mọi kênh mặc định đều là kênh có thật', () => {
    for (const t of NOTIFICATION_TYPES) for (const c of t.defaultChannels) expect(NOTIFICATION_CHANNELS).toContain(c)
  })
})

describe('Theo dõi gấp', () => {
  it('cảnh báo, trong app và chat, không bắt buộc', () => {
    expect(notificationType('today.watch_urgent')).toMatchObject({ label: 'Theo dõi: mục gấp', group: 'Trợ lý', severity: 'warning', defaultChannels: ['in_app', 'chat'], mandatoryInApp: false })
  })
})

describe('bản tin sáng', () => {
  it('thông tin, gửi app, email và chat, không bắt buộc', () => {
    expect(notificationType('today.briefing')).toMatchObject({ label: 'Bản tin sáng', group: 'Trợ lý', severity: 'info', defaultChannels: ['in_app', 'email', 'chat'], mandatoryInApp: false })
  })
})

describe('Kho: đồng bộ lỗi', () => {
  it('cảnh báo, trong app và email, không bắt buộc', () => {
    expect(notificationType('kb.sync_failed')).toMatchObject({ label: 'Kho: đồng bộ lỗi', group: 'Kho kiến thức', severity: 'warning', defaultChannels: ['in_app', 'email'], mandatoryInApp: false })
  })
})

it('GĐ 4: báo xong việc nền', () => {
  expect(notificationType('issue.work_done')).toMatchObject({ group: 'Việc nền', severity: 'info', defaultChannels: ['in_app', 'chat'], mandatoryInApp: false })
})

it('GĐ 4: bot trễ hẹn', () => {
  expect(notificationType('promise.overdue')).toMatchObject({ label: 'Bot trễ hẹn với bạn', group: 'Trợ lý', severity: 'warning', defaultChannels: ['in_app', 'chat'], mandatoryInApp: false })
})
