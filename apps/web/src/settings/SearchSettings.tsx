import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { fmtHm } from '../lib/time.ts'

type OrgSearch = Awaited<ReturnType<Rpc['orgSearch']['get']>>
type Chain = OrgSearch['chain']
type Source = Chain[number]['source']
type KeySource = 'brave' | 'tavily'

const KEY = ['org-search']
const NAMES: Record<Source, string> = { brave: 'Brave', tavily: 'Tavily', deepseek: 'DeepSeek', duckduckgo: 'DuckDuckGo' }
const isKeySource = (s: Source): s is KeySource => s === 'brave' || s === 'tavily'
const codeOf = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '')

/** Nguồn có dùng được không (có khoá, hoặc không cần khoá). Nguồn chưa có khoá thì công tắc mờ. */
function ready(o: OrgSearch, s: Source) {
  if (s === 'brave') return o.hasBraveKey
  if (s === 'tavily') return o.hasTavilyKey
  if (s === 'deepseek') return o.deepseekReady
  return true
}

/** Dòng phụ dưới trạng thái. Gợi ý Brave không kèm tên miền vì chưa kiểm trang thật. */
function subOf(o: OrgSearch, s: Source) {
  if (s === 'deepseek') return o.deepseekReady ? 'Dùng key DeepSeek trong Models' : 'Thêm khoá DeepSeek ở mục Models để dùng nguồn này'
  if (s === 'duckduckgo') return 'Không cần khoá · hay bị DuckDuckGo chặn, nên tắt sẵn'
  if (ready(o, s)) return 'Khoá đã lưu'
  return s === 'tavily' ? 'Lấy khoá ở app.tavily.com' : 'Lấy khoá trong trang quản lý Brave Search API'
}

/** Lỗi lưu khoá: chỉ BAD_REQUEST là khoá sai (viền đỏ); lỗi khác (mạng, nhà cung cấp không trả lời) là câu chung. Không hiện chữ thô của lỗi. */
type KeyError = { wrong: boolean; text: string }
function keyErrorOf(e: unknown, s: KeySource): KeyError {
  return codeOf(e) === 'BAD_REQUEST'
    ? { wrong: true, text: `${NAMES[s]} không nhận khoá này. Kiểm lại khoá rồi lưu lại.` }
    : { wrong: false, text: `Chưa thử được khoá với ${NAMES[s]}. Thử lại sau.` }
}

/** Ô khoá trong dòng nguồn: dạng mật khẩu có Hiện, Lưu, Huỷ. Khoá xoá khỏi state ngay khi gửi. */
function KeyField({ source, busy, error, onSave, onCancel }: { source: KeySource; busy: boolean; error: KeyError | null; onSave(v: string): void; onCancel(): void }) {
  const [v, setV] = useState('')
  const [shown, setShown] = useState(false)
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { box.current?.focus() }, [])
  const name = NAMES[source]
  const submit = (e: FormEvent) => { e.preventDefault(); const x = v.trim(); if (!x || busy) return; setV(''); onSave(x) }
  return (
    <form className="ws-edit oc-edit" onSubmit={submit}>
      <div className="oc-inputs">
        <span className={error?.wrong ? 'oc-input bad' : 'oc-input'}>
          <input className="mono" aria-label={`Khoá ${name}`} type={shown ? 'text' : 'password'} value={v} autoComplete="off" spellCheck={false} ref={box} aria-invalid={!!error?.wrong}
            onChange={(e) => setV(e.target.value)} />
          <button type="button" className="oc-show" onClick={() => setShown(!shown)}>{shown ? 'Ẩn' : 'Hiện'}</button>
        </span>
        <button type="submit" className="kn-btn primary" disabled={busy || !v.trim()}>Lưu</button>
        <button type="button" className="kn-btn plain" disabled={busy} onClick={onCancel}>Huỷ</button>
      </div>
      {error
        ? <p className={error.wrong ? 'oc-err' : 'oc-err soft'} role="alert"><Icon name="warn" />{error.text}</p>
        : <p className="kn-hint">{`Bấm Lưu thì aris thử khoá với ${name} ngay. Khoá được mã hoá và không hiện lại.`}</p>}
    </form>
  )
}

/**
 * Gửi thứ tự nguồn tuần tự: mỗi lúc chỉ một lời gọi setChain. Thao tác trong lúc chờ chỉ đổi giao diện và ghi lại thứ tự mới nhất,
 * lời gọi xong thì gửi tiếp thứ tự đó (thứ tự cuối cùng thắng). Lời gọi cuối xong thì lấy theo trả lời của máy chủ; lỗi thì về thứ tự máy chủ đã nhận.
 */
