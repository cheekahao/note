# 04 · 消息与 transcript：状态不存变量，存进可重放的历史

> **一句话结论**：Pi 把「当前系统提示」和「当前可用工具」都写成 transcript 里的 system 消息增量，任何时刻都能通过重放还原；这让分支、恢复与 prompt cache 命中都变得可判定，而不是依赖宿主内存。
> **前置**：[03 Agent 循环](/ai/pi-agent/03-agent-loop) ｜ **下一课**：[05 Provider 抽象](/ai/pi-agent/05-ai-provider)

## 本课要回答的问题

模型不支持对话中间出现 system 消息怎么办？工具中途被扩展移除后，恢复会话时怎么知道它不该再被声明？为什么 `Agent.state.systemPrompt` 是只读的？

## 消息类型：三层扩展

| 层 | 类型 | 来源 | 特点 |
|---|---|---|---|
| 基础 LLM 消息 | `Message`：`system`、`user`、`assistant`、`toolResult` | `packages/ai/src/types.ts` | provider 可见 |
| Agent 消息 | `AgentMessage = Message \| CustomAgentMessages[keyof ...]` | `packages/agent/src/types.ts:365-374` | 可携带 UI-only 角色 |
| 会话条目 | `SessionEntry` 11 种变体 | `packages/coding-agent/src/core/session-manager.ts:183-194` | 消息 + 模型切换 + 压缩 + 标签等 |

`CustomAgentMessages` 是空接口，应用通过 declaration merging 扩展（示例在 `packages/agent/src/types.ts:351-367`）。`defaultConvertToLlm()` 只放行四种标准角色，其余在请求边界被过滤掉（`packages/agent/src/agent.ts:39-47`）。**UI 消息可以存在，但默认不会发给模型**。

`AgentState.systemPrompt` 特意声明为 `readonly`（`packages/agent/src/types.ts:382-421`）：要改提示就追加一条 system 消息，不能原地赋值。这是「历史即状态」在类型层面的强制。

## system 消息是增量，不是快照

`SystemMessage` 除了 `content`，还有两个关键字段：

- `sections`：按名字打补丁，`null` 表示删除该段。
- `toolsAdded` / `toolsRemoved`：工具声明的增删差量。

`packages/ai/src/utils/transcript.ts:73-96` 的 `getCurrentSystemMessage()` 从头到尾重放所有 system 消息：

```text
content  → 逐条拼接
sections → 按名字覆盖或删除
tools    → getCurrentTools 用 Map 按名字增删
```

`packages/ai/src/utils/transcript.ts:57-66` 的 `getCurrentTools()` 实现很直白：遍历 system 消息，先处理 `toolsRemoved` 删除，再处理 `toolsAdded` 覆盖。

因此「工具定义变了」被表示为先删后加：`getToolStateChanges()` 通过 `declarationsEqual()` 比较，定义不同就同时产生 removal 与 addition（`:144-167`）。

## 可执行工具集 ≠ 对模型声明的工具集

这是本系列最关键的一组区分：

| 概念 | 存放位置 | 谁用 | 代码 |
|---|---|---|---|
| 可执行工具 | `AgentContext.tools` | 运行时查找并执行 | `packages/agent/src/types.ts:513-519` |
| 已声明工具 | transcript 中 system 消息的差量重放结果 | 模型看到的可用动作 | `packages/ai/src/utils/transcript.ts:58-66` |

`declareToolChanges()`（`packages/agent/src/agent-loop.ts:342-372`）在每次请求前对齐两者：计算差量，写成一条 system 消息，插到第一条非 system 待发消息之前。它的注释明确说：待发 system 消息中的工具字段只是「意图」，会被重算后的差量替换，从而保证重放结果恰好等于 `context.tools`。

这套设计的直接收益：扩展在会话中途注册/隐藏工具后，恢复或跳到旧分支时，模型看到的工具集与该分支当时的历史一致。提交 9e05370b2（2026-09-16，Mid conversation system messages）就是这次重构，后面 [11 Git 演化](/ai/pi-agent/11-evolution)会详细拆。

## provider 能力差异的兜底

