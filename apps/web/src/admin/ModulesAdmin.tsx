import '../styles/care.css'
import { useId, useRef, useState, type ComponentProps } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MODULES, type ModuleKey } from '@aris/contracts/modules'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

const KEY = ['admin', 'features']
const labelOf = (k: string) => MODULES[k as ModuleKey]?.label ?? k

function ConfirmOff({ label, note, dependents, busy, onCancel, onOff }: { label: string; note: string; dependents: string[]; busy: boolean; onCancel(): void; onOff(): void }) {
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose: onCancel, busy })
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="alertdialog" aria-modal="true" aria-labelledby="md-h">
      <div className="ng-head"><h2 id="md-h">{`Tắt ${label}?`}</h2></div>
      <p className="kn-note">{note}</p>
      {dependents.length > 0 && <p className="kn-note">{`${dependents.map(labelOf).join(', ')} cũng tắt theo, bật lại ${label} thì chúng chạy lại.`}</p>}
      <div className="kn-end">
        <button type="button" className="kn-btn" onClick={onCancel}>Huỷ</button>
        <button type="button" className="kn-btn primary" disabled={busy} onClick={onOff}>Tắt</button>
      </div>
    </div></div>
  )
}

/** Quản trị → Module (lớp Module): bật tắt từng module của công ty, dựng từ manifest. Tắt hỏi xác nhận, bật thì không. */
export function ModulesAdmin() {
  const rpc = useRpc(); const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: KEY, queryFn: () => rpc.admin.features.get({}) })
  const [asking, setAsking] = useState<string | null>(null)
  const set = useMutation({
    mutationFn: (v: { key: string; enabled: boolean }) => rpc.admin.features.set(v),
    onSuccess: (r) => { qc.setQueryData(KEY, r); for (const k of [['inbox-summary'], ['admin', 'overview'], ['channels'], ['me']]) void qc.invalidateQueries({ queryKey: k }) },
    onSettled: () => setAsking(null),
  })
  const f = q.data?.features ?? []
  const ask = f.find((x) => x.key === asking)
  return (
    <section className="adm-card mrv-card" aria-label="Module">
      <header><h2>Module</h2></header>
      {q.isPending && <p className="adm-empty">Đang tải…</p>}
      {f.map((x) => (
        <div key={x.key} className="mrv-adm-row care-feature">
          <span className="care-feature-ico" aria-hidden="true"><Icon name={x.icon as ComponentProps<typeof Icon>['name']} /></span>
          <span className="adm-li-t"><b id={`${id}-${x.key}`}>{x.label}</b><span className="adm-faint">{x.description}</span>
            {x.requires.length > 0 && <span className="adm-faint">{`Cần: ${x.requires.map(labelOf).join(', ')}`}</span>}
            {x.uses.length > 0 && <span className="adm-faint">{`Dùng cùng: ${x.uses.map(labelOf).join(', ')}`}</span>}
          </span>
          <input type="checkbox" className="switch" role="switch" aria-checked={x.enabled} aria-labelledby={`${id}-${x.key}`} checked={x.enabled} disabled={set.isPending}
            onChange={(e) => { if (e.target.checked) set.mutate({ key: x.key, enabled: true }); else setAsking(x.key) }} />
        </div>
      ))}
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
      {ask && <ConfirmOff label={ask.label} note={ask.offNote} dependents={ask.dependents} busy={set.isPending} onCancel={() => setAsking(null)} onOff={() => set.mutate({ key: ask.key, enabled: false })} />}
    </section>
  )
}
