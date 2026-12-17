<!--
  Review and check all applicable items before submitting. Leave non-applicable items unchecked
  or mark them N/A—please keep all checklist sections intact for reviewers.
  提交前请通读下方清单并按实际情况勾选；不适用的条目保留不勾选或标注 N/A 即可，请勿删除清单段落。
-->

## Summary / 变更说明

<!-- Briefly explain what problem this PR solves, the core approach, and any trade-offs. / 简述本次 PR 解决的问题、核心思路及必要取舍。 -->

## Related Issue / 关联 Issue

<!-- e.g. Closes #123, Fixes #123, Related #123, or N/A / 例如 Closes #123、Related #123，无对应 Issue 请填「无」。 -->

## Type of Change / 变更类型

- [ ] New feature / 新功能 (`feat`)
- [ ] Bug fix / 缺陷修复 (`fix`)
- [ ] Refactor or performance / 重构或性能优化 (`refactor` / `perf`)
- [ ] Documentation / 文档更新 (`docs`)
- [ ] Tests, build, or tooling / 测试、构建或工具链调整 (`test` / `chore` / `ci`)
- [ ] Breaking change / 破坏性变更 (describe impact and migration steps in Summary / 请在变更说明中写明影响面与迁移方式)

## Impact & Sync Checklist / 影响范围与同步检查

- [ ] **Public API / 公开 API**: Updated `docs/api-reference.md` and regenerated OpenAPI / frontend types; noted impact on `packages/acf-cli`, `packages/mcp-server`, `packages/autocodeflow-node-sdk`, `packages/autoflow-sdk` if breaking / 已同步更新文档与生成类型，如有破坏性变更已说明各客户端适配情况
- [ ] **Env vars / 环境变量**: Updated `apps/admin-api/src/config/configuration.ts`, `.env.example`, and env-var docs / 已同步更新配置代码、示例文件与文档
- [ ] **DB migrations / 数据库迁移**: Added unique-timestamp migration in `apps/admin-api/src/migrations` and registered it in the index / 已保持迁移时间戳唯一并在迁移索引登记
- [ ] **Executors & shared packages / 执行器与共享包**: Rebuilt the embedded desktop bundle in the same commit if `apps/executor-node` changed; verified affected `packages/*` / 改动 `apps/executor-node` 已重打桌面端内嵌产物；改动共享包已验证受影响子包

## Testing & Verification / 测试与验证

<!-- List commands actually run locally and their results, e.g. `npm run test:api`, `npm run test:web`, `npm run test:quick`, `npm run test:docs`, `npm run typecheck:all`, `npm run ci:preflight`. / 列出本地实际运行的验证命令及结果摘要。 -->

- [ ] Added or updated tests for this change (regression test for bug fixes) / 已补充或更新对应测试（修缺陷含回归测试）
- [ ] Local tests, typecheck, and lint passed (commands & summary listed above) / 本地测试、类型检查与代码风格检查已通过

## Docs & Merge Checklist / 文档与合入检查

- [ ] Commits follow Conventional Commits and carry DCO sign-off (`git commit -s`, see [CONTRIBUTING.md](https://github.com/LuluDeer/AutoCodeFlow/blob/main/CONTRIBUTING.md)) / 提交信息符合规范且全部附带 DCO 签署行
- [ ] User-facing docs updated; new docs linked in [docs/README.md](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/README.md) and `npm run test:docs` passed / 对外变更已同步文档，新增文档已建入口链接并通过文档检查
- [ ] Self-reviewed the full diff—no unrelated changes, stray artifacts, or credentials / 已自查完整 diff，未混入无关改动、临时产物或敏感凭据
