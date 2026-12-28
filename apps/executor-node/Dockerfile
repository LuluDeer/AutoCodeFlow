# O-4/U-2: 与 CI 的 node-version '24' 对齐——且 executor-node package.json
# engines 已声明 "node": ">=24"，旧 node:22-alpine 与其自相矛盾
ARG BASE_REGISTRY=docker.io
FROM ${BASE_REGISTRY}/library/node:24-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85 AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM ${BASE_REGISTRY}/library/node:24-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
# SHELL-RUNTIME: POSIX shell 任务在 routes/execute.ts 里硬编码 spawn('bash')；
# node:24-alpine 默认不带 bash，缺它时任务直接 ENOENT/exit 127。builder 不需要。
# GIT-RUNTIME (N2): gitRepo 渠道在 git-cache.ts 里 spawn('git')，官方镜像默认
# 不带 git；HTTPS 克隆还需要 CA 根证书。
RUN apk add --no-cache bash git ca-certificates
COPY --from=builder /app/dist ./dist

# Q-09: run as non-root user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup \
    && mkdir -p /data/tasks && chown -R appuser:appgroup /data/tasks /app
USER appuser

EXPOSE 8002

# O-1: 内置健康探针（独立 docker run / K8s 形态可用）
# 2026-12-06 体检补漏：busybox wget 把 localhost 解析到 ::1，而服务默认绑
# 127.0.0.1:8002（E-25；compose 显式 BIND_ADDRESS=0.0.0.0 也仍是 IPv4）⇒
# 镜像自带探针恒 connection refused（2026-10-01 staging 实锤同因；compose 的
# healthcheck 早已改 127.0.0.1，此处漏改）。
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8002/health || exit 1

CMD ["node", "dist/main.js"]
