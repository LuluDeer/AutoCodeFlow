#!/usr/bin/env node
/**
 * R34 / F8 platform-logs 配置断言（离线、可重复运行，不依赖 docker/promtail 二进制）。
 *
 * 判据：
 *  A. docker-compose.yml：executor-node / executor-python 的 environment 都是
 *     `LOG_FORMAT: ${LOG_FORMAT:-json}`（默认 json，可用根 .env 覆盖为 text）；
 *     LOG_FORMAT 只允许出现在这两个 executor 服务里。
 *  B. config/monitoring/promtail.yml：docker scrape job 的 pipeline_stages 顶层
 *     只有 match（selector 按 container 正则仅匹配两个 executor），没有全局
 *     json stage（不会误伤 admin-api/nginx/postgres 等非 JSON 日志）。
 *     match 内 json 必须有非空 expressions —— promtail 3.0.0 的 `json: {}` 能过
 *     `-check-syntax`，但启动建 pipeline 时会报 "JMES expression is required"；
 *     level 经 template 小写归一后由 labels 提升为唯一新 label；traceId 只在
 *     json 解析字段里，绝不出现在 labels / structured_metadata（高基数）。
 *  C. apps/executor-node/.env.example：LOG_FORMAT=json（与 compose 默认一致）。
 *
 * 用法：node scripts/platform-logs-config.selftest.mjs [--root <dir>]
 * 退出码：0 全通过；1 任一断言失败。
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argRoot = process.argv.indexOf('--root');
const ROOT = argRoot >= 0 ? resolve(process.argv[argRoot + 1]) : resolve(fileURLToPath(new URL('..', import.meta.url)));

// js-yaml 只在 executor-node 的依赖里（不在仓库根），从该包的解析上下文加载。
const requireFromExecutorNode = createRequire(new URL('../apps/executor-node/package.json', import.meta.url));
const yaml = requireFromExecutorNode('js-yaml');

const failures = [];
const passed = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function check(name, fn) {
  try {
    const detail = fn();
    passed.push(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    failures.push(`FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`);
  }
}

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function hasLogFormat(env) {
  if (!env) return false;
  if (Array.isArray(env)) return env.some((entry) => String(entry).startsWith('LOG_FORMAT='));
  return typeof env === 'object' && Object.prototype.hasOwnProperty.call(env, 'LOG_FORMAT');
}

let compose;
check('docker-compose.yml 可解析', () => {
  compose = yaml.load(read('docker-compose.yml'));
  assert(compose && typeof compose === 'object' && compose.services, '缺 services');
  return `${Object.keys(compose.services).length} 个服务`;
});

for (const serviceName of ['executor-node', 'executor-python']) {
  check(`${serviceName}.environment.LOG_FORMAT 默认 json 插值`, () => {
    const service = compose?.services?.[serviceName];
    assert(service, `缺服务 ${serviceName}`);
    assert(service.environment && !Array.isArray(service.environment), `${serviceName}.environment 不是 map`);
    assert(
      service.environment.LOG_FORMAT === '${LOG_FORMAT:-json}',
      `期望 "\${LOG_FORMAT:-json}"，实际 ${JSON.stringify(service.environment.LOG_FORMAT)}`,
    );
    assert(service.environment.LOG_LEVEL === '${LOG_LEVEL:-info}', 'LOG_LEVEL 既有插值被改动');
    return service.environment.LOG_FORMAT;
  });
}

check('LOG_FORMAT 只出现在两个 executor 服务段', () => {
  const names = Object.entries(compose?.services ?? {})
    .filter(([, service]) => hasLogFormat(service?.environment))
    .map(([name]) => name)
    .sort();
  assert(
    JSON.stringify(names) === JSON.stringify(['executor-node', 'executor-python']),
    `实际：${names.join(', ') || '(无)'}`,
  );
  return names.join(', ');
});

let promtail;
let dockerJob;
check('promtail.yml 可解析且存在 docker scrape job', () => {
  promtail = yaml.load(read('config/monitoring/promtail.yml'));
  dockerJob = (promtail?.scrape_configs ?? []).find((job) => job.job_name === 'docker');
  assert(dockerJob, '未找到 job_name: docker');
  return 'ok';
});

check('promtail 的 container label 来自 docker_sd 容器名（match selector 可用）', () => {
  const relabel = dockerJob?.relabel_configs ?? [];
  const hit = relabel.find(
    (rule) => rule?.target_label === 'container' && JSON.stringify(rule?.source_labels ?? []).includes('__meta_docker_container_name'),
  );
  assert(hit, 'relabel_configs 缺少 __meta_docker_container_name → container');
  return String(hit.regex);
});

let matchStage;
check('pipeline_stages 顶层只有 match，没有全局 json stage', () => {
  const stages = dockerJob?.pipeline_stages ?? [];
  assert(Array.isArray(stages) && stages.length === 1, `顶层 stage 数 ${stages.length}，应为 1（仅 match）`);
  assert(stages[0]?.match, '顶层 stage 不是 match');
  matchStage = stages[0].match;
  return '1 stage = match';
});

let nestedStages;
check('match selector 只命中 executor-node / executor-python 容器', () => {
  nestedStages = matchStage?.stages ?? [];
  assert(Array.isArray(nestedStages) && nestedStages.length > 0, 'match.stages 为空');
  const selector = String(matchStage?.selector ?? '');
  const found = selector.match(/container\s*=~\s*"([^"]+)"/);
  assert(found, `selector 未按 container 正则过滤：${selector}`);
  const re = new RegExp(found[1]);
  for (const hit of ['autocodeflow-executor-node-1', 'autocodeflow-executor-python-1', 'executor-node', 'executor-python']) {
    assert(re.test(hit), `应命中 ${hit}`);
  }
  for (const miss of ['autocodeflow-admin-api-1', 'autocodeflow-nginx-1', 'promtail', 'loki', 'postgres', 'redis', 'executor-desktop']) {
    assert(!re.test(miss), `不应命中 ${miss}`);
  }
  return found[1];
});

check('match 内 json 使用非空 expressions（promtail 3.0.0 不接受 json: {}）', () => {
  const jsonStages = nestedStages.filter((stage) => stage && Object.prototype.hasOwnProperty.call(stage, 'json'));
  assert(jsonStages.length === 1, `match 内 json stage 数 ${jsonStages.length}，应为 1`);
  const cfg = jsonStages[0].json;
  assert(cfg && typeof cfg === 'object', 'json stage 配置不是对象');
  assert(cfg.expressions && typeof cfg.expressions === 'object', 'json stage 缺 expressions（json:{} 在 3.0.0 启动报 JMES expression is required）');
  const keys = Object.keys(cfg.expressions);
  assert(keys.length > 0, 'json.expressions 为空');
  assert(cfg.expressions.level === 'level', `json.expressions.level 应为 level，实际 ${JSON.stringify(cfg.expressions.level)}`);
  assert(cfg.expressions.traceId === 'traceId', 'traceId 应在解析字段 expressions 里');
  assert(cfg.drop_malformed !== true, 'drop_malformed 不得为 true（偶发非 JSON 行应原样透传）');
  return `expressions=${keys.join(',')}`;
});

check('level 经 template 小写归一（WARNING→warn）后被 labels 提升', () => {
  const jsonIndex = nestedStages.findIndex((stage) => stage && Object.prototype.hasOwnProperty.call(stage, 'json'));
  const templateIndex = nestedStages.findIndex((stage) => stage && stage.template);
  const labelsIndex = nestedStages.findIndex((stage) => stage && stage.labels);
  assert(templateIndex >= 0, '缺 template stage');
  assert(labelsIndex >= 0, '缺 labels stage');
  assert(jsonIndex < templateIndex && templateIndex < labelsIndex, 'stage 顺序应为 json → template → labels');

  const template = nestedStages[templateIndex].template;
  assert(template.source === 'level', `template.source 应为 level，实际 ${JSON.stringify(template.source)}`);
  const text = String(template.template ?? '');
  assert(/ToLower/.test(text), 'template 未使用 ToLower 归一化');
  assert(/WARNING/.test(text) && /warn/.test(text), 'template 未把 Python WARNING 折成 warn');

  const labelKeys = Object.keys(nestedStages[labelsIndex].labels ?? {});
  assert(JSON.stringify(labelKeys) === JSON.stringify(['level']), `labels 应只有 level，实际 ${JSON.stringify(labelKeys)}`);
  return text;
});

check('traceId 不是 Loki label（也不在 structured_metadata）', () => {
  const offenders = [];
  const walk = (stages, path) => {
    for (const [i, stage] of (stages ?? []).entries()) {
      if (!stage || typeof stage !== 'object') continue;
      const here = `${path}[${i}]`;
      for (const labels of [stage.labels]) {
        for (const key of Object.keys(labels ?? {})) {
          if (/trace/i.test(key)) offenders.push(`${here}.labels.${key}`);
        }
      }
      for (const key of Object.keys(stage.structured_metadata ?? {})) {
        if (/trace/i.test(key)) offenders.push(`${here}.structured_metadata.${key}`);
      }
      if (stage.match?.stages) walk(stage.match.stages, `${here}.match.stages`);
    }
  };
  walk(dockerJob?.pipeline_stages, 'pipeline_stages');
  assert(offenders.length === 0, `发现高基数 trace label：${offenders.join(', ')}`);
  return 'labels 仅 level';
});

check('.env.example 默认 LOG_FORMAT=json（text 仍可 opt-out）', () => {
  const envExample = read('apps/executor-node/.env.example');
  assert(/^LOG_FORMAT=json\s*$/m.test(envExample), '未找到 LOG_FORMAT=json');
  assert(!/^LOG_FORMAT=text\s*$/m.test(envExample), '仍残留 LOG_FORMAT=text 默认值');
  assert(/opt-out/i.test(envExample), '注释未说明 text 仍可 opt-out');
  return 'LOG_FORMAT=json';
});

for (const line of passed) console.log(line);
for (const line of failures) console.error(line);
console.log(`\nplatform-logs config: ${passed.length} passed, ${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
