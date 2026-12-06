/**
 * BOOTSTRAP-EARLY：全局错误兜底必须在任何第三方模块求值之前装好。
 *
 * ESM 按 import 声明的出现顺序深度优先求值依赖：本模块作为 main.tsx 的第一个
 * import 被求值，installGlobalErrorHandlers() 因此早于 react / react-dom /
 * react-router / antd / i18n 等模块执行。若把这些模块的求值期异常留到
 * main.tsx 原来的显式调用之后，handler 根本来不及安装，用户只看到白屏。
 *
 * 零依赖：只 import 同目录 utils 下的 installGlobalErrorHandlers（它自身也不依赖
 * react/antd/i18n），不在启动早期引入任何可能成为故障链路的模块。
 */
import { installGlobalErrorHandlers } from './utils/installGlobalErrorHandlers';

installGlobalErrorHandlers();
