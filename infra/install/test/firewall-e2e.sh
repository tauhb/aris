#!/usr/bin/env bash
# Luật chặn metadata trên một "máy" có systemd và Docker riêng: chặn thật, còn sau khi khởi động lại máy, chạy lại không thêm trùng.
# Mọi luật nằm trong không gian mạng của container này, không đụng tường lửa của máy chạy test. Cần image caddy:2 (lấy wget).
set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
die() { echo "DỪNG: $*"; exit 1; }
! docker ps -a --format '{{.Names}}' | grep -qx aris-n1f-machine || die "đã có aris-n1f-machine"
! docker volume ls -q | grep -q '^aris-n1f-' || die "đã có volume aris-n1f-*"
cleanup() { docker rm -f aris-n1f-machine >/dev/null 2>&1; docker volume rm aris-n1f-docker aris-n1f-containerd >/dev/null 2>&1; docker image rm aris-n1f-machineimg:test >/dev/null 2>&1; }
trap cleanup EXIT
fail=0
ok() { echo "ĐẠT   $1"; }
ko() { echo "TRƯỢT $1"; fail=1; }

docker build -q -t aris-n1f-machineimg:test - >/dev/null <<'DOCKERFILE' || die "không dựng được image máy thử"
FROM ubuntu:22.04
RUN apt-get update -q && apt-get install -y -q --no-install-recommends systemd systemd-sysv docker.io iptables iproute2 python3 && rm -rf /var/lib/apt/lists/*
CMD ["/sbin/init"]
DOCKERFILE
docker run -d --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock --name aris-n1f-machine -v aris-n1f-docker:/var/lib/docker -v aris-n1f-containerd:/var/lib/containerd -v "$root:/src:ro" aris-n1f-machineimg:test >/dev/null || die "không chạy được máy thử"
m() { docker exec aris-n1f-machine "$@"; }
booted() { for _ in $(seq 90); do m docker info >/dev/null 2>&1 && return 0; sleep 1; done; die "Docker trong máy thử không lên"; }
booted
docker save caddy:2 | docker exec -i aris-n1f-machine docker load >/dev/null || die "không nạp được image"
m docker network create --subnet 10.213.17.0/26 thu >/dev/null || die "không tạo được mạng thử"

# Máy metadata giả ở một không gian mạng riêng: gói đi qua FORWARD như trên cloud thật. Nghe cổng 80 và 53.
metadata() {
  m bash -c 'set -e
    ip netns add meta
    ip link add veth-may type veth peer name veth-meta
    ip link set veth-meta netns meta
    ip addr add 172.31.255.1/30 dev veth-may && ip link set veth-may up
    ip -n meta addr add 172.31.255.2/30 dev veth-meta && ip -n meta link set veth-meta up && ip -n meta link set lo up
    ip -n meta addr add 169.254.169.254/32 dev lo
    ip -n meta route add default via 172.31.255.1
    ip route add 169.254.169.254/32 via 172.31.255.2' || die "không dựng được máy metadata giả"
  # TCPServer chứ không dùng `-m http.server`: bản đó tra DNS ngược lúc bind, trong netns không có DNS nên treo.
  for port in 80 53; do
    m systemd-run -q ip netns exec meta python3 -c "import socketserver as s, http.server as h; s.TCPServer(('169.254.169.254', $port), h.SimpleHTTPRequestHandler).serve_forever()" || die "không chạy được máy chủ metadata giả"
  done
  sleep 2
}
reach() { m timeout 20 docker run --rm --network thu caddy:2 wget -q -T 3 -O /dev/null "http://169.254.169.254:$1/" >/dev/null 2>&1; }
install_rule() { m bash -c 'export ARIS_HOME=/opt/aris; source <(sed "\$d" /src/install/install.sh); source_dir=/src/install; check_iptables; install_firewall'; }
count() { m iptables -S DOCKER-USER | grep -c '169.254.0.0/16'; }

metadata
reach 80 && ok "đối chứng: chưa có luật thì container tới được metadata" || ko "đối chứng"
install_rule && ok "đặt luật" || ko "đặt luật"
reach 80; [ $? != 0 ] && ok "container không tới được metadata" || ko "vẫn tới được metadata"
reach 53 && ok "cổng 53 vẫn đi (DNS)" || ko "cổng 53 bị chặn"
install_rule && [ "$(count)" = 2 ] && ok "chạy lại không thêm trùng" || ko "trùng luật: $(count)"

docker restart aris-n1f-machine >/dev/null || die "không khởi động lại được"
booted
[ "$(count)" = 2 ] && ok "khởi động lại máy: luật còn, đúng hai dòng" || ko "sau khởi động lại: $(count) luật"
metadata
reach 80; [ $? != 0 ] && ok "khởi động lại máy: vẫn chặn" || ko "sau khởi động lại vẫn tới được metadata"
reach 53 && ok "khởi động lại máy: cổng 53 vẫn đi" || ko "sau khởi động lại cổng 53 bị chặn"
m systemctl restart docker && booted && [ "$(count)" = 2 ] && ok "khởi động lại Docker: không thêm trùng" || ko "sau khi Docker khởi động lại: $(count) luật"

[ $fail = 0 ] && echo "TẤT CẢ ĐẠT" || echo "CÓ MỤC TRƯỢT"
exit $fail
