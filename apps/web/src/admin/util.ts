import type { ComponentProps } from 'react'
import type { Icon } from '../components/Icon.tsx'
import type { Rpc } from '../lib/rpc.ts'

export type AdminSkills = Awaited<ReturnType<Rpc['admin']['skills']['list']>>
export type OrgSkill = AdminSkills['org'][number]
export type PendingSkill = AdminSkills['pending'][number]
export type Dept = Awaited<ReturnType<Rpc['admin']['departments']['list']>>[number]
/** Space không phải Cá nhân của công ty (admin.spaces.list), kể cả space quản trị chưa vào. */
export type SpaceItem = Awaited<ReturnType<Rpc['admin']['spaces']['list']>>[number]
export type OrgScope = OrgSkill['scope']

const two = (n: number) => String(n).padStart(2, '0')
export const dmy = (d: Date | string) => { const x = new Date(d); return `${two(x.getDate())}/${two(x.getMonth() + 1)}/${x.getFullYear()}` }
export const dm = (d: Date | string) => { const x = new Date(d); return `${two(x.getDate())}/${two(x.getMonth() + 1)}` }
export const hm = (d: Date | string) => { const x = new Date(d); return `${two(x.getHours())}:${two(x.getMinutes())}` }
/** Số có dấu chấm ngăn hàng nghìn (4.820.000). */
export const num = (n: number) => n.toLocaleString('vi-VN')
/** Hôm nay hh:mm, Hôm qua hh:mm, còn lại dd/mm hh:mm. */
export function when(d: Date | string, now = new Date()): string {
  const x = new Date(d)
  if (x.toDateString() === now.toDateString()) return `Hôm nay ${hm(x)}`
  if (x.toDateString() === new Date(now.getTime() - 86_400_000).toDateString()) return `Hôm qua ${hm(x)}`
  return `${dm(x)} ${hm(x)}`
}

