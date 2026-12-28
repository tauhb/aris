# Tên, cổng và lệnh compose của bản kiểm. Được run.sh và clean.sh nạp. Tên riêng để không đụng bản dev hay dự án khác.
cd "$(dirname "${BASH_SOURCE[0]}")/.."
export ARIS_VERSION=n1 ARIS_EGRESS_NAME=aris-n1-egress ARIS_HUB_NETWORK=aris-n1-hub ARIS_SUBNET_PREFIX=10.213.18
export ARIS_HTTP_PORT=127.0.0.1:18080 ARIS_HTTPS_PORT=127.0.0.1:18443
export ARIS_SITE_ADDRESS=http://localhost
# Khoá công khai age của bản kiểm (không dùng thật) và chỗ để bản sao lưu ngoài /opt.
export ARIS_BACKUP_RECIPIENT=age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq ARIS_BACKUP_HOST_DIR="${TMPDIR:-/tmp}/aris-n1-backups"
export ARIS_BASE_URL=http://localhost:18080
SECRETS="${TMPDIR:-/tmp}/aris-n1-verify.env"
dc() { docker compose -p aris-n1 --env-file "$SECRETS" -f compose.yaml -f verify/compose.override.yaml "$@"; }
