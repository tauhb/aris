#!/usr/bin/env bash
# N1 đợt 4: phát hành, cài và nâng cấp thật trong một Docker riêng (docker-in-docker), kho image có mật khẩu và chỗ để tệp phát hành đều nằm trong đó.
# Cần image aris-app:n1, aris-web:n1, aris-egress:n1. Không đẩy gì ra ngoài; khoá ký sinh tại chỗ. Dọn: clean.sh.
set -uo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
die() { echo "DỪNG: $*"; exit 1; }
docker ps -a --format '{{.Names}}' | grep -q '^aris-n1u-' && die "đã có container aris-n1u-*: chạy clean.sh trước"
docker volume ls -q | grep -q '^aris-n1u-' && die "đã có volume aris-n1u-*: chạy clean.sh trước"
for i in app web egress; do docker image inspect "aris-$i:n1" >/dev/null 2>&1 || die "thiếu image aris-$i:n1"; done
fail=0
ok() { echo "ĐẠT   $1"; }
ko() { echo "TRƯỢT $1"; fail=1; }

docker build -q -t aris-n1u-hostimg:test -f "$root/infra/install/test/Dockerfile.host" "$root/infra/install/test" >/dev/null || die "không dựng được image máy chủ thử"
mounts="-v aris-n1u-run:/var/run -v aris-n1u-opt:/opt/aris -v aris-n1u-work:/work"
docker run -d --privileged --name aris-n1u-docker -e DOCKER_TLS_CERTDIR= -v aris-n1u-docker-data:/var/lib/docker $mounts docker:dind >/dev/null || die "không chạy được Docker riêng"
docker run -d --name aris-n1u-host --cap-add NET_ADMIN --network container:aris-n1u-docker $mounts aris-n1u-hostimg:test sleep infinity >/dev/null || die "không chạy được máy chủ thử"
h() { docker exec aris-n1u-host "$@"; }
hs() { docker exec aris-n1u-host bash -c "$1"; }
for _ in $(seq 60); do h docker info >/dev/null 2>&1 && break; sleep 1; done
h docker info >/dev/null 2>&1 || die "Docker riêng không khởi động"
docker save aris-app:n1 aris-web:n1 aris-egress:n1 ubuntu:22.04 pgvector/pgvector:pg16 registry:2 | docker exec -i aris-n1u-host docker load >/dev/null || die "không nạp được image"
# Chỉ các tệp phát hành cần: "máy chủ" không có mã nguồn để cài từ đó.
tar -C "$root" --no-xattrs -cf - CHANGELOG.md infra/release infra/install/install.sh infra/install/arisctl infra/install/aris-firewall infra/install/aris-firewall.service infra/production/compose.yaml | docker exec -i aris-n1u-host sh -c 'mkdir -p /repo && tar -C /repo -xf -'

