#!/usr/bin/env bash
# Cài Aris trên một máy chủ Linux dành riêng (N1). Chạy lại được: không sinh khoá mới, làm tiếp bước còn thiếu.
# Toàn bộ thân nằm trong hàm, gọi ở dòng cuối: tải dở qua `curl | bash` thì không chạy gì.
set -euo pipefail

ARIS_HOME=/opt/aris
PROJECT=aris-server
TTY=${ARIS_TTY:-/dev/tty}
MIN_RAM_KB=3500000
WANT_RAM_KB=7500000
MIN_DISK_KB=$((30 * 1024 * 1024))
# infra/release/bundle.sh điền hai dòng này khi phát hành. Rỗng: bản mã nguồn, chỉ cài được bằng --image-tag.
RELEASE_BASE=''
RELEASE_KEY=''

die() { echo "DỪNG: $*" >&2; exit 1; }
note() { echo "aris: $*"; }

usage() {
  cat <<'USAGE'
install.sh --domain <miền> | --local [--yes]
  --domain <miền>    cài với tên miền
  --local            dùng ở http://localhost trên chính máy này
  --version <bản>    cài đúng bản này (mặc định: bản mới nhất)
  --image-tag <thẻ>  không tải bản phát hành: dùng bốn image aris-*:<thẻ> đã có trên máy
  --yes              xác nhận máy này dành riêng cho Aris và đồng ý cài Docker nếu thiếu
  --kit <tệp>        mất .env mà còn dữ liệu: dựng lại .env bằng bộ khoá khôi phục
  --skip-dns-check   không kiểm tên miền đã trỏ về máy
USAGE
}

# Đọc từ terminal, không từ stdin: khi chạy qua `curl | bash`, stdin là chính script.
ask() {
  local reply=''
  # Câu hỏi in ngoài khối chuyển hướng: 2>/dev/null ở đó chỉ để giấu lỗi mở tty.
  printf '%s ' "$1" >&2
  { [ -r "$TTY" ] && IFS= read -r reply <&3; } 3<"$TTY" 2>/dev/null || return 1
  printf '%s' "$reply"
}
# Như ask nhưng không hiện chữ đang gõ.
ask_secret() {
  local reply=''
  printf '%s ' "$1" >&2
  { [ -r "$TTY" ] && IFS= read -rs reply <&3; } 3<"$TTY" 2>/dev/null || return 1
  echo >&2
  printf '%s' "$reply"
}
confirm() { local r; r=$(ask "$1 [c/K]") || return 1; case "$r" in c|C|có|Có|y|Y) return 0 ;; *) return 1 ;; esac; }

# Compose chạy với môi trường sạch: biến trong shell của người chạy không được đè .env.
compose() { env -i PATH="$PATH" HOME=/root docker compose -p "$PROJECT" --project-directory "$ARIS_HOME" --env-file "$ARIS_HOME/.env" -f "$ARIS_HOME/compose.yaml" "$@"; }

env_value() { sed -n "s/^$1=//p" "$ARIS_HOME/.env" | head -1; }

check_os() {
  [ "$(id -u)" = 0 ] || die "cần chạy bằng root (sudo)"
  local ID='' VERSION_ID=''
  # shellcheck disable=SC1090
  . "${ARIS_OS_RELEASE:-/etc/os-release}"
  case "$ID" in
    ubuntu) [ "${VERSION_ID%%.*}" -ge 22 ] || die "cần Ubuntu 22.04 trở lên (máy này: $VERSION_ID)" ;;
    debian) [ "${VERSION_ID%%.*}" -ge 12 ] || die "cần Debian 12 trở lên (máy này: $VERSION_ID)" ;;
    *) die "chỉ hỗ trợ Ubuntu 22.04+ hoặc Debian 12+" ;;
  esac
  case "$(uname -m)" in x86_64|amd64|aarch64|arm64) ;; *) die "chỉ hỗ trợ amd64 và arm64" ;; esac
}

