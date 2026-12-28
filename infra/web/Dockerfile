# aris-web: Caddy kèm web đã build. Build context là gốc repo.
FROM node:24-bookworm-slim AS web
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile --filter '@aris/web...'
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN pnpm --filter @aris/web build

FROM caddy:2
# Bản vá của Alpine ra sau image caddy.
RUN apk upgrade --no-cache
COPY infra/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /app/apps/web/dist /srv
