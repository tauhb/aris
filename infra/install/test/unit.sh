#!/usr/bin/env bash
# Test install.sh và arisctl bằng lệnh giả, trong container dùng một lần (không gắn Docker socket).
# Chạy: bash infra/install/test/unit.sh
set -uo pipefail

if [ "${1:-}" != --inside ]; then
  root=$(cd "$(dirname "$0")/../.." && pwd)
  for image in ubuntu:22.04 debian:bookworm-slim; do
    echo "== $image"
    docker run --rm --network none -v "$root:/src:ro" "$image" bash /src/install/test/unit.sh --inside || exit 1
  done
  exit 0
fi

export PATH=/src/install/test/fakes:$PATH
INSTALL=/src/install/install.sh
fail=0
ok() { echo "ĐẠT   $1"; }
ko() { echo "TRƯỢT $1"; fail=1; sed 's/^/      /' /tmp/out; }
printf 'MemTotal: 16000000 kB\n' > /tmp/mem-ok
printf 'MemTotal: 2000000 kB\n' > /tmp/mem-low
printf 'ID=fedora\nVERSION_ID=40\n' > /tmp/os-other
printf 'ID=ubuntu\nVERSION_ID="20.04"\n' > /tmp/os-old
export ARIS_MEMINFO=/tmp/mem-ok ARIS_TTY=/dev/null
reset() { rm -rf /opt/aris /usr/local/bin/arisctl /usr/local/sbin/aris-firewall /etc/systemd/system/aris-firewall.service /run/systemd/system /tmp/calls /tmp/fake.env /tmp/keycount /tmp/rules; touch /tmp/calls; }
# fake TÊN=giá-trị…: đặt cách trả lời của docker giả; gọi không tham số thì bỏ.
fake() { rm -f /tmp/fake.env; local kv; for kv in "$@"; do printf '%s=%q\n' "${kv%%=*}" "${kv#*=}" >> /tmp/fake.env; done; }
run() { bash "$INSTALL" "$@" > /tmp/out 2>&1; }
LOCAL="--local --image-tag n1 --yes"
# stops <tên> <chữ phải có> <lệnh...>: trình cài dừng, nêu lý do, chưa ghi .env.
stops() { local name=$1 want=$2; shift 2; reset; if "$@" || ! grep -qF -- "$want" /tmp/out || [ -e /opt/aris/.env ]; then ko "$name"; else ok "$name"; fi; }

reset; su nobody -s /bin/bash -c "PATH=$PATH bash $INSTALL $LOCAL" > /tmp/out 2>&1; [ $? != 0 ] && grep -q "bằng root" /tmp/out && ok "không phải root" || ko "không phải root"
stops "hệ điều hành lạ" "chỉ hỗ trợ Ubuntu" env ARIS_OS_RELEASE=/tmp/os-other bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "Ubuntu cũ" "22.04" env ARIS_OS_RELEASE=/tmp/os-old bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "thiếu RAM" "4 GB RAM" env ARIS_MEMINFO=/tmp/mem-low bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "thiếu đĩa" "30 GB" env FAKE_DISK_KB=1000 bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "cổng bị chiếm, nêu tiến trình" "nginx" env FAKE_BUSY_PORT=443 bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "đã có Aris khác" "aris-egress" env FAKE_CONTAINERS=$'aris-egress\n' bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "còn dữ liệu mà mất .env" "không có /opt/aris/.env" env FAKE_VOLUMES=$'aris-server_postgres-data\n' bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "chưa xác nhận máy dành riêng" "máy dành riêng" run --local --image-tag n1
stops "thiếu --image-tag" "chưa có kho phát hành" run --local --yes
stops "thiếu image" "aris-egress:n1" env FAKE_MISSING_IMAGE=aris-egress bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"
stops "thẻ image lạ" "không hợp lệ" run --local --image-tag 'a b' --yes
stops "thiếu --local và --domain" "chọn --local" run --image-tag n1
stops "tên miền chưa trỏ về" "chưa trỏ về máy này" env FAKE_DNS=198.51.100.9 bash -c "bash $INSTALL --domain aris.test --image-tag n1 --yes > /tmp/out 2>&1"
stops "tên miền lạ bị từ chối" "tên miền không hợp lệ" run --domain 'a.test;rm' --image-tag n1 --yes
stops "vừa --local vừa --domain" "chỉ chọn một" run --local --domain aris.test --image-tag n1 --yes
stops "Docker không qua iptables thì dừng" "không có tác dụng" env FAKE_NO_JUMP=1 bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"

stops "địa chỉ IP thay tên miền" "tên miền không hợp lệ" run --domain 203.0.113.7 --image-tag n1 --yes
reset; FAKE_DNS=203.0.113.7 run --domain Aris.Test --image-tag n1 --yes && grep -qx 'ARIS_BASE_URL=https://aris.test' /opt/aris/.env && ok "tên miền đổi về chữ thường" || ko "chữ hoa"

