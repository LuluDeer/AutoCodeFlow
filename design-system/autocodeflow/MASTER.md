# Design System Master File

> **LOGIC:** When building a specific page, first check `design-system/pages/[page-name].md`.
> If that file exists, its rules **override** this Master file.
> If not, strictly follow the rules below. · 最后更新：2026-09-25

---

**Project:** AutoCodeFlow
**Generated:** 2026-06-15 15:54:25
**Category:** Smart Home/IoT Dashboard

---

## Global Rules

### Color Palette

| Role | Hex | CSS Variable |
|------|-----|--------------|
| Primary | `#0F172A` | `--color-primary` |
| On Primary | `#FFFFFF` | `--color-on-primary` |
| Secondary | `#1E293B` | `--color-secondary` |
| Accent/CTA | `#22C55E` | `--color-accent` |
| Background | `#020617` | `--color-background` |
| Foreground | `#F8FAFC` | `--color-foreground` |
| Muted | `#1A1E2F` | `--color-muted` |
| Border | `#334155` | `--color-border` |
| Destructive | `#EF4444` | `--color-destructive` |
| Ring | `#0F172A` | `--color-ring` |

**Color Notes:** Dark bg + green positive indicators

### 现行双端语义 Token 契约（Wave 59 · 视觉语法裁决）

> 设计灵感来源：**R16**（仅借鉴结构与视觉语法，不复制代码）。裁决：
> **单一 live 蓝、单档 lift、键盘 2px 环、釉色窗底单次绘制**。
> 既有 `--acf-*` / `--cx-*` / 桌面 `--bg-*` 名称与色值基线全部保留，
> 新语义以**增量别名**叠加，不删改旧名。

| 语义 | Web 源（`apps/admin-web/src/styles/acf-tokens.css`） | Web TS（`src/theme/tokens.ts`） | 桌面源（`apps/executor-desktop/src/renderer/styles/globals.css`） |
|---|---|---|---|
| 唯一 live 蓝 | `--acf-live`（亮=`var(--acf-color-primary)` #175cd3；暗=`var(--acf-color-link)` #93c5fd） | `LIGHT_TOKENS.live` / `DARK_TOKENS.live` | `--live`（亮 #4f46e5 / 暗 #818cf8，沿用原焦点环字面值）；`--focus-ring: var(--live)` |
| 单档 lift | `--acf-shadow-lift`（指向 `--acf-shadow-3`） | `shadowLift` | `--shadow-lift`（`--shadow-lg` + 0.5px 轮廓画进投影，不叠 border）；浮层类 `.acf-surface-lift` |
| 极轻釉色窗底 | `--acf-shell-glaze`（≤5% live 蓝，仅窗口根） | `shellGlaze` | `--shell-bg`（四光斑径向底，≤7% live 蓝）；`glaze-shell.css` 的 `[data-window-material]` 单次绘制 |
| 键盘 2px 焦点环 | `--acf-focus-live`（2px live 蓝 `outline` + 2px offset） | `focusLive` | `--focus-ring` → `--live`（`2px solid` + `2px offset`） |
| 侧栏/导航墨色 | — | — | `--sidebar-muted-fg`；选中态 `.acf-nav-selected-ink`（前景色 + 600 字重，而非常驻蓝底）、`.acf-nav-idle-ink` |

**规则（双端一致）：**

1. **单一 live 蓝**：运行中/实时流/活跃进度/live 焦点只取一个蓝，不新增第二个强调蓝；
   实心动作仍走既有主按钮蓝（白字 ≥4.5:1），live 只作文字/描边/状态点。
2. **单档 lift**：浮层/弹层/菜单只取一档 lift；桌面端轮廓已画进投影，
   消费方**不得再叠 border**。
3. **釉色窗底**：窗口根**单次**绘制，不渗进正文/浮层表面；桌面端在
   `prefers-contrast: more`（关渐变、提边框、lift 轮廓加粗、焦点 3px）与
   `prefers-reduced-transparency: reduce`（关渐变平底）下降级。
4. **键盘 2px 焦点环**：`:focus-visible` 统一 `2px live` 蓝 + 2px offset；
   暗面 live 必须对表面 ≥3:1，live 文字 ≥4.5:1。
5. **选中态不用常驻蓝底**：导航/列表选中以「前景色 + 字重」表达（桌面类名
   `.acf-nav-selected-ink`），焦点环只在键盘聚焦时出现。

### Typography

