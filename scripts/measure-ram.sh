#!/usr/bin/env bash
# Đo RAM thật (cgroup, `docker stats`) của máy aris ở 4 cấu hình: rảnh, 1 màn, 2 màn, 3 màn.
# Mỗi cấu hình đo hai lần, mỗi lần một container mới, Chromium chạy có sandbox (profile seccomp của aris).
# Container chạy giống máy thật: image aris-computer:dev, user 1000, cap drop ALL, shm 512 MB, giới hạn 2 GB.
# aris-hand chạy làm tiến trình chính nhưng không có hub (rảnh đúng nghĩa); màn được dựng bằng
# đúng lệnh và cờ mà aris-hand dùng (machines/hand/screen.go).
# Không dùng giả lập qemu: chỉ đo trên kiến trúc thật của máy chạy Docker.
#
# Dùng: scripts/measure-ram.sh [số giây chờ ổn định, mặc định 40]
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${ARIS_IMAGE:-aris-computer:dev}
SETTLE=${1:-40}
SECCOMP="$ROOT/infra/computer/seccomp-chromium.json"
PAGES=(https://en.wikipedia.org/wiki/Vietnam https://en.wikipedia.org/wiki/Hanoi https://en.wikipedia.org/wiki/Ho_Chi_Minh_City)

arch=$(docker info --format '{{.Architecture}}')
echo "# Kiến trúc Docker: $arch · image $IMAGE · chờ ổn định ${SETTLE}s"

mem_mb() { # RAM cgroup của container, MB
  docker stats --no-stream --format '{{.MemUsage}}' "$1" | awk '{
    v=$1; u=v; gsub(/[0-9.]/,"",u); gsub(/[A-Za-z]/,"",v)
    if (u=="GiB") v*=1024; else if (u=="KiB") v/=1024; else if (u=="B") v/=1048576
    printf "%.0f", v }'
}

open_screen() { # $1 container, $2 số màn (1..3)
  local c=$1 n=$2 url=${PAGES[$(($2 - 1))]}
  docker exec -d "$c" Xvnc ":$n" -geometry 1024x640 -depth 24 -SecurityTypes None -localhost -rfbport $((5900 + n)) -AlwaysShared
  for _ in $(seq 50); do docker exec "$c" test -S "/tmp/.X11-unix/X$n" && break; sleep 0.1; done
  docker exec -d -e DISPLAY=":$n" "$c" fluxbox -rc /etc/aris/fluxbox/init
  docker exec -d -e DISPLAY=":$n" "$c" chromium --test-type --no-first-run --disable-gpu \
    --renderer-process-limit=2 --disable-features=Translate,MediaRouter --start-maximized \
    --window-size=1024,640 --window-position=0,0 --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port=$((9221 + n)) "--user-data-dir=/home/aris/.screens/bot$n/chrome" "$url"
}

measure() { # $1 số màn, $2 lần đo
  local screens=$1 run=$2 c="aris-ram-$1-$2"
  docker rm -f "$c" >/dev/null 2>&1 || true
  docker run -d --name "$c" --memory 2g --memory-swap 2g --pids-limit 1024 --shm-size 512m \
    --cap-drop ALL --security-opt no-new-privileges --security-opt "seccomp=$SECCOMP" \
    -e ARIS_HUB_URL=ws://127.0.0.1:1 -e ARIS_MACHINE_ID=do-ram -e ARIS_MACHINE_TOKEN=x "$IMAGE" >/dev/null
  for ((i = 1; i <= screens; i++)); do open_screen "$c" "$i"; done
  sleep "$SETTLE"
  local a b sandbox
  a=$(mem_mb "$c"); sleep 5; b=$(mem_mb "$c")
  # Có sandbox: không tiến trình Chromium nào chạy --no-sandbox.
  sandbox=$(docker exec "$c" sh -c 'ps -eo args | grep -c "[c]hromium.*--no-sandbox"' || true)
  echo "$screens màn | lần $run | ${a} MB rồi ${b} MB | tiến trình --no-sandbox: ${sandbox}"
  docker rm -f "$c" >/dev/null
}

for screens in 0 1 2 3; do
  for run in 1 2; do measure "$screens" "$run"; done
done