# Một tên miền: kênh ngoài nằm dưới /channels nên .env không có địa chỉ kênh riêng.
reset
if FAKE_DNS=203.0.113.7 run --domain aris.test --image-tag n1 --yes && grep -qx 'ARIS_SITE_ADDRESS=aris.test' /opt/aris/.env && grep -qx 'ARIS_BASE_URL=https://aris.test' /opt/aris/.env && grep -qx 'ARIS_HTTP_PORT=80' /opt/aris/.env && grep -qx 'ARIS_HTTPS_PORT=443' /opt/aris/.env && ! grep -q '^ARIS_CHANNELS' /opt/aris/.env; then ok "cài tên miền: https, cổng 80/443"; else ko "cài tên miền"; fi
h=$(sha256sum /opt/aris/.env)
FAKE_DNS=203.0.113.7 run --domain aris.test --yes && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && ok "chạy lại cùng tên miền" || ko "chạy lại tên miền"
if FAKE_DNS=203.0.113.7 run --domain khac.test --yes; then ko "đổi tên miền bị từ chối"; else grep -q 'đổi địa chỉ' /tmp/out && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && ok "đổi tên miền bị từ chối" || ko "đổi tên miền"; fi
if run --local --yes; then ko "đổi sang --local bị từ chối"; else grep -q 'đổi địa chỉ' /tmp/out && ok "đổi sang --local bị từ chối" || ko "đổi sang --local"; fi

reset
if run $LOCAL && [ "$(stat -c %a /opt/aris/.env)" = 600 ] && [ "$(stat -c %a /opt/aris)" = 700 ] && grep -q 'sign-up#claim=abc' /tmp/out && [ -x /usr/local/bin/arisctl ] && grep -q 'không kiểm digest' /tmp/out; then ok "cài local: .env 600, in liên kết"; else ko "cài local"; fi
keys=$(grep -E '^(POSTGRES_PASSWORD|ARIS_APP_DB_PASSWORD|ARIS_MASTER_KEY|BETTER_AUTH_SECRET|ARIS_INTERNAL_SECRET)=' /opt/aris/.env | cut -d= -f2-)
leak=0; while IFS= read -r k; do grep -qF "$k" /tmp/out /tmp/calls && leak=1; done <<< "$keys"
[ "$(printf '%s\n' "$keys" | wc -l)" = 5 ] && [ $leak = 0 ] && ok "khoá không ra màn hình hay tham số lệnh" || ko "lộ khoá"
[ -f /opt/aris/recovery-kit.txt ] && [ "$(stat -c %a /opt/aris/recovery-kit.txt)" = 600 ] && ! [ -e /opt/aris/state/kit-confirmed ] && ok "chưa xác nhận thì bộ khoá còn, quyền 600" || ko "bộ khoá khi chưa xác nhận"
before=$(sha256sum /opt/aris/.env)
printf 'DA CAT\n' > /tmp/tty
if ARIS_TTY=/tmp/tty run --local --yes && [ "$before" = "$(sha256sum /opt/aris/.env)" ] && [ ! -e /opt/aris/recovery-kit.txt ] && [ -e /opt/aris/state/kit-confirmed ]; then ok "chạy lại: không đổi khoá, không cần thẻ; xác nhận thì xoá bộ khoá"; else ko "chạy lại"; fi
if run --local --image-tag n2 --yes; then ko "đổi phiên bản bị từ chối"; else grep -q 'arisctl upgrade' /tmp/out && ok "đổi phiên bản bị từ chối" || ko "đổi phiên bản"; fi
FAKE_CONTAINERS=$'aris-server-api-1\naris-egress\n' FAKE_BUSY_PORT=80 FAKE_DISK_KB=1000 run $LOCAL && ok "chạy lại khi dịch vụ đang chạy" || ko "chạy lại khi đang chạy"
fake FAKE_OWNER_EXIT=3; run $LOCAL && grep -q 'Đã có chủ' /tmp/out && ok "đã có chủ: in địa chỉ đăng nhập" || ko "đã có chủ"

reset
fake FAKE_UP_EXIT=1
if run $LOCAL; then ko "dịch vụ không khoẻ thì dừng"; else grep -q 'arisctl logs' /tmp/out && ok "dịch vụ không khoẻ thì dừng" || ko "dịch vụ không khoẻ"; fi
h=$(sha256sum /opt/aris/.env); fake; run $LOCAL && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && ok "đứt giữa chừng rồi chạy lại thì làm tiếp" || ko "làm tiếp"

reset
ARIS_SMTP_URL='smtp://u:p$a#s s@mail:587' run $LOCAL
grep -qxF "ARIS_SMTP_URL='smtp://u:p\$a#s s@mail:587'" /opt/aris/.env && ! grep -qF 'p$a' /tmp/out /tmp/calls && ok "SMTP có ký tự lạ giữ nguyên, không lộ" || ko "SMTP"
stops "SMTP chứa nháy đơn bị từ chối" "nháy đơn" env "ARIS_SMTP_URL=a'b" bash -c "bash $INSTALL $LOCAL > /tmp/out 2>&1"

reset
cat "$INSTALL" | bash -s -- $LOCAL > /tmp/out 2>&1
[ $? != 0 ] && grep -q 'thư mục mã nguồn' /tmp/out && ok "curl | bash chưa có bản phát hành thì nói rõ" || ko "curl | bash"
# Đọc từ terminal, không từ stdin là chính script.
reset; printf 'c\n\n' > /tmp/tty
# Mỗi câu hỏi mở lại tệp: tệp giả trả cùng dòng đầu, nên chỉ kiểm câu hỏi xác nhận máy.
printf 'c\n' > /tmp/tty; ARIS_TTY=/tmp/tty ARIS_SMTP_URL=x bash "$INSTALL" --local --image-tag n1 < "$INSTALL" > /tmp/out 2>&1 && ok "câu trả lời đọc từ tty" || ko "đọc tty"

