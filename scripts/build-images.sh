#!/usr/bin/env bash
# Build bốn image của bản cài, gắn thẻ ARIS_VERSION (mặc định dev).
set -euo pipefail
cd "$(dirname "$0")/.."
V="${ARIS_VERSION:-dev}"
docker build -f infra/app/Dockerfile -t "aris-app:$V" .
docker build -f infra/web/Dockerfile -t "aris-web:$V" .
docker build -f infra/computer/Dockerfile -t "aris-computer:$V" .
docker build -f infra/egress/Dockerfile -t "aris-egress:$V" .
