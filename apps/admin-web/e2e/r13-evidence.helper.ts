/**
 * R13 干预验收证据夹具（从 spec 抽出以守住单文件体量上限）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 证据/响应形状逐点不同，宽松 JSON 面是刻意的 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, type Response } from '@playwright/test';

export type Json = Record<string, any>;

export interface AssertionRecord {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: Json;
  at: string;
}

export interface Evidence {
  file: string;
  path: string;
  url: string;
  apiUrl: string;
  webUrl: string;
  database: string;
  browser: string;
  startedAt: string;
  finishedAt?: string;
  assertions: AssertionRecord[];
  /** 点击序列：每次真实用户点击/填写的顺序记录（目标 testid 或动作）。 */
  clickSequence: Json[];
  /** 关键业务 API 的状态（method/url/status）。 */
  apiStatus: Json[];
  /** 直连真 PG 的断言原文与回读行。 */
  dbAssertions: Json[];
  screenshots: string[];
  gaps: string[];
}

export function mkdir(runDir: string): void {
  mkdirSync(runDir, { recursive: true });
}

export function writeJson(runDir: string, name: string, value: unknown): void {
  mkdir(runDir);
  writeFileSync(join(runDir, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function push(ev: Evidence, name: string, status: 'PASS' | 'FAIL', detail: Json): void {
  ev.assertions.push({ name, status, detail, at: new Date().toISOString() });
}

export function record(ev: Evidence, name: string, ok: boolean, detail: Json = {}): void {
  push(ev, name, ok ? 'PASS' : 'FAIL', detail);
  expect(ok, `${name}；evidence=${JSON.stringify(detail)}`).toBe(true);
}

export function fail(ev: Evidence, name: string, detail: Json): void {
  push(ev, name, 'FAIL', detail);
}

export function noteApi(ev: Evidence, name: string, response: Response): void {
  ev.apiStatus.push({
    name,
    method: response.request().method(),
    url: response.url(),
    status: response.status(),
    at: new Date().toISOString(),
  });
}

export function noteClick(ev: Evidence, name: string, detail: Json = {}): void {
  ev.clickSequence.push({
    seq: ev.clickSequence.length + 1,
    name,
    at: new Date().toISOString(),
    ...detail,
  });
}

/** 阶段标记：打到 stdout（run log 里按时间顺序可见），定位卡点用。 */
export function mark(message: string): void {
  console.log(`[r13 ${new Date().toISOString()}] ${message}`);
}

export async function shot(runDir: string, page: Page, ev: Evidence, name: string): Promise<void> {
  mkdir(runDir);
  const file = join(runDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}