# Câu hỏi phải hiện ra màn hình, không chỉ đọc được câu trả lời.
reset; printf 'c\n' > /tmp/tty
ARIS_TTY=/tmp/tty bash "$INSTALL" --local --image-tag n1 > /tmp/out 2>&1
for q in 'dành riêng' 'SMTP' 'DA CAT'; do grep -q "$q.*" /tmp/out && ok "câu hỏi hiện ra: $q" || ko "câu hỏi không hiện: $q"; done

# Đổi thẻ bị từ chối thì không được đụng tệp đã cài.
reset; run $LOCAL; echo '# bản đang cài' >> /opt/aris/compose.yaml; h=$(sha256sum /opt/aris/compose.yaml)
run --local --image-tag n2 --yes; [ $? != 0 ] && [ "$h" = "$(sha256sum /opt/aris/compose.yaml)" ] && ok "đổi phiên bản không ghi đè compose" || ko "đổi phiên bản ghi đè compose"

# Sinh khoá mới thì bộ khoá cũ không còn đúng: phải ghi lại.
reset; run $LOCAL; printf 'DA CAT\n' > /tmp/tty; ARIS_TTY=/tmp/tty run --local --yes
rm /opt/aris/.env; run $LOCAL; [ -f /opt/aris/recovery-kit.txt ] && ok "khoá mới có bộ khoá mới" || ko "khoá mới không có bộ khoá"

reset; fake FAKE_VOLUME_EXIT=1; run $LOCAL; [ $? != 0 ] && [ ! -e /opt/aris/.env ] && ok "không liệt kê được volume thì dừng" || ko "lỗi volume bị bỏ qua"
reset; run $LOCAL; fake FAKE_PS=$'proxy|running||0' FAKE_SERVICES=$'api\nproxy'; bash /src/install/arisctl status > /tmp/out 2>&1; [ $? = 1 ] && grep -q 'api' /tmp/out && ok "status thấy dịch vụ vắng mặt" || ko "status bỏ sót dịch vụ vắng"
fake

# Khoá sao lưu trong bộ khoá khôi phục.
kit=/opt/aris/recovery-kit.txt
reset; run $LOCAL
grep -q '^ARIS_BACKUP_IDENTITY=AGE-SECRET-KEY-1RIENG' $kit && grep -q '^ARIS_MASTER_KEY=' $kit && grep -q '^ARIS_BACKUP_RECIPIENT=age1cong' /opt/aris/.env && ok "bộ khoá có khoá giải, .env chỉ có khoá công khai" || ko "bộ khoá sao lưu"
! grep -q 'AGE-SECRET' /opt/aris/.env /tmp/out /tmp/calls && ok "khoá giải không ở .env, màn hình hay tham số lệnh" || ko "lộ khoá giải"
grep -q '^ARIS_TIMEZONE=' /opt/aris/.env && [ -d /opt/aris/backups ] && ok "ghi múi giờ và tạo chỗ để bản sao lưu" || ko "múi giờ"
before=$(grep BACKUP /opt/aris/.env); run $LOCAL; [ "$before" = "$(grep BACKUP /opt/aris/.env)" ] && [ -f $kit ] && ok "chạy lại khi chưa xác nhận: không sinh khoá mới" || ko "sinh khoá mới oan"
rm $kit; run $LOCAL; [ "$before" != "$(grep BACKUP /opt/aris/.env)" ] && [ -f $kit ] && grep -q 'bộ khoá cũ' /tmp/out && ok "mất tệp bộ khoá chưa xác nhận: sinh cặp mới, nói rõ" || ko "mất tệp bộ khoá"
# Máy cài từ đợt 2: đã xác nhận bộ khoá cũ, chưa có khoá sao lưu.
reset; run $LOCAL; rm -f $kit; touch /opt/aris/state/kit-confirmed; sed -i '/^ARIS_BACKUP_RECIPIENT=/d;/^ARIS_TIMEZONE=/d' /opt/aris/.env
master=$(grep MASTER /opt/aris/.env); run $LOCAL
[ -f $kit ] && [ ! -e /opt/aris/state/kit-confirmed ] && [ "$master" = "$(grep MASTER /opt/aris/.env)" ] && [ "$(grep -c '^ARIS_BACKUP_RECIPIENT=' /opt/aris/.env)" = 1 ] && [ "$(stat -c %a /opt/aris/.env)" = 600 ] && ok "máy đợt 2 phải cất bộ khoá lại, khoá gốc giữ nguyên" || ko "máy đợt 2"
reset; fake FAKE_NO_AGE=1; run $LOCAL; [ $? != 0 ] && grep -q 'dựng lại image' /tmp/out && ok "image cũ không có age thì dừng" || ko "image cũ"
fake

# arisctl backup
reset; run $LOCAL; : > /tmp/calls
bash /src/install/arisctl backup > /tmp/out 2>&1 && grep -q 'đã sao lưu' /tmp/out && ! grep -q ' stop ' /tmp/calls && ok "arisctl backup không dừng dịch vụ" || ko "arisctl backup"
: > /tmp/calls; fake FAKE_BACKUP_EXIT=1; bash /src/install/arisctl backup --stop > /tmp/out 2>&1; code=$?
[ $code = 1 ] && grep -q ' stop proxy api channels runtime' /tmp/calls && grep -q '^docker stop may-bot-1' /tmp/calls && grep -q ' start proxy api channels runtime' /tmp/calls && grep -q '^docker start may-bot-1' /tmp/calls && ! grep -qE ' stop .*(postgres|backup)' /tmp/calls && ok "backup --stop lỗi vẫn bật lại đúng dịch vụ" || ko "backup --stop"
fake
mkdir -p /opt/aris/backups/aris-20270101T030000Z; bash /src/install/arisctl status > /tmp/out 2>&1; grep -q 'sao lưu gần nhất: 20270101T030000Z' /tmp/out && ok "status nêu bản gần nhất" || ko "status sao lưu"