echo "== chuẩn bị: kho image, ba bản phát hành (0.1.2 có migration hỏng)"
hash=$(h docker run --rm aris-web:n1 caddy hash-password --plaintext registry-test-token)
hs "mkdir -p /work/auth /work/releases && printf 'khach:%s\n' '$hash' > /work/auth/htpasswd"
h docker run -d --name registry --network host -e REGISTRY_HTTP_ADDR=127.0.0.1:5000 -e REGISTRY_AUTH=htpasswd -e REGISTRY_AUTH_HTPASSWD_REALM=thu -e REGISTRY_AUTH_HTPASSWD_PATH=/auth/htpasswd -v /work/auth:/auth:ro registry:2 >/dev/null
h docker run -d --name files --network host --user 0:0 -v /work/releases:/r:ro aris-web:n1 caddy file-server --root /r --listen 127.0.0.1:8099 >/dev/null
for _ in $(seq 30); do hs 'printf registry-test-token | docker --config /tmp/day login localhost:5000 -u khach --password-stdin >/dev/null 2>&1' && break; sleep 1; done
hs 'openssl genpkey -algorithm ed25519 -out /work/key.pem; openssl genpkey -algorithm ed25519 -out /work/other.pem' 2>/dev/null
push() { hs "docker tag $1 localhost:5000/aris-$2 && docker --config /tmp/day push -q localhost:5000/aris-$2 >/dev/null && docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' localhost:5000/aris-$2 | grep -m1 '^localhost:5000/aris-${2%%:*}@'"; }
# Dựng lại để chỉ còn một kiến trúc: image nhiều kiến trúc đổi digest khi đẩy từ máy chỉ có một phần.
hs 'echo FROM pgvector/pgvector:pg16 | docker build -q -t localhost:5000/aris-pg:16 --label test=1 - >/dev/null && docker --config /tmp/day push -q localhost:5000/aris-pg:16 >/dev/null'
pg=$(hs "docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' localhost:5000/aris-pg:16 | grep localhost:5000")
bundle() { hs "cd /repo && bash infra/release/bundle.sh --version $1 --images /work/$1.env --key ${2:-/work/key.pem} --base http://localhost:8099 --out /work/releases/download/v$1 >/dev/null"; }
release() {
  local v=$1 extra=${2:-}
  hs "cd /work/ctx && printf 'FROM aris-app:n1\nUSER 0:0\nCOPY bad-migration.mjs /tmp/\nRUN echo $v > /app/release-test $extra\nUSER node\n' | docker build -q -t new-app:$v -f - . >/dev/null && for x in web egress; do printf 'FROM aris-%s:n1\nLABEL thu=$v\n' \$x | docker build -q -t new-\$x:$v - >/dev/null || exit 1; done && printf 'FROM ubuntu:22.04\nLABEL thu=$v\n' | docker build -q -t new-computer:$v - >/dev/null" || die "không dựng được image $v"
  local x; for x in app web egress computer; do echo "IMAGE_$(echo $x | tr a-z A-Z)=$(push "new-$x:$v" "$x:$v" | tail -1)"; done > "/tmp/aris-n1u-$v.env"
  echo "IMAGE_POSTGRES=$pg" >> "/tmp/aris-n1u-$v.env"
  docker cp -q "/tmp/aris-n1u-$v.env" "aris-n1u-host:/work/$v.env"; rm -f "/tmp/aris-n1u-$v.env"
  bundle "$v" || die "không đóng gói được $v"
}
latest() { hs "mkdir -p /work/releases/latest && ln -sfn ../download/v$1 /work/releases/latest/download"; }
hs "printf '%s\n' '# Thay đổi' '' '## 0.1.2' '' '- Bản hỏng để thử' '' '## 0.1.1' '' '- Sửa ghi chú thử' '' '## 0.1.0' '' '- Bản đầu' > /repo/CHANGELOG.md"
h mkdir -p /work/ctx && docker cp -q "$root/infra/install/test/bad-migration.mjs" aris-n1u-host:/work/ctx/
release 0.1.0
release 0.1.1
release 0.1.2 '&& node /tmp/bad-migration.mjs'
latest 0.1.0
# Image dựng tại chỗ phải biến mất: từ đây máy chủ chỉ có những gì kéo từ kho.
hs "docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^(new-|aris-|localhost:5000|pgvector|ubuntu)' | grep -v '^aris-web:n1' | xargs -r docker rmi -f >/dev/null 2>&1; true"

run_install() { docker exec -e ARIS_SKIP_RESOURCE_CHECK=1 -e ARIS_TTY=/dev/null -e ARIS_REGISTRY_USER=khach -e "ARIS_REGISTRY_TOKEN=$TOKEN" aris-n1u-host bash -c 'curl -fsSL http://localhost:8099/latest/download/install.sh | bash -s -- "$@"' _ "$@" 2>&1; }
ctl() { local answer=$1; shift; hs "printf '%s\n' '$answer' > /tmp/tty"; docker exec -e ARIS_TTY=/tmp/tty aris-n1u-host arisctl "$@" 2>&1; }
version() { hs "sed -n 's/^ARIS_VERSION=//p' /opt/aris/.env"; }
healthy() { h arisctl status >/dev/null 2>&1; }
psql() { h docker exec aris-server-postgres-1 psql -U aris -d aris -Atc "$1"; }
rows() { psql 'select (select count(*) from "user"), (select count(*) from organization), (select count(*) from bot)'; }
running() { h docker exec aris-server-api-1 cat /app/release-test 2>/dev/null; }

