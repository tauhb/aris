#!/usr/bin/env bash
# Xoá đúng những gì e2e.sh, restore-e2e.sh và release-e2e.sh tạo, theo tên. Không prune, không lọc theo tiền tố.
docker rm -f aris-n1i-host aris-n1i-docker aris-n1r-host aris-n1r-docker aris-n1u-host aris-n1u-docker >/dev/null 2>&1
docker volume rm aris-n1i-docker-data aris-n1i-run aris-n1r-docker-data aris-n1r-run aris-n1r-opt aris-n1r-work aris-n1u-docker-data aris-n1u-run aris-n1u-opt aris-n1u-work >/dev/null 2>&1
docker image rm aris-n1i-hostimg:test aris-n1r-hostimg:test aris-n1u-hostimg:test >/dev/null 2>&1
echo "đã dọn"
