# The web app as a container: a self-hosted instance's web service (decision
# 0034) and our hosted deployment's Cloud Run service (decision 0027). Build
# from the repository root: docker build -f apps/web/Dockerfile .
#
# Built with no arguments, the image holds nothing about where it will run:
# every operator's values arrive at runtime. NEXT_PUBLIC_* values are compiled
# into the client bundle, so our hosted build passes its own as build
# arguments (infra/gcp/cloudbuild.web.yaml). Server secrets are never build
# arguments.
FROM node:22-alpine AS build

RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY apps/executor/package.json apps/executor/package.json
COPY packages/execution-contract/package.json packages/execution-contract/package.json
COPY packages/embed/package.json packages/embed/package.json
COPY packages/onboard-engine/package.json packages/onboard-engine/package.json
COPY patches patches
RUN pnpm install --frozen-lockfile --filter "@hypequery-app/web..."

COPY packages packages
COPY apps/web apps/web
# next build type-checks the app's tests too, and some import these.
COPY apps/executor/src apps/executor/src
COPY evaluation evaluation

ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ARG NEXT_PUBLIC_VERCEL_ENV=production
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST \
    NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=$NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN \
    NEXT_PUBLIC_VERCEL_ENV=$NEXT_PUBLIC_VERCEL_ENV \
    NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--max-old-space-size=6144

# The workspace packages the app imports, in dependency order, then the app.
# next build's type check needs more than Node's default heap (NODE_OPTIONS).
#
# Route modules validate the server environment when Next collects page data,
# so the build gets placeholders shaped like a self-hosted instance on one
# machine. None is a secret (the sealing key is a public key whose private
# half was never kept), none reaches the runtime stage, and nothing at build
# time connects with them. The real values arrive at runtime.
RUN pnpm --filter "@hypequery-app/web^..." build \
  && env \
    DATABASE_URL=postgresql://build:build@build.invalid:5432/build \
    BETTER_AUTH_SECRET=build-time-placeholder-not-a-real-secret \
    BETTER_AUTH_URL=http://localhost:3000 \
    HYPEQUERY_CUSTOMER_DOMAIN=projects.localhost:3000 \
    HYPEQUERY_SEALING_PUBLIC_KEY=MCowBQYDK2VuAyEAqZvttuLBjzB6z0Al4sSeYoLa2hGaX28aVX9QluLAVmo= \
    HYPEQUERY_WEB_SECRETS_KEYS=1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= \
    pnpm --filter @hypequery-app/web build

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=8080

# The release this image is, for instance telemetry and support.
ARG HYPEQUERY_VERSION=dev
ENV HYPEQUERY_VERSION=$HYPEQUERY_VERSION

RUN addgroup -S app && adduser -S app -G app
# The standalone server traces only the files it needs; static assets and
# public/ are copied beside it, as Next's self-hosting guide does.
COPY --from=build --chown=app:app /app/apps/web/.next/standalone ./
COPY --from=build --chown=app:app /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=app:app /app/apps/web/public ./apps/web/public
# A self-hosted instance applies these when it starts (lib/self-hosted).
COPY --from=build --chown=app:app /app/apps/web/drizzle ./apps/web/drizzle

USER app
EXPOSE 8080
CMD ["node", "apps/web/server.js"]
