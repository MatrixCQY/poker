# syntax=docker/dockerfile:1
# ---- build: install everything, compile the web client ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN npm ci
COPY packages packages
RUN npm run build

# ---- run: server + shared core as TypeScript (Node 24 strips types), built client as static files ----
FROM node:24-alpine AS run
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DATA_FILE=/data/state.json STATIC_DIR=/app/packages/client/dist
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN npm ci --omit=dev --workspace @poker/server --include-workspace-root=false && npm cache clean --force
COPY packages/core/src packages/core/src
COPY packages/server/src packages/server/src
COPY --from=build /app/packages/client/dist packages/client/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "packages/server/src/main.ts"]