function useChainSaver(onError: (failed: boolean) => void) {
  const rpc = useRpc(); const qc = useQueryClient()
  const busy = useRef(false), queued = useRef<Chain | null>(null), confirmed = useRef<Chain | null>(null)
  const send = async (chain: Chain) => {
    busy.current = true
    try {
      const o = await rpc.orgSearch.setChain({ chain })
      confirmed.current = o.chain
      const next = queued.current
      queued.current = null
      if (next) { qc.setQueryData<OrgSearch>(KEY, (cur) => ({ ...o, chain: cur?.chain ?? next })); void send(next); return }
      busy.current = false
      qc.setQueryData(KEY, o)
    } catch {
      busy.current = false; queued.current = null
      const back = confirmed.current
      qc.setQueryData<OrgSearch>(KEY, (cur) => (cur && back ? { ...cur, chain: back } : cur))
      onError(true)
    }
  }
  const save = (chain: Chain) => {
    const cur = qc.getQueryData<OrgSearch>(KEY)
    if (!cur) return
    // Bỏ lần tải lại đang chạy (vd. khi quay lại cửa sổ) để nó không đè thứ tự vừa đổi.
    void qc.cancelQueries({ queryKey: KEY })
    if (!busy.current) confirmed.current = cur.chain
    qc.setQueryData<OrgSearch>(KEY, { ...cur, chain })
    onError(false)
    if (busy.current) { queued.current = chain; return }
    void send(chain)
  }
  return { save, busy }
}

