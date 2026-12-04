import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * log_cleanup 官方模板的 realpath 修复（data-only，沿用 1790000000060 的覆盖式风格）。
 *
 * ## 为什么是新增迁移，而不是改 1790000000060
 *
 * 1790000000060 是**冻结快照**（它自己的头注与 task-template.constants.ts:33-35 的
 * 「parity spec 允许后续迁移覆盖 config」都写明了这条口径）：已升级的库不会重放
 * 历史迁移，改它只会让老库与新库分叉。修复因此以新迁移按 key + isOfficial 幂等
 * 覆盖 log_cleanup 的 config，老库新库都走到同一形态。
 *
 * ## 修的是什么（macOS 上 /var 与 /private/var 是同一目录）
 *
 * 0060 的内联脚本用 `fs.realpathSync(demoRoot)` 得到 `/private/var/...` 作为删除
 * 根（deleteRoot），但删除判定比较的 `path.resolve(targetDir, name)` 仍是词法
 * `/var/...`，于是 `isInside(deleteRoot, abs)` 在 macOS 上恒 false ⇒
 * params.dryRun=false 也一个文件都不删（日志打印 refused to delete）。同理，
 * 「拒绝对 cwd / home / / 做清理」的闸门只比词法路径，传 cwd 的 realpath 等价
 * 形态即可绕过。修复后：两侧统一 realpath 归一再做前缀/相等判定。
 *
 * 软链越界拒绝语义**不变**：
 * - params.dir 是目录软链且 realpath 后落在演示目录之外 ⇒ 删除分支整体
 *   `delete skipped`（该判定在 0060 已有，保留）；
 * - 目录内的文件级软链仍被 lstat 跳过（不跟随）；
 * - 删除前再对 `fs.realpathSync(abs)` 做一次前缀校验（直接子文件 + 仍在 deleteRoot
 *   之下），realpath 失败（列目录后到删除前被移走/替换）则跳过不删。
 *
 * ## 变更范围（刻意最小化）
 *
 * - 只 UPDATE `key = 'log_cleanup'` 且 `"isOfficial" = true` 一行的 `config`；
 * - 不动 description（用户可见文案未变）、key/name/category（定位不变）与
 *   updatedAt（数据校准不是用户编辑，与 0060 的取舍一致）。
 *
 * ## 幂等与回滚
 *
 * 幂等：SET 是固定字面量、WHERE 由 key + isOfficial 命中，重放逐字节相同；空表
 * 只是 0 行受影响。本迁移 data-only（无 DDL），表由 1789800000000 创建。
 *
 * down：把 config 恢复成 0060 up 写下的旧 log_cleanup 快照（逐字复制，含词法 abs
 * 的缺陷版脚本），同样按 key + isOfficial 幂等回写。
 *
 * ## 值来源与 SQL 字符串口径
 *
 * config 字面量是 task-template.constants.ts 中 LOG_CLEANUP_GLUE 的**逐字快照**
 * （迁移不 import 应用常量，保持不可变），由 task-template.migration.spec.ts 的
 * parity 断言钉住。JSON 里的单引号按 SQL 规则转义为 ''；反斜杠按 PostgreSQL
 * **标准字符串**处理（standard_conforming_strings=on，9.1+ 默认），JSON 的换行
 * 转义序列原样交给 jsonb 解析器。
 */
