# Tự cài Aris trên máy chủ của mình

Đang làm (N1). **Chưa phát hành bản nào:** các lệnh tải từ `github.com/tauhb/aris-install` dưới đây chỉ chạy được sau bản phát hành đầu tiên. Cài với tên miền mới thử bằng chứng chỉ nội bộ, chưa thử với tên miền và chứng chỉ thật. Sao lưu, khôi phục, nâng cấp chưa thử trên hai máy thật: chưa nên để dữ liệu thật ở đây.

## Máy chủ

| | Dùng thử | Khuyến nghị |
|---|---|---|
| RAM | 4 GB | 8 GB |
| CPU | 2 | 4 |
| Đĩa trống | 30 GB | 80 GB |

- Ubuntu 22.04 trở lên hoặc Debian 12 trở lên, amd64 hoặc arm64.
- **Máy dành riêng cho Aris.** Aris giữ Docker socket, tức ngang quyền quản trị máy.

## Cài

Cần hai thứ:

1. **Quyền tải image.** Image của Aris là riêng tư. Gửi tên tài khoản GitHub của bạn cho người cung cấp Aris để được mời, rồi tạo một mã truy cập (GitHub > Settings > Developer settings > Personal access tokens > Tokens (classic)) **chỉ** với quyền `read:packages`.
2. **Một tên miền.** Ở nhà cung cấp DNS, thêm **một** bản ghi loại A trỏ tên miền (ví dụ `aris.congty.vn`) về IP công khai của máy, và mở cổng 80, 443. Caddy tự xin chứng chỉ HTTPS.

```bash
curl -fsSL https://github.com/tauhb/aris-install/releases/latest/download/install.sh | sudo bash -s -- --domain aris.congty.vn
```

Trình cài tải bản phát hành, kiểm chữ ký, hỏi tài khoản và mã truy cập, rồi tải image theo đúng digest ghi trong bản đã ký. Mã truy cập lưu ở `/opt/aris/registry`, chỉ root đọc được. Đổi mã: xoá `/opt/aris/registry/config.json` rồi chạy lại.

Máy đứng sau NAT (AWS, GCP) không thấy IP công khai của chính nó: thêm `--skip-dns-check`. Chỉ thử trên chính máy đó, không cần tên miền (`http://localhost`): thay `--domain …` bằng `--local`. Cài một bản cụ thể: thêm `--version 0.1.0`.

Chạy lại lệnh thì không đổi khoá, không mất dữ liệu và **không đổi phiên bản**. Phải dùng đúng `--local` hay `--domain` như lần đầu; đổi địa chỉ chưa có ở bản này. Trình cài của bản đang chạy được giữ ở `/opt/aris/release/install.sh`:

```bash
sudo bash /opt/aris/release/install.sh --domain aris.congty.vn
```

### Cài từ mã nguồn

Dành cho người phát triển. Không kiểm digest hay chữ ký, và không dùng được `arisctl upgrade`.

```bash
ARIS_VERSION=thu pnpm images:build
```

```bash
sudo bash infra/install/install.sh --local --image-tag thu
```

Cuối lượt cài:

1. **Bộ khoá khôi phục** ở `/opt/aris/recovery-kit.txt`. Chép sang nơi khác rồi gõ `DA CAT`. Mất cả máy lẫn bộ khoá là mất dữ liệu: chỉ bạn giữ bộ khoá, không ai cấp lại được.
2. **Liên kết nhận quyền chủ**, dùng một lần, hạn 24 giờ. Mở ngay: ai mở trước thì thành chủ.

Sau khi có chủ, người khác chỉ tạo được tài khoản bằng liên kết mời (Quản trị > Thành viên > Mời thành viên). Liên kết hiện một lần, hạn 7 ngày; Aris không tự gửi email mời. Mời lại cùng email thì liên kết cũ hết hiệu lực. Người từng bị gỡ: mở liên kết mời mới rồi đăng nhập bằng mật khẩu cũ.

Nếu có cấu hình SMTP: lần đầu đăng nhập bằng mã email sẽ xoá mật khẩu của tài khoản chưa xác minh email, từ đó đăng nhập bằng mã email.

## Quản trị

| Lệnh (chạy bằng `sudo`) | Việc |
|---|---|
| `arisctl status` | Trạng thái dịch vụ và phiên bản |
| `arisctl logs [dịch vụ]` | Xem log |
| `arisctl owner-link` | Liên kết nhận quyền chủ mới, chỉ khi chưa có chủ |
| `arisctl backup [--stop]` | Sao lưu ngay. `--stop` dừng dịch vụ và máy bot trong lúc chép, rồi bật lại |
| `arisctl restore <thư mục> --kit <tệp>` | Khôi phục một bản sao lưu lên máy này |
| `arisctl resume` | Bật lại routine, webhook, kênh ngoài sau khôi phục |
| `arisctl upgrade [phiên bản] [--yes]` | Nâng cấp lên bản mới nhất, hoặc đúng bản nêu ra |

