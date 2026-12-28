(function () {
  var s = document.currentScript; if (!s) return
  var m = /\/w\/([A-Za-z0-9_-]+)\/loader\.js/.exec(s.src); if (!m) return
  var base = s.src.slice(0, s.src.indexOf('/w/')), key = m[1]
  fetch(base + '/w/' + key + '/config')
    .then(function (r) { return r.ok ? r.json() : null }).then(function (c) {
      if (!c || c.state === 'off') return
      var side = c.position === 'left' ? 'left' : 'right'
      var accent = /^#[0-9a-f]{6}$/.test(c.accent) ? c.accent : '#0f5fc2'
      var chat = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h16v11H8l-4 4z"/></svg>'
      var x = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
      var btn = document.createElement('button')
      btn.type = 'button'; btn.setAttribute('aria-label', 'Mở khung chat')
      btn.style.cssText = 'position:fixed;bottom:24px;' + side + ':24px;width:56px;height:56px;border-radius:999px;border:0;background:' + accent + ';color:#fff;box-shadow:0 8px 24px rgba(16,32,31,.2);cursor:pointer;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:0'
      btn.innerHTML = chat
      var frame = null, open = false
      function show(on) {
        open = on
        if (frame) frame.style.display = on ? '' : 'none'
        btn.innerHTML = on ? x : chat
        btn.setAttribute('aria-label', on ? 'Đóng khung chat' : 'Mở khung chat')
        if (innerWidth < 480) btn.style.display = on ? 'none' : 'flex'
      }
      btn.onclick = function () {
        if (!frame) {
          frame = document.createElement('iframe')
          frame.title = c.title; frame.src = base + '/w/' + key + '/frame#page=' + encodeURIComponent(location.origin + location.pathname)
          frame.style.cssText = 'position:fixed;bottom:96px;' + side + ':24px;width:380px;height:620px;max-width:calc(100vw - 32px);max-height:calc(100vh - 120px);border:0;border-radius:22px;box-shadow:0 8px 24px rgba(16,32,31,.12);z-index:2147483647;background:#fff'
          if (innerWidth < 480) frame.style.cssText += ';inset:0;width:100vw;height:100vh;max-width:none;max-height:none;border-radius:0'
          document.body.appendChild(frame)
          addEventListener('message', function (e) { if (frame && e.source === frame.contentWindow && e.data === 'aris:close') show(false) })
          show(true)
        } else show(!open)
      }
      document.body.appendChild(btn)
    }).catch(function () {})
})()
