import { costLine, safeMoney, type MoneyPolicy } from '../lib/money.ts'

export interface RunCost { usd: number; tokens: number; estimated: boolean; unpriced: boolean; share: number | null; show: boolean }

/** Dòng chi phí dưới tin bot cuối của lượt; máy chủ quyết định có hiện không (không bao giờ hiện cho khách). */
export function RunCostLine({ cost, money }: { cost: RunCost; money: MoneyPolicy }) {
  if (!cost.show) return null
  return <p className="rc-line num">{costLine(cost, safeMoney(money))}</p>
}
