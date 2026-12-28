import { useId } from 'react'
import type { Dept, OrgScope, SpaceItem } from './util.ts'

/** Phạm vi rỗng mà không chọn Toàn công ty thì chưa dùng được (máy chủ không tự hiểu là Toàn công ty). */
export const scopeEmpty = (v: OrgScope) => !v.all && v.departmentIds.length === 0 && v.spaceIds.length === 0
/** Phạm vi gửi lên máy chủ: Toàn công ty thì bỏ hết ô tích. */
export const scopeOut = (v: OrgScope): OrgScope => (v.all ? { all: true, departmentIds: [], spaceIds: [] } : v)

/** "Có hiệu lực ở": Toàn công ty / Chọn phòng ban và space (ô tích phòng ban, ô tích space), kèm câu luật khớp. */
export function ScopePicker({ value, onChange, departments, spaces }: {
  value: OrgScope; onChange: (v: OrgScope) => void; departments: Dept[]; spaces: SpaceItem[]
}) {
  const uid = useId()
  const tick = (key: 'departmentIds' | 'spaceIds', id: string, on: boolean) => onChange({ ...value, [key]: on ? [...value[key], id] : value[key].filter((x) => x !== id) })
  return (
    <fieldset className="adm-scope">
      <legend>Có hiệu lực ở</legend>
      <div className="adm-scope-box">
        <label className="adm-radio"><input type="radio" name={`${uid}-mode`} checked={value.all} onChange={() => onChange({ ...value, all: true })} />Toàn công ty</label>
        <label className="adm-radio"><input type="radio" name={`${uid}-mode`} checked={!value.all} onChange={() => onChange({ ...value, all: false })} />Chọn phòng ban và space</label>
        {!value.all && (
          <div className="adm-scope-pick">
            <div className="adm-scope-row"><span className="adm-scope-h">Phòng ban</span>
              {departments.map((d) => <label key={d.id} className="adm-check"><input type="checkbox" checked={value.departmentIds.includes(d.id)} onChange={(e) => tick('departmentIds', d.id, e.target.checked)} />{d.name}</label>)}
            </div>
            <div className="adm-scope-row"><span className="adm-scope-h">Space</span>
              {spaces.map((s) => <label key={s.id} className="adm-check"><input type="checkbox" checked={value.spaceIds.includes(s.id)} onChange={(e) => tick('spaceIds', s.id, e.target.checked)} />{s.name}</label>)}
            </div>
          </div>
        )}
      </div>
      <p className="adm-note">Bot dùng được khi chủ bot thuộc một phòng ban được tích hoặc bot ở một space được tích.</p>
    </fieldset>
  )
}
