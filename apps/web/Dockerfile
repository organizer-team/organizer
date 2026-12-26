# syntax=docker/dockerfile:1
# Organizer web client: the static Vite build served by Caddy (non-root, :8080). The shared Caddy
# reverse-proxies to it and sets the security headers; this container sets the cache headers.
# Build from the repository root:
#   docker build -f apps/web/Dockerfile --build-arg GIT_SHA=$(git rev-parse HEAD) -t organizer-web .
# Every VITE_* defaults to the page's own origin (apps/web/src/config.ts), so production needs none.

FROM node:22-alpine AS build
RUN npm install -g corepack@0.37.0 && corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @organizer/web...
ARG GIT_SHA=dev
ARG VITE_API_URL=
ARG VITE_OIDC_AUTHORITY=https://auth.zettelkast.com/realms/myapps
ARG VITE_OIDC_CLIENT_ID=organizer
ARG VITE_OIDC_REDIRECT_URI=
ARG VITE_OIDC_POST_LOGOUT_URI=
ARG VITE_COLLAB_URL=
ENV GIT_SHA=$GIT_SHA \
    VITE_APP_VERSION=$GIT_SHA \
    VITE_API_URL=$VITE_API_URL \
    VITE_OIDC_AUTHORITY=$VITE_OIDC_AUTHORITY \
    VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID \
    VITE_OIDC_REDIRECT_URI=$VITE_OIDC_REDIRECT_URI \
    VITE_OIDC_POST_LOGOUT_URI=$VITE_OIDC_POST_LOGOUT_URI \
    VITE_COLLAB_URL=$VITE_COLLAB_URL
RUN pnpm --filter @organizer/web build

FROM caddy:2-alpine AS runtime
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
# Caddy's data/config dirs must be writable by the unprivileged user.
ENV XDG_DATA_HOME=/tmp/caddy-data XDG_CONFIG_HOME=/tmp/caddy-config
USER nobody
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/index.html || exit 1
