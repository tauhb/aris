# scripts/spike-b: mã bỏ đi (THROWAWAY)

Mã đo của Spike B, kết quả ở `docs/spike-b-goi-thue-bao-tren-server.md`. Không dùng lại trong sản phẩm, không có test.
Cần container `aris-test-pgv` (testkit tự bật) và Node 24.

```bash
export PATH=/usr/local/bin:$PATH
T=apps/runtime/node_modules/.bin/tsx
$T scripts/spike-b/run.ts mock                    # client MCP giả
$T scripts/spike-b/run.ts probe codex             # đọc gói và model, không tốn lượt
$T scripts/spike-b/run.ts claude --fake-model     # CLI thật, model giả, không tốn lượt
$T scripts/spike-b/run.ts codex 1 --debug         # TỐN lượt của gói đang đăng nhập
```

- Lần chạy thật để lại phiên trong lịch sử Codex: xoá bằng `codex delete <id>`.
- `SPIKE_CODEX_BIN` trỏ tới Codex khác khi bản trong PATH lệch phiên bản với `codex-code-mode-host`.
- Chạy xong nhớ `docker stop aris-test-pgv`.
