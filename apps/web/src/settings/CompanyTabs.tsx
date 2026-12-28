/** Hai tab "Của tôi n · Công ty m" của trang Kết nối của tôi (bản vẽ cd-ket-noi). */
export type CompanyTab = 'mine' | 'company'

export function CompanyTabs({ tab, onTab, mine, company, label }: { tab: CompanyTab; onTab: (t: CompanyTab) => void; mine: number | null; company: number | null; label: string }) {
  const item = (k: CompanyTab, text: string, n: number | null) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => onTab(k)}>
      {text}{n === null ? null : <> <span className="sc-n">{n}</span></>}
    </button>
  )
  return <div className="sc-tabs" role="tablist" aria-label={label}>{item('mine', 'Của tôi', mine)}{item('company', 'Công ty', company)}</div>
}
