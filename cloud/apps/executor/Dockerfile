FROM node:22-alpine AS build

RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/executor/package.json apps/executor/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/execution-contract/package.json packages/execution-contract/package.json
COPY packages/embed/package.json packages/embed/package.json
COPY packages/onboard-engine/package.json packages/onboard-engine/package.json
COPY patches patches
RUN pnpm install --frozen-lockfile

COPY packages/execution-contract packages/execution-contract
# The ingest role maps uploads with the onboarding engine.
COPY packages/onboard-engine packages/onboard-engine
COPY apps/executor apps/executor
RUN pnpm --filter @hypequery-app/execution-contract build \
  && pnpm --filter @hypequery/onboard-engine build \
  && pnpm --filter @hypequery-app/executor build

FROM node:22-alpine AS runtime

RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/executor/package.json apps/executor/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/execution-contract/package.json packages/execution-contract/package.json
COPY packages/embed/package.json packages/embed/package.json
COPY packages/onboard-engine/package.json packages/onboard-engine/package.json
COPY patches patches
# The trailing ... includes the workspace packages the executor imports, so
# their own dependencies (@hypequery/protocol) are installed too.
RUN pnpm install --prod --frozen-lockfile --filter "@hypequery-app/executor..."

COPY --from=build /app/packages/execution-contract/dist packages/execution-contract/dist
COPY --from=build /app/packages/onboard-engine/dist packages/onboard-engine/dist
COPY --from=build /app/apps/executor/dist apps/executor/dist

# The container binds every interface so the platform can reach it; decision
# 0008 requires that the network path itself be private, and the bearer token
# is the second lock rather than the only one.
ENV HOST=0.0.0.0
ENV NODE_ENV=production
ENV PORT=8080

# Nothing here needs root: the service reads its own files and listens on 8080.
USER node
EXPOSE 8080
# HYPEQUERY_EXECUTOR_ROLE=ingest runs the upload ingest worker instead (no HTTP).
CMD ["node", "apps/executor/dist/server.js"]
