// Bản vẽ GĐ 1E: OTP và passkey, chat giàu nội dung, trả lời và cảm xúc, đính kèm, ghim, model dự phòng.
// Mở gd1e.html#otp | #chat | #models | #passkey.
(() => {
  const { D, M, icon, mascot, avatar } = window.Aris.parts
  const P = Object.fromEntries(window.PROVIDERS.map((p) => [p.id, p]))
  const lan = D.spaces.flatMap((s) => s.bots).find((b) => b.id === 'lan')
  const color = M[lan.mascot].color

  function sidebar() {
    const row = (b, active) => {
      const st = D.statusText[b.status]
      const preview = st
        ? `<span class="preview status ${b.status === 'working' ? 'working' : ''}">${st}</span>`
        : `<span class="preview">${b.preview}</span>`
      return `<a class="bot-row" href="#" ${active ? 'aria-current="page"' : ''}>
        ${mascot(b.mascot, { working: b.status === 'working' })}
        <span class="name">${b.name}</span><span class="time">${b.time}</span>
        ${preview}${b.unread ? `<span class="unread num" aria-label="${b.unread} tin chưa đọc">${b.unread}</span>` : ''}
        <button class="icon-btn pin" aria-label="${b.pinned ? 'Bỏ ghim' : 'Ghim'} ${b.name}" aria-pressed="${!!b.pinned}">${icon('pin')}</button>
      </a>`
    }
    const pinned = [{ ...lan, pinned: true, status: 'idle', unread: 0, time: '10:41', preview: 'Dạ, em đã gửi 3 email và lưu báo giá…' }]
    const rows = `<div class="space-head"><span>Đã ghim</span></div>${pinned.map((b) => row(b, true)).join('')}` +
      D.spaces.map((s) => {
        const bots = s.bots.filter((b) => b.id !== 'lan')
        if (!bots.length) return ''
        return `<div class="space-head"><span>${s.name}</span></div>${bots.map((b) => row(b, false)).join('')}`
      }).join('')
    return `<aside class="sidebar" aria-label="Bot của bạn">
      <div class="brand">${mascot('aris', { label: 'aris' })}<span class="word">aris</span>
        <span class="actions"><button class="icon-btn" aria-label="Tạo bot">${icon('plus')}</button></span>
      </div>
      <nav class="roster">${rows}</nav>
      <div class="sidebar-foot dock">
        <button class="account" aria-label="Tài khoản ${D.me.name}">${avatar(D.me)}</button>
        <a class="connectors" href="#" aria-label="Kết nối">${D.connected.map((c) => `<span class="app-ic" style="--app:${c.color}">${c.mark}</span>`).join('')}<span class="app-ic add" aria-hidden="true">${icon('plus')}</span></a>
      </div>
    </aside>`
  }

  const topbar = () => `<header class="topbar">
    <button class="icon-btn menu-toggle" aria-label="Mở danh sách bot">${icon('menu')}</button>
    <button class="bot-pill">${mascot(lan.mascot)}<h1>${lan.name}</h1><span class="scope">Chăm sóc khách hàng</span></button>
    <div class="search">${icon('search')}<span>Tìm bot, tin nhắn, cài đặt</span><kbd>⌘K</kbd></div>
    <div class="top-actions"><button class="icon-btn" aria-label="Cài đặt">${icon('gear')}</button></div>
    <div class="switcher"><span class="org-mark">AP</span><span class="org">${D.org.name}<small>${D.org.members} thành viên</small></span>${icon('down')}</div>
  </header>`

  const actions = (menu = false) => `<div class="msg-actions">
    <button class="icon-btn" aria-label="Trả lời">${icon('reply')}</button>
    <span class="react-picker"><button class="icon-btn" aria-label="Thả cảm xúc" aria-expanded="${menu}">${icon('smile')}</button>
      ${menu ? `<span class="react-menu" role="menu">${['👍', '❤️', '😂', '🎉', '👀', '🙏'].map((e) => `<button role="menuitem" aria-label="${e}">${e}</button>`).join('')}</span>` : ''}</span>
    <button class="icon-btn" aria-label="Sao chép tin nhắn">${icon('copy')}</button>
  </div>`

  const flow = `<svg viewBox="0 0 420 64" role="img" aria-label="Sơ đồ">
    <g font-family="Inter, sans-serif" font-size="12" fill="#fff" text-anchor="middle">
      ${[['Đơn trễ ≥ 2 ngày', 10], ['Nhắn GHN đối soát', 150], ['Email xin lỗi khách', 290]].map(([t, x]) =>
        `<rect x="${x}" y="14" width="120" height="36" rx="10" fill="#24262b" stroke="#45474d"/><text x="${x + 60}" y="36">${t}</text>`).join('')}
    </g>
    <g stroke="#949494" fill="none" stroke-width="1.5"><path d="M131 32h17m-5-4 5 4-5 4M271 32h17m-5-4 5 4-5 4"/></g>
  </svg>`

  const receiptImg = 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180" viewBox="0 0 240 180">
    <rect width="240" height="180" fill="#e9e4da"/><rect x="40" y="18" width="160" height="150" rx="4" fill="#fff"/>
    <g fill="#9a958c"><rect x="56" y="34" width="70" height="7" rx="3"/><rect x="56" y="52" width="128" height="4" rx="2"/><rect x="56" y="62" width="110" height="4" rx="2"/>
    <rect x="56" y="80" width="128" height="4" rx="2"/><rect x="56" y="90" width="96" height="4" rx="2"/><rect x="56" y="100" width="118" height="4" rx="2"/></g>
    <rect x="56" y="124" width="60" height="9" rx="3" fill="#2a2b2f"/><rect x="140" y="124" width="44" height="9" rx="3" fill="#d9534f"/></svg>`)

  function chat() {
    const lane = `
      <p class="day">Hôm nay</p>
      <div class="msg-row user"><p class="msg user">Lan ơi, tổng hợp giúp chị tình hình đơn trễ tuần này.</p></div>
      <div class="msg-row bot show-actions">
        <div class="msg bot"><div class="md">
          <h3>Đơn trễ tuần 44</h3>
          <p>Có <strong>3 đơn</strong> trễ quá 2 ngày, cả ba đều đi GHN và đang ở trạng thái <code class="inline">dang_giao</code>:</p>
          <table><thead><tr><th>Mã đơn</th><th>Khách</th><th>Trễ</th></tr></thead>
            <tbody><tr><td>DH-20931</td><td>Nguyễn Thu Trang</td><td>3 ngày</td></tr><tr><td>DH-20957</td><td>Lê Văn Phúc</td><td>2 ngày</td></tr><tr><td>DH-21002</td><td>Trần Mỹ Linh</td><td>2 ngày</td></tr></tbody></table>
          <ul><li>Đã nhắn GHN đối soát cả ba đơn.</li><li>Đã soạn sẵn email xin lỗi, chờ chị duyệt.</li></ul>
          <div class="mermaid">${flow}</div>
          <p>Bộ lọc em dùng trên Haravan:</p>
          <figure class="code"><figcaption><span>ts</span><button class="code-copy">Sao chép</button></figcaption>
            <pre><code><span style="color:#ff7b72">const</span> tre = don.<span style="color:#d2a8ff">filter</span>((d) =&gt; d.soNgayTre &gt;= <span style="color:#79c0ff">2</span> &amp;&amp; d.hang === <span style="color:#a5d6ff">'GHN'</span>)</code></pre></figure>
        </div></div>
        <div class="reactions"><button class="reaction" aria-pressed="true">👍 2</button><button class="reaction" aria-pressed="false">👀 1</button></div>
        ${actions(true)}
      </div>
      <div class="msg-row user">
        <p class="reply-quote">↩ Lan: Đơn trễ tuần 44 · Có 3 đơn trễ quá 2 ngày…</p>
        <p class="msg user">Gửi email cho cả 3 khách luôn em nhé. Kèm báo giá tháng 11 và ảnh hoá đơn của chị Trang.</p>
        <div class="msg-files">
          <img class="att-img" src="${receiptImg}" alt="hoa-don-DH-20931.png">
          <a class="file-chip" href="#">${icon('file')}bao-gia-thang-11.pdf <small>182 KB</small></a>
        </div>
      </div>
      <div class="msg-row bot">
        <div class="msg bot"><div class="md"><p>Dạ, em đã gửi 3 email và lưu báo giá vào hồ sơ từng khách. File em đọc ở <code class="inline">uploads/bao-gia-thang-11.pdf</code> ạ.</p></div></div>
        <div class="reactions"><button class="reaction" aria-pressed="false">❤️ 1</button></div>
      </div>`
    return `<section class="chat" style="--bot:${color}" aria-label="Trò chuyện với Lan">
      <div class="transcript"><div class="lane">${lane}</div></div>
      <div class="composer-wrap">
        <div class="reply-bar"><span>Đang trả lời <b>Lan</b> · Dạ, em đã gửi 3 email và lưu báo giá vào hồ sơ từng khách…</span><button class="icon-btn" aria-label="Bỏ trả lời">${icon('x')}</button></div>
        <div class="att-chips">
          <span class="att-chip">${icon('file')}danh-sach-khach-vip.xlsx <small>48 KB</small><button class="icon-btn" aria-label="Bỏ tệp danh-sach-khach-vip.xlsx">${icon('x')}</button></span>
          <span class="att-chip">${icon('file')}anh-kho-binh-tan.jpg <small>1,2 MB</small><button class="icon-btn" aria-label="Bỏ tệp anh-kho-binh-tan.jpg">${icon('x')}</button><span class="progress" style="width:62%"></span></span>
        </div>
        <div class="composer">
          <button class="icon-btn" aria-label="Đính kèm tệp">${icon('clip')}</button>
          <label class="visually-hidden" for="msg">Tin nhắn</label>
          <textarea id="msg" rows="1">Thêm hai khách này vào danh sách theo dõi</textarea>
          <button class="send" aria-label="Gửi">${icon('up')}</button>
        </div>
      </div>
    </section>`
  }

  const panel = () => `<aside class="panel" aria-label="Cài đặt Lan">
    <div class="identity">${mascot(lan.mascot)}<h2>Lan</h2><p class="sub">Chăm sóc khách hàng</p></div>
    <div class="block"><div class="field"><label>Model</label><div class="prov-select">${logo('deepseek')}<select><option>DeepSeek · deepseek-flash</option></select></div></div></div>
    <div class="block"><div class="field"><label>Instructions</label><textarea>Trả lời khách bằng giọng nhẹ nhàng, xưng em. Đơn trễ quá 2 ngày thì báo chị Minh Anh.</textarea></div></div>
  </aside>`

  const page = (overlay = '') => `<div class="app">${sidebar()}${topbar()}<main class="work">${chat()}${panel()}</main></div>${overlay}`

  function settings(section, body) {
    const nav = [['general', 'Chung'], ['models', 'Models'], ['members', 'Thành viên']]
      .map(([k, l]) => `<button ${k === section ? 'aria-current="page"' : ''}>${l}</button>`).join('')
    return `<div class="settings-overlay" role="dialog" aria-modal="true" aria-label="Cài đặt"><div class="settings">
      <nav class="settings-nav">${nav}</nav>
      <div class="settings-body"><button class="icon-btn settings-close" aria-label="Đóng cài đặt">${icon('x')}</button>${body}</div>
    </div></div>`
  }

  // Dữ liệu mẫu màn Models: token đếm theo tháng 11, tổng tính từ các dòng.
  const MODELS = [
    { provider: 'deepseek', cred: 'DeepSeek', url: 'https://api.deepseek.com/v1', key: 'sk-…7c3d', status: 'ok', checked: '10:41', models: [
      { id: 'deepseek-flash', bots: ['lan', 'aris', 'mai'], tokens: 1_842_300, fallback: 'deepseek-v4-pro' },
      { id: 'deepseek-v4-pro', bots: ['tin'], tokens: 212_480, fallback: null },
    ] },
    { provider: null, cred: 'Server nội bộ', url: 'http://10.0.0.12:8000/v1', key: 'không dùng khoá', status: 'down', checked: '09:58', models: [
      { id: 'qwen3-32b', bots: ['lam'], tokens: 96_150, fallback: 'deepseek-flash' },
    ] },
  ]
  const allModels = MODELS.flatMap((c) => c.models.map((m) => ({ ...m, c })))
  const botsUsing = new Set(allModels.flatMap((m) => m.bots))
  const botName = (id) => D.spaces.flatMap((s) => s.bots).find((b) => b.id === id)
  const fmtTok = (n) => n.toLocaleString('vi-VN')
  const totalTok = allModels.reduce((s, m) => s + m.tokens, 0)
  console.assert(totalTok === 1_842_300 + 212_480 + 96_150, 'tổng token phải bằng tổng các dòng')
  const logo = (id) => id && P[id] ? `<span class="prov-logo" title="${P[id].label}">${P[id].svg}</span>` : `<span class="prov-logo custom" title="Server tương thích OpenAI">${icon('server')}</span>`
  const providerOfModel = (id) => allModels.find((m) => m.id === id)?.c.provider ?? null

  function fallbackCell(m, open) {
    const label = m.fallback
      ? `${logo(providerOfModel(m.fallback))}<span>${m.fallback}</span>`
      : '<span class="none">Dừng và báo lỗi</span>'
    const menu = !open ? '' : `<div class="menu" role="listbox" aria-label="Khi ${m.id} lỗi, chuyển sang">
      ${MODELS.map((c) => `<p class="menu-group">${c.cred}</p>` + c.models.filter((x) => x.id !== m.id).map((x) =>
        `<button role="option" aria-selected="${x.id === m.fallback}">${logo(c.provider)}<span>${x.id}</span>${x.id === m.fallback ? icon('check') : ''}</button>`).join('')).join('')}
      <button role="option" aria-selected="false" class="menu-none">Dừng và báo lỗi</button>
    </div>`
    return `<div class="fallback-wrap"><button class="fallback" aria-haspopup="listbox" aria-expanded="${!!open}">${label}${icon('down')}</button>${menu}</div>`
  }

  const models = () => settings('models', `<section class="models-view">
    <div class="st-head">
      <div><h2>Models</h2><p class="sum">${allModels.length} model từ ${MODELS.length} nhà cung cấp · ${botsUsing.size} bot đang dùng · ${fmtTok(totalTok)} token trong tháng 11</p></div>
      <button class="btn-primary">${icon('plus')}Thêm nhà cung cấp</button>
    </div>
    <p class="finding"><span class="dot"></span><span><b>Server nội bộ không phản hồi từ 09:58.</b> Lâm đang chạy bằng deepseek-flash (dự phòng của qwen3-32b).</span><button class="text-act">Kiểm tra lại</button></p>
    ${MODELS.map((c, ci) => `<div class="prov-card">
      <header>${logo(c.provider)}<div class="meta"><strong>${c.cred}</strong><span>${c.url} · ${c.key}</span></div>
        ${c.status === 'ok' ? `<span class="tag pos">Hoạt động</span>` : `<span class="tag neg">Không phản hồi</span>`}
        <button class="icon-btn" aria-label="Thao tác với ${c.cred}">${icon('more')}</button></header>
      <table class="models-table"><thead><tr><th>Model</th><th>Bot đang dùng</th><th class="num">Token tháng 11</th><th>Khi lỗi, chuyển sang</th></tr></thead>
        <tbody>${c.models.map((m, mi) => `<tr><td class="id">${m.id}</td>
          <td><span class="bots">${m.bots.map((b) => mascot(botName(b).mascot)).join('')}<span>${m.bots.map((b) => botName(b).name).join(', ')}</span></span></td>
          <td class="num">${fmtTok(m.tokens)}</td><td>${fallbackCell(m, ci === 0 && mi === 0)}</td></tr>`).join('')}</tbody></table>
    </div>`).join('')}
  </section>`)

  const CATALOG = [
    ['deepseek', 'api.deepseek.com'], ['openrouter', 'openrouter.ai'], ['openai', 'api.openai.com'], ['anthropic', 'api.anthropic.com'],
    ['gemini', 'generativelanguage.googleapis.com'], ['qwen', 'dashscope-intl.aliyuncs.com'], ['kimi', 'api.moonshot.ai'], ['zhipu', 'api.z.ai'],
  ]
  const SELF = [['ollama', 'localhost:11434'], ['lmstudio', 'localhost:1234'], [null, 'URL bạn nhập']]
  const provRow = ([id, host], connected) => `<button class="prov-row">${logo(id)}<span class="name">${id ? P[id].label : 'Server tương thích OpenAI'}</span><span class="host">${host}</span>${connected ? '<span class="tag quiet">Đã kết nối</span>' : ''}${icon('chevron')}</button>`
  const addProvider = () => settings('models', `<section class="models-view">
    <button class="back">${icon('back')}Models</button>
    <div class="st-head"><div><h2>Thêm nhà cung cấp</h2><p class="sum">Khoá được mã hoá trong máy chủ của công ty, bot không bao giờ thấy khoá.</p></div></div>
    <label class="search-field">${icon('search')}<input placeholder="Tìm nhà cung cấp" aria-label="Tìm nhà cung cấp"></label>
    <div class="prov-list"><p class="list-head">Dịch vụ</p>${CATALOG.map((r) => provRow(r, r[0] === 'deepseek')).join('')}</div>
    <div class="prov-list"><p class="list-head">Tự host</p>${SELF.map((r) => provRow(r, false)).join('')}</div>
  </section>`)

  const ORMODELS = [
    ['deepseek/deepseek-v4-flash', '1M', true], ['qwen/qwen3-235b-a22b', '256K', true], ['anthropic/claude-sonnet-5.5', '1M', false],
    ['google/gemini-3-pro', '2M', false], ['moonshotai/kimi-k3', '256K', false],
  ]
  const addProvider2 = () => settings('models', `<section class="models-view">
    <button class="back">${icon('back')}Nhà cung cấp</button>
    <div class="st-head"><div class="title-logo">${logo('openrouter')}<h2>OpenRouter</h2></div></div>
    <div class="form-grid">
      <div class="field"><label for="or-url">URL</label><input id="or-url" value="https://openrouter.ai/api/v1"></div>
      <div class="field"><label for="or-key">Khoá API</label><div class="joined"><input id="or-key" type="password" value="sk-or-v1-0000000000000000"><button class="ghost">Kiểm tra</button></div>
        <span class="hint ok">${icon('check')}Kết nối được · 312 model</span></div>
    </div>
    <div class="pick">
      <div class="pick-head"><strong>Chọn model cho bot dùng</strong><span class="sum">Đã chọn ${ORMODELS.filter((m) => m[2]).length}</span>
        <label class="search-field small">${icon('search')}<input placeholder="Lọc 312 model" aria-label="Lọc model"></label></div>
      <ul class="pick-list">${ORMODELS.map(([id, ctx, on]) => `<li><label><input type="checkbox" ${on ? 'checked' : ''}><span class="id">${id}</span><span class="ctx">${ctx} ngữ cảnh</span></label></li>`).join('')}
        <li class="more">Còn 307 model khác, gõ để lọc</li></ul>
    </div>
    <div class="form-foot"><button class="ghost">Huỷ</button><button class="btn-primary">Thêm 2 model</button></div>
  </section>`)

  const onboard = () => `<main class="auth"><div class="auth-card wide">
    <div class="brand-row">${mascot('aris', { label: 'aris' })}<span class="word" style="font-size:17px;font-weight:600">aris</span></div>
    <div><h1>Kết nối model</h1><p class="sub">Chọn nơi bot của bạn chạy. Có thể thêm nhà cung cấp khác sau trong Cài đặt.</p></div>
    <div class="prov-list">
      <button class="prov-row" aria-pressed="true">${logo('deepseek')}<span class="name">DeepSeek</span><span class="host">api.deepseek.com</span>${icon('check')}</button>
      ${[['openrouter', 'openrouter.ai'], ['openai', 'api.openai.com'], ['qwen', 'dashscope-intl.aliyuncs.com'], ['ollama', 'localhost:11434']].map((r) => provRow(r, false)).join('')}
      <button class="prov-row">${logo(null)}<span class="name">Nhà cung cấp khác</span><span class="host">13 lựa chọn</span>${icon('chevron')}</button>
    </div>
    <div class="field"><label for="ob-key">Khoá API DeepSeek</label><div class="joined"><input id="ob-key" type="password" value="sk-0000000000000000"><button class="ghost">Kiểm tra</button></div>
      <span class="hint">Lấy khoá ở platform.deepseek.com › API keys.</span></div>
    <button class="btn-primary full">Kết nối và bắt đầu</button>
  </div></main>`

  const passkey = () => settings('general', `<section><h2>Chung</h2>
    <div class="block"><div class="field"><label>Tên hiển thị</label><input value="${D.me.name}"></div><div><button class="btn-primary">Lưu</button></div></div>
    <div class="block"><div class="switch-row"><span class="t">Giao diện</span><div class="seg" role="group"><button aria-pressed="true">Tối</button><button aria-pressed="false">Sáng</button></div></div></div>
    <div class="block">
      <div><strong>Passkey</strong><p class="sub" style="color:var(--muted);font-size:13px;margin-top:4px">Đăng nhập bằng vân tay, Face ID hoặc khoá bảo mật, không cần mật khẩu.</p></div>
      <div class="passkey-row">${icon('key')}<span class="who">MacBook của Minh Anh<small>Tạo ngày 28/10/2026</small></span><button class="icon-btn" aria-label="Xoá passkey MacBook của Minh Anh">${icon('x')}</button></div>
      <div class="passkey-row">${icon('key')}<span class="who">iPhone 17<small>Tạo ngày 30/10/2026</small></span><button class="icon-btn" aria-label="Xoá passkey iPhone 17">${icon('x')}</button></div>
      <div><button class="ghost">${icon('plus')}Thêm passkey</button></div>
    </div></section>`)

  const otp = () => `<main class="auth"><form class="auth-card" onsubmit="return false">
    <div class="brand-row">${mascot('aris', { label: 'aris' })}<span class="word" style="font-size:17px;font-weight:600">aris</span></div>
    <div><h1>Đăng nhập aris</h1><p class="sub">Đồng đội AI của bạn đang chờ.</p></div>
    <div class="seg auth-tabs" role="tablist"><button role="tab" aria-selected="false" aria-pressed="false">Mật khẩu</button><button role="tab" aria-selected="true" aria-pressed="true">Mã qua email</button></div>
    <div class="field"><label for="email">Email</label><input id="email" value="minhanh@anphat.vn"></div>
    <div class="field"><label for="otp">Mã 6 số</label><input id="otp" class="otp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" value="48291">
      <span class="hint">Đã gửi mã tới minhanh@anphat.vn. Mã có hiệu lực 10 phút.</span></div>
    <button class="btn-primary full">Đăng nhập</button>
    <p class="resend">Chưa nhận được? <button type="button" disabled>Gửi lại mã sau 24 giây</button></p>
    <p class="auth-or">hoặc</p>
    <button type="button" class="ghost full">${icon('key')}Đăng nhập bằng passkey</button>
    <p class="switch-link">Chưa có tài khoản? <a href="#">Tạo tài khoản</a></p>
  </form></main>`

  const views = { otp, onboard, 'add-provider': () => page(addProvider()), 'add-provider-2': () => page(addProvider2()), 'chat-top': () => page(), chat: () => page(), models: () => page(models()), passkey: () => page(passkey()) }
  function show() {
    const v = views[location.hash.slice(1)] ?? views.chat
    document.getElementById('root').innerHTML = v()
    const t = document.querySelector('.transcript'); if (t && location.hash !== '#chat-top') t.scrollTop = t.scrollHeight
  }
  window.addEventListener('hashchange', show)
  show()
})()
