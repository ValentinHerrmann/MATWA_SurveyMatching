# syntax=docker/dockerfile:1
# Multi-stage build: compile everything in a full toolchain image, ship only the runtime.

ARG NODE_IMAGE=node:22-alpine

# ---- build ------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
# Toolchain for better-sqlite3's native addon (used if no prebuilt binary matches).
RUN apk add --no-cache python3 make g++ \
 && npm install -g pnpm@10.28.0
WORKDIR /src

# Dependency layer (cached unless a manifest or the lockfile changes).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY web/package.json web/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile

COPY . .
ARG APP_VERSION=dev
RUN APP_VERSION=${APP_VERSION} pnpm build \
 && pnpm --filter @matwa/server deploy --legacy --prod /out \
 && rm -rf /out/src /out/test /out/scripts /out/tsconfig.json /out/vitest.config.ts

# ---- runtime ----------------------------------------------------------------------------------
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /src/web/build ./public
# The "node" user of the official image has uid/gid 1000.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
# Migrations run automatically at startup (with a verified backup first). See docs/MIGRATIONS.md.
CMD ["node", "dist/index.js"]
