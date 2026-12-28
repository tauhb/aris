#!/usr/bin/env bash
# N1: sao lưu, xoá sạch, dựng lại từ bộ khoá trong một Docker riêng (docker-in-docker). Không đụng Docker ngoài, không kho đám mây, không khoá thật.
# Cần image aris-app:n1, aris-web:n1, aris-egress:n1. Dọn: clean.sh.
set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
TAG=n1
die() { echo "DỪNG: $*"; exit 1; }
docker ps -a --format '{{.Names}}' | grep -q '^aris-n1r-' && die "đã có container aris-n1r-*: chạy clean.sh trước"
docker volume ls -q | grep -q '^aris-n1r-' && die "đã có volume aris-n1r-*: chạy clean.sh trước"
for i in app web egress; do docker image inspect "aris-$i:$TAG" >/dev/null 2>&1 || die "thiếu image aris-$i:$TAG"; done
others() { { docker ps -a --format 'c {{.Names}}'; docker volume ls --format 'v {{.Name}}'; docker network ls --format 'n {{.Name}}'; } | grep -v ' aris-n1r-' | sort; }
before=$(others)
fail=0
ok() { echo "ĐẠT   $1"; }
ko() { echo "TRƯỢT $1"; fail=1; }

docker build -q -t aris-n1r-hostimg:test -f "$root/install/test/Dockerfile.host" "$root/install/test" >/dev/null || die "không dựng được image máy chủ thử"
# /opt/aris và /work phải cùng một chỗ với Docker riêng: compose gắn đường dẫn của "máy chủ".
mounts="-v aris-n1r-run:/var/run -v aris-n1r-opt:/opt/aris -v aris-n1r-work:/work"
docker run -d --privileged --name aris-n1r-docker -e DOCKER_TLS_CERTDIR= -v aris-n1r-docker-data:/var/lib/docker $mounts docker:dind >/dev/null || die "không chạy được Docker riêng"
docker run -d --name aris-n1r-host --cap-add NET_ADMIN --network container:aris-n1r-docker $mounts -v "$root:/src:ro" aris-n1r-hostimg:test sleep infinity >/dev/null || die "không chạy được máy chủ thử"
h() { docker exec aris-n1r-host "$@"; }
hs() { docker exec aris-n1r-host bash -c "$1"; }
for _ in $(seq 60); do h docker info >/dev/null 2>&1 && break; sleep 1; done
h docker info >/dev/null 2>&1 || die "Docker riêng không khởi động"
docker save "aris-app:$TAG" "aris-web:$TAG" "aris-egress:$TAG" ubuntu:22.04 pgvector/pgvector:pg16 | docker exec -i aris-n1r-host docker load >/dev/null || die "không nạp được image"
h docker tag ubuntu:22.04 "aris-computer:$TAG" || die "không tạo được image máy bot thay thế"

install() { docker exec -e ARIS_SKIP_RESOURCE_CHECK=1 -e ARIS_TTY=/dev/null aris-n1r-host bash /src/install/install.sh "$@" 2>&1; }
# Câu trả lời cho chỗ arisctl hỏi.
ctl() { local answer=$1; shift; hs "printf '%s\n' '$answer' > /tmp/tty"; docker exec -e ARIS_TTY=/tmp/tty aris-n1r-host arisctl "$@" 2>&1; }
env_get() { hs "sed -n 's/^$1=//p' /opt/aris/.env"; }
psql() { h docker exec aris-server-postgres-1 psql -U aris -d aris -Atc "$1"; }
rows() { psql 'select (select count(*) from "user"), (select count(*) from organization), (select count(*) from bot), (select count(*) from message), (select count(*) from file), (select count(*) from file_chunk), (select count(*) from secret)'; }
http() { h curl -s -c /tmp/jar -b /tmp/jar -H 'content-type: application/json' -H 'origin: http://localhost' "$@"; }
rpc() { http -d "$2" "http://localhost/rpc/$1"; }
post_auth() { local code; for _ in 1 2 3 4 5 6; do code=$(http -o /tmp/body -w '%{http_code}' "${@:3}" -d "$2" "http://localhost/api/auth/$1"); [ "$code" = 429 ] || break; sleep 11; done; printf '%s' "$code"; }
login() { h rm -f /tmp/jar; post_auth sign-in/email '{"email":"chu@thu.test","password":"mat-khau-thu-123"}'; }
seed() { h docker cp /src/install/test/restore-seed.ts aris-server-api-1:/app/apps/api/restore-seed.ts && h docker exec aris-server-api-1 node --import tsx restore-seed.ts "$1" "$bot" "$marker"; }
healthy() { h arisctl status >/dev/null 2>&1; }