不是所有 provider 都允许中途 system 消息。`resolveTranscript()`（`packages/ai/src/utils/transcript.ts:115-120`）根据 `supportsMidConvoSystemMessages` 决定：

- 支持 → 原样使用 transcript。
- 不支持 → `collapseSystemMessages()` 重放成一条前置 system 消息，并删掉其余 system 消息（`:108-112`）。

`normalizeContext()` 是「唯一产生 `TranscriptContext` 的入口」（`:25-34`）：把 `Context.systemPrompt` 与 `context.tools` 折成首条 system 消息。所有 provider 面向函数都只接受这个结果。

```mermaid
flowchart TD
    subgraph A["Agent 层"]
        direction TB
        AM["AgentMessage 数组"]
        CT["transformContext 裁剪或注入"]
        CV["convertToLlm 过滤 UI 消息"]
        AM --> CT --> CV
    end
    subgraph B["transcript 层"]
        direction TB
        NC["normalizeContext 合成首条 system"]
        RT["resolveTranscript 按 provider 折叠"]
        NC --> RT
    end
    subgraph C["provider 层"]
        direction TB
        AP["api 实现转换为厂商载荷"]
    end
    A --> B --> C
```

## 工具结果消息：错误也要有形状

`createToolResultMessage()`（`packages/agent/src/agent-loop.ts:933-947`）构造的字段包括 `toolCallId`、`toolName`、`content`、`details`、`usage`、`isError`、`durationMs`、`timestamp`。两个细节：

- `content: finalized.result.content ?? []`：JS 扩展可能返回没有 content 的结果，这里归一化，避免 `null` 进入会话历史或 provider 载荷。
- `isError` 独立于 `content`：模型看到错误文本，UI 仍可拿到 `details` 与 `structuredContent`。

`AgentToolResult.structuredContent`（`packages/agent/src/types.ts:423-446`）明确**不发给模型**，只给程序化调用方；`content` 才是模型-facing 的结果。`afterToolCall` 替换 `content` 而未同时提供 `structuredContent` 时，后者会被删除，因为两者可能不再一致（`:76-90`）。

## 流事件与最终消息

`AssistantMessageEventStream`（`packages/ai/src/utils/event-stream.ts:97-130`）包装通用 `EventStream`，做两件事：

- 用 `done` / `error` 事件解析最终 `AssistantMessage`。
- 给最终消息补 `durationMs`，用 `performance.now()` 计时，且若消息时间戳早于流创建时间则不计时（转发远端结果时避免出现假的耗时）。

`EventStream` 本身是带队列与等待者的异步迭代器（`event-stream.ts:26-89`）：生产者 `push` 时不阻塞，消费者用 `for await` 读取；`result()` 返回最终结果的 Promise。

## 会话条目：比消息更宽的事实

`SessionEntry` 除了 `message`，还包括（`packages/coding-agent/src/core/session-manager.ts:64-194`）：

| 条目 | 作用 | 是否进入模型上下文 |
|---|---|---|
| `model_change` / `thinking_level_change` | 记录分支上的选择 | 间接影响 |
| `compaction` | 摘要 + `firstKeptEntryId` + 边界 system 消息 | 是，替代旧消息 |
| `branch_summary` | 从旧分支带过来的摘要 | 是 |
| `custom` | 扩展私有状态 | 否 |
| `custom_message` | 扩展注入的消息 | 是，转成 user 消息 |
| `context_edit` | 对旧条目的 append-only 内容替换 | 是 |
| `label` / `session_info` | 书签与元信息 | 否 |

`custom` 与 `custom_message` 的区分特别重要：前者不进上下文，只用于扩展重载后重建内部状态；后者进上下文（`:118-165`）。

## 本课小结

- 状态存在历史里：`sections` 按名打补丁，工具按名增删，重放得到当前值。
- 可执行工具集与已声明工具集故意分开，靠 `declareToolChanges` 对齐。
- provider 不支持中途 system 消息时，用 `collapseSystemMessages` 降级，不改语义。
- 工具结果的 `content` 给模型、`structuredContent` 给程序，二者不一致时后者被丢弃。
- 下一章看 `pi-ai` 如何把几十种 provider 的流式协议归一成上面这套事件。