# arisctl restore, resume
mkdir -p /tmp/banluu; echo 'abc  db.dump.age' > /tmp/banluu/SHA256SUMS; printf 'ARIS_MASTER_KEY=khoa-cua-kit\nBETTER_AUTH_SECRET=phien-cua-kit\nARIS_BACKUP_IDENTITY=AGE-SECRET-KEY-1KIT\n$(touch /tmp/kit-executed)\n' > /tmp/kit
rs() { bash /src/install/arisctl restore /tmp/banluu --kit /tmp/kit > /tmp/out 2>&1; }
reset; run $LOCAL; before=$(sha256sum /opt/aris/.env); : > /tmp/calls
fake FAKE_CHECK_EXIT=1; rs; [ $? != 0 ] && [ "$before" = "$(sha256sum /opt/aris/.env)" ] && ! grep -qE ' stop |restore load' /tmp/calls && ok "bản sao lưu hỏng hay sai khoá: chưa đụng gì" || ko "restore bản hỏng"
fake FAKE_TARGET_ORGS=1; printf 'sai\n' > /tmp/tty; ARIS_TTY=/tmp/tty rs; [ $? != 0 ] && ! grep -q 'restore load' /tmp/calls && [ "$before" = "$(sha256sum /opt/aris/.env)" ] && ok "có dữ liệu mà gõ sai tên thì dừng" || ko "restore sai tên"
fake FAKE_TARGET_ORGS=1 FAKE_LOAD_EXIT=1; printf 'localhost\n' > /tmp/tty; ARIS_TTY=/tmp/tty rs; [ $? != 0 ] && [ -e /opt/aris/state/restoring ] && ! grep -q 'khoa-cua-kit' /opt/aris/.env && grep -q '^ARIS_AUTOMATION_PAUSED=1$' /opt/aris/.env && ok "nạp lỗi: giữ khoá cũ, đã tạm dừng, đánh dấu dở dang" || ko "restore nạp lỗi"
! run $LOCAL && grep -q 'khôi phục đang dở' /tmp/out && ok "khôi phục dở: trình cài không bật dịch vụ" || ko "cài lúc dở"
! bash /src/install/arisctl resume > /tmp/out 2>&1 && ok "khôi phục dở: resume từ chối" || ko "resume lúc dở"
fake FAKE_TARGET_ORGS=1; rs && grep -q '^ARIS_MASTER_KEY=khoa-cua-kit$' /opt/aris/.env && grep -q '^ARIS_BACKUP_RECIPIENT=age1cuakit$' /opt/aris/.env && grep -q '^ARIS_AUTOMATION_PAUSED=1$' /opt/aris/.env && [ ! -e /opt/aris/state/restoring ] && [ "$(stat -c %a /opt/aris/.env)" = 600 ] && ok "chạy lại thì xong, không hỏi lại; .env mang khoá của bộ khoá, tạm dừng" || ko "restore xong"
[ ! -e /tmp/kit-executed ] && ! grep -q 'khoa-cua-kit\|AGE-SECRET' /tmp/out /tmp/calls && ok "bộ khoá không bị chạy, không lộ" || ko "lộ bộ khoá"
fake
printf 'khong\n' > /tmp/tty; ARIS_TTY=/tmp/tty bash /src/install/arisctl resume > /tmp/out 2>&1; [ $? != 0 ] && grep -q '^ARIS_AUTOMATION_PAUSED=1$' /opt/aris/.env && ok "resume không xác nhận thì thôi" || ko "resume"
# Đang tạm dừng mà mất .env: dựng lại vẫn phải đứng yên.
cp /opt/aris/.env /tmp/env.giu; rm /opt/aris/.env; fake FAKE_VOLUMES=$'aris-server_postgres-data\n'; run $LOCAL --kit /tmp/kit && grep -q '^ARIS_AUTOMATION_PAUSED=1$' /opt/aris/.env && ok "--kit khi đang tạm dừng: vẫn tạm dừng" || ko "--kit bỏ tạm dừng"
cp /tmp/env.giu /opt/aris/.env; fake
printf 'DA TAT\n' > /tmp/tty; ARIS_TTY=/tmp/tty bash /src/install/arisctl resume > /tmp/out 2>&1 && ! grep -q '^ARIS_AUTOMATION_PAUSED=' /opt/aris/.env && [ ! -e /opt/aris/state/paused ] && ok "resume bật lại" || ko "resume bật"
grep -q '^ARIS_MAIL_HOLD_BEFORE=20[0-9-]*T[0-9:]*Z$' /opt/aris/.env && grep -q 'email' /tmp/out && ok "resume giữ thư đến trước lúc bật lại cho người xem" || ko "resume giữ thư"
# Khôi phục lại sau khi đã resume: mốc giữ thư là lần resume mới.
sed -i 's/^ARIS_MAIL_HOLD_BEFORE=.*/ARIS_MAIL_HOLD_BEFORE=2000-01-01T00:00:00Z/' /opt/aris/.env; rs; fake
printf 'DA TAT\n' > /tmp/tty; ARIS_TTY=/tmp/tty bash /src/install/arisctl resume > /tmp/out 2>&1
! grep -q '2000-01-01' /opt/aris/.env && [ "$(grep -c '^ARIS_MAIL_HOLD_BEFORE=' /opt/aris/.env)" = 1 ] && [ ! -e /opt/aris/state/mail-hold-pending ] && ok "khôi phục lại sau resume: mốc mới" || ko "mốc mới"
# Lượt resume trước đứt sau khi bỏ cờ trong .env: chạy lại phải xoá cờ còn sót, nếu không --kit sau này tạm dừng oan.
touch /opt/aris/state/paused /opt/aris/state/mail-hold-pending; bash /src/install/arisctl resume > /tmp/out 2>&1 && [ ! -e /opt/aris/state/paused ] && [ ! -e /opt/aris/state/mail-hold-pending ] && ok "resume chạy lại xoá cờ còn sót" || ko "cờ còn sót"
# Đã resume mà mất .env: dựng lại bằng --kit vẫn giữ mốc.
hold=$(grep '^ARIS_MAIL_HOLD_BEFORE=' /opt/aris/.env); rm /opt/aris/.env; fake FAKE_VOLUMES=$'aris-server_postgres-data\n'
run $LOCAL --kit /tmp/kit && [ -n "$hold" ] && [ "$(grep '^ARIS_MAIL_HOLD_BEFORE=' /opt/aris/.env)" = "$hold" ] && ! grep -q '^ARIS_AUTOMATION_PAUSED=1' /opt/aris/.env && ok "--kit sau resume: vẫn giữ thư cũ" || ko "--kit mất mốc giữ thư"; fake
reset; run $LOCAL; echo 'ARIS_AUTOMATION_PAUSED=1' >> /opt/aris/.env; ARIS_TTY=/tmp/tty bash /src/install/arisctl resume > /tmp/out 2>&1
! grep -q '^ARIS_MAIL_HOLD_' /opt/aris/.env && ok "máy chưa khôi phục: không giữ thư" || ko "giữ thư oan"
bash /src/install/arisctl resume > /tmp/out 2>&1 && grep -q 'không có gì' /tmp/out && ok "resume khi không tạm dừng" || ko "resume thừa"