- **Heading Font:** Fira Code
- **Body Font:** Fira Sans
- **Mood:** dashboard, data, analytics, code, technical, precise
- **Google Fonts:** [Fira Code + Fira Sans](https://fonts.google.com/share?selection.family=Fira+Code:wght@400;500;600;700|Fira+Sans:wght@300;400;500;600;700)

**CSS Import:**
```css
@import url('https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500;600;700&family=Fira+Sans:wght@300;400;500;600;700&display=swap');
```

### Spacing Variables

| Token | Value | Usage |
|-------|-------|-------|
| `--space-xs` | `4px` / `0.25rem` | Tight gaps |
| `--space-sm` | `8px` / `0.5rem` | Icon gaps, inline spacing |
| `--space-md` | `16px` / `1rem` | Standard padding |
| `--space-lg` | `24px` / `1.5rem` | Section padding |
| `--space-xl` | `32px` / `2rem` | Large gaps |
| `--space-2xl` | `48px` / `3rem` | Section margins |
| `--space-3xl` | `64px` / `4rem` | Hero padding |

### Shadow Depths

| Level | Value | Usage |
|-------|-------|-------|
| `--shadow-sm` | `0 1px 2px rgba(0,0,0,0.05)` | Subtle lift |
| `--shadow-md` | `0 4px 6px rgba(0,0,0,0.1)` | Cards, buttons |
| `--shadow-lg` | `0 10px 15px rgba(0,0,0,0.1)` | Modals, dropdowns |
| `--shadow-xl` | `0 20px 25px rgba(0,0,0,0.15)` | Hero images, featured cards |

---

## Component Specs

### Buttons

```css
/* Primary Button
   注意（DOC-01 回写）：实装采用 green-700 #15803d 而非本节的 #22C55E——
   #22C55E 与白色文字的对比度 ~2.1:1 不过 WCAG AA；#15803d ~4.6:1 达标。
   前端唯一事实源 apps/admin-web/src/theme/tokens.ts 的 PRIMARY_BUTTON，
   并有 __tests__/primary-button-contrast.ux.test.ts 双向钉住。 */
.btn-primary {
  background: #15803d;
  color: white;
  padding: 12px 24px;
  border-radius: 8px;
  font-weight: 600;
  transition: all 200ms ease;
  cursor: pointer;
}

.btn-primary:hover {
  opacity: 0.9;
  transform: translateY(-1px);
}

/* Secondary Button */
.btn-secondary {
  background: transparent;
  color: #0F172A;
  border: 2px solid #0F172A;
  padding: 12px 24px;
  border-radius: 8px;
  font-weight: 600;
  transition: all 200ms ease;
  cursor: pointer;
}
```

### Cards

```css
.card {
  background: #020617;
  border-radius: 12px;
  padding: 24px;
  box-shadow: var(--shadow-md);
  transition: all 200ms ease;
  cursor: pointer;
}

.card:hover {
  box-shadow: var(--shadow-lg);
  transform: translateY(-2px);
}
```

### Inputs

```css
.input {
  padding: 12px 16px;
  border: 1px solid #E2E8F0;
  border-radius: 8px;
  font-size: 16px;
  transition: border-color 200ms ease;
}

.input:focus {
  border-color: #0F172A;
  outline: none;
  box-shadow: 0 0 0 3px #0F172A20;
}
```

### Modals

```css
.modal-overlay {
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
}

.modal {
  background: white;
  border-radius: 16px;
  padding: 32px;
  box-shadow: var(--shadow-xl);
  max-width: 500px;
  width: 90%;
}
```

---

## Style Guidelines

**Style:** Dark Mode (OLED)

**Keywords:** Dark theme, low light, high contrast, deep black, midnight blue, eye-friendly, OLED, night mode, power efficient

**Best For:** Night-mode apps, coding platforms, entertainment, eye-strain prevention, OLED devices, low-light

**Key Effects:** Minimal glow (text-shadow: 0 0 10px), dark-to-light transitions, low white emission, high readability, visible focus

### Page Pattern

**Pattern Name:** Enterprise Gateway

- **Conversion Strategy:** Path selection (I am a...). Mega menu navigation. Trust signals prominent.
- **CTA Placement:** Contact Sales (Primary) + Login (Secondary)
- **Section Order:** 1. Hero (Video/Mission), 2. Solutions by Industry, 3. Solutions by Role, 4. Client Logos, 5. Contact Sales

---

## Anti-Patterns (Do NOT Use)

- ❌ Slow updates
- ❌ No automation

### Additional Forbidden Patterns

- ❌ **Emojis as icons** — Use SVG icons (Heroicons, Lucide, Simple Icons)
- ❌ **Missing cursor:pointer** — All clickable elements must have cursor:pointer
- ❌ **Layout-shifting hovers** — Avoid scale transforms that shift layout
- ❌ **Low contrast text** — Maintain 4.5:1 minimum contrast ratio
- ❌ **Instant state changes** — Always use transitions (150-300ms)
- ❌ **Invisible focus states** — Focus states must be visible for a11y

---

## Pre-Delivery Checklist

Before delivering any UI code, verify:

- [ ] No emojis used as icons (use SVG instead)
- [ ] All icons from consistent icon set (Heroicons/Lucide)
- [ ] `cursor-pointer` on all clickable elements
- [ ] Hover states with smooth transitions (150-300ms)
- [ ] Light mode: text contrast 4.5:1 minimum
- [ ] Focus states visible for keyboard navigation
- [ ] `prefers-reduced-motion` respected
- [ ] Responsive: 375px, 768px, 1024px, 1440px
- [ ] No content hidden behind fixed navbars
- [ ] No horizontal scroll on mobile
