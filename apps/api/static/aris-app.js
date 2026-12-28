/* aris-app.js: thư viện cho trang App do bot viết (NC25b). Dùng: <script src="/a-lib/1/aris-app.js"></script>.
 * aris.runWorkflow(key, inputs) gọi quy trình chủ trang đã gắn với mã `key`. Trang không có mạng: tin đi lên khung Aris (postMessage);
 * khung hỏi người xem bằng hộp xác nhận của Aris rồi mới chạy. Chỉ chạy khi trang mở trong Aris (đã đăng nhập);
 * link công khai và trang nhúng không có khung nên lời gọi bị từ chối sau 1 giây với "Đăng nhập Aris để dùng".
 * Kết quả: Promise<{ runId, status, output? }>; lỗi là Error có `code` (TU_CHOI, DA_TAT, DANG_BAN, KHONG_GAN, ...), không có lời chi tiết của máy chủ.
 * Promise luôn kết thúc: khung báo nhận (workflow.ack) trong 3 giây, không thì HET_GIO; khi người đang xem hộp thì không đặt hạn;
 * người bấm Chạy thì đợi kết quả tối đa 90 giây (máy chủ có thể mất tới khoảng 60 giây), quá thì HET_GIO. */
(function () {
  'use strict'
  var TEXT = {
    CAN_DANG_NHAP: 'Đăng nhập Aris để dùng', TU_CHOI: 'Người xem không chạy', DA_TAT: 'Đã tắt sau 3 lần không chạy, tải lại trang để dùng lại',
    DANG_BAN: 'Đang có một yêu cầu khác, thử lại sau', BAN_CU: 'Bản trang này không còn chạy được quy trình', KHONG_GAN: 'Trang chưa gắn quy trình này',
    KHONG_THAY: 'Không tìm thấy', DANG_TAT: 'Quy trình đang tắt', NGUOI_BAT_ROI: 'Quy trình không chạy được', QUA_TRAN: 'Gọi quá nhiều lần, thử lại sau',
    DAU_VAO_SAI: 'Dữ liệu gửi chưa đúng', HET_GIO: 'Không nhận được trả lời, thử lại sau', LOI: 'Chưa chạy được, thử lại sau',
  }
  var script = document.currentScript
  var target = null
  try { target = script && script.src ? new URL(script.src, location.href).origin : null } catch (e) { target = null }
  // Khung Aris chỉ có ở trang xem trong Aris (/app-preview/...), nạp thư viện từ chính origin của Aris.
  var inAris = window.parent !== window && /^\/app-preview\//.test(location.pathname) && !!target && target !== 'null'
  var ACK_MS = 3000
  var RUN_MS = 90000 // APP_CALL.runReplyMs: gọi runtime tối đa 30 giây + đợi kết quả 30 giây + đường truyền
  var pending = {}
  var seq = 0
  /** Đặt lại hạn chờ của lời gọi `id` (ms null: không hạn). */
  function deadline(id, ms) {
    var p = pending[id]
    if (!p) return
    if (p.t !== null) clearTimeout(p.t)
    p.t = ms === null ? null : setTimeout(function () { if (pending[id] !== p) return; delete pending[id]; p.reject(fail('HET_GIO')) }, ms)
  }
  function fail(code) { var e = new Error(TEXT[code] || TEXT.LOI); e.code = TEXT[code] ? code : 'LOI'; return e }
  function plain(v) {
    if (v === undefined || v === null) return {}
    if (typeof v !== 'object' || Array.isArray(v)) return null
    var out = {}
    for (var k in v) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue
      var x = v[k]
      if (typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean') return null
      out[k] = x
    }
    return out
  }
  window.addEventListener('message', function (e) {
    if (!inAris || e.source !== window.parent || e.origin !== target) return
    var m = e.data
    if (!m || m.v !== 1 || typeof m.id !== 'string' || !Object.prototype.hasOwnProperty.call(pending, m.id)) return
    if (m.aris === 'workflow.ack') { if (m.phase === 'ask') deadline(m.id, null); else if (m.phase === 'run') deadline(m.id, RUN_MS); return }
    if (m.aris !== 'workflow.result') return
    var p = pending[m.id]
    delete pending[m.id]
    if (p.t !== null) clearTimeout(p.t)
    if (m.ok === true) {
      var r = { runId: String(m.runId), status: String(m.status) }
      if ('output' in m) r.output = m.output
      p.resolve(r)
    } else p.reject(fail(m.code))
  })
  function runWorkflow(key, inputs) {
    return new Promise(function (resolve, reject) {
      if (!inAris) { setTimeout(function () { reject(fail('CAN_DANG_NHAP')) }, 1000); return }
      var vals = plain(inputs)
      if (typeof key !== 'string' || !vals) { reject(fail('DAU_VAO_SAI')); return }
      var id = 'r' + Date.now().toString(36) + '-' + (++seq)
      pending[id] = { resolve: resolve, reject: reject, t: null }
      try { window.parent.postMessage({ aris: 'workflow.run', v: 1, id: id, key: key, inputs: vals }, target) } catch (e) { delete pending[id]; reject(fail('DAU_VAO_SAI')); return }
      deadline(id, ACK_MS)
    })
  }
  var aris = window.aris || {}
  aris.runWorkflow = runWorkflow
  /** true khi trang mở trong Aris: nút gọi quy trình dùng được; false thì hiện "Đăng nhập Aris để dùng". */
  aris.canRunWorkflow = inAris
  window.aris = aris
})()
