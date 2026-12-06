# autocodeflow-ai

> **版本与发布状态**：`0.3.3`（独立版本线，仓内冻结，**不对外发布至公共 PyPI**；详见 `scripts/version-lines.json`）。

AutoCodeFlow 任务脚本的 AI 分析辅助库：为任务失败日志提供**根因分析**
（OpenAI / Ollama 后端，基于 httpx 直连 OpenAI 兼容的 chat/completions 接口）。

## 特性

- 结构化结果：`AnalysisResult`（summary / root_cause / suggestions / confidence /
  raw_response / error_kind / error_detail）；
- 失败可分类、不抛异常：AI 不可用时返回降级结果并带 `error_kind`
  （network / http_5xx / http_4xx / provider_unavailable / invalid_response / unknown），
  调用方可区分「AI 结论不可用」与「网络瞬时失败」；
- 原始错误不被吞（R134-A1）：降级结果的 `error_detail` 带被吞异常的
  「类型名: 文本」（如 `ConnectError: [Errno 111] Connection refused`），
  traceback 以 `exc_info` 进日志；200 但响应体结构不对（缺 `choices` /
  `choices` 为空）归类为 `invalid_response` 而不是 `unknown`；
- 出站脱敏钩子（PK-17）：`redactor` 回调作用于所有送出的日志/错误文本，
  避免明文密钥流向第三方端点；提示词内置「不得回显凭据」约束；
- `base_url` 兼容 base 形态（`.../v1`）与完整端点两种写法（自动归一化）。

## 安装

本包未发布至公共 PyPI，请从本仓库源码安装，或先构建并推送至私有 PyPI（`apps/registry-pypi`）后安装：

```bash
# 方式一：从本仓库根目录源码安装
pip install -e packages/autocodeflow-ai

# 方式二：上传至私有 PyPI 后安装
pip install --index-url http://<registry-pypi-host>:8003/simple/ autocodeflow-ai
# 若在任务 requirements 中声明 ["autocodeflow-ai"]，需先将 wheel 发布到执行器所配置的私有 PyPI
```

## 最小示例

```python
from autocodeflow_ai import AIAnalyzer

analyzer = AIAnalyzer(provider="openai", api_key="sk-xxx")
result = await analyzer.analyze_error(
    task_name="daily-report",
    error_message="Connection refused",
    logs="...",
)
print(result.root_cause)
print(result.error_kind)  # 成功路径为 ""；降级时为错误分类
```

Ollama 后端：

```python
analyzer = AIAnalyzer(provider="ollama", base_url="http://localhost:11434/v1")
```

日志可能含密钥时务必提供 redactor：

```python
analyzer = AIAnalyzer(provider="openai", api_key="sk-xxx", redactor=mask_secrets)
```

## 开发

```bash
pip install -e ".[dev]"
pytest
```
