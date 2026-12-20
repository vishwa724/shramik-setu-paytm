# Core service.
#
# Multi-stage so the runtime image carries no compiler, no source and no dev
# dependencies. Runs as a non-root user: this process holds wage data and
# identity tokens, and there is no reason for it to be able to write to its
# own filesystem.

FROM node:22-alpine AS build
WORKDIR /app
# Copy manifests first so a source-only change reuses the dependency layer.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# dumb-init reaps zombies and forwards signals, so SIGTERM actually reaches
# Node and Nest's shutdown hooks run — which matters when a deploy rolls
# during a payout window.
RUN apk add --no-cache dumb-init curl \
 && addgroup -S shramik && adduser -S shramik -G shramik

COPY --from=build --chown=shramik:shramik /app/node_modules ./node_modules
COPY --from=build --chown=shramik:shramik /app/dist ./dist
COPY --chown=shramik:shramik package.json ./

USER shramik
EXPOSE 3000

# The database check is the one that matters: a process that is up but cannot
# reach Postgres should not receive traffic.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://localhost:3000/health | grep -q '"database":"up"' || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/main.js"]
