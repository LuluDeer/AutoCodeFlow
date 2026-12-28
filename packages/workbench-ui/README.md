# @autocodeflow/workbench-ui

> **包名**：`@autocodeflow/workbench-ui`（仓内私有共享包，不对外发版） · **清单**：[package.json](package.json) · **运行时要求**：React `>= 18.0.0`（可选 `lucide-react >= 0.400.0`）
> AutoCodeFlow 桌面端（`apps/executor-desktop`）与 Web 端（`apps/admin-web`）工作台共享的设计令牌与 React 基础原语底座。完整视觉规范、字阶、11 层语义表面与快捷键流请阅读 [DESIGN.md](DESIGN.md)。

## 样式入口

在宿主应用入口引入一份 CSS 令牌文件（两条导出路径等价）：

```ts
import '@autocodeflow/workbench-ui/styles/tokens.css';
// 或短别名：
import '@autocodeflow/workbench-ui/tokens.css';
```

通过根节点属性 `[data-theme="dark"]` 切换暗色主题，通过 `--ui-font-size`（默认 `14px`）整体缩放字号阶梯。

## 导出组件清单

[`src/index.ts`](src/index.ts) 共导出 **7 个** React 原语组件及对应 TypeScript 类型：

| 组件 | 导出类型 | 用途 |
| --- | --- | --- |
| `ResizableHandle` | `ResizableHandleProps`, `ResizeOrientation` | 水平/垂直可拖拽面板分割线（双击/`Home` 重置、键盘方向键微调、完整 ARIA 语义） |
| `WindowControls` | `WindowControlsProps`, `WindowControlsLabels`, `WindowPlatform` | 跨平台无边框窗口控制按钮组（支持 `darwin` / `win32` / `linux` / `web`） |
| `WorkspaceBadge` | `WorkspaceBadgeProps`, `WorkspaceBadgeShape`, `WorkspaceBadgeSize`, `WorkspaceBadgeTone`, `WorkspaceBadgeVariant` | 高密度语义状态徽章与计数胶囊（内置 `tabular-nums`） |
| `WorkbenchStatusDot` | `WorkbenchStatusDotProps`, `WorkbenchStatusDotSize`, `WorkbenchStatusDotTone` | 语义状态指示点（`neutral` / `info` / `success` / `warning` / `danger`，支持 `sm`/`md`/`lg` 与 `pulse` 动效） |
| `WorkbenchSessionMeta` | `WorkbenchSessionMetaProps` | 会话元信息行容器（`dot` / `statusText` / `time` / `trailing` 四插槽，无内置业务文案） |
| `WorkbenchKbd` | `WorkbenchKbdProps` | 紧凑快捷键帽（`<kbd>` 原语，用于命令面板与快捷键说明） |
| `WorkbenchEmptyState` | `WorkbenchEmptyStateProps` | 高密度工作台空态容器（`icon` / `title` / `description` / `action` 四插槽） |

## 开发与测试

本包作为仓内源码直连包由 `admin-web` 与 `executor-desktop` 消费，无需单独编译发布；修改组件或令牌后在仓库根目录运行宿主侧类型检查与组件单测：

```bash
# 校验 Web 端与桌面端类型检查
npm run typecheck:web
npm run typecheck:desktop

# 运行共享原语组件单元测试
cd apps/admin-web && npx vitest run src/__tests__/workbench-ui-primitives-r30.test.tsx
```

## 相关文档

- [设计系统规范（DESIGN.md）](DESIGN.md)
- [共享包总览](../README.md)
