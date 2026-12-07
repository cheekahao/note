# 05 · Provider 抽象：几十种协议收敛成一种事件流

> **一句话结论**：`pi-ai` 用「Provider 接口 + Models 注册表 + api/* 适配器 + 懒加载流」四件套，把厂商差异压在 `packages/ai/src/api/` 这一层；上层只看到 `AssistantMessageEventStream`，连认证解析失败都被编码成事件。
> **前置**：[04 消息与 transcript](/ai/pi-agent/04-message-and-transcript) ｜ **下一课**：[06 工具管线](/ai/pi-agent/06-tool-pipeline)

## 本课要回答的问题

新增一个模型供应商要改多少上层代码？为什么认证失败不会让 agent 循环崩掉？「模型能力差异」在哪里被记录并降级？

## 四件套的职责

| 组件 | 文件 | 职责 |
|---|---|---|
| `Provider<TApi>` 接口 | `packages/ai/src/models.ts:158-255` | 定义供应商必须实现的能力：认证、`getModels`、`stream`、`streamSimple`，以及可选的图片、分类、延迟拉取 |
| `Models` 注册表 | `packages/ai/src/models.ts:266-377` | 汇总 provider、解析认证、按 api 分发请求 |
| `api/*` 适配器 | `packages/ai/src/api/` 共 45 个文件 | 把厂商 SSE/JSON 协议翻译成统一事件 |
| `lazyStream` / `lazyApi` | `packages/ai/src/api/lazy.ts:60-120` | 同步返回流，异步做认证与模块加载 |

`Provider` 接口有一个值得注意的约束：**每个 provider 都有认证语义**（`models.ts:165-172`）。即使是只靠环境变量、AWS profile 或本地无密钥服务的 provider，也要提供 `apiKey` 认证实现，由 `resolve()` 报告「是否已配置」。这使 `Models.getAuth()` 对未配置供应商统一返回 `undefined`。

## 动态模型目录与状态过滤

`Provider.getModels()` 是同步的「上次已知列表」，动态目录通过 `refreshModels(context)` 更新（`models.ts:174-196`）。契约要求：失败时保留旧列表、通过 `context.publish()` 发布同步状态、尊重共享 abort signal。

`filterModels(models, credential)` 让供应商按凭证决定模型可用性（`:206-221`）。例如同一个 key 在不同订阅等级下可见模型不同。`Models.getAvailable()` 先确认认证已配置，再应用这个过滤。

模型常量放在 `packages/ai/src/providers/*.models.ts`，供应商工厂在同名无后缀文件。`packages/ai/src/index.ts:1-5` 的注释说明了包边界：核心导出是 side-effect free 的，provider 工厂走 `@earendil-works/pi-ai/providers/*` 子路径，API 实现走 `@earendil-works/pi-ai/api/*`，旧全局 API 走 `compat`。

## 一次请求的分发路径

```mermaid
flowchart TD
    subgraph U["上层"]
        direction TB
        SF["streamFn(model, context, options)"]
    end
    subgraph M["Models 注册表"]
        direction TB
        NC["normalizeContext 生成 transcript"]
        LS["lazyStream 同步返回流"]
        AU["applyAuth 解析凭证"]
        PR["requireChatProvider 按 api 分发"]
        NC --> LS --> AU --> PR
    end
    subgraph A["api 适配器"]
        direction TB
        RT["resolveTranscript 按能力折叠"]
        EV["push 统一 AssistantMessageEvent"]
        RT --> EV
    end
    U --> M --> A
```

`Models.stream()`（`packages/ai/src/models.ts:929-948`）与 `streamSimple()`（`:958-970`）都先 `normalizeContext`，再用 `lazyStream` 包一层，setup 里才做 `requireChatProvider` 和 `applyAuth`。所以调用方能**同步拿到流对象**，认证和模块加载在后台发生。

`lazyStream` 的失败处理（ `packages/ai/src/api/lazy.ts:80-90`）：setup 抛错时合成一条 `AssistantMessage`（空 content、`stopReason: "error" | "aborted"`、`errorMessage`），向流 push `error` 事件并 end。这与 [03 Agent 循环](/ai/pi-agent/03-agent-loop)里 `StreamFn` 的契约完全对齐。

`lazyApi(load)`（`:95-120`）把动态 import 包装成 `ProviderStreams`，模块首次调用才加载，宿主 import cache 去重。

## 统一事件：适配器输出什么

以 OpenAI Completions 适配器为例（`packages/ai/src/api/openai-completions.ts`）：

| 代码位置 | 事件 |
|---|---|
| `:306` | `start`，带初始 partial |
| `:347`、`:377` | `toolcall_start`、`toolcall_delta`，参数是增量 JSON 片段 |
| `:389`、`:401` | `text_start`、`thinking_start` |
| `:562`、`:592` | `text_delta`、`toolcall_delta` |
| `:626` | `done`，带 `message` |
| `:644` | `error`，带 `error` 消息 |

所有适配器输出同一个 `AssistantMessageEvent` 联合类型。上层不需要知道 `text_delta` 来自 Anthropic 的 `content_block_delta` 还是 OpenAI 的 `chat.completion.chunk`。

## 能力差异如何降级

Pi 没有假装所有模型能力相同。`Compat` 字段记录差异，适配器在请求前读取：

- `supportsMidConvoSystemMessages`：决定是否调用 `resolveTranscript` 折叠 system 消息（`openai-completions.ts:219`）。
- `supportsMidConvoToolAdditions`：决定工具变化是原位声明还是整体重发（`:730-732`、`:1147-1149`）。
- `getCompat(model)` 先取模型声明，再合并探测结果（`:1676-1677`）。

`resolveTranscriptTools()`（`packages/ai/src/utils/transcript.ts:232` 起）根据 `TranscriptToolSupport = "none" | "additions" | "changes"` 三档处理工具声明。能力不足的 provider 退化为「只给完整工具集」，语义不变，只是少用增量。

工具参数在流式过程中是逐片到达的，`ToolCallArgumentsStream`（`packages/agent/src/proxy.ts:180`、`:341`）与 `partial-json` 依赖共同处理不完整 JSON。提交 f715a15c1（2026-10-24）把这件事从「等完整再解析」改成增量解析，修的是 #9265。

## 成本与计量

`calculateCost(model, usage)`（`packages/ai/src/models.ts:1289`）按模型元数据里的价格表计算 input/output/cacheRead/cacheWrite 成本。`Usage` 沿链路一路透传：适配器 → `AssistantMessage` → `message_end` → 会话 `usage` 条目。

`thinking` 等级也在这里归一：`getSupportedThinkingLevels()` 与 `clampThinkingLevel()`（`:1318`、`:1329`）把 Pi 的 `off | minimal | low | medium | high | xhigh | max` 映射到具体模型支持的档位。`AgentSession._recordThinkingLevel()` 会在写入分支前做同样的 clamp（`packages/coding-agent/src/core/agent-session.ts:714-724`），避免把 `xhigh` 被降级成 `high` 的请求误记成用户选了 `high`。

## 本课小结

- 厂商差异被压在 `api/*`，上层只认 `AssistantMessageEventStream`。
- 同步返回流 + 异步 setup，让认证、懒加载、失败都走同一条事件通道。
- 能力差异用 `Compat` 显式记录并降级，不靠猜。
- 计量与 thinking 等级在 provider 层归一，宿主只消费结果。
- 下一章回到宿主侧，看工具从模型意图变成副作用时经过哪些门禁。
