import { Component, type ReactNode } from 'react'

/** Chunk canvas tải lỗi (mạng, bản mới đã đổi tên tệp) hay canvas ném lỗi: chỉ vùng canvas hỏng, cả ứng dụng vẫn chạy. */
export class CanvasBoundary extends Component<{ children: ReactNode; onReload?: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="pg-empty wf-fail" role="alert">
        <p>Không mở được canvas.</p>
        <button type="button" className="btn-primary" onClick={() => (this.props.onReload ?? (() => location.reload()))()}>Tải lại</button>
      </div>
    )
  }
}
