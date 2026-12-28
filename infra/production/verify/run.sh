#!/usr/bin/env bash
# Kiểm thật bản cài trên một máy có Docker (V1 đến V15, plan N1 đợt 1). Cần bốn image thẻ n1: ARIS_VERSION=n1 pnpm images:build
# Dựng project aris-n1 ở 127.0.0.1:18080, chạy kiểm, giữ nguyên để xem; dọn bằng clean.sh.
set -uo pipefail
source "$(dirname "$0")/env.sh"

die() { echo "DỪNG: $*"; exit 1; }
{ docker ps -a --format '{{.Names}}'; docker volume ls -q; docker network ls --format '{{.Name}}'; } | grep -q '^aris-n1' && die "đã có tài nguyên tên aris-n1*: chạy clean.sh trước"
# Runtime Aris khác trên Docker này (mã cũ) coi máy bot của bản kiểm là mồ côi và dừng nó.
for p in 18080 18443 3320 3321; do lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1 && die "cổng $p đang bận (3320, 3321 là runtime Aris đang chạy): người chạy tự quyết"; done
for i in app web computer egress; do docker image inspect "aris-$i:n1" >/dev/null 2>&1 || die "thiếu image aris-$i:n1"; done

umask 077
rnd() { openssl rand -hex "$1"; }
{ echo "POSTGRES_PASSWORD=$(rnd 24)"; echo "ARIS_APP_DB_PASSWORD=$(rnd 24)"; echo "ARIS_MASTER_KEY=$(openssl rand -base64 32)"; echo "BETTER_AUTH_SECRET=$(rnd 32)"; echo "ARIS_INTERNAL_SECRET=$(rnd 32)"; } > "$SECRETS"
# Container không thuộc bản kiểm: máy bot của bản cài khác (aris-c-*, nhãn khác) cũng tính.
others() { docker ps --format '{{.ID}}|{{.Names}}|{{.Label "aris.install"}}|{{.CreatedAt}}' | awk -F'|' -v mine="$ARIS_EGRESS_NAME" '$2 !~ /^aris-n1/ && $3 != mine' | sort; }
before=$(others)

fail=0
ok() { echo "ĐẠT   $1"; }
ko() { echo "TRƯỢT $1"; fail=1; }
check() { local name=$1; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else ko "$name"; fi; }
web() { curl -s -m 20 "$@"; }
is_html() { web "$@" | grep -qi '<!doctype html'; }
in_rt() { dc exec -T runtime "$@"; }
as_uid() { local u=$1; shift; dc exec -T -u "$u:$u" runtime "$@"; }
chat() { dc exec -T api node --import tsx verify/seed.ts chat "$1" "$2"; }
tool_result() { dc logs --no-log-prefix model | grep TOOL-RESULT | tail -1; }
# pid của runner một space: tiến trình có --profile aris-runner và uid bằng chủ thư mục space.
runner_uid() { in_rt stat -c %u "/data/runners/$1"; }
runner_pid() { in_rt sh -c 'for p in /proc/[0-9]*; do grep -qa "aris-runner" $p/cmdline 2>/dev/null && [ "$(stat -c %u $p)" = "'"$1"'" ] && { echo ${p#/proc/}; break; }; done'; }

echo "== V1 dựng"
check "V1 up lần đầu" dc up -d --wait --wait-timeout 180
check "V1 up lần hai" dc up -d --wait --wait-timeout 120
[ "$(dc ps -a --format '{{.ExitCode}}' migrate)" = 0 ] && ok "V1 migrate thoát 0" || ko "V1 migrate thoát 0"

echo "== V2, V3 proxy"
check "V2 / ra web" is_html http://localhost:18080/
check "V2 đường web bất kỳ ra web" is_html http://localhost:18080/settings
# Không phải HTML chưa đủ: mã trạng thái phải do API trả, không phải lỗi proxy hay không nối được.
from_api() { local code; code=$(web -o /dev/null -w '%{http_code}' "$@"); echo "mã $code"; case "$code" in 000|502|503|504) return 1 ;; esac; ! is_html "$@"; }
from_api http://localhost:18080/api/hand && ok "V2 /api/hand tới API" || ko "V2 /api/hand tới API"
from_api -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' http://localhost:18080/hand && ok "V2 /hand tới runtime qua api" || ko "V2 /hand tới runtime qua api"
from_api http://localhost:18080/channels/w/frame.js && ok "V2 /channels tới dịch vụ kênh" || ko "V2 /channels tới dịch vụ kênh"
for p in /internal/x /llm/v1/models; do check "V3 $p không tới API" is_html "http://localhost:18080$p"; done

