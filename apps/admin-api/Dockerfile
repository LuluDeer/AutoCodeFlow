# O-4/U-2: 与 CI 的 node-version '24' 对齐（此前 CI 在 Node 24 验证、镜像用 22，
# 存在 CI 绿但生产镜像行为不一致的盲区；admin-api devDeps @types/node ^24 已按
# Node 24 开发）
ARG BASE_REGISTRY=docker.io
FROM ${BASE_REGISTRY}/library/node:24-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85 AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM ${BASE_REGISTRY}/library/node:24-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist

# Q-10: run as non-root user（adduser -S -G appgroup → 主组为 appgroup，
# chown 必须用 appuser:appgroup；appuser:appuser 会 chown: unknown group）
# UPLOAD_DIR=cwd/uploads 为运行时目录：镜像内必须预建并属 appuser——命名卷首挂载
# 按镜像内路径属主初始化，路径缺失时挂载点被 Docker 以 root 创建，appuser 写路径
# 全 EACCES 且 Bootstrap 即崩（实测：挂 admin_uploads 卷后 multer 模块加载期
# mkdirSync /app/uploads/.app-upload-tmp 直接 EACCES，容器崩溃循环；同型坑先例
# registry-pypi /data/packages 3f0a0ceb）。
RUN addgroup -S appgroup && adduser -S appuser -G appgroup \
    && mkdir -p /app/uploads/.app-upload-tmp \
    && chown -R appuser:appgroup /app
USER appuser

EXPOSE 3105

# O-1: 内置健康探针——独立 docker run / K8s 部署时编排器可感知就绪；
# compose 中的 healthcheck 定义优先级更高，会覆盖本指令
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3105/api/health/live || exit 1

CMD ["node", "dist/main.js"]
