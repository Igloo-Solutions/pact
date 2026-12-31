FROM node:22.23.2-alpine3.23 AS build
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Build and run as the unprivileged node user from the start. Copying with ownership
# avoids a recursive chown over node_modules, which duplicated every file into an
# extra image layer and dominated build, export and push time.
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --include=dev
COPY --chown=node:node . .
RUN PACT_SESSION_SECRET=build-only-placeholder-not-a-runtime-secret npm run build \
    && rm -rf .next/cache

# Production dependencies install here with the base image's npm: the patched npm in the
# runtime image is only for running scripts and cannot unpack packages with tar 8.
FROM node:22.23.2-alpine3.23 AS deps
WORKDIR /app
ENV NODE_ENV=production
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
# npm retains Next's optional Playwright peer even with --omit=dev. PACT does not
# use Next's experimental browser-test integration in its runtime image.
RUN npm ci --omit=dev \
    && rm -rf node_modules/@playwright/test node_modules/playwright node_modules/playwright-core \
    && npm cache clean --force

FROM node:22.23.2-alpine3.23 AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Patching npm's dependencies below can leave packages its update check needs at versions that do not load together. npm then
# exits 1, with no message, on its first run in a fresh container. A service that restarts recovers; a cron job with restart
# NEVER does not. Nothing here needs the check. npm skips it when CI is set, so a container run with CI=true hides the problem.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
# Take Alpine's security fixes (musl, zlib, OpenSSL, BusyBox) ahead of the next node base image.
# Advance this date when refreshing the runtime security updates.
ARG ALPINE_REFRESH=2026-12-17
RUN echo "Refreshing Alpine packages ${ALPINE_REFRESH}" && apk upgrade --no-cache musl musl-utils zlib libcrypto3 libssl3 busybox busybox-binsh ssl_client
# Patch npm's bundled dependencies until its next release includes these fixes. npm here only
# runs scripts (start, migrate, worker); installing packages happens in the deps stage.
# promzard (CVE-2026-127109) has no fixed release. Only `npm init` uses it, through init-package-json, so both are removed.
RUN npm install --global npm@12.0.2 \
    && npm pkg delete devDependencies --prefix /usr/local/lib/node_modules/npm \
    && npm pkg set dependencies.tar=8.1.5 overrides.tar=8.1.5 --prefix /usr/local/lib/node_modules/npm \
    && npm install --prefix /usr/local/lib/node_modules/npm --ignore-scripts --no-package-lock --omit=dev brace-expansion@5.0.11 ip-address@10.3.1 tar@8.1.5 undici@6.29.1 http-cache-semantics@4.3.0 \
    && rm -rf /usr/local/lib/node_modules/npm/node_modules/promzard /usr/local/lib/node_modules/npm/node_modules/init-package-json \
    && npm cache clean --force && chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --chown=node:node public ./public
# Migrations and the worker run TypeScript through the runtime tsx dependency.
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node next.config.mjs tsconfig.json ./
EXPOSE 3000
CMD ["npm", "start"]
