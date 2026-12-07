# 02 · 一次 prompt 的旅程：从 CLI 到模型再回到磁盘

> **一句话结论**：一次输入要穿过「入口组装 → 会话准备 → 核心循环 → provider 流式归一 → 工具批次 → 事件持久化」六段；每一段都有明确的文件边界，任何一段出问题都能靠事件名定位。
> **前置**：[01 仓库地图](/ai/pi-agent/01-architecture-map) ｜ **下一课**：[03 Agent 循环](/ai/pi-agent/03-agent-loop)

## 本课要回答的问题

输入一句「把 `foo.ts` 里的 bug 修了」之后，Pi 内部究竟发生了什么？这一课不深挖任何单个机制，只把完整链路走一遍，给后面所有章节装上坐标系。

## 全景链路

```mermaid
sequenceDiagram
    participant U as 用户输入
    participant C as CLI 与模式层
    participant S as AgentSession
    participant A as Agent 与 runLoop
    participant P as pi-ai provider
    participant T as 工具执行
    participant M as SessionManager

    U->>C: 提交文本
    C->>S: prompt(text, options)
    S->>S: _prepareRun 压缩检查与提示装配
    S->>A: agent.prompt(messages)
    A->>A: declareToolChanges 声明工具差异
    A->>P: streamFn(model, transcript)
    P-->>A: text / toolCall 流式事件
    A->>T: beforeToolCall → execute → afterToolCall
    T-->>A: toolResult 消息
    A-->>S: message_end / turn_end / agent_end 事件
    S->>M: appendMessage 写入 JSONL 树
```

图中每个箭头都对应具体的代码位置，下面逐段拆解。

## 第 1 段：入口只做组装

`packages/coding-agent/src/cli.ts:1-6` 总共 6 行：`setupCli()` 然后 `main(process.argv.slice(2))`。`main.ts` 的头部注释写得很直白——解析参数并翻译成 `createAgentSession()` 选项，重活交给 SDK（`packages/coding-agent/src/main.ts:1-6`）。

`main.ts` 根据模式选择通道：`InteractiveMode`、`runPrintMode`、`runRpcMode` 都从 `./modes/index.ts` 引入。三种模式的差别在事件如何呈现，循环本身共用。

> 本系列不展开 `modes/interactive` 的渲染实现；它依赖 `packages/tui`，按范围约定排除。

## 第 2 段：会话准备先于模型请求

`AgentSession._startRun()`（`packages/coding-agent/src/core/agent-session.ts:1980-2025`）做四件事：

1. 标记运行开始，使准备阶段到达的消息进入队列而不是另起一轮。
2. 调 `_prepareRun()`：先做压缩检查，再发 `before_agent_start` 扩展事件，装配本轮提示与工具集（`:2033-2039`）。
3. 调 `this.agent.prompt(messages)` 进入核心循环（`:2006`）。
4. 循环返回后处理压缩重试、边界事件与 settle（`:2007-2023`）。

这一段是「宿主策略」的集中地：核心循环不知道什么是项目信任、什么是自动压缩，这些都在进入循环之前或返回之后处理。

## 第 3 段：核心循环只认消息与工具

`Agent.prompt()`（`packages/agent/src/agent.ts:382-455`）复制当前状态快照，构造 loop config，调用 `runAgentLoop()`。配置里的关键插槽包括 `transformContext`、`convertToLlm`、`beforeToolCall`、`afterToolCall`、`finishTurn`、`prepareRequest`、`prepareNextTurn`、`getSteeringMessages`、`getFollowUpMessages`（`packages/agent/src/agent.ts:476-515`）。

`runLoop()` 在任何模型请求之前先调 `declareToolChanges()`（`packages/agent/src/agent-loop.ts:342-372`）：比较 transcript 里已声明的工具与 `context.tools`，差异写成一条 system 消息的 `toolsAdded` / `toolsRemoved`。于是「工具集变化」成为可重放的历史，而不是被悄悄覆盖的初始条件。

## 第 4 段：模型调用是唯一的外部边界

`streamAssistantResponse()`（`packages/agent/src/agent-loop.ts:390-479`）依次执行：

