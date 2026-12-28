import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { errText, type KbCollection } from './types.ts'

/**
 * Hộp tạo / sửa bộ tài liệu của space: tên, mô tả (bot đọc để biết khi nào nên tìm), Dành cho khách, Hiện nguồn cho khách
 * (chỉ bật được khi Dành cho khách; bỏ Dành cho khách thì tắt theo). Tạo xong tải lại danh sách bộ rồi mới báo onDone,
 * để trang mở bộ mới mà không bị đưa về trang không id vì danh sách cũ chưa có bộ đó.
 */
export function CollectionForm({ spaceId, collection, onClose, onDone }: { spaceId: string; collection?: KbCollection; onClose(): void; onDone(id: string): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const edit = !!collection
  const [name, setName] = useState(collection?.name ?? '')
  const [desc, setDesc] = useState(collection?.description ?? '')
  const [guests, setGuests] = useState(collection?.forGuests ?? false)
  const [showSrc, setShowSrc] = useState(collection?.showSourcesToGuests ?? false)
  const save = useMutation({
    mutationFn: async () => {
      const v = { name: name.trim(), description: desc.trim(), forGuests: guests, showSourcesToGuests: guests && showSrc }
      const id = collection ? (await rpc.kb.update({ id: collection.id, ...v }), collection.id) : (await rpc.kb.create({ spaceId, ...v })).id
      await qc.invalidateQueries({ queryKey: ['kb-list'] })
      return id
    },
    onSuccess: (id) => onDone(id),
  })
  const box = useRef<HTMLFormElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose, busy: save.isPending })
  useEffect(() => { nameRef.current?.focus() }, [])
  const title = edit ? 'Sửa bộ tài liệu' : 'Tạo bộ tài liệu'
  const ready = !!name.trim() && !save.isPending
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={box} className="ng kb-form" role="dialog" aria-modal="true" aria-labelledby="kb-form-h" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
        <div className="ng-head"><h2 id="kb-form-h">{title}</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <div className="field"><label htmlFor="kb-form-name">Tên bộ</label><input id="kb-form-name" ref={nameRef} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field">
          <label htmlFor="kb-form-desc">Mô tả (bot đọc để biết khi nào nên tìm)</label>
          <textarea id="kb-form-desc" value={desc} maxLength={500} placeholder="Ví dụ: Chính sách nghỉ phép, lương thưởng, quy trình tuyển dụng." onChange={(e) => setDesc(e.target.value)} />
        </div>
        <div className="kb-check">
          <input id="kb-form-guests" type="checkbox" aria-describedby="kb-form-guests-h" checked={guests} onChange={(e) => { setGuests(e.target.checked); if (!e.target.checked) setShowSrc(false) }} />
          <label htmlFor="kb-form-guests">Dành cho khách</label>
          <small id="kb-form-guests-h">Bot trả lời khách ở kênh ngoài được tìm trong bộ này.</small>
        </div>
        <div className="kb-check">
          <input id="kb-form-src" type="checkbox" aria-describedby="kb-form-src-h" checked={guests && showSrc} disabled={!guests} onChange={(e) => setShowSrc(e.target.checked)} />
          <label htmlFor="kb-form-src">Hiện nguồn cho khách</label>
          <small id="kb-form-src-h">Câu trả lời cho khách có dòng nguồn ghi tên tài liệu.</small>
        </div>
        {save.error && <p className="form-error" role="alert">{errText(save.error)}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ready}>{edit ? 'Lưu' : 'Tạo bộ'}</button>
        </div>
      </form>
    </div>
  )
}
