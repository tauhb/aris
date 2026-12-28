#!/usr/bin/env bash
# Đóng gói một bản phát hành (N1 đợt 4): install.sh, aris-release.tar.gz và chữ ký. Chỉ ghi vào --out, không đẩy đi đâu.
# Tệp --images có các dòng IMAGE_APP=, IMAGE_WEB=, IMAGE_COMPUTER=, IMAGE_EGRESS=, IMAGE_POSTGRES=, mỗi dòng một image kèm @sha256.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
die() { echo "DỪNG: $*" >&2; exit 1; }
version='' images='' key='' base='' out='' licenses=''
while [ $# -gt 0 ]; do
  case $1 in
    --version) version=$2 ;; --images) images=$2 ;; --key) key=$2 ;; --base) base=$2 ;; --out) out=$2 ;; --licenses) licenses=$2 ;;
    *) die "dùng: bundle.sh --version <x.y.z> --images <tệp> --key <khoá riêng ed25519> --base <địa chỉ releases> --out <thư mục> [--licenses <tệp>]" ;;
  esac
  shift 2
done
grep -qxE '[0-9]+\.[0-9]+\.[0-9]+' <<< "$version" || die "phiên bản phải là x.y.z"
grep -qE "^## ${version//./\\.}( |$)" "$root/CHANGELOG.md" || die "CHANGELOG.md chưa có mục cho $version"
grep -qxE 'https?://[A-Za-z0-9./:_-]+' <<< "$base" || die "--base không hợp lệ"
for name in APP WEB COMPUTER EGRESS POSTGRES; do
  grep -qxE "IMAGE_$name=[A-Za-z0-9./:_-]+@sha256:[0-9a-f]{64}" "$images" || die "thiếu IMAGE_$name kèm digest"
done
value() { sed -n "s/^$1=//p" "$images"; }
# Khoá ed25519 dạng PEM chỉ có một dòng thân.
public=$(openssl pkey -in "$key" -pubout | sed '/^-/d')
grep -qxE '[A-Za-z0-9+/=]{60}' <<< "$public" || die "khoá phải là ed25519"

mkdir -p "$out"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
sed -e "s|^RELEASE_BASE=''\$|RELEASE_BASE='$base'|" -e "s|^RELEASE_KEY=''\$|RELEASE_KEY='$public'|" "$root/infra/install/install.sh" > "$work/install.sh"
grep -qF "RELEASE_KEY='$public'" "$work/install.sh" && grep -qF "RELEASE_BASE='$base'" "$work/install.sh" || die "không đóng được khoá vào install.sh"
postgres=$(value IMAGE_POSTGRES)
sed "s|image: pgvector/pgvector:pg16\$|image: $postgres|" "$root/infra/production/compose.yaml" > "$work/compose.yaml"
grep -qF "image: $postgres" "$work/compose.yaml" || die "không ghim được image Postgres"
cp "$root/infra/install/arisctl" "$root/infra/install/aris-firewall" "$root/infra/install/aris-firewall.service" "$root/CHANGELOG.md" "$work/"
if [ -n "$licenses" ]; then cp "$licenses" "$work/THIRD_PARTY_LICENSES.md"; fi
registry=$(value IMAGE_APP); registry=${registry%%/*}
{ echo "VERSION=$version"; echo "REGISTRY=$registry"; grep -E '^IMAGE_(APP|WEB|COMPUTER|EGRESS|POSTGRES)=' "$images"; } > "$work/release.env"
chmod 755 "$work/install.sh" "$work/arisctl" "$work/aris-firewall"

tar -C "$work" -czf "$out/aris-release.tar.gz" .
openssl pkeyutl -sign -inkey "$key" -rawin -in "$out/aris-release.tar.gz" -out "$out/aris-release.tar.gz.sig"
cp "$work/install.sh" "$out/install.sh"
echo "đã đóng gói bản $version vào $out"
