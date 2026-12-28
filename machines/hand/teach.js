// Ghi thao tác của người dạy ở mức phần tử, gửi về aris-hand qua binding __arisTeach.
// Mô tả phần tử theo đúng cách snapshot.js đặt vai trò và tên, để bản nháp viết bước theo tên mà browser_act dùng được.
// Không đọc cookie, localStorage hay nội dung trang ngoài phần tử được thao tác; giá trị ô bí mật không bao giờ rời trang.
(() => {
  if (window.__arisTeachOn) return
  const send = window.__arisTeach
  if (typeof send !== 'function') return
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=combobox],[contenteditable=true],[onclick]'
  const clean = (s) => (s || '').trim().replace(/\s+/g, ' ').slice(0, 80)
  const nameOf = (e) => clean(e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.innerText || e.placeholder || e.title || e.alt || e.getAttribute('name') || (e.type === 'submit' || e.type === 'button' ? e.value : ''))
  const roleOf = (e) => { const tag = e.tagName.toLowerCase(); return e.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (e.type || 'text') : tag) }
  const isField = (e) => e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT'
  const noText = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'color', 'range'])
  const editable = (e) => e.isContentEditable || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || (e.tagName === 'INPUT' && !noText.has(e.type))

  // Ô bí mật: type=password, autocomplete one-time-code/cc-*/…-password, hoặc nhãn/tên chứa từ khoá (không phân biệt hoa thường).
  const words = ['mật khẩu', 'mat khau', 'matkhau', 'password', 'passwd', 'passcode', 'otp', 'mã xác', 'ma xac', 'one-time']
  const norm = (s) => String(s || '').normalize('NFC').toLowerCase()
  const seenSecret = new WeakSet()
  const isSecret = (e) => {
    if (seenSecret.has(e)) return true // ô "hiện mật khẩu" đổi sang text vẫn là bí mật
    const ac = norm(e.getAttribute('autocomplete')).split(/\s+/)
    const labelled = (e.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.innerText || '')
    const hay = norm([...(e.labels ? [...e.labels].map((l) => l.innerText) : []), ...labelled, e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.getAttribute('name'), e.id, e.title].join(' '))
    const secret = e.type === 'password' || ac.some((t) => t === 'one-time-code' || t === 'current-password' || t === 'new-password' || t.startsWith('cc-')) || words.some((w) => hay.includes(w))
    if (secret) seenSecret.add(e)
    return secret
  }

  const selectorOf = (e) => {
    const parts = []
    for (let n = e; n && n.nodeType === 1 && parts.length < 5; n = n.parentElement) {
      if (n.id) { parts.unshift(`#${CSS.escape(n.id)}`); break }
      let p = n.tagName.toLowerCase()
      const nm = n.getAttribute('name')
      if (nm) p += `[name="${CSS.escape(nm)}"]`
      else if (n.parentElement) {
        const sib = [...n.parentElement.children].filter((c) => c.tagName === n.tagName)
        if (sib.length > 1) p += `:nth-of-type(${sib.indexOf(n) + 1})`
      }
      parts.unshift(p)
    }
    return parts.join(' > ').slice(0, 300)
  }
  const describe = (e) => {
    const tag = e.tagName.toLowerCase()
    const form = tag === 'form'
    const role = form ? 'form' : roleOf(e)
    const name = form ? clean(e.getAttribute('aria-label') || e.getAttribute('name') || e.id) : nameOf(e)
    let index = 0
    if (!form && e.matches(sel)) {
      for (const o of document.querySelectorAll(sel)) {
        if (o === e) break
        if (roleOf(o) === role && nameOf(o) === name) index++
      }
    }
    return {
      role, name, tag, index, selector: selectorOf(e),
      label: clean(e.labels?.[0]?.innerText || ''),
      placeholder: clean(e.getAttribute('placeholder') || ''),
      text: form || isField(e) || e.isContentEditable ? '' : clean(e.innerText),
    }
  }
  const emit = (kind, e, extra) => {
    try { send(JSON.stringify({ t: Date.now(), kind, url: location.href, title: document.title, target: e ? describe(e) : null, ...extra })) } catch {}
  }

  const dirty = new Set() // ô đã gõ mà chưa ghi; chỉ giữ phần tử, không đọc giá trị
  const last = new WeakMap() // giá trị đã ghi lần trước, chỉ nằm trong trang
  const fieldValue = (e) => e.isContentEditable ? e.innerText : e.tagName === 'SELECT' && e.multiple ? [...e.selectedOptions].map((o) => o.value).join(',') : e.value
  const flush = (e) => {
    dirty.delete(e)
    const v = String(fieldValue(e) ?? '')
    if (last.get(e) === v) return
    last.set(e, v)
    emit(e.tagName === 'SELECT' ? 'select' : 'input', e, isSecret(e) ? { secret: true } : { value: v.slice(0, 4000) })
  }
  const flushAll = () => { for (const e of [...dirty]) flush(e) }
  const origin = (ev) => {
    let t = ev.composedPath ? ev.composedPath()[0] : ev.target
    if (t && t.nodeType !== 1) t = t.parentElement
    return t && t.nodeType === 1 ? t : null
  }
  const fieldOf = (ev) => {
    const t = origin(ev)
    if (!t) return null
    if (t.isContentEditable) { let h = t; while (h.parentElement?.isContentEditable) h = h.parentElement; return h }
    return editable(t) ? t : null
  }

  const handlers = {
    input: (ev) => { const e = fieldOf(ev); if (e) dirty.add(e) },
    change: (ev) => { const e = fieldOf(ev); if (e) flush(e) }, // checkbox/radio đã có bước click
    focusout: (ev) => { const e = fieldOf(ev); if (e && dirty.has(e)) flush(e) },
    keydown: (ev) => {
      if (!['Enter', 'Tab', 'Escape'].includes(ev.key) || ev.isComposing) return
      const e = fieldOf(ev)
      if (e && dirty.has(e)) flush(e)
      const t = origin(ev)
      emit('key', t && t !== document.body && t !== document.documentElement ? t : null, { key: ev.key })
    },
    click: (ev) => {
      if (!ev.isTrusted) return
      const t = origin(ev)
      if (!t || t === document.body || t === document.documentElement) return
      const it = t.closest(sel)
      if (it && editable(it)) return // bấm vào ô nhập: bước nhập sau đó đã đủ
      flushAll()
      if (it) emit('click', it)
      else if (t.tagName === 'CANVAS' || !clean(t.innerText)) emit('click', null, { x: Math.round(ev.clientX), y: Math.round(ev.clientY) })
      else emit('click', t)
    },
    submit: (ev) => {
      const f = ev.target
      if (f?.tagName !== 'FORM') return
      for (const e of f.elements) if (dirty.has(e)) flush(e)
      emit('submit', f, { secret: [...f.elements].some((e) => isField(e) && isSecret(e)) })
    },
    pagehide: flushAll,
  }
  for (const [k, fn] of Object.entries(handlers)) window.addEventListener(k, fn, true)
  Object.defineProperty(window, '__arisTeachOn', {
    configurable: true,
    value: () => { for (const [k, fn] of Object.entries(handlers)) window.removeEventListener(k, fn, true); delete window.__arisTeachOn },
  })
})()
