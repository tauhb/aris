// Form "Gửi tin": chọn đích (thành viên, kênh, trả lời người đang nhắn, email) rồi các ô theo đích.
import { useEffect, useState } from 'react'
import { VarInput } from '../VarInput.tsx'
import { Field, MemberPicker, useChannelTargets, useSpaceChannels, type FormProps } from './shared.tsx'

const DEST: Array<[string, string]> = [['member', 'Thành viên'], ['channel', 'Kênh'], ['reply', 'Người đang nhắn (trả lời)'], ['email', 'Email']]

function defaults(to: string, text: string): Record<string, unknown> {
  switch (to) {
    case 'channel': return { to, channelId: '', threadId: '', text }
    case 'reply': return { to, text }
    case 'email': return { to, address: '', subject: '', text }
    default: return { to: 'member', userIds: [], text }
  }
}

export function SendForm({ cfg, set, replace, options, spaceId, workflowId, triggerKind }: FormProps) {
  const to: string = cfg.to ?? 'member'
  const { channels, pending, error } = useSpaceChannels(spaceId)
  const chId: string = to === 'channel' ? (cfg.channelId ?? '') : ''
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  useEffect(() => { setSearch(''); setQ('') }, [chId])
  const targets = useChannelTargets(workflowId, chId, q)
  const threadId: string = cfg.threadId ?? ''
  const isVar = threadId.includes('{{')
  const threads = targets.data?.threads ?? []
  return (
    <>
      <Field label="Gửi tới">
        {(id) => <select id={id} value={to} onChange={(e) => replace(defaults(e.target.value, cfg.text ?? ''))}>{DEST.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
      </Field>
      {to === 'member' && <MemberPicker spaceId={spaceId} label="Người nhận" value={cfg.userIds ?? []} onChange={(userIds) => set({ userIds })} />}
      {to === 'channel' && (
        <>
          <Field label="Kênh" hint={error != null ? 'Không tải được danh sách kênh.' : pending ? 'Đang tải danh sách kênh…' : undefined}>
            {(id) => (
              <select id={id} value={cfg.channelId ?? ''} onChange={(e) => set({ channelId: e.target.value, threadId: '' })}>
                <option value="">Chọn kênh</option>
                {cfg.channelId && !pending && !channels.some((c) => c.id === cfg.channelId) && <option value={cfg.channelId}>Kênh bạn không xem được hoặc không còn</option>}
                {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </Field>
          {chId && (
            <Field label="Tìm cuộc trò chuyện" hint="Gõ một phần tên để tìm trong kênh (hiện tối đa 200 cuộc mới nhất).">
              {(id) => <input id={id} type="search" value={search} maxLength={100} autoComplete="off" onChange={(e) => setSearch(e.target.value)} />}
            </Field>
          )}
          {chId && (
            <Field label="Chọn cuộc trò chuyện" hint={targets.error != null ? 'Không tải được danh sách cuộc trò chuyện (kênh bạn không xem được hoặc không còn). Vẫn nhập được mã hoặc biến bên dưới.' : targets.isPending ? 'Đang tải danh sách cuộc trò chuyện…' : undefined}>
              {(id) => (
                <select id={id} value={isVar ? '' : threadId} onChange={(e) => set({ threadId: e.target.value })}>
                  <option value="">{isVar ? 'Đang dùng biến bên dưới' : 'Chọn cuộc trò chuyện'}</option>
                  {threadId && !isVar && !threads.some((t) => t.id === threadId) && <option value={threadId}>Cuộc trò chuyện đã chọn</option>}
                  {threads.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.kind === 'group' ? 'nhóm' : 'cá nhân'})</option>)}
                </select>
              )}
            </Field>
          )}
          <VarInput label="Cuộc trò chuyện (mã hoặc biến)" value={threadId} options={options} maxLength={200} hint="Mã cuộc trò chuyện trong kênh, ví dụ biến Cuộc trò chuyện của bước kích hoạt tin kênh." onChange={(v) => set({ threadId: v })} />
        </>
      )}
      {to === 'reply' && triggerKind !== 'trigger.channel' && <p className="wf-note warn" role="note">Chỉ dùng được khi kích hoạt là Tin nhắn trong kênh.</p>}
      {to === 'email' && (
        <>
          <VarInput label="Địa chỉ email" value={cfg.address ?? ''} options={options} maxLength={300} onChange={(v) => set({ address: v })} />
          <VarInput label="Tiêu đề" value={cfg.subject ?? ''} options={options} maxLength={200} onChange={(v) => set({ subject: v })} />
        </>
      )}
      <VarInput label={to === 'email' ? 'Nội dung thư' : 'Nội dung tin'} multiline rows={5} maxLength={to === 'email' ? 10000 : 4000} value={cfg.text ?? ''} options={options} onChange={(v) => set({ text: v })} />
      {to === 'email' && <small className="wf-hint">Không cần nối tài khoản email: nếu người bật workflow chưa nối thì thư gửi bằng email hệ thống.</small>}
    </>
  )
}