## Nâng cấp

```bash
sudo arisctl upgrade
```

Aris không tự nâng cấp và không tự gọi về đâu. Lệnh này tải bản mới, kiểm chữ ký, in các thay đổi rồi hỏi. Sau đó: tải image, dừng dịch vụ, sao lưu, đổi dữ liệu, khởi động, kiểm sức khoẻ. Được nhảy nhiều phiên bản; không hạ bản được. **Tìm sẵn bộ khoá khôi phục trước khi chạy.**

| Hỏng lúc nào | Kết quả |
|---|---|
| Tải bản mới, tải image | Chưa đụng gì, dịch vụ vẫn chạy |
| Sao lưu | Tự bật lại bản cũ. Bị ngắt hẳn (mất điện): `sudo arisctl resume`, hoặc chạy lại `upgrade` |
| Đổi dữ liệu hoặc khởi động bản mới | Dịch vụ tắt hết, tệp cài về bản cũ, màn hình in đúng lệnh `arisctl restore` cần chạy |
| Bản mới đã chạy, đứt lúc đặt tệp cài | Dữ liệu và dịch vụ tốt: chạy lại `sudo arisctl upgrade` để làm nốt, **không** khôi phục |

Khi màn hình in lệnh khôi phục, chạy lệnh đã in rồi `sudo arisctl resume` (câu hỏi "máy cũ đã tắt chưa" ở đây trả lời `DA TAT`, vì chỉ có một máy). Trước khi khôi phục xong, `upgrade`, `resume` và trình cài đều từ chối chạy. `arisctl status` nhắc lại lệnh cần chạy.

Máy giữ image của bản đang chạy và bản liền trước; bản phát hành cũ hơn tự xoá sau khi nâng cấp xong.

## Sao lưu

Chạy tự động mỗi ngày lúc 03:00 (theo múi giờ của máy) và một lần ngay khi cài xong. Mỗi bản là một thư mục `aris-<ngày giờ>Z` trong `/opt/aris/backups`, gồm database, dữ liệu runner và ổ của máy bot, **mã hoá** bằng khoá công khai; khoá giải chỉ nằm trong bộ khoá khôi phục. Giữ 14 bản mới nhất. Chủ công ty được báo trong app (và email nếu có SMTP) khi sao lưu hỏng hoặc quá 36 giờ chưa có bản nào.

**Tính chỗ đĩa theo tệp:** tệp đính kèm nằm trong database, nên mỗi bản sao lưu chứa đủ tệp, kể cả tệp trong thùng rác (30 ngày). Giữ 14 bản thì mỗi 10 GB tệp cần khoảng 140 GB cho sao lưu, chưa tính nén.

**Máy ngoài** (máy chạy `aris-hand`) phải cập nhật `aris-hand` mới nhận được tệp trên 10 MB; bản cũ vẫn dùng được cho tệp nhỏ hơn.

**Bản trên chính máy chủ không cứu được khi mất máy.** Đặt thêm kho kiểu S3 trong `/opt/aris/.env`, rồi chạy lại trình cài:

```
ARIS_BACKUP_S3_ENDPOINT=https://...
ARIS_BACKUP_S3_BUCKET=...
ARIS_BACKUP_S3_REGION=...
ARIS_BACKUP_S3_ACCESS_KEY_ID=...
ARIS_BACKUP_S3_SECRET_ACCESS_KEY=...
```

Nên bật versioning ở kho: ai chiếm được máy chủ cũng xoá được bản trên kho.

**Không nằm trong bản sao lưu:** cấu hình SMTP, kho S3, VAPID, Meta, Zalo trong `.env`. Cất riêng. Mất cặp VAPID thì mỗi người bật lại thông báo đẩy.

## Khôi phục sang máy khác

Cần thư mục của một bản sao lưu và bộ khoá. Lấy từ kho S3 thì tải về trước (`rclone copy`).

