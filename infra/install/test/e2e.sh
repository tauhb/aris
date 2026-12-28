#!/usr/bin/env bash
# Cài thật trong một Docker riêng (docker-in-docker): trình cài không thấy container hay volume nào của máy đang chạy test.
# Cần image aris-app:n1, aris-web:n1, aris-egress:n1. aris-computer được thay bằng một image nhỏ (không kiểm máy bot ở đây).
# Dọn: clean.sh.
set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
TAG=n1
die() { echo "DỪNG: $*"; exit 1; }
docker ps -a --format '{{.Names}}' | grep -q '^aris-n1i-' && die "đã có container aris-n1i-*: chạy clean.sh trước"
docker volume ls -q | grep -q '^aris-n1i-' && die "đã có volume aris-n1i-*: chạy clean.sh trước"
for i in app web egress; do docker image inspect "aris-$i:$TAG" >/dev/null 2>&1 || die "thiếu image aris-$i:$TAG"; done
others() { { docker ps -a --format 'c {{.Names}}'; docker volume ls --format 'v {{.Name}}'; docker network ls --format 'n {{.Name}}'; } | grep -v ' aris-n1i-' | sort; }
before=$(others)
fail=0
ok() { echo "ĐẠT   $1"; }
ko() { echo "TRƯỢT $1"; fail=1; }

docker build -q -t aris-n1i-hostimg:test -f "$root/install/test/Dockerfile.host" "$root/install/test" >/dev/null || die "không dựng được image máy chủ thử"
docker run -d --privileged --name aris-n1i-docker -e DOCKER_TLS_CERTDIR= -v aris-n1i-docker-data:/var/lib/docker -v aris-n1i-run:/var/run -p 127.0.0.1:18090:80 docker:dind >/dev/null || die "không chạy được Docker riêng"
# Chung mạng với Docker riêng: localhost và cổng 80 của "máy chủ" là của Docker riêng.
docker run -d --name aris-n1i-host --cap-add NET_ADMIN --network container:aris-n1i-docker -v aris-n1i-run:/var/run -v "$root:/src:ro" aris-n1i-hostimg:test sleep infinity >/dev/null || die "không chạy được máy chủ thử"
h() { docker exec aris-n1i-host "$@"; }
for _ in $(seq 60); do h docker info >/dev/null 2>&1 && break; sleep 1; done
h docker info >/dev/null 2>&1 || die "Docker riêng không khởi động"
docker save "aris-app:$TAG" "aris-web:$TAG" "aris-egress:$TAG" | docker exec -i aris-n1i-host docker load >/dev/null || die "không nạp được image"
docker save ubuntu:22.04 | docker exec -i aris-n1i-host docker load >/dev/null && h docker tag ubuntu:22.04 "aris-computer:$TAG" || die "không tạo được image máy bot thay thế"
docker save pgvector/pgvector:pg16 | docker exec -i aris-n1i-host docker load >/dev/null || die "không nạp được Postgres"

install() { docker exec -e ARIS_SKIP_RESOURCE_CHECK=1 -e ARIS_TTY=/dev/null aris-n1i-host bash /src/install/install.sh "$@"; }

echo "== I6 giết trình cài giữa lúc khởi động rồi chạy lại"
docker exec -d -e ARIS_SKIP_RESOURCE_CHECK=1 -e ARIS_TTY=/dev/null aris-n1i-host bash -c "bash /src/install/install.sh --local --image-tag $TAG --yes > /tmp/first.log 2>&1"
for _ in $(seq 60); do h grep -q 'đang khởi động' /tmp/first.log 2>/dev/null && break; sleep 1; done
sleep 3
h sh -c 'for p in /proc/[0-9]*; do grep -qaE "install.sh|compose" $p/cmdline 2>/dev/null && [ ${p#/proc/} != $$ ] && kill -9 ${p#/proc/}; done; true'
h test -f /opt/aris/.env && ok "I6 đối chứng: đã bị giết sau khi ghi .env" || ko "I6 đối chứng: chưa ghi .env"
env_before=$(h sha256sum /opt/aris/.env)
out=$(install --local --yes 2>&1); code=$?
echo "$out" | sed 's/#claim=.*/#claim=<ẩn>/'
[ $code = 0 ] && ok "I6 chạy lại thì hoàn tất" || ko "I6 chạy lại (mã $code)"

echo "== I1"
h arisctl status && ok "I1 mọi dịch vụ khoẻ" || ko "I1 dịch vụ"
h curl -sf http://localhost/sign-in | grep -qi '<!doctype html' && ok "I1 trang đăng nhập ra HTML" || ko "I1 trang đăng nhập"
claim=$(echo "$out" | sed -n 's/.*#claim=\([A-Za-z0-9_-]*\).*/\1/p')
[ -n "$claim" ] && ok "I1 có liên kết nhận quyền chủ" || ko "I1 liên kết"