# --kit trỏ đúng tệp trên máy: không được xoá bản có thể là duy nhất.
reset; run $LOCAL; rm -f /opt/aris/state/kit-confirmed; cp /tmp/kit /opt/aris/recovery-kit.txt
bash /src/install/arisctl restore /tmp/banluu --kit /opt/aris/recovery-kit.txt > /tmp/out 2>&1 && [ -f /opt/aris/recovery-kit.txt ] && [ ! -e /opt/aris/state/kit-confirmed ] && ok "--kit là tệp trên máy: giữ lại" || ko "giữ bộ khoá"
reset; ! run $LOCAL --kit /tmp/kit && grep -q 'không có dữ liệu cũ' /tmp/out && [ ! -e /opt/aris/.env ] && ok "--kit trên máy trắng: dừng, chưa tạo gì" || ko "--kit máy trắng"
reset; fake FAKE_VOLUMES=$'aris-server_postgres-data\n'; run $LOCAL --kit /tmp/kit; rm -f /opt/aris/.env; touch /opt/aris/state/rebuilding
! run $LOCAL && grep -q -- '--kit' /tmp/out && ok "dựng lại dở mà thiếu --kit: dừng" || ko "dựng lại dở"
fake

# Mất .env, còn dữ liệu: dựng lại từ bộ khoá.
reset; fake FAKE_VOLUMES=$'aris-server_postgres-data\n'; : > /tmp/calls
run $LOCAL --kit /tmp/kit && grep -q '^ARIS_MASTER_KEY=khoa-cua-kit$' /opt/aris/.env && grep -q '^BETTER_AUTH_SECRET=phien-cua-kit$' /opt/aris/.env && grep -q '^ARIS_BACKUP_RECIPIENT=age1cuakit$' /opt/aris/.env && ! grep -q 'khoa-cua-kit' /tmp/out /tmp/calls && ok "mất .env: dựng lại bằng --kit" || ko "--kit"
reset; fake FAKE_VOLUMES=$'aris-server_postgres-data\n' FAKE_KEY_EXIT=1; run $LOCAL --kit /tmp/kit; [ $? != 0 ] && [ ! -e /opt/aris/.env ] && [ ! -e /opt/aris/state/rebuilding ] && ! grep -q 'alter user\| --quiet' /tmp/calls && ok "bộ khoá không mở được dữ liệu: không để lại gì, chưa đổi mật khẩu" || ko "--kit sai"
fake

# Chạy lại --kit sau lượt dở: mọi .env người chạy từng đặt đều được giữ, có nói chỗ.
reset; fake FAKE_VOLUMES=$'aris-server_postgres-data\n'; run $LOCAL --kit /tmp/kit
echo 'ARIS_SMTP_URL=cu-1' >> /opt/aris/.env; touch /opt/aris/state/rebuilding; run $LOCAL --kit /tmp/kit; said=$(grep -c 'env.bak' /tmp/out)
sleep 1; touch /opt/aris/state/rebuilding; run $LOCAL --kit /tmp/kit
grep -qx 'ARIS_SMTP_URL=cu-1' /opt/aris/.env.bak.* && [ "$(ls /opt/aris/.env.bak.* | wc -l)" = 2 ] && [ "$said" -ge 1 ] && ok "--kit chạy lại không đè bản .env đã giữ" || ko ".env.bak"
fake

