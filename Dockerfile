# Compile the app and its production imports to a standalone AOT executable.
FROM oven/bun:1.5-alpine AS build

ENV NODE_ENV=production
WORKDIR /app

# --frozen-lockfile so a stale bun.lock fails the build instead of quietly resolving newer
# versions than anything was tested against.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
RUN bun compile \
    --no-compile-runtime \
    --no-compile-function-source \
    ./src/index.ts \
    --outfile /app/grasstoucher.aot 

FROM oven/bun:1.5-alpine

ENV NODE_ENV=production
ENV DATABASE_PATH=/data/grasstoucher.sqlite
WORKDIR /app

COPY --from=build --chown=bun:bun /app/grasstoucher.aot ./

RUN mkdir -p /data && chown bun:bun /data

USER bun
CMD ["bun", "--aot-program-file", "./grasstoucher.aot"]