check_resources() {
  [ "${ARIS_SKIP_RESOURCE_CHECK:-}" = 1 ] && return 0
  local ram disk
  ram=$(awk '/^MemTotal:/ {print $2}' "${ARIS_MEMINFO:-/proc/meminfo}")
  [ "$ram" -ge "$MIN_RAM_KB" ] || die "máy cần ít nhất 4 GB RAM"
  [ "$ram" -ge "$WANT_RAM_KB" ] || note "cảnh báo: khuyến nghị 8 GB RAM"
  disk=$(df -Pk / | awk 'NR==2 {print $4}')
  # Chạy lại trên máy đã cài: image và dữ liệu đã chiếm chỗ, không đòi 30 GB trống nữa.
  [ -f "$ARIS_HOME/.env" ] || [ "$disk" -ge "$MIN_DISK_KB" ] || die "đĩa cần trống ít nhất 30 GB"
}

check_conflicts() {
  [ -f "$ARIS_HOME/.env" ] && return 0
  # Mất .env khi Aris còn chạy: cổng đang do chính proxy của Aris giữ.
  if [ -n "$KIT" ]; then
    local running
    running=$(docker ps --format '{{.Names}}' 2>/dev/null) || running=''
    ! grep -qx "$PROJECT-proxy-1" <<< "$running" || return 0
  fi
  local port line
  command -v ss >/dev/null || die "thiếu lệnh ss (gói iproute2)"
  for port in 80 443; do
    line=$(ss -Hltnp "sport = :$port" 2>/dev/null | head -1)
    [ -z "$line" ] || die "cổng $port đang bị chiếm: $(printf '%s' "$line" | sed -n 's/.*users:(("\([^"]*\)".*/\1/p')"
  done
}

install_docker() {
  docker compose version >/dev/null 2>&1 && return 0
  [ "$YES" = 1 ] || confirm "Máy chưa có Docker và Compose v2. Cài từ kho chính thức của Docker?" || die "cần Docker và Compose v2"
  local ID='' VERSION_CODENAME=''
  # shellcheck disable=SC1090
  . "${ARIS_OS_RELEASE:-/etc/os-release}"
  apt-get update -q
  apt-get install -y -q ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
  docker compose version >/dev/null 2>&1 || die "cài Docker xong mà chưa chạy được"
}

check_existing() {
  docker info >/dev/null 2>&1 || die "không nói chuyện được với Docker"
  [ -f "$ARIS_HOME/.env" ] && return 0
  # Có bộ khoá thì dùng lại được dữ liệu cũ. Máy trắng thì không: đó là việc của arisctl restore.
  local volumes
  if [ -n "$KIT" ]; then
    volumes=$(docker volume ls -q) || die "không liệt kê được volume của Docker"
    grep -qx "${PROJECT}_postgres-data" <<< "$volumes" || die "máy này không có dữ liệu cũ. --kit chỉ dùng khi mất .env; khôi phục từ bản sao lưu: cài không kèm --kit rồi chạy arisctl restore"
    return 0
  fi
  local names
  names=$(docker ps -a --format '{{.Names}}' | grep -E "^($PROJECT-|aris-egress$)" || true)
  [ -z "$names" ] || die "đã có container của một bản Aris khác trên máy: $(echo "$names" | tr '\n' ' ')"
  # Còn dữ liệu mà mất .env: sinh khoá mới thì dữ liệu cũ không mở được nữa.
  volumes=$(docker volume ls -q) || die "không liệt kê được volume của Docker"
  ! grep -qx "${PROJECT}_postgres-data" <<< "$volumes" || die "còn dữ liệu cũ (volume ${PROJECT}_postgres-data) mà không có $ARIS_HOME/.env. Đặt lại tệp .env cũ; hoặc chạy lại với --kit <bộ khoá khôi phục>."
}

check_dedicated() {
  [ -f "$ARIS_HOME/.env" ] && return 0
  [ "$YES" = 1 ] || confirm "Aris giữ Docker socket, tức ngang quyền quản trị máy. Máy này dành riêng cho Aris?" || die "cần một máy dành riêng"
}

# Tải một bản phát hành vào thư mục trống $2. Chỉ giải nén sau khi chữ ký đúng khoá đóng sẵn trong tệp này.
fetch_release() {
  local version=$1 dir=$2 url="$RELEASE_BASE/latest/download" file got
  [ -n "$RELEASE_BASE" ] && [ -n "$RELEASE_KEY" ] || die "bản mã nguồn chưa có kho phát hành: hãy dựng image rồi chạy với --image-tag"
  if [ "$version" != latest ]; then
    grep -qxE '[0-9]+\.[0-9]+\.[0-9]+' <<< "$version" || die "phiên bản không hợp lệ: $version"
    url="$RELEASE_BASE/download/v$version"
  fi
  command -v curl >/dev/null && command -v openssl >/dev/null || die "thiếu curl hoặc openssl: apt-get install -y curl openssl"
  for file in aris-release.tar.gz aris-release.tar.gz.sig; do
    curl -fsSL --retry 3 -o "$dir/$file" "$url/$file" || die "không tải được $url/$file"
  done
  printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$RELEASE_KEY" > "$dir/key.pem"
  openssl pkeyutl -verify -pubin -inkey "$dir/key.pem" -rawin -in "$dir/aris-release.tar.gz" -sigfile "$dir/aris-release.tar.gz.sig" >/dev/null 2>&1 || die "chữ ký bản phát hành không đúng: không dùng tệp này"
  tar -xzf "$dir/aris-release.tar.gz" -C "$dir" --no-same-owner || die "không giải nén được bản phát hành (đĩa đầy?)"
  rm -f "$dir/aris-release.tar.gz" "$dir/aris-release.tar.gz.sig" "$dir/key.pem"
  got=$(release_value "$dir" VERSION)
  [ -n "$got" ] || die "gói tải về thiếu phiên bản"
  # Gói cũ có chữ ký thật đặt dưới tên bản khác.
  [ "$version" = latest ] || [ "$got" = "$version" ] || die "gói tải về là bản $got, không phải $version"
}
release_value() { sed -n "s/^$2=//p" "$1/release.env"; }

# Kéo image của bản phát hành ở thư mục $1 theo digest, rồi gắn thẻ mà compose.yaml và runtime dùng.
pull_images() {
  local dir=$1 version name ref auth="$ARIS_HOME/registry" registry user token
  version=$(release_value "$dir" VERSION); registry=$(release_value "$dir" REGISTRY)
  if [ ! -s "$auth/config.json" ]; then
    user=${ARIS_REGISTRY_USER:-} token=${ARIS_REGISTRY_TOKEN:-}
    [ -n "$user" ] || user=$(ask "Tài khoản GitHub đã được mời đọc kho image của Aris:") || user=''
    [ -n "$token" ] || token=$(ask_secret "Mã truy cập của tài khoản đó (quyền read:packages):") || token=''
    [ -n "$user" ] && [ -n "$token" ] || die "cần tài khoản và mã đọc kho image"
    install -d -m 700 "$ARIS_HOME" "$auth"
    docker --config "$auth" login "$registry" -u "$user" --password-stdin <<< "$token" >/dev/null 2>&1 || { rm -f "$auth/config.json"; die "kho image từ chối mã đọc, hoặc không nối được tới $registry"; }
  fi
  note "đang tải image bản $version"
  for name in APP WEB COMPUTER EGRESS POSTGRES; do
    ref=$(release_value "$dir" "IMAGE_$name")
    # Đã có đúng digest thì thôi: đứt mạng rồi chạy lại chỉ tải phần còn thiếu.
    docker image inspect "$ref" >/dev/null 2>&1 || docker --config "$auth" pull -q "$ref" >/dev/null || die "không tải được image $name. Chạy lại lệnh để tải tiếp; mã đọc hết hạn thì xoá $auth/config.json rồi chạy lại"
    [ "$name" = POSTGRES ] || docker tag "$ref" "aris-$(tr '[:upper:]' '[:lower:]' <<< "$name"):$version"
  done
}

# Tệp của bản cài: lệnh quản trị, luật tường lửa, và bản phát hành để arisctl upgrade dùng lại.
install_files() {
  local source_dir=$1 keep="$ARIS_HOME/release"
  install -m 755 "$source_dir/arisctl" /usr/local/bin/arisctl
  [ -f "$source_dir/release.env" ] && [ ! "$source_dir" -ef "$keep" ] || return 0
  rm -rf "$keep.tmp"
  cp -R "$source_dir" "$keep.tmp"
  chmod 700 "$keep.tmp"
  rm -rf "$keep.old"
  [ ! -d "$keep" ] || mv "$keep" "$keep.old"
  mv "$keep.tmp" "$keep"
  rm -rf "$keep.old"
}

check_images() {
  local name
  [ -n "$TAG" ] || die "bản mã nguồn chưa có kho phát hành: hãy dựng image rồi chạy với --image-tag"
  for name in app web computer egress; do
    docker image inspect "aris-$name:$TAG" >/dev/null 2>&1 || die "thiếu image aris-$name:$TAG"
  done
  note "Image dựng tại chỗ: không kiểm digest và chữ ký"
}

check_dns() {
  [ "$SKIP_DNS" = 1 ] && return 0
  local ips mine ip
  ips=$(getent ahosts "$DOMAIN" | awk '{print $1}' | sort -u || true)
  mine=$(ip -o addr show scope global | awk '{print $4}' | cut -d/ -f1)
  for ip in $ips; do
    ! printf '%s\n' "$mine" | grep -qxF "$ip" || return 0
  done
  die "tên miền $DOMAIN chưa trỏ về máy này. Thêm bản ghi DNS loại A: $DOMAIN -> <IP công khai của máy>. Máy sau NAT (AWS, GCP) thì thêm --skip-dns-check."
}

random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# Giá trị do người nhập: bọc nháy đơn để compose giữ nguyên $, # và dấu cách.
quoted() {
  case "$1" in *"'"*|*'
'*) die "giá trị không được chứa dấu nháy đơn hay xuống dòng" ;; esac
  printf "'%s'" "$1"
}

write_env() {
  local smtp=${ARIS_SMTP_URL:-} from=${ARIS_MAIL_FROM:-} tmp
  if [ -z "$smtp" ] && [ "$YES" != 1 ]; then
    smtp=$(ask "Địa chỉ SMTP để gửi mã đăng nhập (smtp://người:mật-khẩu@máy:587), Enter để bỏ qua:") || smtp=''
  fi
  # Kiểm trước khi ghi: die bên trong $(quoted …) chỉ thoát shell con.
  if [ -n "$smtp" ]; then smtp=$(quoted "$smtp") || exit 1; fi
  if [ -n "$from" ]; then from=$(quoted "$from") || exit 1; fi
  umask 077
  tmp="$ARIS_HOME/.env.tmp"
  {
    echo "ARIS_VERSION=$TAG"
    echo "ARIS_BASE_URL=$(base_url)"
    if [ "$LOCAL" = 1 ]; then
      echo "ARIS_SITE_ADDRESS=http://localhost"
      echo "ARIS_HTTP_PORT=127.0.0.1:80"
      echo "ARIS_HTTPS_PORT=127.0.0.1:443"
    else
      echo "ARIS_SITE_ADDRESS=$DOMAIN"
      echo "ARIS_HTTP_PORT=80"
      echo "ARIS_HTTPS_PORT=443"
    fi
    echo "POSTGRES_PASSWORD=$(random_hex 24)"
    echo "ARIS_APP_DB_PASSWORD=$(random_hex 24)"
    if [ -n "$KIT" ]; then
      grep -m1 '^ARIS_MASTER_KEY=' "$KIT"; grep -m1 '^BETTER_AUTH_SECRET=' "$KIT"
    else
      echo "ARIS_MASTER_KEY=$(head -c 32 /dev/urandom | base64)"
      echo "BETTER_AUTH_SECRET=$(random_hex 32)"
    fi
    echo "ARIS_INTERNAL_SECRET=$(random_hex 32)"
    # Máy vừa khôi phục chưa resume: .env dựng lại vẫn phải đứng yên.
    [ ! -e "$ARIS_HOME/state/paused" ] || echo "ARIS_AUTOMATION_PAUSED=1"
    [ ! -s "$ARIS_HOME/state/mail-hold-before" ] || echo "ARIS_MAIL_HOLD_BEFORE=$(cat "$ARIS_HOME/state/mail-hold-before")"
    if [ -n "$smtp" ]; then echo "ARIS_SMTP_URL=$smtp"; fi
    if [ -n "$from" ]; then echo "ARIS_MAIL_FROM=$from"; fi
  } > "$tmp"
  # Khoá mới: lần xác nhận đã cất bộ khoá trước đó không còn đúng.
  rm -f "$ARIS_HOME/state/kit-confirmed"
  mv "$tmp" "$ARIS_HOME/.env"
}

base_url() { if [ "$LOCAL" = 1 ]; then echo http://localhost; else echo "https://$DOMAIN"; fi; }

# Luật chặn nằm trong chuỗi DOCKER-USER: Docker phải đang đi qua iptables thì luật mới có tác dụng.
check_iptables() {
  command -v iptables >/dev/null || die "thiếu lệnh iptables"
  iptables -w -C FORWARD -j DOCKER-USER 2>/dev/null || die "Docker trên máy này không dùng iptables: luật chặn metadata không có tác dụng"
}

# Chặn container của Aris tới địa chỉ metadata của cloud; đặt trước khi dịch vụ chạy.
install_firewall() {
  install -D -m 755 "$source_dir/aris-firewall" /usr/local/sbin/aris-firewall
  if [ -d /run/systemd/system ]; then
    install -D -m 644 "$source_dir/aris-firewall.service" /etc/systemd/system/aris-firewall.service
    systemctl daemon-reload && systemctl enable --quiet aris-firewall && systemctl restart aris-firewall || die "không đặt được luật tường lửa; xem: systemctl status aris-firewall"
  else
    /usr/local/sbin/aris-firewall || die "không đặt được luật tường lửa"
    note "cảnh báo: máy không có systemd, luật tường lửa mất khi khởi động lại"
  fi
}

timezone() {
  local tz
  tz=$(cat /etc/timezone 2>/dev/null) || tz=$(readlink /etc/localtime 2>/dev/null | sed 's#.*zoneinfo/##') || true
  echo "${tz:-UTC}"
}

# .env chỉ giữ khoá công khai để ghi bản sao lưu; khoá giải chỉ nằm trong bộ khoá khôi phục.
ensure_backup_key() {
  local kit="$ARIS_HOME/recovery-kit.txt" recipient pair identity tmp
  install -d -m 700 "$ARIS_HOME/backups"
  recipient=$(env_value ARIS_BACKUP_RECIPIENT)
  if [ -n "$recipient" ] && { [ -f "$ARIS_HOME/state/kit-confirmed" ] || [ -f "$kit" ]; }; then return 0; fi
  [ -z "$recipient" ] || note "tệp bộ khoá chưa xác nhận đã mất: sinh khoá sao lưu mới. Bản sao lưu đã có cần bộ khoá cũ."
  pair=$(docker run --rm --log-driver none --network none "aris-app:$TAG" age-keygen 2>/dev/null) || die "image aris-app:$TAG không có công cụ sao lưu (age): dựng lại image rồi chạy lại"
  identity=$(grep '^AGE-SECRET-KEY-' <<< "$pair") || die "không sinh được khoá sao lưu"
  recipient=$(sed -n 's/^# public key: //p' <<< "$pair")
  [ -n "$recipient" ] || die "không sinh được khoá sao lưu"
  ( umask 077
    { echo "Bộ khoá khôi phục Aris. Cất ngoài máy chủ này. Mất cả máy lẫn bộ khoá là mất dữ liệu."
      grep -E '^(ARIS_MASTER_KEY|BETTER_AUTH_SECRET)=' "$ARIS_HOME/.env"
      echo "ARIS_BACKUP_IDENTITY=$identity"; } > "$kit" )
  rm -f "$ARIS_HOME/state/kit-confirmed"
  tmp="$ARIS_HOME/.env.tmp"
  ( umask 077
    { grep -vE '^(ARIS_BACKUP_RECIPIENT|ARIS_TIMEZONE)=' "$ARIS_HOME/.env"
      echo "ARIS_BACKUP_RECIPIENT=$recipient"
      echo "ARIS_TIMEZONE=$(timezone)"; } > "$tmp" )
  mv "$tmp" "$ARIS_HOME/.env"
}

# .env vừa dựng chưa được kiểm: bỏ nó và dấu dở dang, trả máy về như trước.
drop_env() { rm -f "$ARIS_HOME/.env" "$ARIS_HOME/state/rebuilding"; die "$1"; }

# Mất .env mà còn dữ liệu: khoá lấy từ bộ khoá, mật khẩu database đặt mới; khoá không mở được dữ liệu thì không để lại .env.
use_kit() {
  local recipient key
  install -d -m 700 "$ARIS_HOME/backups"
  recipient=$(sed -n 's/^ARIS_BACKUP_IDENTITY=//p' "$KIT" | docker run --rm --interactive --log-driver none --network none "aris-app:$TAG" age-keygen -y) || drop_env "không đọc được khoá giải trong bộ khoá"
  { echo "ARIS_BACKUP_RECIPIENT=$recipient"; echo "ARIS_TIMEZONE=$(timezone)"; } >> "$ARIS_HOME/.env"
  compose up -d --wait --wait-timeout 300 postgres || drop_env "Postgres không khoẻ"
  # Thử khoá trước khi đổi mật khẩu: gõ nhầm bộ khoá thì .env cũ (nếu tìm lại được) vẫn dùng được.
  key=$(compose exec -T postgres psql -U aris -d aris -Atc "select space_id || ' ' || wrapped_key from space_key limit 1") || drop_env "không đọc được database đang có"
  # shellcheck disable=SC2086  # hai từ: mã space và khoá đã mã hoá
  compose run --rm -T --no-deps backup node --import tsx src/backup/main.ts restore check-key $key < "$KIT" || drop_env "bộ khoá không mở được dữ liệu đang có; database không đổi"
  # Mật khẩu (hex) đi qua stdin, nối bằng socket trong container.
  printf "alter user aris password '%s';\n" "$(env_value POSTGRES_PASSWORD)" | compose exec -T postgres psql -U aris -d aris --quiet >/dev/null || drop_env "không đặt lại được mật khẩu database"
  # --kit trỏ đúng tệp trên máy thì để trình cài hỏi cất nó đã.
  [ "$KIT" -ef "$ARIS_HOME/recovery-kit.txt" ] || touch "$ARIS_HOME/state/kit-confirmed"
}

recovery_kit() {
  local kit="$ARIS_HOME/recovery-kit.txt" reply
  [ -f "$ARIS_HOME/state/kit-confirmed" ] && return 0
  note "bộ khoá khôi phục nằm ở $kit. Chép nó sang nơi khác ngay."
  if reply=$(ask "Đã cất nơi khác thì gõ DA CAT (tệp trên máy sẽ bị xoá):") && [ "$reply" = 'DA CAT' ]; then
    rm -f "$kit"; touch "$ARIS_HOME/state/kit-confirmed"
  else
    echo >&2
    note "chưa xác nhận: tệp còn ở $kit, chạy lại trình cài để xác nhận"
  fi
}

owner_link() {
  local out code=0
  out=$(compose exec -T api node --import tsx /app/packages/db/src/owner-link-main.ts 2>/dev/null) || code=$?
  case $code in
    0) echo; echo "Mở liên kết này để nhận quyền chủ (dùng một lần, hạn 24 giờ):"; echo "  $out" ;;
    3) echo; echo "Đã có chủ. Đăng nhập tại $(env_value ARIS_BASE_URL)/sign-in" ;;
    *) die "không tạo được liên kết nhận quyền chủ; chạy: arisctl owner-link để xem lỗi" ;;
  esac
}