# arisctl
reset; run $LOCAL
ctl() { bash /src/install/arisctl "$@" > /tmp/out 2>&1; }
fake FAKE_PS=$'api|running|healthy|0\nmigrate|exited||0\nproxy|running||0' FAKE_SERVICES=$'api\nmigrate\nproxy'; ctl status && ok "arisctl status khoẻ" || ko "status khoẻ"
fake FAKE_PS=$'api|running|unhealthy|0'; ctl status; [ $? = 1 ] && ok "arisctl status có dịch vụ hỏng" || ko "status hỏng"
fake FAKE_PS=$'api|running|healthy|0' FAKE_SERVICES=api; mv /tmp/rules /tmp/rules.giu; ctl status; [ $? = 1 ] && grep -q 'tường lửa' /tmp/out && ok "status báo thiếu luật tường lửa" || ko "status tường lửa"; mv /tmp/rules.giu /tmp/rules
ctl logs api && grep -q 'logs api' /tmp/calls && ok "arisctl logs" || ko "logs"
ctl owner-link && grep -q 'claim=abc' /tmp/out && ok "arisctl owner-link" || ko "owner-link"
fake FAKE_OWNER_EXIT=3; ctl owner-link; [ $? = 3 ] && ok "arisctl owner-link khi đã có chủ" || ko "owner-link đã có chủ"
ctl upgrade; [ $? != 0 ] && grep -q 'dựng tại chỗ' /tmp/out && ok "arisctl upgrade: bản cài từ mã nguồn thì từ chối" || ko "upgrade bản mã nguồn"
ctl xyz; [ $? = 2 ] && ok "arisctl lệnh lạ" || ko "lệnh lạ"
rm -f /opt/aris/.env; ctl status; [ $? = 1 ] && grep -q 'chưa cài' /tmp/out && ok "arisctl khi chưa cài" || ko "chưa cài"

# Bản phát hành: curl và openssl giả đưa tệp từ /tmp/kho/<bản>; chữ ký thật thử ở release-e2e.sh.
release() {
  local v=$1 d=/tmp/kho/$1 name; mkdir -p "$d/goi"
  sed -e "s|^RELEASE_BASE=''|RELEASE_BASE='https://phat-hanh.test'|" -e "s|^RELEASE_KEY=''|RELEASE_KEY='khoa'|" "$INSTALL" > "$d/goi/install.sh"
  cp /src/install/arisctl /src/install/aris-firewall /src/install/aris-firewall.service "$d/goi/"
  sed "1i # tệp compose bản $v" /src/production/compose.yaml > "$d/goi/compose.yaml"
  printf '# Thay đổi\n\n## 0.10.0\n\n- Mục mười\n\n## 0.9.0\n\n- Mục chín\n' > "$d/goi/CHANGELOG.md"
  { echo "VERSION=${2:-$v}"; echo REGISTRY=kho.test; for name in APP WEB COMPUTER EGRESS POSTGRES; do echo "IMAGE_$name=kho.test/$name@sha256:$v"; done; } > "$d/goi/release.env"
  tar -C "$d/goi" -czf "$d/aris-release.tar.gz" .; echo ky > "$d/aris-release.tar.gz.sig"
}
rm -rf /tmp/kho; release 0.9.0; release 0.10.0
online() { rm -f /tmp/kho/latest; ln -s "$1" /tmp/kho/latest; }
rel() { bash -s -- --local --yes "$@" < /tmp/kho/0.9.0/goi/install.sh > /tmp/out 2>&1; }
export ARIS_REGISTRY_USER=khach ARIS_REGISTRY_TOKEN=ma-doc-bi-mat
online 0.9.0
reset; rel && grep -qx ARIS_VERSION=0.9.0 /opt/aris/.env && grep -q 'bản 0.9.0' /opt/aris/compose.yaml && [ -f /opt/aris/release/release.env ] && grep -q 'tag kho.test/APP@sha256:0.9.0 aris-app:0.9.0' /tmp/calls && ! grep -q 'tag kho.test/POSTGRES' /tmp/calls && ok "curl | bash: tải bản mới nhất rồi cài" || ko "cài bản phát hành"
! grep -q 'ma-doc-bi-mat' /tmp/out /tmp/calls /opt/aris/.env && [ "$(stat -c %a /opt/aris/registry)" = 700 ] && ok "mã đọc không ra màn hình, tham số lệnh hay .env" || ko "lộ mã đọc"
online 0.10.0; h=$(sha256sum /opt/aris/.env); rel && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && ok "chạy lại trình cài giữ bản đang cài, không tự nâng" || ko "chạy lại bản phát hành"
bash /opt/aris/release/install.sh --local --yes > /tmp/out 2>&1 && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && [ -f /opt/aris/release/install.sh ] && ok "chạy lại từ tệp giữ trên máy" || ko "chạy lại từ /opt/aris/release"
rel --version 0.10.0; [ $? != 0 ] && grep -q 'arisctl upgrade' /tmp/out && ok "trình cài không đổi phiên bản" || ko "trình cài đổi phiên bản"
reset; touch /tmp/chu-ky-sai; rel; [ $? != 0 ] && grep -q 'chữ ký' /tmp/out && [ ! -e /opt/aris/.env ] && ok "sai chữ ký thì dừng" || ko "sai chữ ký"; rm /tmp/chu-ky-sai
release 0.11.0 0.9.0; rel --version 0.11.0; [ $? != 0 ] && grep -q 'là bản 0.9.0' /tmp/out && ok "gói cũ đội tên bản khác thì từ chối" || ko "gói đội tên"; rm -rf /tmp/kho/0.11.0
rel --version '0.9.0/../x'; [ $? != 0 ] && grep -q 'không hợp lệ' /tmp/out && ok "phiên bản lạ bị từ chối" || ko "phiên bản lạ"

