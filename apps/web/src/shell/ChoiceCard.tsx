import { Icon } from '../components/Icon.tsx'
import { useThreadAccess } from './ThreadAccess.tsx'

export function ChoiceCard({ card, answered, onChoose }: {
  card: { question: string; options: string[] }; answered: boolean; onChoose: (text: string) => void
}) {
  // Đang xem thread người khác: lựa chọn chỉ để đọc.
  const { readOnly } = useThreadAccess()
  return (
    <section className="card" aria-label="Câu hỏi của bot">
      <h2>{card.question}</h2>
      {answered
        ? <p className="state"><Icon name="check" />Đã chọn</p>
        : <div className="options">{card.options.map((o, i) => (
            <button type="button" key={o} className={`option${i === 0 ? ' primary' : ''}`} disabled={readOnly} onClick={() => onChoose(o)}>
              <span className="key">{'ABCDEF'[i]}</span>{o}
            </button>
          ))}</div>}
    </section>
  )
}
