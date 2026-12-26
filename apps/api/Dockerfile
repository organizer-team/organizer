# syntax=docker/dockerfile:1
# Organizer API image (also carries the migration runner). Build from the repository root:
#   docker build -f apps/api/Dockerfile --build-arg GIT_SHA=$(git rev-parse HEAD) -t organizer-api .

FROM node:22-alpine AS base
# pnpm through corepack, pinned by "packageManager" in package.json (12.28.0); corepack itself
# pinned as in CI.
RUN npm install -g corepack@0.37.0 && corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @organizer/api...
# The API bundle (dist/server.js) and the migration runner bundle (packages/db/dist/migrate.js).
RUN pnpm --filter @organizer/api build && pnpm --filter @organizer/db build:migrate
# Production dependencies of the API only (the bundle keeps third-party packages external).
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter @organizer/api deploy --prod /out

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/api/dist ./dist
COPY --from=build --chown=node:node /repo/packages/db/dist/migrate.js ./migrate.js
COPY --from=build --chown=node:node /repo/db/migrations ./migrations
ARG GIT_SHA=dev
ENV APP_VERSION=$GIT_SHA \
    MIGRATIONS_DIR=/app/migrations \
    HOST=0.0.0.0 \
    PORT=3000
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1
CMD ["node", "--enable-source-maps", "dist/server.js"]