main() {
  local source_dir=''
  LOCAL=0; DOMAIN=''; TAG=''; YES=0; SKIP_DNS=0; KIT=''
  local version='' args=("$@") released=0
  if [ -f "${BASH_SOURCE[0]:-}" ]; then source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); fi
  # Ba lệnh con cho arisctl upgrade.
  case "${1:-}" in
    fetch) fetch_release "$2" "$3"; return 0 ;;
    pull) pull_images "$source_dir"; return 0 ;;
    finish) install_files "$source_dir"; install_firewall; return 0 ;;
  esac
  while [ $# -gt 0 ]; do
    case "$1" in
      --local) LOCAL=1 ;;
      --domain) DOMAIN=${2:?thiếu tên miền}; shift ;;
      --version) version=${2:?thiếu phiên bản}; shift ;;
      --image-tag) TAG=${2:?thiếu thẻ image}; shift ;;
      --yes) YES=1 ;;
      --kit) KIT=${2:?thiếu tệp bộ khoá}; shift ;;
      --skip-dns-check) SKIP_DNS=1 ;;
      -h|--help) usage; return 0 ;;
      *) usage >&2; die "không hiểu tham số $1" ;;
    esac
    shift
  done
  [ "$LOCAL" = 1 ] || [ -n "$DOMAIN" ] || { usage >&2; die "chọn --local hoặc --domain <miền>"; }
  [ "$LOCAL" != 1 ] || [ -z "$DOMAIN" ] || die "chỉ chọn một trong --local và --domain"
  # Trình duyệt gửi tên miền chữ thường; passkey so nguyên chuỗi.
  DOMAIN=$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')
  [ -z "$DOMAIN" ] || printf '%s' "$DOMAIN" | grep -qxE '[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9]' || die "tên miền không hợp lệ"
  [ -z "$TAG" ] || [ -z "$version" ] || die "chỉ chọn một trong --version và --image-tag"
  [ -z "$TAG" ] || printf '%s' "$TAG" | grep -qxE '[A-Za-z0-9_.-]+' || die "thẻ image không hợp lệ"
  if [ -n "$KIT" ]; then
    [ -f "$KIT" ] && grep -q '^ARIS_MASTER_KEY=.' "$KIT" && grep -q '^BETTER_AUTH_SECRET=.' "$KIT" && grep -q '^ARIS_BACKUP_IDENTITY=.' "$KIT" || die "bộ khoá thiếu dòng khoá"
  fi

  check_os
  [ -z "$source_dir" ] || [ ! -f "$source_dir/release.env" ] || released=1
  # Tệp cài đứng một mình (curl | bash): tải bản phát hành rồi chạy trình cài nằm trong đó.
  if [ -z "$TAG" ] && [ "$released" = 0 ] && { [ -z "$source_dir" ] || [ ! -f "$source_dir/arisctl" ]; }; then
    # Máy đã cài: chạy lại đúng bản đang cài, không phải bản mới nhất.
    if [ -z "$version" ]; then
      if [ -f "$ARIS_HOME/.env" ]; then version=$(env_value ARIS_VERSION)
      elif [ -f "$ARIS_HOME/release/release.env" ]; then version=$(release_value "$ARIS_HOME/release" VERSION)
      # Bản mới nhất sẽ đổi dữ liệu cũ mà chưa sao lưu.
      elif [ -n "$KIT" ]; then die "không biết dữ liệu trên máy là của bản nào: thêm --version <bản đã cài>"; fi
    fi
    local dir code=0
    dir=$(mktemp -d)
    ( fetch_release "${version:-latest}" "$dir" ) || { rm -rf "$dir"; exit 1; }
    bash "$dir/install.sh" "${args[@]}" || code=$?
    rm -rf "$dir"
    exit $code
  fi
  exec 9>/var/lock/aris-install.lock
  flock -n 9 || die "một lượt cài khác đang chạy"
  check_resources
  check_conflicts
  install_docker
  check_existing
  check_iptables
  check_dedicated
  [ "$LOCAL" = 1 ] || check_dns
  # Chạy lại mà không nêu thẻ: giữ thẻ đang cài.
  [ "$released" = 1 ] || [ -n "$TAG" ] || [ ! -f "$ARIS_HOME/.env" ] || TAG=$(env_value ARIS_VERSION)
  if [ "$released" = 1 ]; then
    [ -z "$TAG" ] || die "trình cài này thuộc một bản phát hành: không dùng --image-tag"
    TAG=$(release_value "$source_dir" VERSION)
    [ -z "$version" ] || [ "$version" = "$TAG" ] || die "trình cài này là bản $TAG, không phải $version"
  else
    check_images
  fi

  [ -n "$source_dir" ] && [ -f "$source_dir/arisctl" ] || die "chạy install.sh từ thư mục mã nguồn (cần compose.yaml và arisctl đi kèm)"
  local compose_src="$source_dir/compose.yaml"
  [ -f "$compose_src" ] || compose_src="$source_dir/../production/compose.yaml"
  [ -f "$compose_src" ] || die "thiếu compose.yaml"

  # So phiên bản trước khi chép tệp: từ chối thì bản đang cài phải còn nguyên.
  if [ -f "$ARIS_HOME/.env" ] && [ "$(env_value ARIS_VERSION)" != "$TAG" ]; then
    die "máy này đang cài thẻ $(env_value ARIS_VERSION); đổi phiên bản bằng: arisctl upgrade"
  fi

  if [ -f "$ARIS_HOME/.env" ] && [ ! -e "$ARIS_HOME/state/rebuilding" ] && [ "$(env_value ARIS_BASE_URL)" != "$(base_url)" ]; then
    die "máy này đang cài với địa chỉ $(env_value ARIS_BASE_URL); đổi địa chỉ chưa có ở bản này"
  fi

  [ ! -e "$ARIS_HOME/state/restoring" ] || die "khôi phục đang dở: chạy lại arisctl restore (bỏ khôi phục thì xoá $ARIS_HOME/state/restoring)"
  [ ! -e "$ARIS_HOME/state/upgrading" ] || die "nâng cấp trước bị dở: $(sed -n 2p "$ARIS_HOME/state/upgrading")"
  [ "$released" = 0 ] || pull_images "$source_dir"
  install -d -m 700 "$ARIS_HOME" "$ARIS_HOME/state"
  install -m 600 "$compose_src" "$ARIS_HOME/compose.yaml"
  install_files "$source_dir"
  # Đang dựng lại .env mà đứt: .env đó chưa được kiểm, làm lại từ đầu bằng bộ khoá.
  if [ -e "$ARIS_HOME/state/rebuilding" ]; then
    [ -n "$KIT" ] || die "lượt dựng lại .env trước chưa xong: chạy lại với --kit <bộ khoá>"
    # Giữ lại: người chạy có thể vừa đặt lại .env cũ.
    if [ -f "$ARIS_HOME/.env" ]; then
      local kept
      kept="$ARIS_HOME/.env.bak.$(date +%Y%m%dT%H%M%S)"
      mv "$ARIS_HOME/.env" "$kept"
      note "giữ .env đang có ở $kept"
    fi
  fi
  local rebuilt=0
  if [ ! -f "$ARIS_HOME/.env" ]; then
    if [ -n "$KIT" ]; then rebuilt=1; touch "$ARIS_HOME/state/rebuilding"; fi
    write_env
  fi
  install_firewall
  if [ "$rebuilt" = 1 ]; then use_kit; rm -f "$ARIS_HOME/state/rebuilding"; else ensure_backup_key; fi

  note "đang khởi động, chờ các dịch vụ khoẻ"
  compose up -d --wait --wait-timeout 300 || die "có dịch vụ không khoẻ; chạy: arisctl status và arisctl logs"
  recovery_kit
  owner_link
}

main "$@"
