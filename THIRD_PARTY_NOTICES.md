# Thành phần của bên thứ ba

Mã và tài nguyên chép thẳng vào repo này:

| Thành phần | Ở đâu | Giấy phép |
|---|---|---|
| Inter | `apps/web/public/fonts/inter/` | SIL OFL 1.1 (`LICENSE` cùng thư mục) |
| Lobe Icons (logo nhà cung cấp model) | `apps/web/src/lib/providers.gen.ts`, `design/screens/providers.js` | MIT, Copyright (c) LobeHub |
| Skill Office của DeepSeek Harness | `apps/runtime/src/skills-builtin/` | MIT (`LICENSE-dsh-skill-office` cùng thư mục) |
| Hồ sơ seccomp của Moby, có sửa | `infra/computer/seccomp-chromium.json` | Apache-2.0, Copyright The Moby Authors |

Logo và tên của các nhà cung cấp là nhãn hiệu của chủ sở hữu tương ứng.

Gói npm cài qua `pnpm install` và giấy phép của chúng: chạy `pnpm licenses list --prod`. Lõi agent là [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
