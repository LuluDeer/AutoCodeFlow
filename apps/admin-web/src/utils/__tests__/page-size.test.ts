import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_NUMBER,
  MAX_PAGE_SIZE,
  parsePage,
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

describe('parsePage', () => {
  it('导出与后端 PageQueryDto 对齐的页码上限', () => {
    expect(MAX_PAGE_NUMBER).toBe(10000);
  });

  it('反证：越界正整数钳到 10000（不发 >10000 的请求）', () => {
    expect(parsePage('99999')).toBe(10000);
    expect(parsePage(99999)).toBe(10000);
    expect(parsePage(10001)).toBe(10000);
    expect(parsePage('10000')).toBe(10000);
  });

  it('反证：0 / 负数 / 非整数 / 非数字一律回落 1', () => {
    expect(parsePage('0')).toBe(1);
    expect(parsePage(0)).toBe(1);
    expect(parsePage('-1')).toBe(1);
    expect(parsePage('abc')).toBe(1);
    expect(parsePage(undefined)).toBe(1);
    expect(parsePage(null)).toBe(1);
    expect(parsePage('')).toBe(1);
    expect(parsePage('20.5')).toBe(1);
    expect(parsePage(Infinity)).toBe(1);
    expect(parsePage(NaN)).toBe(1);
  });

  it('合法整数原样返回', () => {
    expect(parsePage(1)).toBe(1);
    expect(parsePage('1')).toBe(1);
    expect(parsePage('20')).toBe(20);
    expect(parsePage('9999')).toBe(9999);
  });

  it('自定义 max 生效；非法 max 回落 10000', () => {
    expect(parsePage('99999', { max: 5 })).toBe(5);
    expect(parsePage('4', { max: 5 })).toBe(4);
    expect(parsePage('99999', { max: 0 })).toBe(10000);
    expect(parsePage('99999', { max: NaN })).toBe(10000);
    expect(parsePage('99999', { max: 2.5 })).toBe(10000);
  });
});
