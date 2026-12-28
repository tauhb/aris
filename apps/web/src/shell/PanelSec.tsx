import { type ReactNode, useEffect, useId, useState } from 'react'
import { Icon } from '../components/Icon.tsx'

/** Một khối thu gọn trong ngăn bot: tiêu đề, số liệu bên phải, tách khối bằng đường kẻ. */
export function PanelSec({ title, meta, defaultOpen = true, openTick = 0, tools, flush, children }: {
  title: string; meta?: ReactNode; defaultOpen?: boolean
  /** Tăng số này để mở khối từ nơi khác. */
  openTick?: number
  tools?: ReactNode
  /** Nội dung tự lo lề. */
  flush?: boolean; children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  useEffect(() => { if (openTick) setOpen(true) }, [openTick])
  const id = useId()
  return (
    <section className="psec" aria-labelledby={`${id}-h`}>
      <header>
        <h3 id={`${id}-h`}><button type="button" className="cmp-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}><Icon name="chevron" />{title}</button></h3>
        {open && tools}
        {meta !== undefined && meta !== null && <span className="psec-meta">{meta}</span>}
      </header>
      {open && <div id={id} className={flush ? 'psec-flush' : 'psec-body'}>{children}</div>}
    </section>
  )
}
