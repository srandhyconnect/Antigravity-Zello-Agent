FROM mwader/static-ffmpeg:7.1 AS ffmpeg-bin

FROM oven/bun:1-slim AS builder

WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

COPY tsconfig.json tsconfig.web.json vite.config.ts svelte.config.js ./
COPY src ./src

RUN bun run build

FROM oven/bun:1-slim AS runner

# Static multi-arch (amd64/arm64) ffmpeg binary avoids 200+ X11/Mesa/LLVM Debian packages (~430 MB saved)
COPY --from=ffmpeg-bin /ffmpeg /usr/local/bin/ffmpeg

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
ENV COOKIE_SECURE=true

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production

COPY --from=builder /app/dist ./dist

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "run", "dist/server/index.js"]