echo "== I2, I3"
signup_once() { local email=$1 token=$2; h curl -s -o /tmp/body -w '%{http_code}' -c "/tmp/jar-${email%@*}" -H 'content-type: application/json' -H 'origin: http://localhost' ${token:+-H "x-aris-signup-token: $token"} \
  -d "{\"email\":\"$email\",\"password\":\"mat-khau-thu-123\",\"name\":\"Thử\"}" http://localhost/api/auth/sign-up/email; }
# Better Auth giới hạn tần suất đăng ký ở bản production: chờ rồi thử lại.
signup() { local code; for _ in 1 2 3 4 5; do code=$(signup_once "$1" "$2"); [ "$code" = 429 ] || break; sleep 11; done; printf '%s' "$code"; }
[ "$(signup la@ngoai.test '')" = 403 ] && ok "I2 người lạ không đăng ký được" || ko "I2 người lạ"
[ "$(signup chu@thu.test "$claim")" = 200 ] && ok "I3 nhận quyền chủ" || ko "I3 nhận quyền chủ"
rpc() { h curl -s -b "/tmp/jar-$1" -H 'content-type: application/json' -H 'origin: http://localhost' -d "$3" "http://localhost/rpc/$2"; }
rpc chu me/get '{}' | grep -q '"role":"owner"' && ok "I3 đúng vai chủ" || ko "I3 vai chủ"
invite=$(rpc chu members/invite '{"json":{"email":"qt@thu.test","role":"admin"}}' | sed -n 's/.*#invite=\([A-Za-z0-9_-]*\).*/\1/p')
[ -n "$invite" ] && ok "I3 có liên kết mời" || ko "I3 liên kết mời"
[ "$(signup qt@thu.test '')" = 403 ] && ok "I3 biết email được mời mà thiếu mã: bị từ chối" || ko "I3 thiếu mã"
[ "$(signup qt@thu.test "$invite")" = 200 ] && ok "I3 người được mời đăng ký được" || ko "I3 đăng ký theo lời mời"
rpc qt me/get '{}' | grep -q '"role":"admin"' && ok "I3 đúng vai quản trị" || ko "I3 vai quản trị"
[ "$(signup khac@thu.test "$invite")" = 403 ] && ok "I3 liên kết đã dùng bị từ chối" || ko "I3 dùng lại"

echo "== I4, I5"
count() { h docker compose -p aris-server exec -T postgres psql -U aris -d aris -Atc 'select (select count(*) from "user"), (select count(*) from organization), (select count(*) from member), (select count(*) from invitation)'; }
rows=$(count)
install --local --yes >/dev/null 2>&1 && [ "$(h sha256sum /opt/aris/.env)" = "$env_before" ] && [ "$(count)" = "$rows" ] && [ -n "$rows" ] && ok "I4 chạy lại không đổi khoá, không mất dữ liệu ($rows)" || ko "I4 chạy lại"
rules() { h iptables -S DOCKER-USER | grep -c '169.254.0.0/16'; }
[ "$(rules)" = 2 ] && ok "I4 luật chặn metadata đúng hai dòng sau ba lượt cài" || ko "I4 luật tường lửa: $(rules)"
h arisctl owner-link >/dev/null 2>&1; [ $? = 3 ] && ok "I5 đã có chủ thì owner-link từ chối" || ko "I5 owner-link"
h arisctl logs api 2>/dev/null | grep -qF "$invite" && ko "I5 log api không chứa mã mời" || ok "I5 log api không chứa mã mời"

echo "== I9 api không trả lời: log của proxy không chứa mã mời"
marker="ma-danh-dau-$RANDOM$RANDOM"
h docker stop aris-server-api-1 >/dev/null
code=$(signup_once proxy@thu.test "$marker")
logs=$(h docker logs aris-server-proxy-1 2>&1)
h docker start aris-server-api-1 >/dev/null
# Đối chứng: phải là 502 và proxy có ghi dòng lỗi cho đúng yêu cầu này, nếu không thì phép thử vô nghĩa.
[ "$code" = 502 ] && echo "$logs" | grep -q '/api/auth/sign-up/email' && ok "I9 đối chứng: 502 và có dòng lỗi" || ko "I9 đối chứng (mã $code)"
echo "$logs" | grep -qF "$marker" && ko "I9 mã mời lọt vào log proxy" || ok "I9 log proxy không chứa mã mời"

echo "== I10 một tên miền (--domain, chứng chỉ nội bộ của Caddy)"
h docker compose -p aris-server --project-directory /opt/aris --env-file /opt/aris/.env -f /opt/aris/compose.yaml down -v >/dev/null 2>&1
h sh -c 'docker rm -f aris-egress >/dev/null 2>&1; rm -rf /opt/aris'
out=$(install --domain aris.internal --skip-dns-check --image-tag "$TAG" --yes 2>&1) && ok "I10 cài với tên miền" || { ko "I10 cài"; echo "$out" | sed 's/#claim=.*/#claim=<ẩn>/' | tail -20; }
claim=$(echo "$out" | sed -n 's#.*https://aris.internal/sign-up\#claim=\([A-Za-z0-9_-]*\).*#\1#p')
[ -n "$claim" ] && ok "I10 liên kết nhận quyền chủ dùng https" || ko "I10 liên kết"
s() { h curl -sk -m 20 --resolve aris.internal:443:127.0.0.1 --resolve aris.internal:80:127.0.0.1 "$@"; }
code() { s -o /dev/null -w '%{http_code}' "$@"; }
for _ in $(seq 30); do [ "$(code https://aris.internal/sign-in)" = 200 ] && break; sleep 2; done
s https://aris.internal/sign-in | grep -qi '<!doctype html' && ok "I10 web chạy HTTPS" || ko "I10 HTTPS"
[ "$(code http://aris.internal/sign-in)" = 308 ] && ok "I10 HTTP chuyển sang HTTPS" || ko "I10 chuyển hướng"
got=$(code -c /tmp/jar-d -H 'content-type: application/json' -H 'origin: https://aris.internal' -H "x-aris-signup-token: $claim" -d '{"email":"chu@thu.test","password":"mat-khau-thu-123","name":"Thử"}' https://aris.internal/api/auth/sign-up/email)
[ "$got" = 200 ] && ok "I10 nhận quyền chủ qua HTTPS" || ko "I10 đăng ký (mã $got)"
drpc() { s -b /tmp/jar-d -H 'content-type: application/json' -H 'origin: https://aris.internal' -d "$2" "https://aris.internal/rpc/$1"; }
space=$(drpc me/get '{}' | sed -n 's/.*"spaces":\[{"id":"\([^"]*\)".*/\1/p')
[ -n "$space" ] || space=$(h docker exec aris-server-postgres-1 psql -U aris -d aris -Atc 'select id from space limit 1')
bot=$(drpc bots/create "{\"json\":{\"spaceId\":\"$space\",\"name\":\"Bot thử\"}}" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
key=$(drpc channels/connectWidget "{\"json\":{\"botId\":\"$bot\",\"name\":\"Web\",\"origins\":[\"https://khach.test\"]}}" | sed -n 's/.*"publicKey":"\([^"]*\)".*/\1/p')
[ -n "$key" ] && ok "I10 nối kênh widget" || { ko "I10 nối widget (space=$space bot=$bot)"; drpc channels/connectWidget "{\"json\":{\"botId\":\"$bot\",\"name\":\"Web\",\"origins\":[\"https://khach.test\"]}}" | head -c 300; echo; }
w=https://aris.internal/channels/w
s -D /tmp/frame.h -o /tmp/frame.html "$w/$key/frame" && h grep -qF "script-src $w/;" /tmp/frame.h && h grep -qF 'src="../frame.js"' /tmp/frame.html && ok "I10 khung chat dưới /channels, CSP chỉ cho /channels/w/" || ko "I10 khung chat"
[ "$(code "$w/frame.js")" = 200 ] && [ "$(code "$w/frame.css")" = 200 ] && [ "$(code "$w/$key/loader.js")" = 200 ] && s "$w/$key/config" | grep -q '"state":"on"' && ok "I10 tệp widget và config" || ko "I10 tệp widget"
s -H 'x-aris-visitor: visitor-0123456789012345678901234567890123x' -H 'content-type: application/json' -d '{}' "$w/$key/session" | grep -q '"contactId"' && ok "I10 khách mở phiên chat" || ko "I10 phiên khách"
got=$(code -H 'content-type: application/json' -d '{}' https://aris.internal/channels/hook/telegram/missing)
[ "$got" = 401 ] && ok "I10 webhook tới dịch vụ kênh dưới /channels" || ko "I10 webhook (mã $got)"
[ "$(code https://aris.internal/channels/internal/x)" = 404 ] && ok "I10 đường nội bộ không mở" || ko "I10 đường nội bộ"
[ "$(rules)" = 2 ] && ok "I10 luật tường lửa không trùng sau khi cài lại" || ko "I10 luật: $(rules)"

echo "== I8"
[ "$before" = "$(others)" ] && ok "I8 Docker ngoài không đổi" || ko "I8 Docker ngoài đổi"
[ $fail = 0 ] && echo "TẤT CẢ ĐẠT" || echo "CÓ MỤC TRƯỢT"
exit $fail