echo "== chuẩn bị: cài, nhận quyền chủ"
out=$(install --local --image-tag $TAG --yes) || { echo "$out" | tail -20; die "cài lỗi"; }
claim=$(echo "$out" | sed -n 's/.*#claim=\([A-Za-z0-9_-]*\).*/\1/p')

echo "== R1 máy đợt 2 cài lại thì đòi cất bộ khoá mới"
hs "sed -i '/^ARIS_BACKUP_RECIPIENT=/d' /opt/aris/.env; rm -f /opt/aris/recovery-kit.txt; mkdir -p /opt/aris/state; touch /opt/aris/state/kit-confirmed"
out=$(install --local --yes)
# Mỗi lượt cài in liên kết nhận quyền chủ mới; liên kết cũ hết hiệu lực.
claim=$(echo "$out" | sed -n 's/.*#claim=\([A-Za-z0-9_-]*\).*/\1/p')
echo "$out" | grep -q 'chưa xác nhận' && h grep -q '^ARIS_BACKUP_IDENTITY=AGE-SECRET-KEY-' /opt/aris/recovery-kit.txt && ! h test -f /opt/aris/state/kit-confirmed && ok "R1 bộ khoá mới có khoá sao lưu, chờ xác nhận" || { echo "$out" | tail -5; ko "R1"; }
h cp /opt/aris/recovery-kit.txt /work/kit.txt

echo "== R2 sao lưu đầu tiên"
[ "$(post_auth sign-up/email '{"email":"chu@thu.test","password":"mat-khau-thu-123","name":"Chủ"}' -H "x-aris-signup-token: $claim")" = 200 ] && ok "R2 nhận quyền chủ" || ko "R2 nhận quyền chủ"
first=''
for _ in $(seq 90); do first=$(hs "ls -d /opt/aris/backups/aris-*Z 2>/dev/null | head -1"); [ -n "$first" ] && break; sleep 2; done
[ -n "$first" ] && ok "R2 dịch vụ tự chạy bản đầu" || ko "R2 không có bản đầu"

