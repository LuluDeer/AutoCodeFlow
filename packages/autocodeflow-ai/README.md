# autocodeflow-ai

> **包名**：`autocodeflow-ai`（导入名：`autocodeflow_ai`） · **版本**：`0.3.5` · **许可**：`MIT` · **运行时**：Python ≥ 3.10
> AutoCodeFlow 任务脚本的 AI 日志与错误根因分析辅助库，基于 `httpx` 直连 OpenAI 兼容的 `chat/completions` 接口（支持 OpenAI 与 Ollama）。当前属仓内独立版本线，**不对外发布至公共 PyPI**（见 `scripts/version-lines.json`）。

## 安装

可从仓库源码安装，或构建 wheel 上传至私有 PyPI（`apps/registry-pypi`）后安装：

```bash
# 方式一：源码可编辑安装
pip install -e packages/autocodeflow-ai

# 方式二：从私有 PyPI 安装
pip install --index-url http://<registry-pypi-host>:8003/simple/ autocodeflow-ai
```

## 核心导出与特性

导出符号：`AIAnalyzer`、`AnalysisResult`、`ResponseTooLargeError`。

- **结构化分析结果**：`AnalysisResult` 提供 `summary`、`root_cause`、`suggestions`、`confidence`、`raw_response`、`error_kind` 与 `error_detail` 字段，并对标量/列表字段自动归一化。
- **失败可分类降级**：AI 服务不可用时不抛出未捕获异常，而是返回统一降级摘要并携带 `error_kind`（`network` / `http_5xx` / `http_4xx` / `provider_unavailable` / `invalid_response` / `unknown`）及原始异常说明 `error_detail`。
- **出站脱敏与有界输入输出**：支持传入 `redactor` 钩子在出站前脱敏日志与错误文本；输入受长度上限保护（`task_name` 512 字符、`error_message` 4096 字符、`logs` 4000 字符）；响应体流式读取上限 `2 MiB`（超限触发 `ResponseTooLargeError` 并降级），落库原始响应上限 `8 KiB`。

## 最小可运行示例

```python
import asyncio
from autocodeflow_ai import AIAnalyzer

async def main() -> None:
    analyzer = AIAnalyzer(
        provider="openai",
        api_key="sk-xxx",
        redactor=lambda text: text.replace("sk-", "***"),
    )
    result = await analyzer.analyze_error(
        task_name="daily-report",
        error_message="Connection refused",
        logs="Traceback: failed to connect upstream...",
    )
    print(result.root_cause)
    print(result.suggestions)
    print(result.error_kind)  # 成功时为空字符串

asyncio.run(main())
```

Ollama 本地模型示例：

```python
from autocodeflow_ai import AIAnalyzer

analyzer = AIAnalyzer(
    provider="ollama",
    base_url="http://localhost:11434/v1",
    model="qwen2.5:7b",
)
```

## 主要配置项

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `provider` | `"openai"` | 模型提供商（`"openai"` / `"ollama"`） |
| `api_key` | `None` | API 密钥（OpenAI 必填） |
| `base_url` | `None` | 兼容基础地址（`.../v1`）或完整端点 URL，自动归一化 |
| `model` | `None` | 模型名称（省略时按 provider 使用默认模型） |
| `redactor` | `None` | 出站文本脱敏函数 `(str) -> str` |
| `max_tokens` | `512` | 单次响应输出 token 上限 |
| `timeout_sec` | `60.0` | 单次 HTTP 请求超时秒数 |

## 测试与开发

```bash
cd packages/autocodeflow-ai
pip install -e ".[dev]"
pytest tests -q
```

也可在仓库根目录运行 `npm run test:lib-ai`。