echo "== V4, V5 runner"
dc logs model | grep -q 'sẵn sàng' || sleep 5
check "V4 tạo dữ liệu thử" dc exec -T api node --import tsx verify/seed.ts
check "V4 bot s1 trả lời" chat b-s1 chào
check "V4 bot s2 trả lời" chat b-s2 chào
UA=$(runner_uid s1); UB=$(runner_uid s2); PA=$(runner_pid "$UA"); PB=$(runner_pid "$UB")
echo "uid s1=$UA s2=$UB pid=$PA,$PB"
[ "$UA" -ge 700000 ] && [ "$UB" -ge 700000 ] && [ "$UA" != "$UB" ] && ok "V4 mỗi space một uid" || ko "V4 mỗi space một uid"
status=$(in_rt cat "/proc/$PA/status")
echo "$status" | grep -q '^CapEff:\s*0000000000000000' && ok "V5 runner không có capability" || ko "V5 runner không có capability"
echo "$status" | grep -qE '^Groups:\s*$' && ok "V5 runner không có nhóm phụ" || ko "V5 runner không có nhóm phụ"
names=$(as_uid "$UA" sh -c "tr '\0' '\n' </proc/$PA/environ | cut -d= -f1 | sort | tr '\n' ' '")
echo "env runner: $names"
echo "$names" | grep -qE 'ARIS_MASTER_KEY|DATABASE_URL|BETTER_AUTH_SECRET|ARIS_INTERNAL_SECRET' && ko "V5 env runner không có bí mật" || { [ -n "$names" ] && ok "V5 env runner không có bí mật" || ko "V5 đọc được env runner để kiểm"; }

echo "== V6, V7 cách ly"
denied() { local name=$1; shift; if "$@" >/dev/null 2>&1; then ko "$name"; else ok "$name"; fi; }
check "V6 đối chứng: uid runner chạy được lệnh" as_uid "$UA" true
RT=$(in_rt sh -c 'for p in /proc/[0-9]*; do grep -qa "src/main.ts" $p/cmdline 2>/dev/null && [ "$(stat -c %u $p)" = 0 ] && ! grep -qa "docker-init" $p/cmdline && { echo ${p#/proc/}; break; }; done')
[ -n "$RT" ] && [ -n "$PB" ] && ok "V6 đối chứng: tìm được pid runtime và runner kia" || ko "V6 đối chứng: tìm được pid runtime và runner kia"
denied "V6 không đọc env PID 1" as_uid "$UA" cat /proc/1/environ
denied "V6 không đọc env runtime (pid $RT)" as_uid "$UA" cat "/proc/$RT/environ"
denied "V6 không nối được Docker socket" as_uid "$UA" node -e "require('net').connect('/var/run/docker.sock').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"
denied "V6 không liệt kê được space khác" as_uid "$UA" ls /data/runners/s2
denied "V6 không liệt kê được danh sách space" as_uid "$UA" ls /data/runners
denied "V6 không đọc env runner khác" as_uid "$UA" cat "/proc/$PB/environ"
[ -z "$(as_uid "$UA" sh -c 'find /app /data -name ".env*" -readable 2>/dev/null')" ] && ok "V6 không có tệp .env" || ko "V6 không có tệp .env"
check "V7 lượt gọi tool workflow" chat b-s1 VERIFY-WORKFLOW
r=$(tool_result); echo "$r"
echo "$r" | grep -q 'PROBE.*pid1' && ! echo "$r" | grep -q 'READ' && ok "V7 script workflow không đọc được gì" || ko "V7 script workflow không đọc được gì"

echo "== V16 tiến trình bot tách khỏi runner"
dc exec -d -u "$UA:$UA" runtime sleep 987
left() { in_rt sh -c 'n=0; for p in /proc/[0-9]*; do [ "$(stat -c %u $p 2>/dev/null)" = "'"$1"'" ] && grep -qa 987 $p/cmdline 2>/dev/null && n=$((n+1)); done; echo $n'; }
[ "$(left "$UA")" -ge 1 ] && ok "V16 đối chứng: tiến trình tách đang chạy" || ko "V16 đối chứng: tiến trình tách đang chạy"
check "V16 đối chứng: giết được runner" as_uid "$UA" sh -c "kill -9 $(runner_pid "$UA")"
sleep 5
[ "$(left "$UA")" = 0 ] && ok "V16 runner tắt thì tiến trình còn lại bị giết" || ko "V16 runner tắt thì tiến trình còn lại bị giết"
check "V16 bot chat tiếp bằng runner mới" chat b-s1 chào

