# aris-app: api, runtime, channels và migrate dùng chung một image, khác lệnh chạy. Viết cho cả trình build cũ (không RUN --mount, không TARGETARCH).
FROM golang:1.26-bookworm AS hand
WORKDIR /src
COPY machines/hand/go.mod machines/hand/go.sum ./
RUN go mod download
COPY machines/hand/*.go machines/hand/*.js ./
# aris-hand cho máy ngoài tải về (như scripts/build-hand.sh).
RUN set -e; for os in darwin linux; do for arch in amd64 arm64; do CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags="-s -w" -o /out/aris-hand-$os-$arch .; done; done; cd /out && sha256sum aris-hand-* >SHA256SUMS

FROM node:24-bookworm-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
# Đường dẫn phải giống bước cuối: .bin/dsh ghi cứng đường dẫn tuyệt đối.
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/runtime/package.json apps/runtime/
COPY apps/channels/package.json apps/channels/
COPY apps/cli/package.json apps/cli/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/mail/package.json packages/mail/
COPY packages/testkit/package.json packages/testkit/
COPY packages/evals/package.json packages/evals/

FROM base AS cli
RUN pnpm install --frozen-lockfile --filter '@aris/cli...'
COPY packages/contracts packages/contracts
COPY apps/cli apps/cli
RUN pnpm --filter @aris/cli build

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod --filter '@aris/api...' --filter '@aris/runtime...' --filter '@aris/channels...'
COPY packages/contracts packages/contracts
COPY packages/db packages/db
COPY packages/mail packages/mail
COPY apps/api apps/api
COPY apps/runtime apps/runtime
COPY apps/channels apps/channels

FROM node:24-bookworm-slim
# Sao lưu (N1): age mã hoá, pg_dump/pg_restore 16 từ kho PGDG (bookworm chỉ có 15), rclone cho kho S3, docker CLI để đọc ổ máy bot.
RUN set -e; apt-get update; apt-get install -y --no-install-recommends ca-certificates curl age; \
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /etc/apt/keyrings.pgdg.asc; \
  echo "deb [signed-by=/etc/apt/keyrings.pgdg.asc] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list; \
  apt-get update; apt-get install -y --no-install-recommends postgresql-client-16; rm -rf /var/lib/apt/lists/*
COPY --from=rclone/rclone:1.75.1 /usr/local/bin/rclone /usr/local/bin/rclone
COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker
ENV NODE_ENV=production ARIS_HAND_DIST=/app/dist/hand ARIS_RUNNER_UID_BASE=700000 DSH_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=deps /app /app
COPY infra/computer/seccomp-chromium.json infra/computer/
COPY --from=hand /out dist/hand
COPY --from=cli /app/apps/cli/dist apps/cli/dist
# Mọi tệp của root: người chạy dịch vụ và runner chỉ đọc được, không sửa được.
USER node
