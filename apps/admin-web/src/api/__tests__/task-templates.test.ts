import { describe, expect, it, vi } from 'vitest';
import { buildTemplateExportManifest, type TaskTemplate } from '../task-templates';
import { parseTemplateImportText } from '../../utils/templateImport';

vi.mock('../client', () => ({ client: {} }));

function fixture(config: TaskTemplate['config'], isOfficial = false): TaskTemplate {
  return {
    id: 'fixture', key: isOfficial ? 'health_check' : 'Long_Report-1',
    name: 'Fixture name', description: 'Fixture description', config, isOfficial,
    createdAt: '', updatedAt: '',
  };
}

function originalExport(tpl: TaskTemplate) {
  return {
    name: tpl.key, version: '1.0.0', description: tpl.description?.trim() || tpl.name,
    capabilities: [], params: {}, entrypoints: [], config: tpl.config,
  };
}

describe('buildTemplateExportManifest', () => {
  it('restores stored declarations without changing the row or the business config', () => {
    const declaration = Object.freeze({
      version: '2.4.1-rc.1+fixture', capabilities: Object.freeze(['filesystem', 'http']),
      params: Object.freeze({
        mode: Object.freeze({ type: 'string', required: true, title: 'Mode', default: 'declared', options: Object.freeze(['declared', 'other']) }),
        limit: Object.freeze({ type: 'number', default: 0, description: 'Limit' }),
        enabled: Object.freeze({ type: 'boolean', default: false }),
      }),
      entrypoints: Object.freeze(['bin/z.js', 'bin\\a.js', 'bin/z.js', ' ./bin/name with spaces.js ']),
    });
    const business = Object.freeze({
      triggerType: 'manual', entrypoint: 'fixture.js',
      params: Object.freeze({ mode: 'runtime', metadata: Object.freeze({ skillManifest: 'business data' }) }),
    });
    const tpl = Object.freeze(fixture(Object.freeze({ ...business, metadata: Object.freeze({ skillManifest: declaration }) })));
    const original = JSON.stringify(tpl);
    const exported = buildTemplateExportManifest(tpl);
    expect(exported).toEqual({
      ...originalExport(tpl), version: declaration.version, capabilities: declaration.capabilities,
      params: declaration.params, entrypoints: declaration.entrypoints, config: business,
    });
    expect(exported.entrypoints).not.toBe(declaration.entrypoints);
    expect(exported.config).not.toBe(tpl.config);
    expect(JSON.stringify(tpl)).toBe(original);
    expect(parseTemplateImportText(JSON.stringify(exported))).toEqual({ ok: true, payload: exported });
  });

  it('keeps unrelated metadata and does not promote unknown or invalid fields', () => {
    const sibling = Object.freeze({ note: 'unrelated' });
    const tpl = fixture({
      triggerType: 'manual', metadata: Object.freeze({ sibling, skillManifest: {
        version: 'not-a-version', capabilities: ['http', 'http'], entrypoints: ['../must-not-export.md'],
        path: 'not-a-registry-entry', contentHash: 'not-an-anchor',
        params: {
          good: { type: 'boolean', title: 'Good', default: true, extra: 'ignore' },
          badType: { type: 'object' },
          badRequired: { type: 'boolean', required: 'true' },
          badDefault: { type: 'number', default: '1' },
          badOptions: { type: 'string', default: 'x', options: ['y'] },
          nonScalarOptions: { type: 'string', options: [{ value: 'x' }] },
          nonObject: [],
        },
      } }),
    });
    expect(buildTemplateExportManifest(tpl)).toEqual({
      ...originalExport(tpl), params: { good: { type: 'boolean', title: 'Good', default: true } },
      config: { triggerType: 'manual', metadata: { sibling } },
    });
    expect(tpl.config.metadata).toHaveProperty('skillManifest');
  });

  it.each([
    { entrypoints: ['ok.js', ' \t'], reason: 'blank path' },
    { entrypoints: ['ok.js', 'bad\0path.js'], reason: 'NUL' },
    { entrypoints: ['ok.js', '/absolute.js'], reason: 'POSIX absolute path' },
    { entrypoints: ['ok.js', 'C:/absolute.js'], reason: 'drive path with forward slash' },
    { entrypoints: ['ok.js', 'D:\\absolute.js'], reason: 'drive path with backslash' },
    { entrypoints: ['ok.js', 'bin/../bad.js'], reason: 'parent segment with forward slash' },
    { entrypoints: ['ok.js', 'bin\\..\\bad.js'], reason: 'parent segment with backslash' },
    { entrypoints: ['ok.js', 7], reason: 'non-string item' },
    { entrypoints: ['ok.js'].concat(Array<string>(1), 'also-ok.js'), reason: 'array hole' },
    { entrypoints: 'ok.js', reason: 'non-array field' },
  ])('falls back for the entire entrypoints field: $reason', ({ entrypoints }) => {
    const config = { triggerType: 'manual', entrypoint: 'runtime.js' };
    const tpl = fixture({ ...config, metadata: { skillManifest: { entrypoints } } });
    expect(buildTemplateExportManifest(tpl)).toEqual({ ...originalExport(tpl), config });
  });

  it.each([
    { skillManifest: null, version: '1.0.0' },
    { skillManifest: [], version: '1.0.0' },
    { skillManifest: 0, version: '1.0.0' },
    { skillManifest: {}, version: '1.0.0' },
    { skillManifest: { version: '9.8.7', params: [], capabilities: ['unknown'] }, version: '9.8.7' },
  ])(
    'does not copy a malformed declaration wrapper: %j', ({ skillManifest, version }) => {
      const tpl = fixture({ triggerType: 'manual', metadata: { skillManifest } });
      expect(buildTemplateExportManifest(tpl)).toEqual({
        ...originalExport(tpl), version,
        config: { triggerType: 'manual' },
      });
    },
  );

  it('does not read an inherited marker or strip unrelated and non-object metadata', () => {
    const inherited = Object.create({ skillManifest: { version: '2.0.0', entrypoints: ['ignored.js'] } }) as unknown;
    for (const metadata of [inherited, null, [], { note: 'leave intact' }]) {
      const tpl = fixture({ triggerType: 'manual', metadata });
      expect(buildTemplateExportManifest(tpl)).toEqual(originalExport(tpl));
      expect(buildTemplateExportManifest(tpl).config).toBe(tpl.config);
    }
  });

  it('does not export an inherited entrypoints field from a declaration', () => {
    const skillManifest = Object.create({ entrypoints: ['ignored.js'] }) as unknown;
    const config = { triggerType: 'manual', entrypoint: 'runtime.js' };
    const tpl = fixture({ ...config, metadata: { skillManifest } });
    expect(buildTemplateExportManifest(tpl)).toEqual({ ...originalExport(tpl), config });
  });

  it('projects parameter names as ordinary JSON keys', () => {
    const params = JSON.parse('{"__proto__":{"type":"string"},"constructor":{"type":"boolean"}}') as unknown;
    const tpl = fixture({ triggerType: 'manual', metadata: { skillManifest: { params } } });
    const exported = buildTemplateExportManifest(tpl);
    expect(Object.getPrototypeOf(exported.params as object)).toBe(Object.prototype);
    expect(JSON.stringify(exported.params)).toBe(JSON.stringify(params));
  });

  it('preserves prior output byte-for-byte for no-marker and official rows', () => {
    const metadata = { skillManifest: { version: '5.6.7', capabilities: ['http'], params: {}, entrypoints: ['ignored.js'] } };
    const rows = [
      fixture({ triggerType: 'manual', entrypoint: 'legacy-runtime.js', params: { limit: 0 } }),
      fixture({ triggerType: 'manual' }, true),
      fixture({ triggerType: 'manual', metadata }, true),
    ];
    for (const tpl of rows) {
      const exported = buildTemplateExportManifest(tpl);
      expect(JSON.stringify(exported)).toBe(JSON.stringify(originalExport(tpl)));
      expect(exported.config).toBe(tpl.config);
    }
  });
});
