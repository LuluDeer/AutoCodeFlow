/**
 * 反证：执行记录页码上限与后端 `PageQueryDto.page @Max(10000)` 对齐。
 *
 * 旧实现 `execMaxPage = ceil(total/20)` 无上界：total > 200,000 时末页会越过
 * 10000，钳位反而把越界页码写回 state，下一次请求吃 400。这里钉住三处入口
 * （深链解析 / 越界钳位 / total 推导末页）都封顶 10000。
 */
import { describe, expect, it } from 'vitest';
import {
  clampExecPage,
  EXEC_PAGE_SIZE,
  parseExecPage,
} from '../pages/task-detail/exec-page-clamp';
import { MAX_PAGE_NUMBER } from '../utils/pageSize';

describe('exec-page-clamp 页码上限', () => {
  it('深链 ?page=99999 解析到 10000，非法值回落 1', () => {
    expect(parseExecPage('?page=99999')).toBe(10000);
    expect(parseExecPage('?page=5')).toBe(5);
    expect(parseExecPage('?page=0')).toBe(1);
    expect(parseExecPage('?page=abc')).toBe(1);
    expect(parseExecPage('')).toBe(1);
  });

  it('total 远超 200000 时末页封顶 10000，不再产生越界页', () => {
    const total = EXEC_PAGE_SIZE * 200_000; // 400 万条 → 20 万页
    expect(MAX_PAGE_NUMBER).toBe(10000);
    expect(clampExecPage(99999, total)).toBe(10000);
    expect(clampExecPage(5, total)).toBe(5);
  });

  it('既有越界钳位语义保持不变', () => {
    expect(clampExecPage(5, 40)).toBe(2);
    expect(clampExecPage(1, 40)).toBe(1);
    expect(clampExecPage(5, 0)).toBe(1);
  });
});