Trên máy mới, [cài](#cài) như lần đầu, đúng phiên bản của máy cũ hoặc mới hơn. Rồi:

```bash
sudo arisctl restore ./aris-20270101T030000Z --kit ./recovery-kit.txt
```

`arisctl` kiểm bản sao lưu và bộ khoá trước khi ghi gì; sai thì máy giữ nguyên. Máy đã có dữ liệu thì phải gõ tên máy để xác nhận. Đứt giữa chừng thì chạy lại đúng lệnh.

Khôi phục xong, chat trong web chạy ngay, còn **routine, workflow, webhook và kênh ngoài đứng yên** để máy cũ và máy mới không gửi đôi. Tắt máy cũ rồi mới chạy:

```bash
sudo arisctl resume
```

**Email chưa đọc, đến trước lúc `resume`,** không được bot tự trả lời (kể cả thư đến trước bản sao lưu), vì máy cũ có thể đã trả lời: ở Kênh Email chúng vào hộp thư khách, chờ người xem ("Tin đến muộn"); quy trình "Email tới" không tự chạy và báo người bật (quy trình này chỉ tìm thư trong 24 giờ gần nhất, nên thư cũ hơn không có báo: tự xem hộp thư). Người trực trả lời trong hộp thư khách, hoặc trao lại cho bot. Thư đến sau `resume` xử lý như thường. Zalo cá nhân và Zalo OA cũng vậy: tin lấy bù đến trước lúc `resume` chờ người xem; ở chế độ Thành viên, bot nhắn người gửi gửi lại nếu còn cần.

**Việc dở lúc sao lưu** không chạy tiếp: câu trả lời khách đang soạn chuyển sang chờ người xem; quy trình đang đợi email trả lời bị huỷ (chạy lại tay nếu cần).

Lượt bot, lời nhắn gửi khách và workflow **đang chạy dở hay đang chờ gửi** lúc sao lưu bị đóng khi khôi phục (máy cũ có thể đã làm xong): cần thì làm lại. Workflow đang chờ người duyệt hay chờ tới giờ vẫn còn, và chạy tiếp sau `resume`; xem lại chúng nếu máy cũ còn chạy thêm sau bản sao lưu. Trong lúc tạm dừng, thông báo chỉ hiện trong app.

Địa chỉ máy đổi thì passkey cũ không dùng được (mật khẩu vẫn được) và webhook của kênh phải đăng ký lại.

## Mất `.env` mà còn dữ liệu

```bash
sudo bash /opt/aris/release/install.sh --domain aris.congty.vn --kit ./recovery-kit.txt
```

Mất cả `/opt/aris` thì dùng lệnh `curl` ở phần [Cài](#cài), thêm `--version <bản cũ>` (bắt buộc) và `--kit`. Máy cài bằng `--local` thì vẫn `--local`. **Phải đúng địa chỉ cũ**: gõ nhầm thì xoá `/opt/aris/.env` rồi chạy lại cho đúng.

Trình cài lấy khoá từ bộ khoá, đặt mật khẩu database mới, và chỉ giữ `.env` khi khoá mở được dữ liệu đang có.

## Máy đã cài trước khi có sao lưu

Chỉ với bản cài từ mã nguồn. Dựng lại image **cùng thẻ** (`ARIS_VERSION=thu pnpm images:build`) rồi chạy lại trình cài. Trình cài sinh bộ khoá mới có thêm khoá sao lưu: cất lại bộ mới.

## Kênh ngoài và widget

Webhook và widget chạy chung tên miền với web, dưới `/channels` (ví dụ `https://aris.congty.vn/channels/hook/...`). Không cần điền gì thêm. Proxy không chuyển cookie đăng nhập sang dịch vụ kênh.

Website gắn widget là tên miền con cùng gốc (`www.congty.vn` và `aris.congty.vn`) thì trình duyệt coi là cùng site. Khung chat chỉ được nạp và gọi trong `/channels/w/`.

## Cảnh báo mạng

Trình cài thêm luật tường lửa (chuỗi `DOCKER-USER`) chặn container của Aris tới địa chỉ metadata của cloud (`169.254.0.0/16`), chừa cổng 53 vì DNS của một số cloud nằm ở đó. Luật được đặt lại mỗi khi máy hay Docker khởi động (dịch vụ `aris-firewall`).

```bash
sudo iptables -S DOCKER-USER
```

Phải thấy hai dòng `DROP` tới `169.254.0.0/16`. Mã do bot chạy trong tiến trình runner nằm **chung mạng với runtime**, nên vẫn gọi tới được:

- cổng đang mở trên máy chủ;
- mạng nội bộ của công ty.

Địa chỉ nội bộ của cloud nằm ngoài dải trên (Azure `168.63.129.16`, Alibaba `100.100.100.200`) cũng không bị chặn. Máy bot (nơi chạy shell và trình duyệt) đã bị chặn cả hai. Việc anh chị nên làm:

- không gắn quyền IAM hay service account cho máy;
- trên AWS, bật IMDSv2 với hop limit 1;
- đặt máy ở mạng tách khỏi hệ thống nội bộ;
- không chạy trên máy dịch vụ nào không có mật khẩu.

Gỡ luật (khi bỏ Aris khỏi máy): `sudo systemctl disable aris-firewall`, xoá `/etc/systemd/system/aris-firewall.service` và `/usr/local/sbin/aris-firewall`, rồi khởi động lại máy.