echo "== P1 tệp giả, mã sai: không cài gì"
hs 'cp -a /work/releases/download/v0.1.0 /work/giu; echo thua >> /work/releases/download/v0.1.0/aris-release.tar.gz'
TOKEN=registry-test-token; out=$(run_install --local --yes); code=$?
[ $code != 0 ] && echo "$out" | grep -q 'chữ ký' && ! h test -e /opt/aris/.env && ok "P1 gói bị sửa: từ chối" || { echo "$out" | tail -5; ko "P1 gói bị sửa"; }
hs 'cp /work/giu/aris-release.tar.gz /work/releases/download/v0.1.0/ && openssl pkeyutl -sign -inkey /work/other.pem -rawin -in /work/giu/aris-release.tar.gz -out /work/releases/download/v0.1.0/aris-release.tar.gz.sig'
out=$(run_install --local --yes); code=$?
[ $code != 0 ] && echo "$out" | grep -q 'chữ ký' && ok "P1 ký bằng khoá khác: từ chối" || { echo "$out" | tail -5; ko "P1 khoá khác"; }
hs 'cp /work/giu/* /work/releases/download/v0.1.0/'
TOKEN=wrong-token; out=$(run_install --local --yes); code=$?
[ $code != 0 ] && echo "$out" | grep -q 'từ chối mã đọc' && ! h test -e /opt/aris/.env && ! h test -e /opt/aris/registry/config.json && ok "P1 mã đọc sai: từ chối, không lưu mã" || { echo "$out" | tail -5; ko "P1 mã sai"; }

