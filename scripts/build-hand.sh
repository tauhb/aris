#!/usr/bin/env bash
# Build chéo aris-hand cho máy ngoài (darwin/linux × amd64/arm64) vào dist/hand/, kèm SHA256SUMS.
# Đồng thời build bản cho máy hiện tại vào machines/hand/bin/aris-hand (provider process dùng).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VER="${VER:-$(git -C "$ROOT" describe --tags --always --dirty 2>/dev/null || echo dev)}"
OUT="$ROOT/dist/hand"
rm -rf "$OUT"
mkdir -p "$OUT"
cd "$ROOT/machines/hand"
for os in darwin linux; do
  for arch in amd64 arm64; do
    CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w -X main.version=$VER" -o "$OUT/aris-hand-$os-$arch" .
  done
done
go build -trimpath -ldflags "-s -w -X main.version=$VER" -o bin/aris-hand .
cd "$OUT"
if command -v sha256sum >/dev/null; then sha256sum aris-hand-* >SHA256SUMS; else shasum -a 256 aris-hand-* >SHA256SUMS; fi
cat SHA256SUMS