marker="dau$RANDOM$RANDOM"
space=$(rpc me/get '{}' | sed -n 's/.*"spaces":\[{"id":"\([^"]*\)".*/\1/p')
[ -n "$space" ] || space=$(psql 'select id from space limit 1')
bot=$(rpc bots/create "{\"json\":{\"spaceId\":\"$space\",\"name\":\"Bot thử\"}}" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
[ -n "$bot" ] || die "không tạo được bot"
hs "echo 'tep-$marker' > /tmp/tep.txt"
file=$(h curl -s -b /tmp/jar -H 'origin: http://localhost' -F "botId=$bot" -F "file=@/tmp/tep.txt;type=text/plain" http://localhost/api/files | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
[ -n "$file" ] || die "không tải được tệp"
computer=$(seed seed | sed -n 's/^computer=//p')
[ -n "$computer" ] || die "không ghi được dữ liệu thử"
# Ổ máy bot và thư mục runners, đúng uid như khi chạy thật.
h docker volume create "aris-home-$computer" >/dev/null
h docker run --rm --user 0:0 -v "aris-home-$computer:/d" "aris-app:$TAG" sh -c "echo nha-$marker > /d/ghi-chu.txt && chown -R 1000:1000 /d"
h docker run --rm --user 0:0 -v aris-server_runtime-data:/d "aris-app:$TAG" sh -c "mkdir -p /d/runners/thu && echo runner-$marker > /d/runners/thu/f && ln -s f /d/runners/thu/l && chown -hR 700001:700001 /d/runners/thu"

echo "== R3 kho ngoài kiểu S3 (rclone serve s3, trong Docker riêng)"
h docker run -d --name aris-n1r-s3 --network aris-server_backend --user 0:0 "aris-app:$TAG" sh -c 'mkdir -p /data/bak && rclone serve s3 --addr :8333 --auth-key thu,thubimat123 /data' >/dev/null
hs "printf '%s\n' ARIS_BACKUP_S3_ENDPOINT=http://aris-n1r-s3:8333 ARIS_BACKUP_S3_BUCKET=bak ARIS_BACKUP_S3_ACCESS_KEY_ID=thu ARIS_BACKUP_S3_SECRET_ACCESS_KEY=thubimat123 >> /opt/aris/.env"
h sh -c 'cd /opt/aris && docker compose -p aris-server --env-file .env -f compose.yaml up -d --wait backup >/dev/null 2>&1'
# Routine nhắc hẹn tới hạn, ghi lúc runtime đang tắt: bản sao lưu chứa một việc chưa làm.
h docker stop aris-server-runtime-1 >/dev/null
seed remind >/dev/null || ko "không ghi được routine"
sleep 2
out=$(ctl '' backup); echo "$out" | tail -2
set1=$(hs "ls -d /opt/aris/backups/aris-*Z | sort | tail -1")
[ "$(h docker exec aris-n1r-s3 sh -c "ls /data/bak/$(basename "$set1") | wc -l" | tr -d ' ')" -ge 5 ] && ok "R3 bản đã sang kho ngoài" || ko "R3 kho ngoài"
h docker stop aris-n1r-s3 >/dev/null
ctl '' backup >/dev/null
last=$(psql 'select status, error_code, destination from backup_run order by started_at desc limit 1')
[ "$last" = 'ok|OFFSITE_FAILED|local' ] && ok "R3 kho ngoài tắt: bản tại chỗ còn, ghi OFFSITE_FAILED" || ko "R3 ($last)"
set2=$(hs "ls -d /opt/aris/backups/aris-*Z | sort | tail -1")

echo "== R2 nội dung bản sao lưu"
for part in db.dump.age runners.tar.gz.age "home-$computer.tar.gz.age" manifest.json.age; do h test -s "$set2/$part" || ko "R2 thiếu $part"; done
h sh -c "! grep -rqa '$marker' /opt/aris/backups" && ok "R2 không tệp nào chứa dữ liệu dạng rõ" || ko "R2 lộ dữ liệu rõ"
h docker run --rm -v "$set2:/s:ro" "aris-app:$TAG" sh -c 'age-keygen -o /tmp/k 2>/dev/null; ! age -d -i /tmp/k /s/db.dump.age >/dev/null 2>&1' && ok "R2 khoá khác không giải được" || ko "R2 khoá khác"
counts=$(rows)
h docker start aris-server-runtime-1 >/dev/null

echo "== R4 lấy bản sao lưu ra ngoài rồi xoá sạch"
h cp -a "$set2" /work/set
hs 'docker ps -aq | xargs -r docker rm -f >/dev/null; docker volume ls -q | grep -vE "^(aris-n1r)" | xargs -r docker volume rm >/dev/null; docker network prune -f >/dev/null; find /opt/aris -mindepth 1 -delete'
[ -z "$(h docker volume ls -q)" ] && [ -z "$(h ls -A /opt/aris)" ] && ok "R4 đối chứng: dữ liệu đã mất thật" || ko "R4 còn dữ liệu"

echo "== R5 máy mới: sai khoá, bản hỏng thì không đổi gì"
install --local --image-tag $TAG --yes >/dev/null || die "cài mới lỗi"
env_hash=$(h sha256sum /opt/aris/.env); fresh=$(rows)
hs "sed 's/^ARIS_BACKUP_IDENTITY=.*/ARIS_BACKUP_IDENTITY='\"\$(docker run --rm aris-app:$TAG age-keygen 2>/dev/null | grep ^AGE-SECRET)\"'/' /work/kit.txt > /work/wrong-kit.txt"
out=$(ctl '' restore /work/set --kit /work/wrong-kit.txt); code=$?
[ $code != 0 ] && [ "$(h sha256sum /opt/aris/.env)" = "$env_hash" ] && [ "$(rows)" = "$fresh" ] && ok "R5 sai khoá: dừng, không đổi gì" || { echo "$out" | tail -5; ko "R5 sai khoá"; }
hs 'rm -rf /work/broken && cp -a /work/set /work/broken && f=/work/broken/db.dump.age; c=x; [ "$(dd if=$f bs=1 skip=100 count=1 2>/dev/null)" != x ] || c=y; printf $c | dd of=$f bs=1 seek=100 conv=notrunc 2>/dev/null'
out=$(ctl '' restore /work/broken --kit /work/kit.txt); code=$?
[ $code != 0 ] && echo "$out" | grep -q 'db.dump.age' && [ "$(h sha256sum /opt/aris/.env)" = "$env_hash" ] && [ "$(rows)" = "$fresh" ] && ok "R5 sửa một byte: dừng, không đổi gì" || { echo "$out" | tail -5; ko "R5 bản hỏng"; }

echo "== R8 giết giữa lúc khôi phục rồi chạy lại"
docker exec -d -e ARIS_TTY=/dev/null aris-n1r-host bash -c 'arisctl restore /work/set --kit /work/kit.txt > /tmp/restore1.log 2>&1'
for _ in $(seq 300); do h docker ps --format '{{.Command}}' --no-trunc 2>/dev/null | grep -q 'restore load' && break; sleep 0.2; done
hs 'for p in /proc/[0-9]*; do grep -qaE "arisctl|compose" $p/cmdline 2>/dev/null && [ ${p#/proc/} != $$ ] && kill -9 ${p#/proc/}; done; docker ps -q --filter label=com.docker.compose.oneoff=True | xargs -r docker rm -f >/dev/null; true'
h test -f /opt/aris/state/restoring && ok "R8 đối chứng: bị giết khi đang dở" || { h cat /tmp/restore1.log; ko "R8 đối chứng"; }
out=$(ctl '' restore /work/set --kit /work/kit.txt); code=$?
[ $code = 0 ] && ok "R8 chạy lại thì xong" || { echo "$out" | tail -15; ko "R8 chạy lại (mã $code)"; }
echo "$out" | grep -E 'đã nạp|bản sao lưu lúc'

echo "== R6 dữ liệu mở được"
healthy && ok "R6 mọi dịch vụ khoẻ" || { h arisctl status; ko "R6 dịch vụ"; }
[ "$(rows)" = "$counts" ] && ok "R6 số đếm khớp ($counts)" || ko "R6 số đếm $(rows) khác $counts"
[ "$(login)" = 200 ] && rpc me/get '{}' | grep -q '"role":"owner"' && ok "R6 đăng nhập bằng mật khẩu cũ" || ko "R6 đăng nhập"
[ "$(h curl -s -b /tmp/jar "http://localhost/api/files/$file")" = "tep-$marker" ] && ok "R6 mở được tệp" || ko "R6 tệp"
check=$(seed verify)
echo "$check" | grep -q '^message=true' && echo "$check" | grep -q '^secret=true' && ok "R6 mở được tin và bí mật" || ko "R6 tin, bí mật: $check"
echo "$check" | grep -q '^bigfile=true' && ok "R6 tệp nhiều mảnh khớp sha256" || ko "R6 tệp nhiều mảnh: $check"
[ "$(h docker run --rm --user 0:0 -v "aris-home-$computer:/d" "aris-app:$TAG" sh -c 'cat /d/ghi-chu.txt; stat -c %u /d/ghi-chu.txt' | tr '\n' ' ')" = "nha-$marker 1000 " ] && ok "R6 ổ máy bot đúng nội dung, uid" || ko "R6 ổ máy bot"
[ "$(h docker run --rm --user 0:0 -v aris-server_runtime-data:/d "aris-app:$TAG" sh -c 'cat /d/runners/thu/l; stat -c %u /d/runners/thu/f; readlink /d/runners/thu/l' | tr '\n' ' ')" = "runner-$marker 700001 f " ] && ok "R6 runners đúng uid và symlink" || ko "R6 runners"

echo "== R7 tạm dừng rồi resume"
sleep 20
echo "$(seed verify)" | grep -q '^reminders=0' && ok "R7 trước resume: routine tới hạn không chạy" || ko "R7 routine chạy khi tạm dừng"
install --local --yes >/dev/null; sleep 20
[ "$(env_get ARIS_AUTOMATION_PAUSED)" = 1 ] && echo "$(seed verify)" | grep -q '^reminders=0' && ok "R7 cài lại vẫn tạm dừng" || ko "R7 cài lại"
ctl 'chua' resume >/dev/null; [ "$(env_get ARIS_AUTOMATION_PAUSED)" = 1 ] && ok "R7 không xác nhận thì không bật" || ko "R7 resume không xác nhận"
ctl 'DA TAT' resume >/dev/null && healthy && ok "R7 resume, mọi dịch vụ khoẻ" || ko "R7 resume"
for _ in $(seq 30); do [[ "$(seed verify)" == *reminders=1* ]] && break; sleep 3; done
sleep 20
check=$(seed verify)
echo "$check" | grep -q '^reminders=1' && echo "$check" | grep -q '^routine_enabled=false' && ok "R7 sau resume: nhắc đúng một lần" || ko "R7: $check"

echo "== R9 mất .env, dựng lại bằng --kit"
h rm /opt/aris/.env
out=$(install --local --image-tag $TAG --yes --kit /work/kit.txt); code=$?
[ $code = 0 ] && [ "$(env_get ARIS_MASTER_KEY)" = "$(hs "sed -n 's/^ARIS_MASTER_KEY=//p' /work/kit.txt")" ] && check=$(seed verify)
[ "$(login)" = 200 ] && echo "$check" | grep -q '^secret=true' && ok "R9 dựng lại .env, dữ liệu mở được" || { echo "$out" | tail -15; ko "R9 (mã $code)"; }

echo "== R10 backup --stop"
h docker run -d --name aris-n1r-machine --label aris.computer=thu --label aris.install=aris-egress ubuntu:22.04 sleep infinity >/dev/null
out=$(ctl '' backup --stop); code=$?
# compose start không chờ: đợi dịch vụ khoẻ lại.
for _ in $(seq 60); do healthy && break; sleep 3; done
[ $code = 0 ] && healthy && [ "$(h docker inspect -f '{{.State.Running}}' aris-n1r-machine)" = true ] && ok "R10 sao lưu dừng dịch vụ rồi bật lại hết" || { echo "$out" | tail -10; ko "R10"; }

echo "== Docker ngoài"
[ "$before" = "$(others)" ] && ok "Docker ngoài không đổi" || ko "Docker ngoài đổi"
[ $fail = 0 ] && echo "TẤT CẢ ĐẠT" || echo "CÓ MỤC TRƯỢT"
exit $fail
