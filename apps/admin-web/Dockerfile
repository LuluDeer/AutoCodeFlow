# U-2/O-4: builder 与 CI 的 node 24 对齐
ARG BASE_REGISTRY=docker.io
FROM ${BASE_REGISTRY}/library/node:24-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85 AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# O-2: nginx:alpine 浮动 tag → pin 到具体版本（构建可复现，大版本升级不再静默进入）
FROM ${BASE_REGISTRY}/library/nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
COPY --from=builder /app/dist /usr/share/nginx/html

# F5（web-perf 审计 2026-12-01，P1）：镜像不带 sourcemap。
#
# `vite.config.ts` 保留 `sourcemap: 'hidden'`（排障要用），builder 的 dist 里
# 因此有近 200 个 `.map`（审计口径 26.53 MB，占 dist 71.1%；2026-12-01 本机
# 产物实测 197 个 / 26.66 MiB）。它们被上面这行 COPY 一并带进镜像 ⇒ 镜像多
# 约 26 MB，且 `.map` 里是**逐行可读的 TypeScript 源码**：
# 只要 nginx 对外，`/assets/index-xxx.js.map` 就是一份完整源码包。
#
# 镜像不携带它们，但**产物来源不丢**：sourcemap 仍在 CI artifact / 本地
# `npm run build` 的 `apps/admin-web/dist` 里，Sentry 上传与线上排障从那里取
# （路径与命令见 docs/deployment.md「sourcemap 排障取用」）。删掉的是**镜像内
# 的副本**，不是构建产物本身——本行只作用于 `/usr/share/nginx/html`。
#
# 与 nginx.conf 的 `location ~ \.map$ { return 404; }` 构成纵深防御：
# 镜像层删文件（体积 + 静态兜底），代理层拒绝（防未来误挂 dist、防有人手工
# `docker cp` 进运行中的容器）。任一层单独失效都不会导致公开可下载。
# 必须用 `find -delete` 而不是 `COPY` 白名单：dist 的资产文件名带 contenthash，
# 无法逐个枚举；`-type f` 限定文件，避免误删同名目录。
RUN find /usr/share/nginx/html -name '*.map' -type f -delete

COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80

# O-1: 内置健康探针（与 compose 的 healthcheck 同参；compose 定义优先）
# 2026-12-06 体检补漏：busybox wget 把 localhost 解析到 ::1，而 nginx.conf 只
# `listen 80`（IPv4）⇒ 独立 docker run / K8s 形态下本探针恒 connection refused
# （R8/handoff-2026-10-01 同因；compose 的 healthcheck 早已改 127.0.0.1，此处漏改）。
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1/health || exit 1

CMD ["nginx", "-g", "daemon off;"]