# arisctl upgrade
up() { bash /usr/local/bin/arisctl upgrade "$@" > /tmp/out 2>&1; }
online 0.9.0; reset; rel; up --yes && grep -q 'không có gì' /tmp/out && ok "upgrade: đang ở bản mới nhất" || ko "upgrade thừa"
online 0.10.0; printf 'k\n' > /tmp/tty; : > /tmp/calls; ARIS_TTY=/tmp/tty up; [ $? != 0 ] && grep -q 'Mục mười' /tmp/out && ! grep -q 'Mục chín' /tmp/out && ! grep -qE ' stop | pull ' /tmp/calls && ok "upgrade: in ghi chú, không đồng ý thì chưa đụng gì" || ko "upgrade hỏi"
fake FAKE_PULL_EXIT=1 FAKE_NO_DIGEST=1; h=$(sha256sum /opt/aris/.env); : > /tmp/calls; up --yes; [ $? != 0 ] && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && ! grep -q ' stop ' /tmp/calls && ok "upgrade: không tải được image thì chưa đụng gì" || ko "upgrade kéo lỗi"
fake FAKE_BACKUP_EXIT=1; : > /tmp/calls; up --yes; [ $? != 0 ] && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && grep -q ' start proxy api channels runtime' /tmp/calls && ! grep -q 'run --rm -T migrate' /tmp/calls && [ ! -e /opt/aris/state/upgrading ] && ok "upgrade: sao lưu lỗi thì bật lại bản cũ" || ko "upgrade sao lưu lỗi"
fake FAKE_NEW_BACKUP=1 FAKE_MIGRATE_EXIT=1; : > /tmp/calls; up --yes; code=$?
[ $code != 0 ] && grep -qx ARIS_VERSION=0.9.0 /opt/aris/.env && grep -q 'bản 0.9.0' /opt/aris/compose.yaml && grep -q 'sudo arisctl restore /opt/aris/backups/aris-.*Z --kit' /tmp/out && ! grep -q ' up -d ' /tmp/calls && ! grep -q ' start ' /tmp/calls && ok "upgrade: migration lỗi thì tắt hết, tệp về bản cũ, in lệnh khôi phục" || ko "upgrade migration lỗi"
fake; up --yes; [ $? != 0 ] && grep -q 'bị dở' /tmp/out && ok "upgrade dở: không nâng tiếp" || ko "upgrade tiếp khi dở"
rel; [ $? != 0 ] && grep -q 'bị dở' /tmp/out && ok "upgrade dở: trình cài không bật dịch vụ" || ko "cài khi upgrade dở"
bash /usr/local/bin/arisctl resume > /tmp/out 2>&1; [ $? != 0 ] && grep -q 'bị dở' /tmp/out && ok "upgrade dở: resume từ chối" || ko "resume khi upgrade dở"
rs2() { bash /usr/local/bin/arisctl restore /tmp/banluu --kit /tmp/kit > /tmp/out 2>&1; }
# Tệp giữ lại bị rỗng (đĩa đầy, mất điện): không đè lên .env đang có.
h=$(sha256sum /opt/aris/.env); cp /opt/aris/previous/.env /tmp/giu; : > /opt/aris/previous/.env; rs2; [ $? != 0 ] && [ "$h" = "$(sha256sum /opt/aris/.env)" ] && ok "bản giữ lại rỗng: không đè .env" || ko "đè .env rỗng"; cp /tmp/giu /opt/aris/previous/.env
# Mất điện sau khi đổi tệp: restore phải tự về bản cũ trước.
sed -i 's/^ARIS_VERSION=.*/ARIS_VERSION=0.10.0/' /opt/aris/.env
: > /tmp/calls
rs2 && grep -qx ARIS_VERSION=0.9.0 /opt/aris/.env && [ ! -e /opt/aris/state/upgrading ] && [ "$(grep -n 'up -d.*postgres' /tmp/calls | head -1 | cut -d: -f1)" -lt "$(grep -n 'restore check' /tmp/calls | head -1 | cut -d: -f1)" ] && ok "khôi phục sau nâng cấp dở: về bản cũ, dựng lại Postgres, gỡ dấu" || ko "khôi phục sau upgrade dở"
fake FAKE_NEW_BACKUP=1 FAKE_IMAGES=$'aris-app:0.8.0\naris-app:0.9.0\naris-app:0.10.0\naris-app:dev\nkhac:0.8.0'; : > /tmp/calls; up --yes; code=$?
[ $code = 0 ] && grep -qx ARIS_VERSION=0.10.0 /opt/aris/.env && grep -q 'bản 0.10.0' /opt/aris/compose.yaml /opt/aris/release/compose.yaml && [ ! -e /opt/aris/state/upgrading ] && [ ! -e /opt/aris/previous ] && [ -z "$(ls -d /opt/aris/release.new.* 2>/dev/null)" ] && ok "upgrade: xong, tệp cài là bản mới, không để lại dấu" || ko "upgrade xong"
[ "$(grep -c '^docker image rm' /tmp/calls)" = 1 ] && grep -q '^docker image rm.*aris-app:0.8.0' /tmp/calls && ok "upgrade: chỉ bỏ image cũ hơn bản liền trước" || ko "dọn image"
b=$(grep -n 'main.ts run' /tmp/calls | head -1 | cut -d: -f1); m=$(grep -n 'run --rm -T migrate' /tmp/calls | head -1 | cut -d: -f1); p=$(grep -n 'stop proxy' /tmp/calls | head -1 | cut -d: -f1)
[ "$p" -lt "$b" ] && [ "$b" -lt "$m" ] && ! sed -n "${b},${m}p" /tmp/calls | grep -q ' start ' && ok "upgrade: dừng, sao lưu, migration; không bật lại giữa chừng" || ko "thứ tự upgrade"
up 0.9.0; [ $? != 0 ] && grep -q 'cũ hơn' /tmp/out && ok "upgrade: không hạ bản (0.10 mới hơn 0.9)" || ko "hạ bản"