export class FixOfficialLogCleanupRealpath1790000000205 implements MigrationInterface {
  name = "FixOfficialLogCleanupRealpath1790000000205";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 内联脚本全文（realpath 归一版）。JSON 里的单引号已按 SQL 规则转义为 ''。
    await queryRunner.query(String.raw`
      UPDATE "task_templates" AS t
      SET "config" = v."config"
      FROM (VALUES
        ('log_cleanup',
         '{"triggerType":"cron","cronExpression":"30 3 * * *","runtime":"node","glueLanguage":"javascript","glueSource":"''use strict'';\n// AutoCodeFlow official template: log_cleanup (dry-run by default; demo dir only).\nconst fs = require(''fs'');\nconst os = require(''os'');\nconst path = require(''path'');\nconst DAY_MS = 24 * 60 * 60 * 1000;\n\nfunction readParams() {\n  const raw = process.env.AUTOFLOW_PARAMS_JSON;\n  if (!raw) return {};\n  try {\n    const parsed = JSON.parse(raw);\n    return parsed && typeof parsed === ''object'' && !Array.isArray(parsed) ? parsed : {};\n  } catch (err) {\n    console.error(''[log_cleanup] AUTOFLOW_PARAMS_JSON is not valid JSON: '' + err.message);\n    return {};\n  }\n}\n\nfunction isInside(root, target) {\n  return target === root || target.indexOf(root + path.sep) === 0;\n}\n\nfunction asAgeDays(value, fallback) {\n  if (value === undefined || value === null || value === '''') return fallback;\n  const parsed = Number(value);\n  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;\n}\n\n// 路径归一：macOS 的 /var/... 与 /private/var/... 是同一目录，只比词法路径会把\n// 「同一目录」判成「目录外」。凡是做前缀/相等判定前，两侧都过一遍 realpath。\nfunction realpathOr(target) {\n  try {\n    return fs.realpathSync(target);\n  } catch (err) {\n    return target;\n  }\n}\n\nconst params = readParams();\nfunction paramValue(name) {\n  if (Object.prototype.hasOwnProperty.call(params, name)) return params[name];\n  // AUTOFLOW_<KEY> 通道（键名大写；字符串为裸值）。两条通道都支持，脚本在\n  // 老执行器（只注入逐键通道）与新执行器（额外注入 JSON）上都能跑。\n  return process.env[''AUTOFLOW_'' + name.toUpperCase()];\n}\n\nconst demoRoot = path.resolve(os.tmpdir(), ''acf-demo-logs'');\n\n// 演示目录自身的完整性校验。**这是删除判定的根**：下面的删除分支用\n// realpath(demoRoot) 做前缀根，若 demoRoot 本身是指向别处的符号链接，realpath 会\n// 直接变成软链目标 ⇒ isInside 恒真 ⇒ 演示目录之外的文件被当成「演示文件」删掉\n// （而且 seedDemoFiles 会先往目标目录写两个 demo 文件）。\n// 双判据（缺一不可）：\n//   ① 存在时 lstat 必须不是软链——直接拒绝，报错信息最直白；\n//   ② realpath(demoRoot) 必须等于 join(realpath(tmpdir), ''acf-demo-logs'')——\n//      这条连「tmpdir 自身是软链」的形态一起覆盖；同时它正是 macOS 上\n//      /var → /private/var 的放行依据（两侧都 realpath 后自然相等）。\n// 不存在则放行：随后由 mkdirSync 以**真目录**建立。\n// 这里选择**抛错**而不是 delete skipped：seedDemoFiles 的写面不受 dryRun 约束，\n// 只跳过删除仍然会污染目标目录，必须整体拒绝。\nfunction assertDemoRootIsReal() {\n  let stat;\n  try {\n    stat = fs.lstatSync(demoRoot);\n  } catch (err) {\n    return; // 尚不存在：后面 mkdirSync 建出来的是真目录。\n  }\n  if (stat.isSymbolicLink()) {\n    throw new Error(''拒绝使用被符号链接的演示目录：'' + demoRoot + '' -> '' + realpathOr(demoRoot));\n  }\n  if (!stat.isDirectory()) {\n    throw new Error(''演示目录路径被非目录占用：'' + demoRoot);\n  }\n  const expected = path.join(realpathOr(os.tmpdir()), ''acf-demo-logs'');\n  const actual = realpathOr(demoRoot);\n  if (actual !== expected) {\n    throw new Error(''演示目录解析后不是 tmpdir 下的 acf-demo-logs：'' + demoRoot + '' -> '' + actual + ''（期望 '' + expected + ''）'');\n  }\n}\nassertDemoRootIsReal();\n\nconst dirParam = paramValue(''dir'');\nconst dirValue = typeof dirParam === ''string'' ? dirParam.trim() : '''';\nconst targetDir = path.resolve(dirValue || demoRoot);\nconst maxAgeDays = asAgeDays(paramValue(''maxAgeDays''), 7);\n// 默认 dry-run。显式 false（布尔，或经 env/UI 传递时的字符串 \"false\"）才删除。\nconst dryRunParam = paramValue(''dryRun'');\nconst deleteEnabled = dryRunParam === false || dryRunParam === ''false'';\n\n// 高危根目录直接拒绝：宁可任务失败，也不在 /、home、cwd 上做任何扫描/删除。\n// 两侧都按 realpath 归一后再比：Node 的 process.cwd() 在 macOS 上已是 /private/var/...，\n// 而 params.dir 常写成 /var/...（os.tmpdir 形态），只比词法路径会让等价真实路径绕过闸门。\nconst protectedDirs = [\n  path.parse(targetDir).root,\n  path.resolve(os.homedir()),\n  path.resolve(process.cwd()),\n];\nconst protectedResolved = [];\nfunction addProtectedDir(dir) {\n  if (protectedResolved.indexOf(dir) !== -1) return;\n  protectedResolved.push(dir);\n  const resolved = realpathOr(dir);\n  if (protectedResolved.indexOf(resolved) === -1) protectedResolved.push(resolved);\n}\nfor (let i = 0; i < protectedDirs.length; i += 1) {\n  addProtectedDir(protectedDirs[i]);\n}\nconst targetCandidates = [targetDir];\nconst resolvedTargetDir = realpathOr(targetDir);\nif (targetCandidates.indexOf(resolvedTargetDir) === -1) {\n  targetCandidates.push(resolvedTargetDir);\n}\n\nlet hitsProtected = false;\nfor (let i = 0; i < targetCandidates.length; i += 1) {\n  if (protectedResolved.indexOf(targetCandidates[i]) !== -1) hitsProtected = true;\n}\nif (hitsProtected) {\n  throw new Error(''拒绝操作受保护目录：'' + targetDir);\n}\n\nfunction seedDemoFiles() {\n  fs.mkdirSync(demoRoot, { recursive: true });\n  const seeds = [''demo-app.log'', ''demo-worker.log''];\n  for (let i = 0; i < seeds.length; i += 1) {\n    const file = path.join(demoRoot, seeds[i]);\n    if (fs.existsSync(file)) continue;\n    fs.writeFileSync(file, ''AutoCodeFlow demo log line '' + (i + 1) + ''\\n'', ''utf8'');\n    // 回拨 mtime 到 30 天前，让默认 7 天阈值下有「过期文件」可列（内容仍确定）。\n    const old = new Date(Date.now() - 30 * DAY_MS);\n    fs.utimesSync(file, old, old);\n  }\n}\n\nif (targetDir === demoRoot) {\n  seedDemoFiles();\n} else if (!fs.existsSync(targetDir)) {\n  if (!isInside(demoRoot, targetDir)) {\n    throw new Error(''params.dir 不存在且位于 demo 目录之外：'' + targetDir);\n  }\n  fs.mkdirSync(targetDir, { recursive: true });\n}\n\n// 目录级软链防护：params.dir 若是指向演示目录之外的符号链接，词法前缀检查会\n// 被骗过（lstat 只能挡文件级软链）。realpath 后再判定，删除分支据此整体拒绝。\nlet deleteRoot = demoRoot;\nlet deleteTarget = targetDir;\ntry {\n  deleteRoot = fs.realpathSync(demoRoot);\n  deleteTarget = fs.realpathSync(targetDir);\n} catch (err) {\n  // 演示目录尚未建立等：保留词法路径，删除仍受下面的前缀检查约束。\n  deleteRoot = demoRoot;\n  deleteTarget = targetDir;\n}\n\nlet entries;\ntry {\n  entries = fs.readdirSync(targetDir);\n} catch (err) {\n  throw new Error(''无法读取 params.dir='' + targetDir + '': '' + err.message);\n}\n\nconst cutoff = Date.now() - maxAgeDays * DAY_MS;\nconst expired = [];\nfor (const name of entries.sort()) {\n  if (expired.length >= 100) break;\n  const abs = path.resolve(targetDir, name);\n  let stat;\n  try {\n    stat = fs.lstatSync(abs);\n  } catch (err) {\n    continue;\n  }\n  // 跳过目录与符号链接：链接可能指向演示目录之外，绝不跟随。\n  if (!stat.isFile()) continue;\n  if (stat.mtimeMs >= cutoff) continue;\n  expired.push({ name: name, path: abs, size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() });\n}\n\nconsole.log(''[log_cleanup] targetDir='' + targetDir);\nconsole.log(''[log_cleanup] maxAgeDays='' + maxAgeDays + '' expired='' + expired.length + '' dryRun='' + !deleteEnabled);\nfor (const item of expired) {\n  console.log(''[log_cleanup] expired '' + item.name + '' size='' + item.size + '' mtime='' + item.mtime);\n}\n\nif (!deleteEnabled) {\n  console.log(''[log_cleanup] dry-run: no file was deleted (set params.dryRun=false to delete)'');\n} else if (!isInside(deleteRoot, deleteTarget)) {\n  console.log(''[log_cleanup] delete skipped: targetDir resolves outside the demo directory '' + demoRoot);\n} else {\n  let deleted = 0;\n  for (const item of expired) {\n    const abs = path.resolve(targetDir, item.name);\n    // 双保险：必须是 targetDir 的直接子文件；且 realpath 之后仍位于（realpath 后的）\n    // 演示目录内。macOS 上 /var/... 与 /private/var/... 是同一目录，拿词法 abs 去比\n    // realpath 根会恒不成立（永远 refused），所以这里用 realpath(abs) 做前缀判定。\n    let realAbs;\n    try {\n      realAbs = fs.realpathSync(abs);\n    } catch (err) {\n      // 列目录后到删除前被移走/替换：跳过，绝不对未知路径动手。\n      continue;\n    }\n    if (path.dirname(abs) !== targetDir || !isInside(deleteRoot, realAbs)) {\n      console.log(''[log_cleanup] refused to delete outside '' + demoRoot + '': '' + abs);\n      continue;\n    }\n    fs.unlinkSync(abs);\n    deleted += 1;\n  }\n  console.log(''[log_cleanup] deleted='' + deleted);\n}","timeoutSeconds":600,"maxRetry":1}'::jsonb)
      ) AS v("key", "config")
      WHERE t."key" = v."key"
        AND t."isOfficial" = true
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 旧值逐字复制自 1790000000060 的 up（词法 abs 的缺陷版），保证可逆。
    await queryRunner.query(String.raw`
      UPDATE "task_templates" AS t
      SET "config" = v."config"
      FROM (VALUES
        ('log_cleanup',
         '{"triggerType":"cron","cronExpression":"30 3 * * *","runtime":"node","glueLanguage":"javascript","glueSource":"''use strict'';\n// AutoCodeFlow official template: log_cleanup (dry-run by default; demo dir only).\nconst fs = require(''fs'');\nconst os = require(''os'');\nconst path = require(''path'');\nconst DAY_MS = 24 * 60 * 60 * 1000;\n\nfunction readParams() {\n  const raw = process.env.AUTOFLOW_PARAMS_JSON;\n  if (!raw) return {};\n  try {\n    const parsed = JSON.parse(raw);\n    return parsed && typeof parsed === ''object'' && !Array.isArray(parsed) ? parsed : {};\n  } catch (err) {\n    console.error(''[log_cleanup] AUTOFLOW_PARAMS_JSON is not valid JSON: '' + err.message);\n    return {};\n  }\n}\n\nfunction isInside(root, target) {\n  return target === root || target.indexOf(root + path.sep) === 0;\n}\n\nfunction asAgeDays(value, fallback) {\n  if (value === undefined || value === null || value === '''') return fallback;\n  const parsed = Number(value);\n  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;\n}\n\nconst params = readParams();\nfunction paramValue(name) {\n  if (Object.prototype.hasOwnProperty.call(params, name)) return params[name];\n  // AUTOFLOW_<KEY> 通道（键名大写；字符串为裸值）。两条通道都支持，脚本在\n  // 老执行器（只注入逐键通道）与新执行器（额外注入 JSON）上都能跑。\n  return process.env[''AUTOFLOW_'' + name.toUpperCase()];\n}\n\nconst demoRoot = path.resolve(os.tmpdir(), ''acf-demo-logs'');\nconst dirParam = paramValue(''dir'');\nconst dirValue = typeof dirParam === ''string'' ? dirParam.trim() : '''';\nconst targetDir = path.resolve(dirValue || demoRoot);\nconst maxAgeDays = asAgeDays(paramValue(''maxAgeDays''), 7);\n// 默认 dry-run。显式 false（布尔，或经 env/UI 传递时的字符串 \"false\"）才删除。\nconst dryRunParam = paramValue(''dryRun'');\nconst deleteEnabled = dryRunParam === false || dryRunParam === ''false'';\n\n// 高危根目录直接拒绝：宁可任务失败，也不在 /、home、cwd 上做任何扫描/删除。\nconst protectedDirs = [\n  path.parse(targetDir).root,\n  path.resolve(os.homedir()),\n  path.resolve(process.cwd()),\n];\nif (protectedDirs.indexOf(targetDir) !== -1) {\n  throw new Error(''拒绝操作受保护目录：'' + targetDir);\n}\n\nfunction seedDemoFiles() {\n  fs.mkdirSync(demoRoot, { recursive: true });\n  const seeds = [''demo-app.log'', ''demo-worker.log''];\n  for (let i = 0; i < seeds.length; i += 1) {\n    const file = path.join(demoRoot, seeds[i]);\n    if (fs.existsSync(file)) continue;\n    fs.writeFileSync(file, ''AutoCodeFlow demo log line '' + (i + 1) + ''\\n'', ''utf8'');\n    // 回拨 mtime 到 30 天前，让默认 7 天阈值下有「过期文件」可列（内容仍确定）。\n    const old = new Date(Date.now() - 30 * DAY_MS);\n    fs.utimesSync(file, old, old);\n  }\n}\n\nif (targetDir === demoRoot) {\n  seedDemoFiles();\n} else if (!fs.existsSync(targetDir)) {\n  if (!isInside(demoRoot, targetDir)) {\n    throw new Error(''params.dir 不存在且位于 demo 目录之外：'' + targetDir);\n  }\n  fs.mkdirSync(targetDir, { recursive: true });\n}\n\n// 目录级软链防护：params.dir 若是指向演示目录之外的符号链接，词法前缀检查会\n// 被骗过（lstat 只能挡文件级软链）。realpath 后再判定，删除分支据此整体拒绝。\nlet deleteRoot = demoRoot;\nlet deleteTarget = targetDir;\ntry {\n  deleteRoot = fs.realpathSync(demoRoot);\n  deleteTarget = fs.realpathSync(targetDir);\n} catch (err) {\n  // 演示目录尚未建立等：保留词法路径，删除仍受下面的前缀检查约束。\n  deleteRoot = demoRoot;\n  deleteTarget = targetDir;\n}\n\nlet entries;\ntry {\n  entries = fs.readdirSync(targetDir);\n} catch (err) {\n  throw new Error(''无法读取 params.dir='' + targetDir + '': '' + err.message);\n}\n\nconst cutoff = Date.now() - maxAgeDays * DAY_MS;\nconst expired = [];\nfor (const name of entries.sort()) {\n  if (expired.length >= 100) break;\n  const abs = path.resolve(targetDir, name);\n  let stat;\n  try {\n    stat = fs.lstatSync(abs);\n  } catch (err) {\n    continue;\n  }\n  // 跳过目录与符号链接：链接可能指向演示目录之外，绝不跟随。\n  if (!stat.isFile()) continue;\n  if (stat.mtimeMs >= cutoff) continue;\n  expired.push({ name: name, path: abs, size: stat.size, mtime: new Date(stat.mtimeMs).toISOString() });\n}\n\nconsole.log(''[log_cleanup] targetDir='' + targetDir);\nconsole.log(''[log_cleanup] maxAgeDays='' + maxAgeDays + '' expired='' + expired.length + '' dryRun='' + !deleteEnabled);\nfor (const item of expired) {\n  console.log(''[log_cleanup] expired '' + item.name + '' size='' + item.size + '' mtime='' + item.mtime);\n}\n\nif (!deleteEnabled) {\n  console.log(''[log_cleanup] dry-run: no file was deleted (set params.dryRun=false to delete)'');\n} else if (!isInside(deleteRoot, deleteTarget)) {\n  console.log(''[log_cleanup] delete skipped: targetDir resolves outside the demo directory '' + demoRoot);\n} else {\n  let deleted = 0;\n  for (const item of expired) {\n    const abs = path.resolve(targetDir, item.name);\n    // 双保险：目标必须在（realpath 后的）演示目录内，且是 targetDir 的直接子文件。\n    if (!isInside(deleteRoot, abs) || path.dirname(abs) !== targetDir) {\n      console.log(''[log_cleanup] refused to delete outside '' + demoRoot + '': '' + abs);\n      continue;\n    }\n    fs.unlinkSync(abs);\n    deleted += 1;\n  }\n  console.log(''[log_cleanup] deleted='' + deleted);\n}","timeoutSeconds":600,"maxRetry":1}'::jsonb)
      ) AS v("key", "config")
      WHERE t."key" = v."key"
        AND t."isOfficial" = true
    `);
  }
}
