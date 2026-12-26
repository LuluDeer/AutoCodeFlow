import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const readCss = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// The token sheet contains flat :root and dark blocks, including a second pair for V5.
// Merge the active declarations before resolving aliases, just as on the html element.
const root = new Map<string, string>();
const dark = new Map<string, string>();
for (const [, selector, body] of readCss('styles/acf-tokens.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const values = selector.trim() === ':root' ? root : selector.includes("html[data-theme='dark']") ? dark : null;
  if (!values) continue;
  for (const [, key, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) values.set(key, value.trim());
}

export function themeColor(mode: 'light' | 'dark', name: string): string {
  const seen = new Set<string>();
  while (!seen.has(name)) {
    seen.add(name);
    const value = (mode === 'dark' ? dark.get(name) : undefined) ?? root.get(name);
    if (value && /^#[\da-f]{6}$/i.test(value)) return value.toLowerCase();
    const alias = value && /^var\((--[\w-]+)\)$/.exec(value);
    if (!alias) throw new Error(`${mode}: expected a hex color or alias for ${name}, got ${value}`);
    name = alias[1];
  }
  throw new Error(`${mode}: cyclic color alias ${name}`);
}

function luminance(hex: string) {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error(`Invalid color: ${hex}`);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