/** Kết nối của công ty → Tìm kiếm web (bản vẽ B1, chỉ quản trị): bốn nguồn theo thứ tự chuỗi dự phòng, nút lên/xuống, công tắc, khoá Brave và Tavily. */
export function SearchSettings() {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => rpc.orgSearch.get({}) })
  const [edit, setEdit] = useState<KeySource | null>(null)
  const [confirm, setConfirm] = useState<KeySource | null>(null)
  const [chainFailed, setChainFailed] = useState(false)
  const [said, setSaid] = useState('')
  const [focusTo, setFocusTo] = useState<{ source: Source; dir: 'up' | 'down' } | null>(null)
  const arrows = useRef(new Map<string, HTMLButtonElement>())
  const chain = useChainSaver(setChainFailed)
  // Lưu xong chỉ đóng ô của chính lần lưu đó: người dùng có thể đã mở ô khác trong lúc chờ.
  const setKey = useMutation({
    mutationFn: (v: { source: KeySource; key: string | null }) => rpc.orgSearch.setKey(v),
    onSuccess: (o, v) => {
      // Đang gửi thứ tự thì giữ thứ tự trên màn hình, lấy phần còn lại theo máy chủ.
      qc.setQueryData<OrgSearch>(KEY, (cur) => (chain.busy.current && cur ? { ...o, chain: cur.chain } : o))
      setEdit((e) => (e === v.source ? null : e)); setConfirm(null)
    },
  })
  const o = q.data
  const open = (s: KeySource) => { setKey.reset(); setConfirm(null); setEdit(s) }
  const move = (i: number, d: -1 | 1) => {
    if (!o) return
    const c = [...o.chain]; const j = i + d
    if (j < 0 || j >= c.length) return
    ;[c[i], c[j]] = [c[j]!, c[i]!]
    const s = c[j]!.source
    chain.save(c)
    setSaid(`${NAMES[s]} ${d < 0 ? 'lên' : 'xuống'} vị trí ${j + 1}`)
    setFocusTo({ source: s, dir: d < 0 ? 'up' : 'down' })
  }
  const toggle = (s: Source, on: boolean) => { if (o) chain.save(o.chain.map((e) => (e.source === s ? { ...e, enabled: on } : e))) }
  // Dòng vừa đổi chỗ: giữ focus ở cùng nút của dòng đó; nút đó mờ (đã ở đầu hay cuối) thì sang nút kia.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chạy lại khi thứ tự đổi
  useEffect(() => {
    if (!focusTo) return
    const same = arrows.current.get(`${focusTo.source}:${focusTo.dir}`)
    const other = arrows.current.get(`${focusTo.source}:${focusTo.dir === 'up' ? 'down' : 'up'}`)
    ;(same && !same.disabled ? same : other)?.focus()
  }, [focusTo, o?.chain])
  const arrowRef = (k: string) => (el: HTMLButtonElement | null) => { if (el) arrows.current.set(k, el); else arrows.current.delete(k) }

  return (
    <section className="ws" aria-labelledby="ws-h">
      <div className="ws-head">
        <h3 className="kn-h" id="ws-h">Tìm kiếm web</h3>
        <p className="ws-sum">Bot tìm theo thứ tự dưới đây. Nguồn tắt, chưa có khoá hay đang lỗi thì aris tự chuyển sang nguồn kế tiếp.</p>
      </div>
      <p className="visually-hidden" aria-live="polite">{said}</p>
      {q.isPending && <p className="kn-empty">Đang tải…</p>}
      {q.isError && !o && (
        <p className="form-error ws-load" role="alert">Không tải được cài đặt tìm kiếm.
          <button type="button" className="text-act" disabled={q.isFetching} onClick={() => void q.refetch()}>Thử lại</button></p>
      )}
      {o && (
        <div className="kn-card">
          {o.chain.map((e, i) => {
            const s = e.source, name = NAMES[s], ok = ready(o, s), err = o.errors[s], keyed = isKeySource(s)
            const editing = keyed && edit === s
            const stId = `ws-st-${s}`
            const delErr = keyed && setKey.error && setKey.variables?.source === s && setKey.variables.key === null
            return (
              <div key={s} className="ws-row">
                <span className="ws-arrows">
                  <button type="button" ref={arrowRef(`${s}:up`)} className="ws-arrow up" aria-label={`Đưa ${name} lên`} disabled={i === 0} onClick={() => move(i, -1)}><Icon name="down" /></button>
                  <button type="button" ref={arrowRef(`${s}:down`)} className="ws-arrow" aria-label={`Đưa ${name} xuống`} disabled={i === o.chain.length - 1} onClick={() => move(i, 1)}><Icon name="down" /></button>
                </span>
                <span className="ws-num" aria-hidden="true">{i + 1}</span>
                <span className="ws-text">
                  <span className="ws-line">
                    <span className="ws-name">{name}</span>
                    {!ok
                      ? <span className="ws-st faint" id={stId}>{s === 'deepseek' ? 'Chưa có khoá DeepSeek' : 'Chưa có khoá'}</span>
                      : err
                        ? <span className="ws-st warn" id={stId}><Icon name="warn" />{`Lỗi lần gần nhất: ${err.message} · ${fmtHm(err.at)}`}</span>
                        : <span className="ws-st ok" id={stId}><Icon name="check" />Dùng được</span>}
                  </span>
                  <span className="kn-sub">{subOf(o, s)}</span>
                </span>
                {keyed && !editing && (ok
                  ? confirm === s
                    ? <span className="kn-acts ws-acts"><button type="button" className="kn-act neg" disabled={setKey.isPending} onClick={() => setKey.mutate({ source: s, key: null })}>Xoá hẳn</button><button type="button" className="kn-act" onClick={() => { setKey.reset(); setConfirm(null) }}>Huỷ</button></span>
                    : <span className="kn-acts ws-acts"><button type="button" className="kn-act" aria-label={`Thay khoá ${name}`} onClick={() => open(s)}>Thay</button><button type="button" className="kn-act neg" aria-label={`Xoá khoá ${name}`} onClick={() => { setKey.reset(); setConfirm(s) }}>Xoá</button></span>
                  : <span className="ws-acts"><button type="button" className="kn-btn primary" aria-label={`Thêm khoá ${name}`} onClick={() => open(s)}>Thêm khoá</button></span>)}
                <input type="checkbox" className="switch ws-sw" role="switch" aria-label={`Bật ${name}`} checked={ok && e.enabled} aria-checked={ok && e.enabled} disabled={!ok} aria-describedby={ok ? undefined : stId}
                  onChange={(ev) => toggle(s, ev.target.checked)} />
                {editing && <KeyField source={s} busy={setKey.isPending} error={setKey.error ? keyErrorOf(setKey.error, s) : null}
                  onCancel={() => { setKey.reset(); setEdit(null) }} onSave={(key) => setKey.mutate({ source: s, key })} />}
                {delErr
                  ? <p className="oc-err ws-edit" role="alert"><Icon name="warn" />{`Không xoá được khoá ${name}. Thử lại sau.`}</p>
                  : confirm === s && <p className="kn-hint ws-edit">{`Xoá khoá thì bot không tìm qua ${name} nữa, aris chuyển sang nguồn kế tiếp.`}</p>}
              </div>
            )
          })}
        </div>
      )}
      {chainFailed && <p className="form-error" role="alert">Không lưu được thứ tự nguồn. Thử lại sau.</p>}
    </section>
  )
}
