/**
 * 本目录的 ESLint flat config（相对 admin-api 根 eslint.config.js）。
 *
 * 与 orchestration-sweep-concurrency 同款：worker.cjs 是 node 直接执行的真实
 * 子进程脚本（CommonJS，不进 tsconfig.eslint.json 的 TS program），必须显式
 * 忽略；根配置对 test/**\/*.ts 的 process.env 豁免在嵌套目录下匹配不到，需本地补一份。
 */
const root = require("../../eslint.config.js");

module.exports = [
  ...root,
  { files: ["**/*.ts"], rules: { "no-restricted-properties": "off" } },
  { ignores: ["**/*.cjs"] },
];