# Đứt ở từng giai đoạn: để sẵn dấu như lúc bị giết.
online 0.9.0; reset; rel; online 0.10.0; mark() { printf '%s\nlời chỉ dẫn\n' "$1" > /opt/aris/state/upgrading; }
mark stopped; : > /tmp/calls; bash /usr/local/bin/arisctl resume > /tmp/out 2>&1 && grep -q ' up -d ' /tmp/calls && [ ! -e /opt/aris/state/upgrading ] && ok "đứt khi sao lưu: resume bật lại bản cũ" || ko "đứt khi sao lưu"
mark stopped; fake FAKE_NEW_BACKUP=1; up --yes && grep -qx ARIS_VERSION=0.10.0 /opt/aris/.env && ok "đứt khi sao lưu: chạy lại upgrade được" || ko "upgrade lại sau khi đứt"
mark finishing; rm -f /opt/aris/release/CHANGELOG.md; mv /opt/aris/release /opt/aris/release.old; : > /tmp/calls; up --yes && [ -f /opt/aris/release/CHANGELOG.md ] && [ ! -e /opt/aris/state/upgrading ] && ! grep -qE ' stop | migrate' /tmp/calls && ok "đứt sau khi bản mới khoẻ: chỉ làm nốt tệp cài" || ko "làm nốt"
online 0.9.0; reset; rel; online 0.10.0; fake FAKE_NEW_BACKUP=1; up --yes; fake
( exec 9>/var/lock/aris-install.lock; flock 9; sleep 3 ) & sleep 0.5
bash /usr/local/bin/arisctl resume > /tmp/out 2>&1; [ $? != 0 ] && grep -q 'đang chạy' /tmp/out && bash /usr/local/bin/arisctl backup --stop > /tmp/out 2>&1; [ $? != 0 ] && grep -q 'đang chạy' /tmp/out && ok "resume và backup --stop chờ khoá chung" || ko "khoá chung"; wait
# Mất .env: không tự lên bản mới nhất.
rm -f /opt/aris/.env; fake FAKE_VOLUMES=aris-server_postgres-data; online 0.11.9; release 0.11.9
rel --kit /tmp/kit; grep -qx ARIS_VERSION=0.10.0 /opt/aris/.env && ok "mất .env: cài lại đúng bản đang giữ" || ko "mất .env"
rm -rf /opt/aris/.env /opt/aris/release; rel --kit /tmp/kit; [ $? != 0 ] && grep -q 'thêm --version' /tmp/out && [ ! -e /opt/aris/.env ] && ok "mất .env và release: đòi --version" || ko "đòi --version"
fake; unset ARIS_REGISTRY_USER ARIS_REGISTRY_TOKEN

# Tường lửa chặn metadata: hai luật (tcp, udp), chừa cổng 53; chạy lại không thêm trùng.
rule() { echo "DOCKER-USER -s ${2:-10.213.17}.0/24 -d 169.254.0.0/16 -p $1 ! --dport 53 -j DROP"; }
reset; mkdir -p /run/systemd/system; run $LOCAL && run --local --yes
if [ "$(sort /tmp/rules)" = "$(printf '%s\n' "$(rule tcp)" "$(rule udp)")" ]; then ok "tường lửa: đúng hai luật sau hai lần cài"; else ko "luật tường lửa"; fi
grep -q 'systemctl enable.*aris-firewall' /tmp/calls && grep -q '^ExecStart=/usr/local/sbin/aris-firewall$' /etc/systemd/system/aris-firewall.service && grep -q '^After=.*nftables.service' /etc/systemd/system/aris-firewall.service && ok "tường lửa: bật cùng Docker khi khởi động máy" || ko "dịch vụ systemd"
first_rule=$(grep -n 'iptables -w -I' /tmp/calls | head -1 | cut -d: -f1); first_up=$(grep -n ' up -d ' /tmp/calls | head -1 | cut -d: -f1)
[ -n "$first_rule" ] && [ "$first_rule" -lt "$first_up" ] && ok "tường lửa: đặt trước khi dịch vụ chạy" || ko "thứ tự luật"
echo 'ARIS_SUBNET_PREFIX=10.99.1' >> /opt/aris/.env; run --local --yes; grep -qxF -- "$(rule tcp 10.99.1)" /tmp/rules && ok "tường lửa: theo dải mạng trong .env" || ko "dải mạng riêng"
reset; run $LOCAL && [ "$(wc -l < /tmp/rules)" = 2 ] && grep -q 'không có systemd' /tmp/out && ok "tường lửa: máy không có systemd thì đặt luật và cảnh báo" || ko "không systemd"

[ $fail = 0 ] && echo "TẤT CẢ ĐẠT" || echo "CÓ MỤC TRƯỢT"
exit $fail