echo "== P2 một lệnh từ địa chỉ phát hành"
TOKEN=registry-test-token; out=$(run_install --local --yes); code=$?
[ $code = 0 ] && healthy && [ "$(version)" = 0.1.0 ] && [ "$(running)" = 0.1.0 ] && ok "P2 cài xong bản 0.1.0, mọi dịch vụ khoẻ" || { echo "$out" | sed 's/#claim=.*/#claim=<ẩn>/' | tail -20; die "P2 cài (mã $code)"; }
! echo "$out" | grep -q 'registry-test-token' && [ "$(h stat -c %a /opt/aris/registry)" = 700 ] && ! h test -e /root/.docker/config.json && ok "P2 mã đọc không ra màn hình, chỉ root đọc" || ko "P2 mã đọc"
h docker inspect -f '{{.Config.Image}}' aris-server-postgres-1 | grep -q '@sha256:' && ok "P2 Postgres ghim digest" || ko "P2 Postgres"
[ -z "$(hs 'ls -d /tmp/tmp.* 2>/dev/null')" ] && ok "P2 không để lại tệp tạm" || ko "P2 tệp tạm"
claim=$(echo "$out" | sed -n 's/.*#claim=\([A-Za-z0-9_-]*\).*/\1/p')
code=$(h curl -s -o /dev/null -w '%{http_code}' -c /tmp/jar -H 'content-type: application/json' -H 'origin: http://localhost' -H "x-aris-signup-token: $claim" -d '{"email":"chu@thu.test","password":"mat-khau-thu-123","name":"Chủ"}' http://localhost/api/auth/sign-up/email)
[ "$code" = 200 ] || die "không tạo được chủ (mã $code)"
h cp /opt/aris/recovery-kit.txt /work/kit.txt
space=$(psql 'select id from space limit 1')
h curl -s -b /tmp/jar -H 'content-type: application/json' -H 'origin: http://localhost' -d "{\"json\":{\"spaceId\":\"$space\",\"name\":\"Bot thử\"}}" http://localhost/rpc/bots/create >/dev/null
counts=$(rows); echo "dữ liệu: $counts"
for _ in $(seq 60); do [ -n "$(hs 'ls -d /opt/aris/backups/aris-*Z 2>/dev/null')" ] && break; sleep 2; done

echo "== P3 đang ở bản mới nhất; kho image tắt thì chưa đụng gì"
ctl '' upgrade | grep -q 'không có gì để nâng cấp' && ok "P3 không có bản mới" || ko "P3 không có bản mới"
latest 0.1.1
started=$(h docker inspect -f '{{.State.StartedAt}}' aris-server-api-1); env_hash=$(h sha256sum /opt/aris/.env)
h docker stop registry >/dev/null
out=$(ctl '' upgrade --yes); code=$?
[ $code != 0 ] && [ "$started" = "$(h docker inspect -f '{{.State.StartedAt}}' aris-server-api-1)" ] && [ "$env_hash" = "$(h sha256sum /opt/aris/.env)" ] && healthy && ok "P3 không tải được image: dịch vụ chạy nguyên" || { echo "$out" | tail; ko "P3 kho tắt"; }
h docker start registry >/dev/null; sleep 2

echo "== P4 nâng cấp 0.1.0 lên 0.1.1"
out=$(ctl 'k' upgrade); code=$?
[ $code != 0 ] && [ "$(version)" = 0.1.0 ] && echo "$out" | grep -q 'Sửa ghi chú thử' && ! echo "$out" | grep -q 'Bản đầu' && ok "P4 in đúng ghi chú, không đồng ý thì thôi" || { echo "$out" | tail; ko "P4 hỏi"; }
sets=$(hs 'ls -d /opt/aris/backups/aris-*Z | wc -l')
# Màn hình mất ngay khi bắt đầu đổi dữ liệu (rớt SSH): vẫn phải làm tới cùng.
hs "echo c > /tmp/tty"
out=$(docker exec -e ARIS_TTY=/tmp/tty aris-n1u-host bash -o pipefail -c "arisctl upgrade 2>&1 | sed '/đang đổi dữ liệu/q'"); code=$?
[ $code = 0 ] && healthy && [ "$(version)" = 0.1.1 ] && [ "$(running)" = 0.1.1 ] && ok "P4 mất màn hình giữa chừng vẫn xong: đang chạy 0.1.1, mọi dịch vụ khoẻ" || { echo "$out" | tail -20; ko "P4 nâng cấp (mã $code)"; }
[ "$(rows)" = "$counts" ] && ok "P4 dữ liệu còn đủ" || ko "P4 dữ liệu $(rows)"
[ "$(hs 'ls -d /opt/aris/backups/aris-*Z | wc -l')" -gt "$sets" ] && ok "P4 có bản sao lưu trước nâng cấp" || ko "P4 sao lưu"
[ "$(hs "sed -n 's/^VERSION=//p' /opt/aris/release/release.env")" = 0.1.1 ] && ! h test -e /opt/aris/state/upgrading && [ -z "$(hs 'ls -d /opt/aris/release.new.* 2>/dev/null')" ] && ok "P4 không để lại dấu dở dang" || ko "P4 dấu dở dang"
[ "$(h iptables -S DOCKER-USER | grep -c 169.254.0.0/16)" = 2 ] && ok "P4 luật tường lửa còn đủ" || ko "P4 tường lửa"
out=$(ctl '' upgrade 0.1.0); [ $? != 0 ] && echo "$out" | grep -q 'cũ hơn' && ok "P4 không hạ bản" || ko "P4 hạ bản"

echo "== P5 migration hỏng rồi khôi phục bằng đúng lệnh đã in"
latest 0.1.2
out=$(ctl '' upgrade --yes); code=$?
cmd=$(echo "$out" | sed -n 's/.*sudo arisctl restore \([^ ]*\) --kit.*/\1/p' | tail -1)
[ $code != 0 ] && echo "$out" | grep -q 'migration lỗi' && [ -n "$cmd" ] && ok "P5 dừng và in lệnh khôi phục" || { echo "$out" | tail -20; ko "P5 dừng (mã $code)"; }
[ "$(version)" = 0.1.1 ] && [ "$(h docker ps --format '{{.Names}}' | grep -cE 'aris-server-(api|runtime|channels|proxy|backup)')" = 0 ] && ok "P5 dịch vụ tắt hết, tệp cài về 0.1.1" || ko "P5 trạng thái"
out=$(ctl '' upgrade --yes); [ $? != 0 ] && echo "$out" | grep -q 'bị dở' && ok "P5 chưa khôi phục thì không nâng cấp tiếp" || ko "P5 nâng cấp tiếp"
out=$(run_install --local --yes --version 0.1.1); [ $? != 0 ] && echo "$out" | grep -q 'bị dở' && ok "P5 trình cài cũng từ chối" || { echo "$out" | tail -5; ko "P5 trình cài"; }
out=$(ctl 'localhost' restore "$cmd" --kit /work/kit.txt); code=$?
[ $code = 0 ] && healthy && [ "$(running)" = 0.1.1 ] && [ "$(rows)" = "$counts" ] && [ "$(psql "select count(*) from information_schema.tables where table_name='half_done'")" = 0 ] && ok "P5 khôi phục xong: bản 0.1.1, dữ liệu đủ" || { echo "$out" | tail -20; ko "P5 khôi phục (mã $code)"; }
ctl 'DA TAT' resume >/dev/null && healthy && ok "P5 bật lại" || ko "P5 bật lại"

[ $fail = 0 ] && echo "TẤT CẢ ĐẠT" || echo "CÓ MỤC TRƯỢT"
exit $fail
