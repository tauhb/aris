// Dựng ba màn aris từ data.js và mascots.js. Mỗi trang gọi Aris.render('<tên màn>').
window.Aris = (() => {
  const D = window.ARIS
  const M = Object.fromEntries(window.MASCOTS.map((m) => [m.id, m]))

  const ICON = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    check: '<path d="M5 12.5 10 17l9-10"/>',
    clip: '<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15.5 7"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    plug: '<path d="M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0zM12 17v5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5v-7a1.5 1.5 0 0 1 3 0V12M14 6.5a1.5 1.5 0 0 1 3 0V12M17 8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2a6 6 0 0 1-4.5-2L4 15.5a1.6 1.6 0 0 1 2.4-2.1L8 15"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5"/>',
    shield: '<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    home: '<path d="m3 11 9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
    smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>',
    pin: '<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
    server: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01M12 7.5h4M12 16.5h4"/>',
    more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    bot: '<rect x="4" y="7" width="16" height="12" rx="4"/><path d="M12 3v4M9 13h.01M15 13h.01"/>',
  }
  const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`

  const markEyes = (body) =>
    body.replace(/<(g|circle|ellipse|rect|path)\b([^>]*?)(\/?)>/g, (all, tag, attrs, end) =>
      /(fill|stroke)="#(?:fff|ffffff)"/i.test(attrs) ? `<${tag} class="eye"${attrs}${end}>` : all,
    )
  const mascot = (id, { working = false, label = '' } = {}) => {
    const m = M[id]
    const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'
    return `<span class="mascot${working ? ' is-working' : ''}" style="--bot:${m.color}"><svg viewBox="0 0 100 100" ${a11y}>${markEyes(m.body)}</svg></span>`
  }
  const avatar = (p) => `<span class="avatar" style="--h:${p.hue}" aria-hidden="true">${p.initial}</span>`
  const money = (v) => v.toLocaleString('vi-VN') + '&nbsp;₫'

  const findBot = (id) => D.spaces.flatMap((s) => s.bots).find((b) => b.id === id)

  function sidebar(activeBot) {
    const rows = D.spaces
      .map(
        (s) => `<div class="space-head"><span>${s.name}</span></div>` +
          s.bots
            .map((b) => {
              const st = D.statusText[b.status]
              const preview = st
                ? `<span class="preview status ${b.status === 'working' ? 'working' : ''}">${st}</span>`
                : `<span class="preview">${b.preview}</span>`
              return `<a class="bot-row" href="#" ${b.id === activeBot ? 'aria-current="page"' : ''}>
                ${mascot(b.mascot, { working: b.status === 'working' })}
                <span class="name">${b.name}</span><span class="time">${b.time}</span>
                ${preview}${b.unread ? `<span class="unread num" aria-label="${b.unread} tin chưa đọc">${b.unread}</span>` : ''}
              </a>`
            })
            .join(''),
      )
      .join('')
    return `<aside class="sidebar" aria-label="Bot của bạn">
      <div class="brand">${mascot('aris', { label: 'aris' })}<span class="word">aris</span>
        <span class="actions"><button class="icon-btn" aria-label="Hoạt động">${icon('activity')}</button><button class="icon-btn" aria-label="Tạo bot, nhóm hoặc space">${icon('plus')}</button></span>
      </div>
      <nav class="roster">${rows}</nav>
      <div class="sidebar-foot dock">
        <button class="account" aria-label="Tài khoản ${D.me.name}">${avatar(D.me)}</button>
        <a class="connectors" href="#" aria-label="Kết nối ứng dụng: ${D.connected.map((c) => c.name).join(', ')}">
          ${D.connected.map((c) => `<span class="app-ic" style="--app:${c.color}" title="${c.name}">${c.mark}</span>`).join('')}
          <span class="app-ic add" aria-hidden="true">${icon('plus')}</span>
        </a>
      </div>
    </aside>`
  }

  function topbar(bot, scope, pressed) {
    return `<header class="topbar">
      <button class="icon-btn menu-toggle" aria-label="Mở danh sách bot">${icon('menu')}</button>
      <button class="bot-pill" aria-label="Mở cài đặt của ${bot.name}">${mascot(bot.mascot)}<h1>${bot.name}</h1><span class="scope">${scope}</span></button>
      <div class="search">${icon('search')}<span>Tìm bot, tin nhắn, cài đặt</span><kbd>⌘K</kbd></div>
      <div class="top-actions">
        <button class="icon-btn" aria-label="Gọi ${bot.name}">${icon('phone')}</button>
        <button class="icon-btn" aria-label="Máy tính của ${bot.name}" aria-pressed="${pressed === 'computer'}">${icon('monitor')}</button>
        <button class="icon-btn" aria-label="Cài đặt ${bot.name}" aria-pressed="${pressed === 'settings'}">${icon('gear')}</button>
      </div>
      <div class="switcher"><span class="org-mark">AP</span><span class="org">${D.org.name}<small>${D.org.members} thành viên</small></span>${icon('down')}</div>
    </header>`
  }

  function transcript(bot) {
    const color = M[bot.mascot].color
    const items = D.thread
      .map((t) => {
        if (t.kind === 'day') return `<p class="day">${t.text}</p>`
        if (t.kind === 'user') return `<p class="msg user">${t.text}</p>`
        if (t.kind === 'bot') return `<p class="msg bot">${t.html}</p>`
        if (t.kind === 'receipt')
          return `<button class="receipt" aria-expanded="false"><span class="ok">${icon('check')}</span>${t.text} · ${t.steps} bước · ${t.duration}${icon('chevron')}</button>`
        if (t.kind === 'approval')
          return `<section class="card" aria-label="Thẻ duyệt">
            <h2>${t.title}</h2>
            <div class="well"><dl class="kv">${t.fields.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl><p>${t.body}</p></div>
            <p class="state">${icon('check')}${t.state}</p>
          </section>`
        if (t.kind === 'choice')
          return `<section class="card" aria-label="Câu hỏi của ${bot.name}">
            <h2>${t.question}</h2>
            <div class="options">${t.options
              .map((o, i) => `<button class="option${i === 0 ? ' primary' : ''}"><span class="key">${'ABC'[i]}</span>${o}</button>`)
              .join('')}</div>
            <p class="note">${t.note}</p>
          </section>`
        return ''
      })
      .join('')
    return `<section class="chat" style="--bot:${color}" aria-label="Trò chuyện với ${bot.name}">
      <div class="transcript"><div class="lane">${items}</div></div>
      <div class="composer-wrap"><div class="composer">
        <button class="icon-btn" aria-label="Đính kèm tệp">${icon('clip')}</button>
        <label class="visually-hidden" for="msg">Tin nhắn</label>
        <textarea id="msg" rows="1" placeholder="Nhắn ${bot.name}"></textarea>
        <button class="icon-btn" aria-label="Giữ để nói">${icon('mic')}</button>
        <button class="send" aria-label="Gửi">${icon('up')}</button>
      </div></div>
    </section>`
  }

  function settingsPanel(bot) {
    const S = D.lanSkills
    const C = D.lanConnections
    const assigned = S.assigned
      .map(
        (s) => `<div class="li"><span class="n">${s.name}</span><span class="s">${s.source}${s.mandatory ? ' · bắt buộc' : ''}</span>
          <span class="end">${s.mandatory ? `<span aria-label="Admin bắt buộc">${icon('lock')}</span>` : `<button class="icon-btn" aria-label="Bỏ gán ${s.name}">${icon('x')}</button>`}</span></div>`,
      )
      .join('')
    const maxLayer = Math.max(S.assigned.length, S.sharedPool)
    const apps = C.apps
      .map((a) => {
        const tag =
          a.source === 'assigned' ? '<span class="tag pos">Được gán</span>'
          : a.source === 'shared' ? '<span class="tag">Dùng chung</span>'
          : '<span class="tag neg">Bị chặn</span>'
        return `<div class="li"><span class="n">${a.app}</span><span class="s">${a.account}</span><span class="end">${tag}</span></div>`
      })
      .join('')
    return `<aside class="panel" aria-label="Cài đặt ${bot.name}">
      <div class="panel-head"><button class="icon-btn" aria-label="Đóng">${icon('x')}</button></div>
      <div class="identity">${mascot(bot.mascot, { label: `Linh vật của ${bot.name}` })}<h2>${bot.name}</h2><p>Chăm sóc khách hàng · Máy Team</p></div>
      <section class="block" aria-labelledby="h-noti">
        <div class="switch-row"><span class="t" id="h-noti">Báo khi xong hoặc cần bạn</span><input class="switch" type="checkbox" checked aria-labelledby="h-noti"></div>
      </section>
      <section class="block" aria-labelledby="h-skills">
        <header><h3 id="h-skills">Skills</h3><span class="meta num">${S.assigned.length} được gán</span></header>
        <div class="switch-row"><span class="t" id="h-only-s">Chỉ dùng skill được gán</span><input class="switch" type="checkbox" ${S.onlyAssigned ? 'checked' : ''} aria-labelledby="h-only-s">
          <span class="d">Bật thì Lan không dùng kho skill chung nữa.</span></div>
        <div class="list">${assigned}</div>
        <div class="effective" aria-label="Skill hiệu lực">
          <div class="layers num">
            <span class="lbl">Được gán</span><span class="bar"><i style="width:${(S.assigned.length / maxLayer) * 100}%"></i></span><span class="v">${S.assigned.length}</span>
            <span class="lbl">Kho chung</span><span class="bar off"><i style="width:${(S.sharedPool / maxLayer) * 100}%"></i></span><span class="v off">${S.sharedPool} đang ẩn</span>
          </div>
          <p>Lan đang dùng ${S.assigned.length} skill. Tắt công tắc để dùng thêm ${S.sharedPool} skill của kho chung.</p>
        </div>
        <button class="ghost">${icon('plus')}Gán skill</button>
      </section>
      <section class="block" aria-labelledby="h-conn">
        <header><h3 id="h-conn">Kết nối</h3><span class="meta">theo từng ứng dụng</span></header>
        <div class="switch-row"><span class="t" id="h-only-c">Chỉ dùng kết nối được gán</span><input class="switch" type="checkbox" ${C.onlyAssigned ? 'checked' : ''} aria-labelledby="h-only-c">
          <span class="d">Đang tắt: ứng dụng chưa gán sẽ dùng kết nối chung của công ty.</span></div>
        <div class="list">${apps}</div>
        <button class="ghost">${icon('plus')}Gán kết nối</button>
      </section>
      <a class="row-link" href="#"><span>Nâng cao: model, máy tính, quyền, instructions</span>${icon('chevron')}</a>
    </aside>`
  }

  function computerPanel(bot) {
    const C = D.computer
    const orders = C.orders
      .map((o) => `<tr><td>${o.id}</td><td>${o.customer}</td><td class="r late num">${o.late} ngày</td><td class="r num">${money(o.total)}</td></tr>`)
      .join('')
    return `<aside class="panel" aria-label="Máy tính của ${bot.name}">
      <div class="panel-head"><button class="icon-btn" aria-label="Cài đặt máy">${icon('gear')}</button><button class="icon-btn" aria-label="Đóng">${icon('x')}</button></div>
      <section class="block" aria-labelledby="h-screen">
        <header><h3 id="h-screen">Màn hình của ${bot.name}</h3><span class="tag pos">${C.state}</span></header>
        <div class="screen" data-ui role="img" aria-label="Trình duyệt trên máy của ${bot.name} đang mở trang đơn hàng trễ">
          <div class="bar"><b></b><b></b><b></b><span>${C.url}</span></div>
          <div class="page"><h4>Đơn trễ từ 2 ngày · ${C.orders.length} đơn</h4>
            <table><thead><tr><th>Mã</th><th>Khách</th><th class="r">Trễ</th><th class="r">Tổng</th></tr></thead><tbody>${orders}</tbody></table>
          </div>
        </div>
        <div class="screen-actions"><button class="btn-primary">${icon('hand')}Điều khiển</button><button class="ghost">${icon('expand')}Toàn màn hình</button></div>
        <p class="meta">${C.name} · ${C.botsUsing.join(' và ')} đang dùng</p>
      </section>
      <section class="block" aria-labelledby="h-now">
        <header><h3 id="h-now">Đang làm</h3><span class="meta num">xong ${C.steps.filter((s) => s.done).length}/${C.steps.length} bước</span></header>
        <div class="steps">${C.steps
          .map((s, i) => {
            const now = !s.done && C.steps.slice(0, i).every((x) => x.done)
            return `<div class="step${s.done ? ' done' : ''}${now ? ' now' : ''}"><span class="dot">${s.done ? icon('check') : ''}</span>${s.text}</div>`
          })
          .join('')}</div>
      </section>
      <section class="block" aria-labelledby="h-routines">
        <header><h3 id="h-routines">Routines</h3><button class="icon-btn" aria-label="Tạo routine">${icon('plus')}</button></header>
        <div class="list">${C.routines
          .map((r) => `<div class="li"><span class="n">${r.name}</span><span class="s num">${r.when} · lần tới ${r.next}</span></div>`)
          .join('')}</div>
      </section>
    </aside>`
  }

  function chatPage(panel) {
    const bot = findBot('lan')
    const side = panel === 'computer' ? computerPanel(bot) : settingsPanel(bot)
    return `<div class="app">${sidebar('lan')}${topbar(bot, 'Chăm sóc khách hàng', panel)}
      <main class="work">${transcript(bot)}${side}</main></div>`
  }

  function adminPage() {
    const K = D.counts
    const statusTag = {
      active: '<span class="tag pos">Đang dùng</span>',
      proposed: '<span class="tag warn">Đề xuất lên công ty</span>',
      idle: '<span class="tag">Không dùng 30 ngày</span>',
      blocked: '<span class="tag neg">App bị chặn</span>',
    }
    const actions = {
      active: '<button class="text-act">Tắt</button>',
      proposed: '<button class="text-act solid">Duyệt</button>',
      idle: '<button class="text-act">Thu hồi</button>',
      blocked: '<button class="text-act">Thu hồi</button>',
    }
    const rows = D.items
      .map((it) => {
        const p = D.people[it.owner]
        const bots = it.bots.length ? `<span class="bots">${it.bots.map((b) => mascot(b)).join('')}</span>` : '<span class="dash">—</span>'
        const sub = it.type === 'Skill' ? 'Skill cá nhân' : `Kết nối cá nhân · ${it.scope}`
        return `<tr>
          <td><span class="item"><span class="n">${it.name}</span><span class="s">${sub}</span></span></td>
          <td class="c-owner"><span class="owner">${avatar(p)}${p.name}</span></td>
          <td class="c-bots">${bots}</td>
          <td class="c-used">${it.lastUsed ?? '<span class="dash">—</span>'}</td>
          <td class="num c-uses">${it.uses}</td>
          <td class="c-status">${statusTag[it.status]}</td>
          <td class="c-act"><span class="row-actions">${actions[it.status]}</span></td>
        </tr>`
      })
      .join('')
    const nav = [
      ['home', 'Tổng quan'],
      ['users', 'Thành viên'],
      ['book', 'Kho skill công ty'],
      ['plug', 'Kho kết nối công ty'],
      ['list', 'Skill & kết nối nhân sự', K.proposed, true],
      ['bot', 'Bot của nhân sự'],
      ['shield', 'Chính sách'],
      ['chart', 'Usage & chi phí'],
      ['activity', 'Nhật ký'],
    ]
      .map(([ic, label, count, cur]) => `<a href="#" ${cur ? 'aria-current="page"' : ''}>${icon(ic)}${label}${count ? `<span class="count num" aria-label="${count} đề xuất chờ duyệt">${count}</span>` : ''}</a>`)
      .join('')
    return `<div class="app admin">
      <aside class="sidebar" aria-label="Quản trị">
        <div class="brand">${mascot('aris', { label: 'aris' })}<span class="word">aris</span></div>
        <nav class="nav"><span class="group">Quản trị ${D.org.name}</span>${nav}</nav>
        <div class="sidebar-foot dock">
          <button class="account" aria-label="Tài khoản ${D.me.name}">${avatar(D.me)}</button>
          <a class="foot-link" href="index.html">${icon('back')}<span>Quay lại ứng dụng</span></a>
        </div>
      </aside>
      <header class="topbar">
        <button class="icon-btn menu-toggle" aria-label="Mở menu quản trị">${icon('menu')}</button>
        <span class="crumb">Quản trị ${icon('chevron')}<strong>Skill & kết nối nhân sự</strong></span>
        <div class="search">${icon('search')}<span>Tìm thành viên, skill, kết nối</span><kbd>⌘K</kbd></div>
        <div class="switcher"><span class="org-mark">AP</span><span class="org">${D.org.name}<small>${D.org.members} thành viên</small></span>${icon('down')}</div>
      </header>
      <main class="canvas">
        <div class="title-row">
          <div><h1>Skill & kết nối của nhân sự</h1>
            <p class="sub"><b>${K.proposed} skill</b> đang chờ duyệt lên kho công ty · <b>${K.blocked} kết nối</b> dùng ứng dụng đã bị chặn.</p></div>
          <div class="title-actions"><button class="ghost">Chính sách ứng dụng</button><button class="btn-primary">Duyệt ${K.proposed} đề xuất</button></div>
        </div>
        <div class="kpis num">
          <div class="kpi"><div class="l">Skill cá nhân</div><div class="v">${K.skills}</div></div>
          <div class="kpi"><div class="l">Kết nối cá nhân</div><div class="v">${K.connections}</div></div>
          <div class="kpi"><div class="l">Chờ duyệt</div><div class="v warn">${K.proposed}</div></div>
          <div class="kpi"><div class="l">Lượt dùng</div><div class="v">${K.uses30}<small>30 ngày</small></div></div>
        </div>
        <div class="toolbar">
          <div class="seg" role="group" aria-label="Loại"><button aria-pressed="true">Tất cả ${D.items.length}</button><button aria-pressed="false">Skill ${K.skills}</button><button aria-pressed="false">Kết nối ${K.connections}</button></div>
          <span class="spacer"></span>
          <button class="select">Mọi thành viên${icon('down')}</button>
          <label class="field-search">${icon('search')}<span class="visually-hidden">Tìm</span><span>Tìm theo tên</span></label>
        </div>
        <div class="sheet"><table class="data">
          <thead><tr><th>Tên</th><th>Chủ sở hữu</th><th>Bot đang dùng</th><th>Dùng lần cuối</th><th class="num">Lượt, 30 ngày</th><th>Trạng thái</th><th class="visually-hidden">Thao tác</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="table-foot num"><span>${D.items.length} mục · ${Object.keys(D.people).length} thành viên</span><span>Admin không xem được token hay mật khẩu của nhân sự</span></div></div>
      </main>
    </div>`
  }

  function render(view) {
    const root = document.getElementById('root')
    root.innerHTML = view === 'admin' ? adminPage() : chatPage(view)
    // Chat mở ở tin mới nhất, như mọi ứng dụng nhắn tin.
    const t = root.querySelector('.transcript')
    if (t) t.scrollTop = t.scrollHeight
  }
  return { render, parts: { D, M, icon, mascot, avatar, sidebar, topbar, findBot } }
})()
