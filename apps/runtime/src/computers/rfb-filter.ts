/**
 * Lọc message client RFB cho chế độ chỉ xem: cho qua bắt tay và các message xin hình,
 * bỏ phím, chuột và clipboard. Message có thể bị chia qua nhiều frame nên giữ phần đệm.
 */
export function rfbViewFilter() {
  // Bắt tay client: 12 byte phiên bản, 1 byte chọn security, 1 byte ClientInit.
  let handshake = 12 + 1 + 1
  let buf = Buffer.alloc(0)
  return {
    /** Nhận dữ liệu client, trả phần được phép chuyển tới máy (có thể rỗng). */
    filter(chunk: Buffer): Buffer {
      const out: Buffer[] = []
      if (handshake > 0) {
        const n = Math.min(handshake, chunk.length)
        out.push(chunk.subarray(0, n)); handshake -= n; chunk = chunk.subarray(n)
      }
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (buf.length < 1) break
        const type = buf[0]
        let len: number
        if (type === 0) len = 20
        else if (type === 2) { if (buf.length < 4) break; len = 4 + 4 * buf.readUInt16BE(2) }
        else if (type === 3) len = 10
        else if (type === 4) len = 8
        else if (type === 5) len = 6
        else if (type === 6) { if (buf.length < 8) break; len = 8 + buf.readUInt32BE(4) }
        else if (type === 150) len = 10 // EnableContinuousUpdates
        else if (type === 248) { if (buf.length < 9) break; len = 9 + buf[8] } // Fence
        else if (type === 250) len = 4 // xvp
        else if (type === 251) { if (buf.length < 4) break; len = 8 + 16 * buf[6] } // SetDesktopSize: 8 + 16 mỗi màn
        else { buf = Buffer.alloc(0); break } // loại lạ: bỏ hết cho an toàn
        if (buf.length < len) break
        // Cho qua: định dạng điểm ảnh, bảng mã, xin cập nhật, cập nhật liên tục và fence (đồng bộ, không điều khiển máy).
        if (type === 0 || type === 2 || type === 3 || type === 150 || type === 248) out.push(buf.subarray(0, len))
        buf = buf.subarray(len)
      }
      return Buffer.concat(out)
    },
  }
}
