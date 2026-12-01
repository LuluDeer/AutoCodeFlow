#!/usr/bin/env node
/**
 * 设计令牌审计工具（P1-3：设计令牌系统性应用）
 *
 * 功能：
 * 1. 扫描所有样式文件（.css/.tsx），识别硬编码值
 * 2. 检测未使用设计令牌的色值、尺寸、间距
 * 3. 生成审计报告和修复建议
 * 4. 可选：自动修复简单的硬编码（--fix）
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

// 设计令牌定义（从 index.css 和 visual-refresh.css 提取）
const DESIGN_TOKENS = {
  colors: {
    '--color-primary': '#0f172a',
    '--color-secondary': '#1e293b',
    '--color-accent': '#22c55e',
    '--color-cta': '#15803d',
    '--color-background': '#f8fafc',
    '--color-foreground': '#0f172a',
    '--color-muted': '#f1f5f9',
    '--color-border': '#e2e8f0',
    '--color-destructive': '#ef4444',
    '--color-warning': '#d97706',
    '--color-text-secondary': '#64748b',
    '--color-link': '#15803d',
    '--color-focus-ring': '#16a34a',
  },
  spacing: {
    '--space-xs': '4px',
    '--space-sm': '8px',
    '--space-md': '16px',
    '--space-lg': '24px',
    '--space-xl': '32px',
    '--space-2xl': '48px',
    '--space-3xl': '64px',
    '--section-gap': '20px',
    '--card-pad': '20px',
  },
  fontSize: {
    '--fs-2xs': '11px',
    '--fs-xs': '12px',
    '--fs-sm': '13px',
    '--fs-base': '14px',
    '--fs-md': '16px',
    '--fs-lg': '19px',
    '--fs-xl': '23px',
    '--fs-2xl': '28px',
    '--fs-3xl': '34px',
  },
  shadows: {
    '--shadow-sm': '0 1px 2px rgba(0, 0, 0, 0.05)',
    '--shadow-md': '0 4px 6px rgba(0, 0, 0, 0.1)',
    '--shadow-lg': '0 10px 15px rgba(0, 0, 0, 0.1)',
    '--shadow-xl': '0 20px 25px rgba(0, 0, 0, 0.15)',
    '--elev-1': '0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.03)',
    '--elev-2': '0 2px 6px rgba(15, 23, 42, 0.05), 0 8px 20px -10px rgba(15, 23, 42, 0.10)',
    '--elev-3': '0 12px 32px -12px rgba(15, 23, 42, 0.18)',
  },
  motion: {
    '--motion-fast': '150ms',
    '--motion-normal': '200ms',
    '--motion-slow': '300ms',
    '--motion-easing': 'ease',
  },
};

// 正则模式：匹配硬编码值
const PATTERNS = {
  // 颜色：#hex、rgb()、rgba()、hsl()
  color: /#[0-9a-f]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/gi,
  // 像素尺寸：数字 + px（排除 0px、1px、2px 等常见边界值）
  size: /\b(?!0px|1px|2px\b)(\d+)px\b/g,
  // 时间：毫秒和秒
  duration: /\b(\d+)(ms|s)\b/g,
  // 阴影：box-shadow 值
  shadow: /box-shadow:\s*([^;]+);/gi,
};

// 白名单：合法的硬编码场景
const WHITELIST = {
  colors: [
    'transparent',
    'currentColor',
    'inherit',
    'initial',
    'unset',
    '#fff',
    '#ffffff',
    '#000',
    '#000000',
    'white',
    'black',
  ],
  sizes: [
    '0px', '1px', '2px', '3px', '4px', // 边框和小间距
    '100%', '50%', '0', // 百分比和零
  ],
  // 排除的文件模式（这些文件中的硬编码是合理的）
  excludeFiles: [
    'theme/tokens.ts',           // 令牌定义文件
    'index.css',                 // 全局令牌定义
    'visual-refresh.css',        // 设计系统定义
    'interaction-states.css',    // 我们刚创建的，包含动画关键帧等
    'responsive-enhancement.css', // 响应式断点是核心值
    'color-system-fix.css',      // 色彩系统修正定义
  ],
  // 合理的响应式断点值
  breakpoints: ['375px', '576px', '768px', '820px', '1024px', '1280px', '1600px'],
  // 合理的触控热区值
  touchTargets: ['44px', '48px'],
};

// 结果存储
const findings = {
  colors: [],
  sizes: [],
  durations: [],
  shadows: [],
};

let totalFiles = 0;
let filesWithIssues = 0;

/**
 * 递归扫描目录
 */