echo "== V8, V9 thư mục runner"
P=/data/runners/s1/dsh-home
as_uid "$UA" sh -c "echo x > $P/profiles/aris-runner/.pnpmfile.cjs; echo x > $P/cordis.patch.yml"
dc restart runtime >/dev/null 2>&1; dc up -d --wait >/dev/null 2>&1
check "V8 bot chat tiếp sau khi khởi động lại" chat b-s1 'còn nhớ không'
as_uid "$UA" sh -c "test ! -e $P/profiles/aris-runner/.pnpmfile.cjs && test ! -e $P/cordis.patch.yml" && ok "V8 tệp cài cắm bị xoá" || ko "V8 tệp cài cắm bị xoá"
in_rt sh -c 'mkdir -p /data/keep && echo giu > /data/keep/f && chmod -R 777 /data/keep'
as_uid "$UA" sh -c "for d in $P/sessions/*/bot-b-s1*; do ln -s /data/keep \$d/trap; done"
[ -n "$(as_uid "$UA" sh -c "ls -d $P/sessions/*/bot-b-s1*/trap 2>/dev/null")" ] && ok "V9 đối chứng: đã đặt symlink" || ko "V9 đối chứng: đã đặt symlink"
purged=$(dc exec -T api node -e "fetch('http://runtime:3200/internal/bots/purge',{method:'POST',headers:{'content-type':'application/json','x-aris-internal':process.env.ARIS_INTERNAL_SECRET},body:JSON.stringify({botId:'b-s1'})}).then(async r=>{console.log(r.status,await r.text())})")
echo "purge: $purged"
case "$purged" in 200*) ok "V9 purge trả 200" ;; *) ko "V9 purge trả 200" ;; esac
sleep 3
[ "$(in_rt cat /data/keep/f)" = giu ] && ok "V9 đích của symlink còn nguyên" || ko "V9 đích của symlink còn nguyên"
[ -z "$(as_uid "$UA" sh -c "ls -d $P/sessions/*/bot-b-s1* 2>/dev/null")" ] && ok "V9 phiên của bot đã xoá" || ko "V9 phiên của bot đã xoá"

echo "== V10, V11 máy bot"
check "V10 lượt gọi shell" chat b-s2 VERIFY-SHELL
tool_result | grep -q ARIS-SHELL-OK && ok "V10 shell chạy trong máy bot" || ko "V10 shell chạy trong máy bot"
check "V10 lượt mở trình duyệt" chat b-s2 VERIFY-BROWSER
tool_result | grep -qi 'example domain' && ok "V10 trình duyệt mở được trang" || { ko "V10 trình duyệt mở được trang"; tool_result; }
C=$(docker ps --filter "label=aris.install=$ARIS_EGRESS_NAME" --format '{{.Names}}' | head -1)
echo "máy bot: $C"
reach() { docker exec "$C" curl -s -o /dev/null -m 6 -w '%{http_code}' "$@" 2>/dev/null; }
check "V11 đối chứng: máy bot ra được web" sh -c "[ \"\$(docker exec $C curl -s -o /dev/null -m 15 -w '%{http_code}' https://example.com)\" = 200 ]"
ips=""
for s in api runtime channels postgres; do for ip in $(docker inspect "$(dc ps -q $s)" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}} {{end}}'); do ips="$ips $ip"; done; done
bad=""
for h in api runtime channels postgres $ips 169.254.169.254; do
  for port in 3100 3136 3200 3330 3341 5432; do
    for via in direct proxy; do
      if [ $via = direct ]; then code=$(reach --noproxy '*' "http://$h:$port/health"); else code=$(reach "http://$h:$port/health"); fi
      # 000: không nối được; 403, 502, 503: egress từ chối hay không nối được. Mã khác nghĩa là đã tới đích.
      case "$code" in 000|403|502|503|"") ;; *) bad="$bad $via:$h:$port=$code" ;; esac
    done
  done
done
[ -z "$bad" ] && ok "V11 máy bot không tới được mạng nội bộ" || ko "V11 tới được:$bad"

echo "== V12, V13 hỏng hóc"
docker kill "$(dc ps -q runtime)" >/dev/null; dc up -d --wait >/dev/null 2>&1
check "V12 bot chat tiếp sau khi runtime bị giết" chat b-s2 chào
health() { in_rt node -e "fetch('http://127.0.0.1:3200/health').then(async r=>console.log(r.status),()=>console.log('000'))"; }
dc stop postgres >/dev/null 2>&1; sleep 5; [ "$(health)" = 503 ] && ok "V13 mất Postgres thì 503" || ko "V13 mất Postgres thì 503"
dc start postgres >/dev/null 2>&1; sleep 10; [ "$(health)" = 200 ] && ok "V13 có lại thì 200" || ko "V13 có lại thì 200"

echo "== V14, V15"
for s in api runtime channels; do
  out=$(dc run --rm --no-deps -T -e ARIS_INTERNAL_SECRET="$(rnd 16 | cut -c1-31)" $s </dev/null 2>&1); code=$?
  [ $code != 0 ] && echo "$out" | grep -qE "ARIS_INTERNAL_(HOST|SECRET)" && ok "V14 $s từ chối khoá ngắn" || ko "V14 $s từ chối khoá ngắn"
done
[ "$before" = "$(others)" ] && ok "V15 container khác không đổi" || ko "V15 container khác không đổi"

[ $fail = 0 ] && echo "TẤT CẢ ĐẠT" || echo "CÓ MỤC TRƯỢT"
exit $fail
