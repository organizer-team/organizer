# syntax=docker/dockerfile:1
# Organizer co-editing server (Hocuspocus). Build from the repository root:
#   docker build -f apps/collab/Dockerfile --build-arg GIT_SHA=$(git rev-parse HEAD) -t organizer-collab .

FROM node:22-alpine AS base
RUN npm install -g corepack@0.37.0 && corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @organizer/collab...
RUN pnpm --filter @organizer/collab build
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter @organizer/collab deploy --prod /out

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/collab/dist ./dist
ARG GIT_SHA=dev
ENV APP_VERSION=$GIT_SHA \
    COLLAB_PORT=1234
USER node
EXPOSE 1234
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:1234/health || exit 1
CMD ["node", "--enable-source-maps", "dist/server.js"]
