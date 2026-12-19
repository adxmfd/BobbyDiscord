FROM node:20-bookworm-slim AS deps
WORKDIR /app
# build-essential / python3 only needed if a native module lacks a prebuilt binary
# (better-sqlite3 ships prebuilds for node 20 on linux-x64 glibc, so this is a fallback)
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/patch-davey.js ./scripts/patch-davey.js
RUN node scripts/patch-davey.js

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# tini = proper PID 1; ffmpeg + libopus + libsodium = voice receive/playback (Kokoro mp3 decode, opus rx)
RUN apt-get update && apt-get install -y --no-install-recommends tini ffmpeg libopus0 libsodium23 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 1001 bobby \
    && useradd  --system --uid 1001 --gid bobby --home /app --shell /usr/sbin/nologin bobby
COPY --from=deps --chown=bobby:bobby /app/node_modules ./node_modules
COPY --chown=bobby:bobby . .
# data/ is bind-mounted at runtime; create the empty mountpoint so the container
# can boot even if the volume is missing on first run
RUN mkdir -p /app/data && chown -R bobby:bobby /app/data
USER bobby
EXPOSE 9000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "index.js"]