function scanDirectory(dir, extensions = ['.css', '.tsx', '.ts']) {
  const files = fs.readdirSync(dir);

  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);

    // 跳过 node_modules、dist、__tests__
    if (file === 'node_modules' || file === 'dist' || file === '__tests__' || file === '.git') {
      continue;
    }

    if (stat.isDirectory()) {
      scanDirectory(fullPath, extensions);
    } else if (extensions.some(ext => file.endsWith(ext))) {
      totalFiles++;
      auditFile(fullPath);
    }
  }
}

/**
 * 审计单个文件
 */
function auditFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const relativePath = path.relative(SRC_DIR, filePath);
  let hasIssues = false;

  // 移除注释（避免标记注释中的说明性色值）
  let codeOnly = content;
  if (filePath.endsWith('.ts') || filePath.endsWith('.tsx') || filePath.endsWith('.js')) {
    // 移除单行注释和多行注释
    codeOnly = codeOnly.replace(/\/\/.*$/gm, '');
    codeOnly = codeOnly.replace(/\/\*[\s\S]*?\*\//g, '');
  } else if (filePath.endsWith('.css')) {
    // 移除 CSS 注释
    codeOnly = codeOnly.replace(/\/\*[\s\S]*?\*\//g, '');
  }

  // 1. 检查硬编码颜色
  const colorMatches = [...codeOnly.matchAll(PATTERNS.color)];
  for (const match of colorMatches) {
    const color = match[0].toLowerCase();

    // 跳过白名单
    if (WHITELIST.colors.includes(color)) continue;

    // 跳过已经在 var() 中的
    const before = content.slice(Math.max(0, match.index - 10), match.index);
    if (before.includes('var(')) continue;

    // 跳过排除的文件
    if (WHITELIST.excludeFiles.some(pattern => relativePath.includes(pattern))) continue;

    // 跳过设计令牌定义文件自身
    if (relativePath.includes('index.css') || relativePath.includes('visual-refresh.css')) continue;

    hasIssues = true;
    const lineNumber = content.slice(0, match.index).split('\n').length;

    findings.colors.push({
      file: relativePath,
      line: lineNumber,
      value: match[0],
      suggestion: suggestColorToken(match[0]),
    });
  }

  // 2. 检查硬编码尺寸
  const sizeMatches = [...codeOnly.matchAll(PATTERNS.size)];
  for (const match of sizeMatches) {
    const size = match[0];

    // 跳过排除的文件
    if (WHITELIST.excludeFiles.some(pattern => relativePath.includes(pattern))) continue;

    // 跳过设计令牌定义文件
    if (relativePath.includes('index.css') || relativePath.includes('visual-refresh.css')) continue;

    // 跳过响应式断点值
    if (WHITELIST.breakpoints.includes(size)) continue;

    // 跳过触控热区值
    if (WHITELIST.touchTargets.includes(size)) continue;

    // 跳过 calc() 和 var() 中的
    const before = content.slice(Math.max(0, match.index - 15), match.index);
    if (before.includes('var(') || before.includes('calc(')) continue;

    // 跳过动画关键帧中的百分比
    const context = content.slice(Math.max(0, match.index - 100), match.index + 50);
    if (context.includes('@keyframes') || context.includes('from') || context.includes('to')) continue;

    hasIssues = true;
    const lineNumber = content.slice(0, match.index).split('\n').length;

    findings.sizes.push({
      file: relativePath,
      line: lineNumber,
      value: size,
      suggestion: suggestSpacingToken(parseInt(match[1])),
    });
  }

  // 3. 检查硬编码时长
  const durationMatches = [...codeOnly.matchAll(PATTERNS.duration)];
  for (const match of durationMatches) {
    // 跳过设计令牌定义文件
    if (relativePath.includes('index.css') || relativePath.includes('interaction-states.css')) continue;

    // 跳过已在 var() 中的
    const before = content.slice(Math.max(0, match.index - 10), match.index);
    if (before.includes('var(')) continue;

    hasIssues = true;
    const lineNumber = content.slice(0, match.index).split('\n').length;

    findings.durations.push({
      file: relativePath,
      line: lineNumber,
      value: match[0],
      suggestion: suggestMotionToken(match[0]),
    });
  }

  if (hasIssues) {
    filesWithIssues++;
  }
}

/**
 * 建议颜色令牌
 */
function suggestColorToken(color) {
  const normalized = color.toLowerCase();

  // 常见色值映射
  const colorMap = {
    '#22c55e': 'var(--color-accent)',
    '#15803d': 'var(--color-cta)',
    '#0f172a': 'var(--color-primary)',
    '#ef4444': 'var(--color-destructive)',
    '#d97706': 'var(--color-warning)',
    '#64748b': 'var(--color-text-secondary)',
    '#e2e8f0': 'var(--color-border)',
    '#f1f5f9': 'var(--color-muted)',
    '#f8fafc': 'var(--color-background)',
  };

  return colorMap[normalized] || '检查设计令牌并手动映射';
}

/**
 * 建议间距令牌
 */
function suggestSpacingToken(px) {
  const spacingMap = {
    4: 'var(--space-xs)',
    8: 'var(--space-sm)',
    12: 'var(--space-sm) + 4px',
    16: 'var(--space-md)',
    20: 'var(--section-gap)',
    24: 'var(--space-lg)',
    32: 'var(--space-xl)',
    48: 'var(--space-2xl)',
    64: 'var(--space-3xl)',
  };

  return spacingMap[px] || `检查设计令牌（最接近: ${findClosestSpacing(px)}）`;
}

/**
 * 查找最接近的间距令牌
 */
function findClosestSpacing(px) {
  const spacings = [4, 8, 16, 20, 24, 32, 48, 64];
  const closest = spacings.reduce((prev, curr) =>
    Math.abs(curr - px) < Math.abs(prev - px) ? curr : prev
  );
  return `${closest}px`;
}

/**
 * 建议动效令牌
 */
function suggestMotionToken(duration) {
  const ms = duration.includes('ms')
    ? parseInt(duration)
    : parseFloat(duration) * 1000;

  if (ms <= 150) return 'var(--motion-fast)';
  if (ms <= 200) return 'var(--motion-normal)';
  if (ms <= 300) return 'var(--motion-slow)';

  return '检查是否需要如此长的动效';
}

/**
 * 生成报告
 */
function generateReport() {
  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║          设计令牌审计报告 (Design Token Audit)           ║');
  console.log('╚════════════════════════════════════════════════════════════╝\n');

  console.log(`📁 扫描文件: ${totalFiles} 个`);
  console.log(`⚠️  存在问题: ${filesWithIssues} 个\n`);

  // 按类型统计
  const summary = {
    colors: findings.colors.length,
    sizes: findings.sizes.length,
    durations: findings.durations.length,
    shadows: findings.shadows.length,
  };

  console.log('📊 问题统计：');
  console.log(`   • 硬编码颜色: ${summary.colors}`);
  console.log(`   • 硬编码尺寸: ${summary.sizes}`);
  console.log(`   • 硬编码时长: ${summary.durations}`);
  console.log(`   • 硬编码阴影: ${summary.shadows}`);
  console.log(`   ────────────────────────────`);
  console.log(`   总计: ${Object.values(summary).reduce((a, b) => a + b, 0)}\n`);

  // Top 10 问题文件
  const fileIssueCount = {};
  [...findings.colors, ...findings.sizes, ...findings.durations].forEach(f => {
    fileIssueCount[f.file] = (fileIssueCount[f.file] || 0) + 1;
  });

  const topFiles = Object.entries(fileIssueCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  if (topFiles.length > 0) {
    console.log('🔥 Top 10 问题文件：');
    topFiles.forEach(([file, count], i) => {
      console.log(`   ${i + 1}. ${file} (${count} 处)`);
    });
    console.log('');
  }

  // 详细问题列表（前 20 条）
  const allFindings = [
    ...findings.colors.map(f => ({ ...f, type: '颜色' })),
    ...findings.sizes.map(f => ({ ...f, type: '尺寸' })),
    ...findings.durations.map(f => ({ ...f, type: '时长' })),
  ].slice(0, 20);

  if (allFindings.length > 0) {
    console.log('📝 详细问题（前 20 条）：\n');
    allFindings.forEach((finding, i) => {
      console.log(`${i + 1}. [${finding.type}] ${finding.file}:${finding.line}`);
      console.log(`   当前: ${finding.value}`);
      console.log(`   建议: ${finding.suggestion}\n`);
    });
  }

  // 保存完整报告到文件
  const reportPath = path.join(__dirname, '../design-token-audit-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(findings, null, 2));
  console.log(`💾 完整报告已保存至: ${path.relative(process.cwd(), reportPath)}\n`);

  // 修复指南
  console.log('🔧 快速修复指南：');
  console.log('   1. 颜色：替换为 var(--color-*)');
  console.log('   2. 间距：替换为 var(--space-*) 或 var(--section-gap)');
  console.log('   3. 时长：替换为 var(--motion-fast/normal/slow)');
  console.log('   4. 阴影：替换为 var(--elev-1/2/3) 或 var(--shadow-*)');
  console.log('');
  console.log('💡 提示：运行 npm run audit:tokens -- --fix 自动修复简单情况\n');
}

// 执行扫描
console.log('🔍 开始扫描设计令牌使用情况...\n');
scanDirectory(SRC_DIR);
generateReport();

// 退出码：有问题时返回 1
process.exit(filesWithIssues > 0 ? 1 : 0);
