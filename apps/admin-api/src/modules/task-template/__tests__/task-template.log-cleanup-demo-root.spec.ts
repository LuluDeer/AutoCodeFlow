/**
 * F1（P2）：`log_cleanup` 演示目录（demoRoot）被符号链接劫持 ⇒ 越界删除。
 *
 * ## 缺陷
 * 脚本把 `deleteRoot` 取自 `fs.realpathSync(demoRoot)`。若 `$TMPDIR/acf-demo-logs`
 * 本身是指向别处（victim）的符号链接，realpath 直接变成 victim ⇒
 * `isInside(deleteRoot, realAbs)` 恒真 ⇒ 删除分支把 victim 里的文件当成「演示
 * 文件」删光；`seedDemoFiles()` 还会先往 victim 写两个 demo 文件（写面不受
 * `dryRun` 约束）。
 *
 * ## 本 spec 的口径（真跑，不 mock）
 * 把 glueSource 原样写到临时工作目录，用**独立 TMPDIR** 起真子进程，让
 * `os.tmpdir()` 指向预置了软链的假 tmpdir，然后断言三件事：
 *   ① victim 内的文件一个都没删；
 *   ② victim 内没有被写入 demo 文件（写面同样被拦住）；
 *   ③ 脚本给出可读的拒绝信息且非零退出。
 * 另加一条**防过度封堵**的用例：TMPDIR 自身是软链（合法形态）时脚本必须照常工作，
 * 证明新判据没有把正常部署形态一起拒掉。
 */
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { OFFICIAL_TASK_TEMPLATES } from "../task-template.constants";

jest.setTimeout(30_000);

const OLD = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

function glueSource(): string {
  const t = OFFICIAL_TASK_TEMPLATES.find((x) => x.key === "log_cleanup");
  const source = t?.config?.glueSource;
  if (typeof source !== "string" || source.trim() === "") {
    throw new Error("log_cleanup has no glueSource");
  }
  return source;
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一个 30 天前的文件（确保落在默认 7 天阈值之外）。 */
function writeOldFile(dir: string, name: string, body = "KEEP\n"): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  fs.utimesSync(file, OLD, OLD);
  return file;
}

interface GlueRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** 用指定 TMPDIR 起真子进程跑 glue（cwd=工作目录，参数走 AUTOFLOW_*）。 */
function runGlueWithTmpDir(
  tmpDir: string,
  params: Record<string, unknown>,
): GlueRun {
  const work = makeTempDir("acf-f1-work-");
  const file = path.join(work, "glue_script.js");
  fs.writeFileSync(file, glueSource(), "utf8");
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("AUTOFLOW_")) delete env[key];
  }
  env.TMPDIR = tmpDir;
  env.AUTOFLOW_PARAMS_JSON = JSON.stringify(params);
  const res = spawnSync(process.execPath, [file], {
    cwd: work,
    env,
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: String(res.stdout ?? ""),
    stderr: String(res.stderr ?? ""),
  };
}

describe("F1：log_cleanup 的 demoRoot 被符号链接劫持时必须整体拒绝", () => {
  it("demoRoot 是指向 victim 的软链 ⇒ victim 零删除、零写入，并给出可读拒绝信息", () => {
    if (process.platform === "win32") return; // 建目录软链在 Windows 需额外权限
    const base = makeTempDir("acf-f1-");
    const fakeTmp = path.join(base, "tmp");
    const victim = path.join(base, "victim");
    fs.mkdirSync(fakeTmp);
    fs.mkdirSync(victim);
    const victimFiles = ["important.txt", "notes.md", "data.bin"].map((n) =>
      writeOldFile(victim, n),
    );
    // 关键预置：$TMPDIR/acf-demo-logs -> victim
    const demoLink = path.join(fakeTmp, "acf-demo-logs");
    fs.symlinkSync(victim, demoLink, "dir");
    // 前置断言：确认这正是「realpath(demoRoot) === victim」的形态
    expect(fs.lstatSync(demoLink).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(demoLink)).toBe(fs.realpathSync(victim));

    const res = runGlueWithTmpDir(fakeTmp, { dryRun: false });

    // ③ 可读的拒绝信息 + 非零退出
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("拒绝使用被符号链接的演示目录");
    expect(res.stderr).toContain("acf-demo-logs");
    // ① victim 内文件一个都没删
    for (const f of victimFiles) {
      expect(fs.existsSync(f)).toBe(true);
    }
    expect(fs.readdirSync(victim).sort()).toEqual(
      ["data.bin", "important.txt", "notes.md"].sort(),
    );
    // ② victim 内没有被写入 demo 文件（写面也被拦住）
    const demoSeeds = fs
      .readdirSync(victim)
      .filter((n) => n === "demo-app.log" || n === "demo-worker.log");
    expect(demoSeeds).toEqual([]);
    // 拒绝发生在扫描之前：不应出现过期清单或删除统计
    expect(res.stdout).not.toContain("expired=");
    expect(res.stdout).not.toContain("deleted=");
  });

  it("demoRoot 被普通文件占用（非目录）⇒ 同样拒绝，不静默降级", () => {
    const base = makeTempDir("acf-f1-file-");
    const fakeTmp = path.join(base, "tmp");
    fs.mkdirSync(fakeTmp);
    fs.writeFileSync(path.join(fakeTmp, "acf-demo-logs"), "not a dir\n");

    const res = runGlueWithTmpDir(fakeTmp, { dryRun: false });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("演示目录路径被非目录占用");
  });

  it("防过度封堵：TMPDIR 自身是软链（合法形态）时脚本照常工作", () => {
    if (process.platform === "win32") return;
    const base = makeTempDir("acf-f1-ok-");
    const realTmp = path.join(base, "real-tmp");
    const linkTmp = path.join(base, "link-tmp");
    fs.mkdirSync(realTmp);
    fs.symlinkSync(realTmp, linkTmp, "dir");

    // demoRoot = link-tmp/acf-demo-logs，realpath 后 = real-tmp/acf-demo-logs，
    // 与 join(realpath(tmpdir),'acf-demo-logs') 相等 ⇒ 放行。
    const res = runGlueWithTmpDir(linkTmp, { dryRun: false });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain("deleted=2"); // seedDemoFiles 的两个 demo 文件
    // 真实建出来的仍是 tmpdir 下的 acf-demo-logs，且不在任何软链目标之外。
    const demoRoot = path.join(realTmp, "acf-demo-logs");
    expect(fs.lstatSync(demoRoot).isDirectory()).toBe(true);
    expect(fs.lstatSync(demoRoot).isSymbolicLink()).toBe(false);
  });
});
