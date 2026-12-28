# Aris: tệp cài đặt

Tệp cài bản tự cài của Aris. Repo này không chứa mã nguồn; image của Aris là riêng tư và cần được cấp quyền.

```bash
curl -fsSL https://github.com/tauhb/aris-install/releases/latest/download/install.sh | sudo bash -s -- --domain aris.congty.vn
```

Trình cài hỏi tài khoản GitHub đã được mời và một mã truy cập (personal access token, classic) chỉ có quyền `read:packages`.

Cần máy riêng: Ubuntu 22.04+ hoặc Debian 12+, 4 GB RAM trở lên, 30 GB đĩa trống. Nâng cấp: `sudo arisctl upgrade`.
