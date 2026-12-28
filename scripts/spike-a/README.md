# scripts/spike-a: mã bỏ đi (THROWAWAY)

Mã đo của Spike A, kết quả ở `docs/spike-a-run-song-song.md`. Không dùng lại trong sản phẩm, không có test.
Chỉ dùng model giả. Cần container `aris-test-pgv` (testkit tự bật) và Node 24.

```bash
export PATH=/usr/local/bin:$PATH ARIS_DEV_MODEL_ANY_PORT_HOSTS=127.0.0.1,localhost
apps/runtime/node_modules/.bin/tsx scripts/spike-a/load.ts 20                      # (a)
apps/runtime/node_modules/.bin/tsx scripts/spike-a/load.ts 2 --memory --rounds=1  # (b)
apps/runtime/node_modules/.bin/tsx scripts/spike-a/restart.ts <đường dẫn aris-hand>  # (c)
apps/runtime/node_modules/.bin/tsx scripts/spike-a/burst.ts 3                      # quan sát phụ
```

Mỗi script tự xoá DB `t_*` của nó. Chạy xong nhớ `docker stop aris-test-pgv`.
