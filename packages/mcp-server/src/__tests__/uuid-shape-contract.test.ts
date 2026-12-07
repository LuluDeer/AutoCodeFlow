/**
 * 跨包 UUID 形状契约（R14/R15 后续）：MCP `UUID_SHAPE` 必须与后端
 * `@IsUuidShape` 的正则逐字同口径。
 *
 * 为什么要这条：默认项目 `00000000-0000-0000-0000-000000000001` 的 version 位
 * 是 0，MCP 曾用 `z.string().uuid()` 拒绝它；反之若任一包的单份正则漂移，都会
 * 产生「MCP 放行/后端拒绝」或「MCP 拒绝/后端放行」的静默错配。两份正则分别在
 * `packages/mcp-server` 与 `apps/admin-api`，不能 import，故用源码文本契约把
 * 它们钉死在同一个字符集与探针表上。
 *
 * 反证：把 MCP 的 `UUID_SHAPE` 改掉一个字符 → 本文件立即红；后端正则改宽/改窄
 * 同理。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UUID_SHAPE } from '../tools/shared';

const BACKEND_DECORATOR = resolve(
  __dirname,
  '../../../../apps/admin-api/src/common/decorators/is-uuid-shape.decorator.ts',
);

function backendPattern(): RegExp {
  const source = readFileSync(BACKEND_DECORATOR, "utf8");
  const match = source.match(/const UUID_SHAPE\s*=\s*(\/[^;]+\/);/s);
  if (!match) throw new Error('后端 is-uuid-shape.decorator.ts 的 UUID_SHAPE 正则没有解析到');
  return new RegExp(match[1].slice(1, -1));
}

describe('MCP UUID_SHAPE ↔ 后端 @IsUuidShape 跨包契约', () => {
  it('两处正则字面量逐字相同', () => {
    const source = readFileSync(BACKEND_DECORATOR, "utf8");
    const match = source.match(/const UUID_SHAPE\s*=\s*(\/[^;]+\/);/s);
    expect(match?.[1]).toBe(String(UUID_SHAPE));
  });

  it('默认项目 / nil / v4 / v7 / variant 非 8-9ab 的探针两处结论一致', () => {
    const backend = backendPattern();
    const cases = [
      ['00000000-0000-0000-0000-000000000001', true],
      ['00000000-0000-0000-0000-000000000000', true],
      ['aaaa0000-0000-4000-8000-000000000002', true],
      ['aaaa0000-0000-7000-8000-000000000002', true],
      ['aaaa0000-0000-4000-0000-000000000002', true],
      ['../etc/passwd', false],
      ['urn:uuid:00000000-0000-0000-0000-000000000001', false],
      ['{00000000-0000-0000-0000-000000000001}', false],
      ['', false],
      ['abc', false],
    ] as const;
    for (const [id, expected] of cases) {
      expect(UUID_SHAPE.test(id), `MCP: ${id}`).toBe(expected);
      expect(backend.test(id), `backend: ${id}`).toBe(expected);
    }
  });
});
