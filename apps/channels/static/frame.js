/* Khung chat Aris: JS thuần, không build. Chữ của tin chỉ đi qua textContent, không dựng HTML từ chuỗi. */
(function () {
  'use strict'

  // ---------- Phần thuần (kiểm bằng test, xuất qua globalThis.ArisFrame) ----------

  var BACKOFF = [1000, 2000, 5000, 10000, 30000]
  function backoff(n) { return BACKOFF[Math.min(Math.max(n | 0, 0), BACKOFF.length - 1)] }
  function accentOk(s) { return typeof s === 'string' && /^#[0-9a-f]{6}$/.test(s) }

  /** `closed`: lý do máy chủ đã đóng hẳn luồng (`stream.closed`), null khi đang nối bình thường. */
  function emptyState() { return { messages: [], live: {}, typing: { bot: false, staff: false }, threadState: 'bot', more: false, closed: null } }
  function byTime(a, b) { return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0 }
  /** Tin của server xếp theo thời gian; tin tạm của khách (chưa có bản server) luôn nằm cuối, theo thứ tự gửi. */
  function arrange(list) {
    var real = [], local = []
    list.forEach(function (m) { (m.local ? local : real).push(m) })
    return real.sort(byTime).concat(local)
  }
  /** Gộp theo id: bản của server thay bản cùng id (đã có chữ, tệp); tin gửi lại không nhân đôi. */
  function mergeMessages(cur, incoming) {
    var out = cur.slice(), at = {}
    out.forEach(function (m, i) { at[m.id] = i })
    incoming.forEach(function (m) {
      var x = { id: m.id, sender: m.sender, staffName: m.staffName, text: m.text, files: m.files || [], createdAt: m.createdAt }
      if (m.rating === 1 || m.rating === -1) x.rating = m.rating
      if (at[m.id] != null) out[at[m.id]] = x
      else { at[m.id] = out.length; out.push(x) }
    })
    return arrange(out)
  }
  function copy(s) { return { messages: s.messages, live: s.live, typing: s.typing, threadState: s.threadState, more: s.more, closed: s.closed || null } }
  function omit(o, k) { var r = {}; Object.keys(o).forEach(function (x) { if (x !== k) r[x] = o[x] }); return r }

  function reduce(state, e) {
    var s = copy(state || emptyState())
    if (!e || typeof e.type !== 'string') return s
    switch (e.type) {
      case 'message.created':
        s.messages = mergeMessages(s.messages, [e])
        // Tin bot tới là bản chính thức: bỏ mọi chữ đang chạy, dù không có message.replaced đi kèm.
        if (e.sender === 'bot') s.live = {}
        break
      case 'message.delta':
        s.live = Object.assign({}, s.live); s.live[e.turnId] = (s.live[e.turnId] || '') + e.text
        break
      case 'message.replaced':
        s.live = omit(s.live, e.turnId)
        break
      case 'rating':
        s.messages = s.messages.map(function (m) {
          if (m.id !== e.id) return m
          var x = Object.assign({}, m); if (e.value === 1 || e.value === -1) x.rating = e.value; else delete x.rating
          return x
        })
        break
      case 'typing':
        s.typing = Object.assign({}, s.typing); s.typing[e.who] = !!e.on
        break
      case 'thread.state':
        s.threadState = e.state
        break
      case 'stream.closed':
        // Nhường chỗ cho tab khác: chỉ ghi nhận (hiện dòng trạng thái). Đổi khoá, ngắt kênh: về trạng thái tắt.
        s.closed = e.reason; s.live = {}; s.typing = { bot: false, staff: false }
        if (e.reason !== 'displaced') s.threadState = 'off'
        break
      case 'stream.resumed':
        s.closed = null
        break
      case 'history':
        s.messages = mergeMessages(s.messages, e.items || [])
        if (typeof e.more === 'boolean') s.more = e.more
        break
      case 'local.add':
        s.messages = s.messages.concat([{ id: 'local:' + e.nonce, nonce: e.nonce, local: true, sender: 'contact', text: e.text, files: [], createdAt: e.createdAt }])
        break
      case 'local.ack': {
        var tmp = 'local:' + e.nonce
        var has = s.messages.some(function (m) { return m.id === e.id && !m.local })
        // Bản server (SSE) tới trước thì bỏ tin tạm; chưa tới thì đổi sang id thật, chờ bản server thay.
        s.messages = has ? s.messages.filter(function (m) { return m.id !== tmp })
          : s.messages.map(function (m) { return m.id === tmp ? Object.assign({}, m, { id: e.id }) : m })
        break
      }
      case 'local.fail':
        s.messages = s.messages.map(function (m) { return m.nonce === e.nonce && m.local ? Object.assign({}, m, { failed: true }) : m })
        break
      case 'local.retry':
        s.messages = s.messages.map(function (m) { return m.nonce === e.nonce && m.local ? Object.assign({}, m, { failed: false }) : m })
        break
    }
    return s
  }

  /**
   * Nối luồng: vé -> mở SSE (kèm `after` cuối) -> mỗi lần mở được thì tải lại lịch sử và gộp (tin lỡ lúc mất mạng không mất).
   * Lỗi: đóng, chờ theo backoff, xin vé mới, nối lại. Phụ thuộc đưa vào để kiểm bằng test.
   * `stream.closed` (máy chủ chủ động đóng): dừng hẳn, không nối lại. Riêng `displaced` thì `resume()` nối lại được một lần
   * (khung gọi khi tab được xem lại); lý do khác thì `resume()` không làm gì.
   */
  function createLink(d) {
    var n = 0, after = '', cur = null, dead = false, pending = false, gen = 0, parked = null
    function halt() {
      dead = true; gen++ // lỗi EventSource tới sau (máy chủ vừa đóng luồng) bị bỏ qua
      if (cur) { try { cur.close() } catch (_) { /* đã đóng */ } cur = null }
    }
    function retry(g) {
      if (dead || pending || g !== gen) return
      pending = true
      if (cur) { try { cur.close() } catch (_) { /* đã đóng */ } cur = null }
      d.wait(backoff(n++), function () { if (g !== gen) return; pending = false; start() })
    }
    function start() {
      if (dead) return
      var g = ++gen
      d.ticket().then(function (t) {
        if (dead || g !== gen) return
        cur = d.open(t, after, {
          open: function () {
            if (g !== gen) return
            n = 0
            d.history().then(function (items) { if (!dead) d.dispatch({ type: 'history', items: items }) }, function () { /* lần sau */ })
          },
          event: function (id, e) {
            if (g !== gen) return
            if (id) after = id
            if (e && e.type === 'stream.closed') { parked = e.reason; halt() }
            d.dispatch(e)
          },
          error: function () { retry(g) },
        })
      }, function () { retry(g) })
    }
    return {
      start: start,
      stop: function () { parked = null; halt() },
      parked: function () { return parked },
      /** Nối lại sau `displaced` (vé mới, mở được thì tải lại lịch sử). true nếu đã nối lại; gọi lặp thì lần sau không làm gì. */
      resume: function () {
        if (parked !== 'displaced') return false
        parked = null; dead = false; pending = false; n = 0
        d.dispatch({ type: 'stream.resumed' })
        start()
        return true
      },
    }
  }

  /**
   * Tab được xem lại (`visibilitychange` sang hiện, hoặc `focus`) thì nối lại luồng đã nhường chỗ. Không bao giờ nối khi tab còn ẩn,
   * và `resume()` chỉ chạy một lần mỗi lần nhường chỗ: mỗi lần khách chuyển tab chen chỗ nhiều nhất một tab khác, tab ẩn không nối lại.
   */
  function bindResume(link, win, isVisible) {
    function check() { if (isVisible()) link.resume() }
    win.addEventListener('visibilitychange', check)
    win.addEventListener('focus', check)
  }

  /** Phím trong ô nhập: Enter gửi, Shift+Enter xuống dòng (để trình duyệt tự làm); đang gõ bộ gõ (IME, vd. Telex) thì không gửi. */
  function keyAction(e) {
    if (!e || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return null
    return e.shiftKey ? 'newline' : 'send'
  }

  var api = { backoff: backoff, reduce: reduce, accentOk: accentOk, createLink: createLink, bindResume: bindResume, emptyState: emptyState, keyAction: keyAction }
  globalThis.ArisFrame = api

  // ---------- Giao diện (chỉ chạy trong trang khung) ----------

  var root = typeof document !== 'undefined' ? document.getElementById('aris-frame') : null
  if (!root) return

  var SVGNS = 'http://www.w3.org/2000/svg'
  function icon(size, sw, d) {
    var s = document.createElementNS(SVGNS, 'svg')
    s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 24 24')
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', sw); s.setAttribute('aria-hidden', 'true')
    var p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.appendChild(p)
    return s
  }
  var ICON = {
    down: 'M6 9l6 6 6-6',
    clip: 'M21 12l-9 9a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8',
    send: 'M5 12h14M13 6l6 6-6 6',
  }
  function el(tag, cls, text, attrs) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text != null) e.textContent = text
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]) })
    return e
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild) }

  var keyM = /\/w\/([A-Za-z0-9_-]+)\/frame/.exec(location.pathname)
  var KEY = keyM ? keyM[1] : ''
  var BASE = location.origin + location.pathname.slice(0, location.pathname.lastIndexOf('/w/'))
  var PAGE = ''
  // Xem trước (trang cài đặt Aris nhúng): không mở phiên, không gửi tin, chỉ hiện lời chào và câu gợi ý theo cấu hình nhận qua postMessage.
  var PREVIEW = /(?:^\?|&)preview=1(?:&|$)/.test(location.search)
  try { var pm = /(?:^#|&)page=([^&]*)/.exec(location.hash); if (pm) PAGE = decodeURIComponent(pm[1]) } catch (_) { PAGE = '' }

  // Mã khách: localStorage (thử/bắt lỗi); không được thì giữ trong biến.
  var VISITOR = ''
  function visitor() {
    if (VISITOR) return VISITOR
    var k = 'aris-visitor-' + KEY, v = null
    try { v = localStorage.getItem(k) } catch (_) { v = null }
    if (!v || !/^[A-Za-z0-9_-]{43}$/.test(v)) {
      var b = new Uint8Array(32); crypto.getRandomValues(b)
      var bin = ''; for (var i = 0; i < b.length; i++) bin += String.fromCharCode(b[i])
      v = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      try { localStorage.setItem(k, v) } catch (_) { /* giữ trong biến */ }
    }
    VISITOR = v
    return v
  }
  function store(k, v) { try { if (v == null) return localStorage.getItem(k); localStorage.setItem(k, v) } catch (_) { /* bỏ qua */ } return null }

  /** Gọi API; luôn trả {ok, status, data}, không ném. */
  function call(method, path, body, form) {
    var h = { 'x-aris-visitor': visitor() }
    var init = { method: method, headers: h }
    if (form) init.body = form
    else if (body !== undefined) { h['content-type'] = 'application/json'; init.body = JSON.stringify(body) }
    return fetch(BASE + '/w/' + KEY + path, init).then(function (r) {
      return r.json().catch(function () { return null }).then(function (data) { return { ok: r.ok, status: r.status, data: data } })
    }, function () { return { ok: false, status: 0, data: null } })
  }
  function errText(r, fallback) { return r && r.data && typeof r.data.message === 'string' && r.data.message ? r.data.message : r && r.status === 0 ? 'Mất kết nối, bạn thử lại nhé.' : fallback }

  function offCard(title, sub) {
    clear(root)
    var c = el('div', 'card'); c.appendChild(el('strong', null, title)); c.appendChild(el('span', null, sub))
    root.appendChild(c)
  }

  function fmtSize(n) {
    if (!(n >= 0)) return ''
    if (n < 1024) return n + ' B'
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB'
    return (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB'
  }
  function safeUrl(u) { return typeof u === 'string' && /^(https?:\/\/|\/)/.test(u) ? u : '' }

  var cfg = null
  var state = emptyState()
  var ui = {}
  var pendingFiles = [] // {name, fileId?, status: 'up'|'ok'|'err', why?}
  var toastTimer = null
  var link = null

  function toast(text) {
    if (!ui.toast) return
    ui.toast.textContent = text; ui.toast.hidden = !text
    clearTimeout(toastTimer)
    if (text) toastTimer = setTimeout(function () { ui.toast.hidden = true }, 6000)
  }

  function dispatch(e) { state = reduce(state, e); render() }

  function bubbleFiles(files, parent) {
    if (!files || !files.length) return
    var box = el('div', 'files')
    files.forEach(function (f) {
      var href = safeUrl(f.url)
      var a = el(href ? 'a' : 'div', 'file')
      if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer' }
      var nm = el('span', 'nm', f.name); nm.appendChild(el('span', 'sz', fmtSize(f.size)))
      a.appendChild(nm)
      if (href) a.appendChild(el('span', 'dl', 'Tải'))
      box.appendChild(a)
    })
    parent.appendChild(box)
  }

  function renderMessage(m) {
    if (m.sender === 'contact') {
      var row = el('div', 'row me'), b = el('div', 'bubble' + (m.failed ? ' failed' : ''))
      if (m.text) b.appendChild(document.createTextNode(m.text))
      bubbleFiles(m.files, b)
      if (m.failed) {
        b.appendChild(el('span', 'fail-note', 'Chưa gửi được. Chạm để gửi lại.'))
        b.tabIndex = 0; b.setAttribute('role', 'button')
        var again = function () { retrySend(m) }
        b.addEventListener('click', again)
        b.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); again() } })
      }
      row.appendChild(b); return row
    }
    if (m.sender === 'staff') {
      var r = el('div', 'row'), w = el('div', 'staff')
      var name = m.staffName || 'Nhân viên'
      w.appendChild(el('span', 'mini', name.charAt(0).toUpperCase(), { 'aria-hidden': 'true' }))
      var col = el('div', 'col'); col.appendChild(el('span', 'name', name + ' · Nhân viên'))
      var sb = el('div', 'bubble'); if (m.text) sb.appendChild(document.createTextNode(m.text)); bubbleFiles(m.files, sb)
      col.appendChild(sb); w.appendChild(col); r.appendChild(w); return r
    }
    var rr = el('div', 'row'), bb = el('div', 'bubble')
    if (m.text) bb.appendChild(document.createTextNode(m.text))
    bubbleFiles(m.files, bb)
    if (!(m.id && cfg && cfg.ratings !== false)) { rr.appendChild(bb); return rr }
    // Tin bot thật (có id): hai nút 👍/👎 dưới bóng; 👎 mở ô góp ý ngay dưới.
    var bcol = el('div', 'col bot-col')
    bcol.appendChild(bb); bcol.appendChild(rateRow(m))
    rr.appendChild(bcol); return rr
  }

  var THUMB = 'M7 10v11H3V10h4zm2 11V10l4-7a2 2 0 0 1 2 2v4h4.5a2 2 0 0 1 2 2.3l-1.3 7.5a2 2 0 0 1-2 1.7H9z'
  function thumbIcon(down) {
    var s = document.createElementNS(SVGNS, 'svg')
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '18'); s.setAttribute('height', '18'); s.setAttribute('aria-hidden', 'true')
    var p = document.createElementNS(SVGNS, 'path')
    p.setAttribute('d', THUMB); p.setAttribute('fill', 'currentColor')
    if (down) p.setAttribute('transform', 'rotate(180 12 12)')
    s.appendChild(p); return s
  }
  /** Ô góp ý đang mở của tin (id → chữ đang gõ); render lại danh sách nên trạng thái nằm ngoài DOM. */
  var askOpen = {}
  /** Tin vừa mở ô góp ý: render xong thì đưa con trỏ vào ô. */
  var focusAsk = null
  function rateRow(m) {
    var box = el('div', 'rate')
    var line = el('div', 'rate-btns')
    ;[[1, 'Câu trả lời hữu ích'], [-1, 'Câu trả lời chưa ổn']].forEach(function (d) {
      var on = m.rating === d[0]
      var b = el('button', 'rate-btn' + (on ? ' on ' + (d[0] === 1 ? 'up' : 'down') : ''), null, { type: 'button', 'aria-label': d[1], 'aria-pressed': on ? 'true' : 'false' })
      b.appendChild(thumbIcon(d[0] === -1))
      b.addEventListener('click', function () {
        if (on) { delete askOpen[m.id]; rate(m, null); return }
        if (d[0] === 1) { delete askOpen[m.id]; rate(m, 1); return }
        if (askOpen[m.id] == null) { askOpen[m.id] = ''; focusAsk = m.id }
        rate(m, -1)
      })
      line.appendChild(b)
    })
    box.appendChild(line)
    if (m.rating === -1 && askOpen[m.id] != null) {
      var form = el('div', 'rate-form')
      form.appendChild(el('label', 'rate-q', 'Chưa ổn ở đâu? (không bắt buộc)', { 'for': 'rc-' + m.id }))
      var ta = el('textarea', 'rate-note', null, { id: 'rc-' + m.id, rows: '3', maxlength: String(COMMENT_MAX) })
      ta.value = askOpen[m.id]
      ta.addEventListener('input', function () { askOpen[m.id] = ta.value })
      form.appendChild(ta)
      var acts = el('div', 'rate-acts')
      var skip = el('button', 'rate-skip', 'Bỏ qua', { type: 'button' })
      skip.addEventListener('click', function () { delete askOpen[m.id]; render() })
      var ok = el('button', 'rate-send', 'Gửi góp ý', { type: 'button' })
      ok.addEventListener('click', function () {
        // Chưa gõ gì thì như "Bỏ qua": điểm 👎 đã gửi từ lúc bấm nút.
        if (!ta.value.trim()) { delete askOpen[m.id]; render(); return }
        ok.disabled = true; rate(m, -1, ta.value)
      })
      acts.appendChild(skip); acts.appendChild(ok); form.appendChild(acts)
      box.appendChild(form)
    }
    return box
  }
  var COMMENT_MAX = 2000
  /** Chấm tin: cập nhật ngay trên màn hình, lỗi thì trả lại điểm cũ và báo. `value` null là gỡ. */
  function rate(m, value, comment) {
    if (PREVIEW || !m.id) return
    var before = m.rating == null ? null : m.rating
    dispatch({ type: 'rating', id: m.id, value: value })
    var body = { value: value }
    if (value === -1 && comment != null) body.comment = comment
    call('POST', '/messages/' + encodeURIComponent(m.id) + '/feedback', body).then(function (r) {
      if (r.ok) { if (comment != null) delete askOpen[m.id]; if (comment != null && comment.trim()) toast('Cảm ơn bạn đã góp ý.'); if (comment != null) render(); return }
      toast(errText(r, 'Chưa gửi được đánh giá.'))
      if (comment != null) { askOpen[m.id] = comment; render(); return } // giữ chữ đã gõ, ô góp ý vẫn mở
      delete askOpen[m.id]
      dispatch({ type: 'rating', id: m.id, value: before })
    })
  }

  var STATE_NOTE = {
    needs_human: 'Nhân viên sẽ trả lời bạn sớm',
    limited: 'Hiện chưa nhận thêm tin, bạn thử lại sau nhé.',
  }

  function render() {
    if (!ui.list) return
    var list = ui.list
    var stick = list.scrollHeight - list.scrollTop - list.clientHeight < 80
    var prevH = list.scrollHeight, prevTop = list.scrollTop, older = ui.loadingOlder
    // Dựng lại danh sách làm mất tiêu điểm: nhớ ô góp ý đang gõ (và vị trí con trỏ) để trả lại sau.
    var act = typeof document !== 'undefined' ? document.activeElement : null
    var keep = act && act.className === 'rate-note' && list.contains(act) ? { id: act.id, a: act.selectionStart, b: act.selectionEnd } : null
    clear(list)
    if (state.more) {
      var more = el('button', 'more', 'Xem tin cũ hơn', { type: 'button' })
      more.addEventListener('click', loadOlder); list.appendChild(more)
    }
    var msgs = state.messages
    if (!msgs.length && cfg.greeting) list.appendChild(renderMessage({ sender: 'bot', text: cfg.greeting, files: [] }))
    msgs.forEach(function (m) { list.appendChild(renderMessage(m)) })
    Object.keys(state.live).forEach(function (t) {
      if (!state.live[t]) return
      var row = el('div', 'row'), b = el('div', 'bubble'); b.appendChild(document.createTextNode(state.live[t])); b.appendChild(el('span', 'cursor', null, { 'aria-hidden': 'true' }))
      row.appendChild(b); list.appendChild(row)
    })
    var liveOn = Object.keys(state.live).some(function (t) { return !!state.live[t] })
    if (state.typing.staff) list.appendChild(el('p', 'note', 'Nhân viên đang gõ…'))
    else if (state.typing.bot && !liveOn) list.appendChild(el('p', 'note', 'Đang soạn tin…'))
    else if (STATE_NOTE[state.threadState]) list.appendChild(el('p', 'note', STATE_NOTE[state.threadState]))
    if (state.closed === 'displaced') list.appendChild(el('p', 'note', 'Đang mở ở tab khác'))
    var talked = msgs.some(function (m) { return m.sender === 'contact' })
    if (!talked && cfg.quickReplies && cfg.quickReplies.length && state.threadState !== 'off') {
      var q = el('div', 'quick')
      cfg.quickReplies.forEach(function (t) { var b = el('button', null, t, { type: 'button' }); b.addEventListener('click', function () { send(t) }); q.appendChild(b) })
      list.appendChild(q)
    }
    var want = keep ? keep.id : focusAsk ? 'rc-' + focusAsk : null
    focusAsk = null
    var box = want ? document.getElementById(want) : null
    if (box) { box.focus(); if (keep && keep.a != null) { try { box.setSelectionRange(keep.a, keep.b) } catch (_) { /* bỏ qua */ } } }
    if (older) list.scrollTop = prevTop + (list.scrollHeight - prevH)
    else if (stick) list.scrollTop = list.scrollHeight
    ui.banner.hidden = state.threadState !== 'off_hours'
    var off = state.threadState === 'off'
    ui.input.disabled = off; ui.sendBtn.disabled = off
    ui.input.placeholder = off ? 'Hiện chưa nhận tin' : (cfg.placeholder || 'Nhập câu hỏi')
    if (ui.attach) ui.attach.disabled = off
  }

  function renderChips() {
    clear(ui.chips); ui.chips.hidden = !pendingFiles.length
    pendingFiles.forEach(function (f, i) {
      var c = el('div', 'chip' + (f.status === 'err' ? ' err' : ''))
      if (f.status === 'err') { c.appendChild(el('span', 'nm', f.name)); c.appendChild(el('span', 'why', f.why)) }
      else {
        c.appendChild(el('span', 'nm', f.status === 'up' ? f.name + ' · đang tải lên…' : f.name))
        if (f.status === 'ok') c.appendChild(el('span', 'ok', 'Đã tải lên'))
      }
      var x = el('button', 'x', '×', { type: 'button', 'aria-label': 'Bỏ tệp ' + f.name })
      x.addEventListener('click', function () { pendingFiles.splice(i, 1); renderChips() })
      c.appendChild(x); ui.chips.appendChild(c)
    })
  }

  function uploadFile(file) {
    if (PREVIEW) return
    var item = { name: file.name, status: 'up' }
    pendingFiles.push(item); renderChips()
    var fd = new FormData(); fd.append('file', file)
    call('POST', '/files', undefined, fd).then(function (r) {
      if (r.ok && r.data && r.data.fileId) { item.status = 'ok'; item.fileId = r.data.fileId; item.name = r.data.name || item.name }
      else { item.status = 'err'; item.why = errText(r, 'Chưa tải được tệp.') }
      renderChips()
    })
  }

  function nonce() { var b = new Uint8Array(8); crypto.getRandomValues(b); return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2) }).join('') }

  function post(text, fileIds, n) {
    var body = { text: text, clientNonce: n }
    if (fileIds && fileIds.length) body.fileIds = fileIds
    if (PAGE) body.page = PAGE
    return call('POST', '/messages', body).then(function (r) {
      if (r.ok && r.data && r.data.id) dispatch({ type: 'local.ack', nonce: n, id: r.data.id })
      else { dispatch({ type: 'local.fail', nonce: n }); toast(errText(r, 'Chưa gửi được tin.')) }
    })
  }

  var sent = {} // nonce -> {text, fileIds}: để gửi lại đúng nonce cũ (server chống trùng)
  function send(text) {
    if (PREVIEW) return
    text = (text || '').trim()
    var ready = pendingFiles.filter(function (f) { return f.status === 'ok' })
    if (pendingFiles.some(function (f) { return f.status === 'up' })) { toast('Tệp đang tải lên, đợi một chút nhé.'); return }
    if (!text && !ready.length) return
    if (!text) text = ready.map(function (f) { return f.name }).join(', ')
    var n = nonce(), ids = ready.map(function (f) { return f.fileId })
    sent[n] = { text: text, fileIds: ids }
    pendingFiles = []; renderChips(); toast('')
    dispatch({ type: 'local.add', nonce: n, text: text, createdAt: new Date().toISOString() })
    post(text, ids, n)
  }
  function retrySend(m) {
    var s = sent[m.nonce]; if (!s) return
    dispatch({ type: 'local.retry', nonce: m.nonce })
    post(s.text, s.fileIds, m.nonce)
  }

  function loadOlder() {
    var first = state.messages.filter(function (m) { return !m.local })[0]
    if (!first) return
    ui.loadingOlder = true
    call('GET', '/messages?before=' + encodeURIComponent(first.id)).then(function (r) {
      if (r.ok && r.data) dispatch({ type: 'history', items: r.data.items || [], more: !!r.data.more })
      ui.loadingOlder = false
    })
  }

  function openStream(ticket, after, h) {
    var u = BASE + '/w/' + KEY + '/stream?ticket=' + encodeURIComponent(ticket) + (after ? '&after=' + encodeURIComponent(after) : '')
    var es = new EventSource(u)
    es.onopen = h.open; es.onerror = h.error
    ;['message.created', 'message.delta', 'message.replaced', 'typing', 'thread.state', 'stream.closed'].forEach(function (t) {
      es.addEventListener(t, function (ev) {
        var d; try { d = JSON.parse(ev.data) } catch (_) { return }
        if (d && typeof d === 'object') h.event(ev.lastEventId, d)
      })
    })
    return { close: function () { es.close() } }
  }

  function startChat() {
    call('GET', '/messages').then(function (r) {
      if (r.ok && r.data) dispatch({ type: 'history', items: r.data.items || [], more: !!r.data.more })
      else render()
      link = createLink({
        ticket: function () { return call('POST', '/stream-ticket').then(function (t) { if (t.ok && t.data && t.data.ticket) return t.data.ticket; throw new Error('ticket') }) },
        open: openStream,
        history: function () { return call('GET', '/messages').then(function (h) { if (h.ok && h.data) return h.data.items || []; throw new Error('history') }) },
        dispatch: dispatch,
        wait: function (ms, fn) { var t = setTimeout(fn, ms); return function () { clearTimeout(t) } },
      })
      // Nhường chỗ cho tab khác: chỉ nối lại khi khách xem lại tab này (visibilitychange của document, focus của window).
      bindResume(link, { addEventListener: function (t, f) { (t === 'focus' ? window : document).addEventListener(t, f) } }, function () { return document.visibilityState === 'visible' })
      link.start()
    })
  }

  function header(withClose) {
    var h = el('div', 'head')
    var who = (cfg.bot && cfg.bot.name) || cfg.title
    h.appendChild(el('div', 'avatar', who.charAt(0).toUpperCase(), { 'aria-hidden': 'true' }))
    var w = el('div', 'who'); w.appendChild(el('strong', null, cfg.title))
    if (cfg.subtitle) w.appendChild(el('span', 'sub', cfg.subtitle))
    h.appendChild(w)
    if (withClose) {
      var x = el('button', 'icon-btn', null, { type: 'button', 'aria-label': 'Thu nhỏ khung chat' })
      x.appendChild(icon(16, 2, ICON.down))
      x.addEventListener('click', function () { parent.postMessage('aris:close', '*') })
      h.appendChild(x)
    }
    return h
  }

  var FIELDS = { name: ['Tên', 'text', 'name'], phone: ['Số điện thoại', 'tel', 'tel'], email: ['Email', 'email', 'email'] }
  function showContactForm(optional) {
    clear(root); root.appendChild(header(true))
    var f = el('form', 'contact', null, { novalidate: '' })
    f.appendChild(el('p', null, 'Anh/chị để lại thông tin để bên em gọi lại khi cần.'))
    var inputs = {}, errs = {}
    cfg.contactFields.forEach(function (k) {
      var d = FIELDS[k]; if (!d) return
      var l = el('label', null, d[0]), i = el('input', null, null, { type: d[1], autocomplete: d[2], maxlength: '120', 'aria-describedby': 'err-' + k })
      l.appendChild(i); f.appendChild(l)
      var e = el('span', 'err', null, { id: 'err-' + k, role: 'alert' }); e.hidden = true; f.appendChild(e)
      inputs[k] = i; errs[k] = e
    })
    f.appendChild(el('span', 'gap'))
    var go = el('button', 'go', 'Bắt đầu chat', { type: 'submit' })
    f.appendChild(go)
    if (optional) { var skip = el('button', 'skip', 'Bỏ qua', { type: 'button' }); skip.addEventListener('click', function () { store('aris-contact-' + KEY, 'skip'); showChat() }); f.appendChild(skip) }
    var general = el('span', 'err', null, { role: 'alert' }); general.hidden = true; f.appendChild(general)
    f.addEventListener('submit', function (ev) {
      ev.preventDefault()
      var contact = {}, bad = false
      Object.keys(inputs).forEach(function (k) {
        var v = inputs[k].value.trim(); errs[k].hidden = true; inputs[k].removeAttribute('aria-invalid')
        if (v) contact[k] = v
        else if (!optional) { bad = true; errs[k].textContent = 'Anh/chị điền giúp em mục này.'; errs[k].hidden = false; inputs[k].setAttribute('aria-invalid', 'true') }
      })
      if (bad) return
      go.disabled = true
      call('POST', '/session', { contact: contact, page: PAGE || undefined }).then(function (r) {
        go.disabled = false
        // Phiên đã mở kèm thông tin ở lượt gửi này: vào thẳng khung chat, không gọi lại session.
        if (r.ok) { store('aris-contact-' + KEY, 'done'); showChat(); return }
        general.textContent = errText(r, 'Chưa gửi được, bạn thử lại nhé.'); general.hidden = false
      })
    })
    root.appendChild(f)
    var first = f.querySelector('input'); if (first) first.focus()
  }

  function showChat() {
    clear(root)
    root.appendChild(header(true))
    ui = { loadingOlder: false }
    ui.banner = el('p', 'banner', 'Ngoài giờ làm việc. Nhân viên sẽ trả lời bạn sớm.'); ui.banner.hidden = true
    ui.list = el('div', 'list', null, { role: 'log', 'aria-live': 'polite', 'aria-label': 'Tin nhắn' })
    ui.toast = el('p', 'toast', null, { role: 'status' }); ui.toast.hidden = true
    ui.chips = el('div', 'chips'); ui.chips.hidden = true
    var form = el('form', 'compose')
    var field = el('div', 'field')
    if (cfg.allowFiles) {
      ui.attach = el('button', 'attach', null, { type: 'button', 'aria-label': 'Đính kèm tệp' })
      ui.attach.appendChild(icon(18, 1.8, ICON.clip))
      var pick = el('input', 'sr', null, { type: 'file', tabindex: '-1', 'aria-hidden': 'true', accept: 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt' })
      // Xem trước: biểu tượng chỉ để nhìn, không có ô chọn tệp và không có xử lý bấm.
      if (PREVIEW) field.appendChild(ui.attach)
      else {
        ui.attach.addEventListener('click', function () { pick.click() })
        pick.addEventListener('change', function () { if (pick.files && pick.files[0]) uploadFile(pick.files[0]); pick.value = '' })
        field.appendChild(ui.attach); field.appendChild(pick)
      }
    }
    field.appendChild(el('label', 'sr', 'Nhập tin nhắn', { for: 'aris-in' }))
    // Ô nhập nhiều dòng: cao theo chữ (tối đa khoảng 5 dòng), Enter gửi, Shift+Enter xuống dòng.
    ui.input = el('textarea', null, null, { id: 'aris-in', rows: '1', autocomplete: 'off', maxlength: '4000', placeholder: cfg.placeholder || 'Nhập câu hỏi' })
    var grow = function () { ui.input.style.height = 'auto'; ui.input.style.height = Math.min(ui.input.scrollHeight, 120) + 'px' }
    ui.input.addEventListener('input', grow)
    ui.input.addEventListener('keydown', function (ev) {
      if (keyAction(ev) !== 'send') return
      ev.preventDefault()
      if (typeof form.requestSubmit === 'function') form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true }))
    })
    field.appendChild(ui.input)
    ui.sendBtn = el('button', 'send', null, { type: 'submit', 'aria-label': 'Gửi' })
    ui.sendBtn.appendChild(icon(18, 2, ICON.send))
    form.appendChild(field); form.appendChild(ui.sendBtn)
    form.addEventListener('submit', function (ev) { ev.preventDefault(); if (ui.input.disabled) return; var t = ui.input.value; ui.input.value = ''; grow(); send(t); ui.input.focus() })
    ;[ui.banner, ui.list, ui.toast, ui.chips, form, el('div', 'brand', 'Chạy bằng Aris')].forEach(function (n) { root.appendChild(n) })
    render()
    if (!PREVIEW) startChat()
  }

  /** Mở phiên rồi vào khung chat, hoặc hiện form liên hệ. */
  function enter() {
    call('POST', '/session', { page: PAGE || undefined }).then(function (r) {
      if (!r.ok) { offCard('Hiện chưa nhận tin', r.status === 503 ? 'Bạn quay lại sau nhé.' : errText(r, 'Bạn quay lại sau nhé.')); return }
      var mode = cfg.contactForm
      var seen = store('aris-contact-' + KEY)
      if (r.data && r.data.needsContact) showContactForm(false)
      else if (mode === 'optional' && !seen && cfg.contactFields.length) showContactForm(true)
      else showChat()
    })
  }

  /** Nhận cấu hình đang sửa từ trang cài đặt (chỉ cửa sổ cha); chỉ lấy các trường hiển thị, đều đi qua textContent. */
  function listenPreview() {
    addEventListener('message', function (e) {
      var d = e.data
      if (e.source !== parent || !d || d.type !== 'aris:preview' || !d.config || typeof d.config !== 'object') return
      var c = d.config
      ;['title', 'subtitle', 'greeting', 'placeholder'].forEach(function (k) { if (typeof c[k] === 'string') cfg[k] = c[k].slice(0, 300); else if (k in c) cfg[k] = '' })
      if (Array.isArray(c.quickReplies)) cfg.quickReplies = c.quickReplies.filter(function (t) { return typeof t === 'string' && t }).slice(0, 4).map(function (t) { return t.slice(0, 80) })
      if (typeof c.allowFiles === 'boolean') cfg.allowFiles = c.allowFiles
      if (accentOk(c.accent)) document.documentElement.style.setProperty('--accent', c.accent)
      document.title = cfg.title || 'Khung chat Aris'
      showChat()
    })
    parent.postMessage({ type: 'aris:preview-ready' }, '*')
  }

  function boot() {
    if (!KEY) { offCard('Hiện chưa nhận tin', 'Bạn quay lại sau nhé.'); return }
    fetch(BASE + '/w/' + KEY + '/config').then(function (r) { return r.ok ? r.json() : null }).then(function (c) {
      if (!c) { offCard('Hiện chưa nhận tin', 'Bạn quay lại sau nhé.'); return }
      cfg = c
      cfg.contactFields = Array.isArray(c.contactFields) ? c.contactFields : []
      if (accentOk(c.accent)) document.documentElement.style.setProperty('--accent', c.accent)
      document.title = c.title
      if (PREVIEW) { listenPreview(); showChat(); return }
      if (c.state === 'off') { offCard('Hiện chưa nhận tin', 'Bạn quay lại sau nhé.'); return }
      enter()
    }, function () { offCard('Hiện chưa nhận tin', 'Mất kết nối, bạn thử lại sau nhé.') })
  }
  boot()
})()
