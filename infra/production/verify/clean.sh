#!/usr/bin/env bash
# Dọn đúng những gì run.sh tạo. Không prune, không lọc theo tiền tố aris-.
set -uo pipefail
source "$(dirname "$0")/env.sh"
[ -f "$SECRETS" ] || { echo "không có $SECRETS: không có gì của run.sh để dọn"; exit 0; }
dc stop runtime >/dev/null 2>&1   # để runtime không dựng lại egress
ids=$(docker ps -a --filter "label=aris.install=$ARIS_EGRESS_NAME" --format '{{.Label "aris.computer"}}')
for id in $ids; do docker rm -f "aris-c-$id" >/dev/null; docker volume rm "aris-home-$id" >/dev/null; done
docker rm -f "$ARIS_EGRESS_NAME" >/dev/null 2>&1
for n in $(docker network ls -q --filter "label=aris.egress=$ARIS_EGRESS_NAME"); do docker network rm "$n" >/dev/null; done
dc down -v --remove-orphans >/dev/null 2>&1
rm -f "$SECRETS"
left=$( { docker ps -a --format '{{.Names}}'; docker volume ls -q; docker network ls --format '{{.Name}}'; } | grep '^aris-n1' )
[ -z "$left" ] && echo "đã dọn sạch" || { echo "còn sót:"; echo "$left"; exit 1; }
