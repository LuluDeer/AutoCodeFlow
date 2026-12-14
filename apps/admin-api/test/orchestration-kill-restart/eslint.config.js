/**
 * 本目录的 ESLint 10 flat config（相对 admin-api 根 eslint.config.js）：
 * worker.cjs 是 node 直接执行的真实子进程脚本（CommonJS，不进 tsconfig.eslint.json
 * 的 TS program），根配置的 @typescript-eslint/parser `project` 会把它判成
 * 「file not found in any provided project」→ 无法 lint。这里显式忽略该 cjs，
 * 并把根配置对 test/**\/*.ts 的 process.env 豁免搬过来（嵌套 config 的 glob
 * 相对本目录，根配置里的 `test/**\/*.ts` 匹配不到本目录）。
 */
const root = require("../../eslint.config.js");

module.exports = [
  ...root,
  { files: ["**/*.ts"], rules: { "no-restricted-properties": "off" } },
  { ignores: ["**/*.cjs"] },
];
