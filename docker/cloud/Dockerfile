FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS base
WORKDIR /app

FROM base AS cloud-runtime
RUN apk add --no-cache curl su-exec
COPY docker/cloud/entrypoint.sh /usr/local/bin/mindwtr-cloud-entrypoint
USER bun
ENTRYPOINT ["/usr/local/bin/mindwtr-cloud-entrypoint"]

FROM base AS build
WORKDIR /build
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY apps/cloud/package.json ./apps/cloud/package.json
COPY apps/desktop/package.json ./apps/desktop/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/mobile/modules/gmail-authorization/package.json ./apps/mobile/modules/gmail-authorization/package.json
COPY apps/mcp-server/package.json ./apps/mcp-server/package.json
COPY packages/core/package.json ./packages/core/package.json
RUN bun install --frozen-lockfile --ignore-scripts --no-optional --production --filter mindwtr-cloud --filter @mindwtr/core
COPY apps/cloud/src ./apps/cloud/src
COPY packages/core/src ./packages/core/src
RUN bun build apps/cloud/src/server.ts --target bun --outfile dist/server.js

FROM cloud-runtime AS cloud
USER root
ENV MINDWTR_CLOUD_DATA_DIR=/app/cloud_data
COPY --from=build /build/dist/server.js /app/server.js
RUN mkdir -p /app/cloud_data && chown bun:bun /app/cloud_data
USER bun

EXPOSE 8787/tcp
HEALTHCHECK --interval=1m30s --timeout=10s --start-period=30s --retries=3 CMD curl -fsS http://localhost:8787/ready >/dev/null || exit 1
CMD ["bun", "/app/server.js", "--host", "0.0.0.0", "--port", "8787"]
