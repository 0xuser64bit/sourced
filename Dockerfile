# syntax=docker/dockerfile:1.7
# One image definition for both services: `--target api` and `--target web`.
ARG NODE_VERSION=24

# ---- dependencies (all workspaces) --------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# No install scripts: native pieces ship as prebuilt optional packages, and onnxruntime's
# script would only download GPU libraries we don't use.
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- build ---------------------------------------------------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/web apps/web
# Next.js resolves its /api rewrite at build time.
ARG API_URL=http://api:4000
ENV API_URL=${API_URL} NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w @sourced/shared \
 && npm run build -w @sourced/api \
 && npm run build -w @sourced/web

# ---- embedding model, downloaded once at build time -----------------------------------------
FROM deps AS model
RUN node --input-type=module -e "\
  import { env, pipeline } from '@huggingface/transformers'; \
  env.cacheDir = '/models'; \
  await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8' });"

# ---- api -----------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS api
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# onnxruntime ships native binaries for every OS: keep only Linux's (saves ~220 MB).
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w @sourced/api -w @sourced/shared \
 && rm -rf node_modules/onnxruntime-node/bin/napi-v*/darwin node_modules/onnxruntime-node/bin/napi-v*/win32 \
 && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=model /models /models
ENV MODEL_CACHE_DIR=/models PORT=4000
WORKDIR /app/apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=10 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist/index.js"]

# ---- web -----------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
