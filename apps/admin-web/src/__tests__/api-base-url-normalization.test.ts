/**
 * 回归：Windows runner 上 VITE_API_URL_INTERNAL=/api 可能被 Git Bash/MSYS
 * 改写成 C:/.../api，axios xhr adapter 抛 "Unsupported protocol c:"，
 * 登录请求根本不发出（run 47324810190）。
 */
import { describe, it, expect } from 'vitest';
import { normalizeApiBaseUrl } from '../api/client';

describe('normalizeApiBaseUrl — Windows 盘符 env 兜底', () => {
  it('把 C:/... 盘符 URL 回退到安全值', () => {
    expect(normalizeApiBaseUrl('C:/Program Files/Git/api', '/api')).toBe('/api');
    expect(normalizeApiBaseUrl('c:\\tmp\\api', '/api')).toBe('/api');
  });

  it('保留站内相对路径', () => {
    expect(normalizeApiBaseUrl('/api', '/api')).toBe('/api');
  });

  it('保留 http(s) 绝对 URL', () => {
    expect(normalizeApiBaseUrl('http://127.0.0.1:3105', '/api')).toBe('http://127.0.0.1:3105');
    expect(normalizeApiBaseUrl('https://example.invalid/api', '/api')).toBe('https://example.invalid/api');
  });

  it('其它协议与空值回退', () => {
    expect(normalizeApiBaseUrl('ftp://x/api', '/api')).toBe('/api');
    expect(normalizeApiBaseUrl('', '/api')).toBe('/api');
    expect(normalizeApiBaseUrl('C:/x', '')).toBe('');
  });
});
