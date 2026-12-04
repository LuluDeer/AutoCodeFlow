import { describe, expect, it } from 'vitest';
import { formatPackageBytes, shortUploader } from '../pages/executor-packages/package-meta';

describe('执行器包展示工具', () => {
  it('字节格式化：B/KB/MB 与空值', () => {
    expect(formatPackageBytes(undefined)).toBe('—');
    expect(formatPackageBytes(0)).toBe('—');
    expect(formatPackageBytes(512)).toBe('512 B');
    expect(formatPackageBytes(1536)).toBe('1.5 KB');
    expect(formatPackageBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  });

  it('上传者：agent:sop 前缀截 8 位，普通用户名原样', () => {
    expect(shortUploader('agent:sop:98c5a61a-0000-4000-8000-000000000001')).toBe('agent:sop:98c5a61a');
    expect(shortUploader('admin')).toBe('admin');
    expect(shortUploader('')).toBe('');
  });
});
