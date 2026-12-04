import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  parsePageSize,
} from '../pageSize';

describe('parsePageSize', () => {
  it('导出与后端 PageQueryDto 对齐的默认值/上限', () => {
    expect(DEFAULT_PAGE_SIZE).toBe(20);
    expect(MAX_PAGE_SIZE).toBe(100);
  });

  it('非法输入一律回落默认 20', () => {
    expect(parsePageSize(undefined)).toBe(20);
    expect(parsePageSize(null)).toBe(20);
    expect(parsePageSize('')).toBe(20);
    expect(parsePageSize('abc')).toBe(20);
    expect(parsePageSize(0)).toBe(20);
    expect(parsePageSize(-1)).toBe(20);
    expect(parsePageSize(101)).toBe(20);
    expect(parsePageSize('999')).toBe(20);
    expect(parsePageSize('20.5')).toBe(20);
    expect(parsePageSize(Infinity)).toBe(20);
    expect(parsePageSize(NaN)).toBe(20);
  });

  it('合法整数原样返回', () => {
    expect(parsePageSize(1)).toBe(1);
    expect(parsePageSize(20)).toBe(20);
    expect(parsePageSize(100)).toBe(100);
  });

  it('数字字符串按 Number 语义解析，合法范围内原样返回', () => {
    expect(parsePageSize('1')).toBe(1);
    expect(parsePageSize('20')).toBe(20);
    expect(parsePageSize('100')).toBe(100);
  });

  it('自定义合法 fallback 生效', () => {
    expect(parsePageSize('abc', 50)).toBe(50);
    expect(parsePageSize(undefined, 1)).toBe(1);
    expect(parsePageSize('999', 100)).toBe(100);
  });

  it('fallback 自身非法时回落 DEFAULT_PAGE_SIZE', () => {
    expect(parsePageSize('abc', 0)).toBe(20);
    expect(parsePageSize('abc', -1)).toBe(20);
    expect(parsePageSize('abc', 101)).toBe(20);
    expect(parsePageSize('abc', 20.5)).toBe(20);
    expect(parsePageSize('abc', Infinity)).toBe(20);
    expect(parsePageSize('abc', NaN)).toBe(20);
  });

  it('合法 raw 优先于非法 fallback', () => {
    expect(parsePageSize(50, 101)).toBe(50);
    expect(parsePageSize('100', NaN)).toBe(100);
  });
});