| 步骤 | 代码 | 作用 |
|---|---|---|
| 上下文变换 | `:399-401` | 在 `AgentMessage` 层做裁剪或注入 |
| 转成 LLM 消息 | `:404` | `convertToLlm` 过滤 UI-only 消息 |
| 规范化 transcript | `:406` | `normalizeContext` 把提示与工具折叠成前置 system 消息 |
| 动态解析密钥 | `:409-410` | 每次请求取一次，适配短期 OAuth token |
| 流式调用 | `:412-417` | `streamFn(model, llmContext, options)` |

`StreamFn` 的契约写在 `packages/agent/src/types.ts:27-37`：**不得抛错**，失败必须编码进返回的事件流，以 `stopReason: "error" | "aborted"` 和 `errorMessage` 结束。这条契约让上层循环不必写 try/catch 分支就能统一处理失败。

流事件（`text_delta`、`thinking_delta`、`toolcall_delta` 等）被归约成同一个 `partialMessage`，并替换 `context.messages` 的最后一项（`:424-467`）。最终 `done` 或 `error` 事件拾取完整 `AssistantMessage`。

## 第 5 段：工具调用是一次「批次」而不是单个动作

`executeToolCalls()`（`packages/agent/src/agent-loop.ts:518-533`）默认并行，除非配置指定 `sequential` 或某个工具自带 `executionMode: "sequential"`。

每个调用走四步：

| 步骤 | 函数 | 门禁 |
|---|---|---|
| 准备 | `prepareToolCall:708-779` | 取消检查、工具名解析、`prepareArguments`、`validateToolArguments`、`beforeToolCall` |
| 执行 | `executePreparedToolCall:824-860` | 注入中止信号与增量更新回调，异常转为 `isError` 结果 |
| 收尾 | `finalizeExecutedToolCall:862-913` | `afterToolCall` 可覆盖内容、错误标记、usage 与终止提示 |
| 回填 | `createToolResultMessage:933-947` | 组成 `role: "toolResult"` 消息并发出生命周期事件 |

两个容易漏掉的细节：

- **截断保护**：如果模型因为 token 上限返回 `stopReason: "length"`，Pi 不执行任何工具调用，而是逐条生成错误结果让模型重发（`packages/agent/src/agent-loop.ts:481-513`）。理由是流式参数经过尽力修补后可能「能解析但不完整」。
- **批次终止**：只有整批工具的结果都带 `terminate: true` 才提前终止（`:690-692`），避免单个拒绝把整轮工作掐断。

## 第 6 段：事件即日志，落盘发生在消息闭合时

`AgentSession._handleAgentEvent()` 在收到 `message_end` 时把消息写入会话树（`packages/coding-agent/src/core/agent-session.ts:1237-1258`）：

- `custom` 角色 → `appendCustomMessageEntry`
- `system` / `user` / `assistant` / `toolResult` → `appendMessage`
- 同时维护 `_entryIdsByMessage`，供后续边界事件定位持久化条目（`:1258`）

事件先发给扩展，再发给公开监听器（`:1233-1235`）。因此扩展看到的是「即将写入」的同一份消息，不会出现两份事实。

会话文件是 JSONL，条目用 `id` / `parentId` 连成树（`packages/coding-agent/docs/session-format.md`）；每次模型请求前，`SessionManager.buildSessionProjection()` 从当前分支重建上下文（`packages/coding-agent/src/core/agent-session.ts:874-897`）。这就是「状态由重放推导」的具体实现。

## 一条请求里出现了哪些事件

| 事件 | 发射位置 | 消费方 |
|---|---|---|
| `agent_start` / `agent_end` | `agent-loop.ts:126`、`329` | UI 忙闲状态、settle 逻辑 |
| `turn_start` / `turn_end` | `agent-loop.ts:127`、`296` | 轮次边界扩展、成本统计 |
| `message_start` / `message_update` / `message_end` | `agent-loop.ts:430-477`、`949-951` | 流式渲染 + 持久化 |
| `tool_execution_start` / `update` / `end` | `agent-loop.ts:552-641` | 工具渲染、权限扩展、耗时统计 |

## 本课小结

- 六段链路里，**只有第 4 段与外部模型交互**，其余都是本地确定性逻辑；这是排查问题的第一刀。
- 工具调用是批次语义，终止判定要求「全票通过」。
- 落盘绑定在 `message_end`，不是绑定在模型返回时；因此流式过程中的消息不会污染会话文件。
- 下一章进入 `runLoop` 内部，看双层循环、队列与取消如何配合。