/** Câu thao tác theo `action` (một nguồn cho Nhật ký và Tổng quan): [trước, sau] đối tượng in đậm, hay một câu không có đối tượng. */
export const AUDIT_VERB: Record<string, [string, string] | string> = {
  'member.invite': ['mời ', ' vào công ty'],
  'member.role': ['đổi vai trò của ', ''],
  'member.departments': ['đổi phòng ban của ', ''],
  'member.remove': ['gỡ ', ' khỏi công ty'],
  'department.create': ['tạo phòng ban ', ''],
  'department.rename': ['đổi tên phòng ban thành ', ''],
  'department.remove': ['xoá phòng ban ', ''],
  'skill.save': ['lưu skill công ty ', ''],
  'skill.archive': ['lưu trữ skill ', ''],
  'skill.approve': ['duyệt đề xuất skill ', ''],
  'skill.reject': ['từ chối đề xuất skill ', ''],
  'skill.promote': ['nâng skill ', ' lên công ty'],
  'skill.disable': ['tắt skill ', ''],
  'skill.enable': ['bật lại skill ', ''],
  'connection.share': ['đặt dùng chung kết nối ', ''],
  'connection.update': ['sửa dùng chung kết nối ', ''],
  'connection.unshare': ['thôi dùng chung kết nối ', ''],
  'connection.disable': ['tắt kết nối ', ''],
  'connection.enable': ['bật lại kết nối ', ''],
  'connection.revoke': ['thu hồi kết nối ', ''],
  'plugin.install': ['cài plugin ', ''],
  'plugin.update': ['cập nhật plugin ', ''],
  'plugin.uninstall': ['gỡ plugin ', ''],
  'plugin.scope': ['đổi phạm vi plugin ', ''],
  'source.add': ['thêm nguồn ', ''],
  'source.reload': ['nạp lại nguồn ', ''],
  'source.archive': ['gỡ nguồn ', ''],
  'source.scope': ['đổi phạm vi nguồn ', ''],
  'source.operations': ['sửa thao tác nguồn ', ''],
  'install_promotion.approve': ['duyệt đề xuất ', ''],
  'install_promotion.reject': ['từ chối đề xuất ', ''],
  'policy.member_install': 'đổi công tắc tự cài',
  'policy.internal_allow': 'sửa địa chỉ nội bộ được phép',
  'policy.chat_suggest': 'đổi công tắc gợi ý trả lời nhanh',
  'policy.chat_share': 'đổi công tắc chia sẻ hội thoại',
  'policy.set': ['đổi chính sách app ', ''],
  'bot.transfer': ['chuyển chủ bot ', ''],
  'org.connect': 'đổi thiết lập kết nối công ty',
  'org.search': 'đổi tìm kiếm web',
  'org.memory_review': 'đổi công tắc bot tự nhớ',
  'org.helper_model': 'đổi model phụ',
  'org.proactive': 'đổi trợ lý chủ động',
  'org.kb_create': 'tạo bộ tài liệu công ty',
  'org.kb_update': 'sửa bộ tài liệu công ty',
  'org.kb_archive': 'xoá bộ tài liệu công ty',
  'org.kb_embedding': 'đổi model embedding của Kho',
  'org.kb_rerank': 'bật hoặc tắt xếp hạng lại kết quả tìm của Kho',
  'tables.create': 'tạo bảng dữ liệu',
  'tables.archive': 'lưu trữ bảng dữ liệu',
  'tables.restore': 'khôi phục bảng dữ liệu',
  'tables.delete': 'xoá hẳn bảng dữ liệu',
  'tables.columns_save': 'đổi cột bảng dữ liệu',
  'workflows.create': 'tạo workflow',
  'workflows.publish': 'xuất bản workflow',
  'workflows.enable': 'bật workflow',
  'workflows.disable': 'tắt workflow',
  'workflows.archive': 'lưu trữ workflow',
  'workflows.delete': 'xoá hẳn workflow',
  'workflows.run': 'chạy workflow',
  'workflows.retry': 'chạy lại bước workflow',
  'workflows.cancel': 'huỷ lần chạy workflow',
  'workflows.decide': 'quyết định duyệt trong workflow',
  'workflows.rotate_key': 'đổi khoá webhook của workflow',
  'workflows.rotate_form': 'đổi đường dẫn biểu mẫu của workflow',
  'workflows.callers': 'đổi ai được gọi workflow',
  'workflows.app_output': 'đổi cho trang App đọc kết quả workflow',
  'workflows.app_link': 'gắn workflow vào trang App',
  'workflows.app_unlink': 'bỏ gắn workflow khỏi trang App',
  'org.kb_source': 'sửa nguồn của bộ công ty',
  'org.kb_sync': 'sửa đồng bộ của bộ công ty',
  'voice_credential.add': ['thêm khoá giọng ', ''],
  'voice_credential.remove': ['xoá khoá giọng ', ''],
  'org.voice_default': 'đổi giọng mặc định',
  'org.stt_default': 'đổi khoá nhận giọng',
  'org.member_voice_keys': 'đổi công tắc khoá giọng riêng',
  // Câu không có đối tượng: máy chủ chỉ trả id thô hay tên công ty cho các mã này.
  'channel.audience': 'đổi người nhắn của kênh',
  'channels.connect': 'nối hộp thư email',
  'channels.reconnect': 'nối lại hộp thư email',
  'api_key.created': ['tạo khoá API ', ''],
  'api_key.revoked': 'thu hồi khoá API',
  'chat_share.create': 'tạo link chia sẻ hội thoại',
  'chat_share.revoke': 'thu hồi link chia sẻ hội thoại',
  'feature.set': ['bật hoặc tắt module ', ''],
  'notification_pref.set': 'đổi thiết lập thông báo công ty',
  'notification_digest_hour.set': 'đổi giờ gửi email tóm tắt',
  'budget.set': ['đổi trần chi phí của ', ''],
  'budget.money': 'đổi đơn vị tiền và tỉ giá',
  'bot.budget': ['đổi trần chi phí của bot ', ''],
  'price.set': ['đặt giá ', ''],
  'price.reset': ['đưa giá ', ' về giá có sẵn'],
  'workflows.set_alert': 'đổi cảnh báo của workflow',
  'workflows.bot_draft': 'nhờ bot soạn bản nháp workflow',
  'workflows.restore_draft': 'hoàn tác bản nháp workflow về bản sao trước',
}
export type IconName = ComponentProps<typeof Icon>['name']
/** Biểu tượng theo loại kết nối. */
export const KIND_ICON: Record<'google_gmail' | 'google_calendar' | 'google_drive' | 'composio_app' | 'mcp' | 'openapi' | 'graphql', IconName> = { google_gmail: 'mail', google_calendar: 'calendar', google_drive: 'file', composio_app: 'apps', mcp: 'server', openapi: 'globe', graphql: 'globe' }
export type PeopleSkill = Awaited<ReturnType<Rpc['admin']['people']['skills']>>[number]
export type PeopleConn = Awaited<ReturnType<Rpc['admin']['people']['connections']>>[number]
export type PeopleBot = Awaited<ReturnType<Rpc['admin']['people']['bots']>>[number]
export type Member = Awaited<ReturnType<Rpc['admin']['members']['list']>>[number]

/** Trang quản trị không có luồng sự kiện cấp công ty: đề xuất skill mới và số đếm hiện trong vòng 30 giây (thêm vào đó, quay lại cửa sổ là tải lại). */
export const LIVE_MS = 30_000
