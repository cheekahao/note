# 03 · Agent 循环：双层 while、三种队列与取消语义

> **一句话结论**：Pi 的循环不是「while 到没有 tool call 就停」，而是**内层处理工具与插入消息、外层处理 follow-up 与显式续跑**；停止权分散在 `finishTurn`、队列和 `terminate` 提示三处，取消则通过一条贯穿始终的 `AbortSignal` 保证每个工具调用都有结果。
> **前置**：[02 一次 prompt 的旅程](/ai/pi-agent/02-one-prompt-journey) ｜ **下一课**：[04 消息与 transcript](/ai/pi-agent/04-message-and-transcript)

## 本课要回答的问题

用户正在等待时又发了一条消息，Pi 应该立刻插队还是等当前轮结束？工具执行到一半按了取消，正在跑的工具结果要不要回填？为什么模型没有工具调用，agent 却可能继续跑下一轮？

## 双层循环的骨架

`runLoop()`（`packages/agent/src/agent-loop.ts:172-330`）的核心结构：

| 结构 | 条件 | 谁让它继续 |
|---|---|---|
| 外层 `while (true)` | 永远先进入 | follow-up 队列非空，或 `finishTurn` 返回 `continue` |
| 内层 `while (hasMoreToolCalls || pendingMessages.length > 0)` | 有工具调用或有待插入消息 | 工具结果、steering 队列、`prepareNextTurn` 产生的消息 |
| 退出 | 内外层都不满足 | 发 `agent_end` 并结束 |

```mermaid
flowchart TD
    subgraph OUT["外层 · 是否再开一次运行段"]
        direction TB
        O1["取 follow-up 队列"]
        O2{"有消息或显式续跑"}
        O3["发 agent_end 退出"]
        O1 --> O2
        O2 -->|否| O3
    end
    subgraph IN["内层 · 一轮请求与工具批次"]
        direction TB
        I1["prepareNextTurn 与 steering 注入"]
        I2["prepareRequest"]
        I3["流式请求 AssistantMessage"]
        I4["执行工具批次"]
        I5["finishTurn 决策"]
        I1 --> I2 --> I3 --> I4 --> I5
    end
    OUT --> IN
    I5 -->|继续| IN
    I5 -->|结束| OUT
```

注意 `prepareNextTurn` 只在**第二轮及以后**调用（`agent-loop.ts:194-217`），`prepareRequest` 则在**每次请求前**调用（`:228-248`）。两者职责不同：前者负责换模型、压缩、追加系统消息；后者负责最后一次上下文投影与模型路由。

## 三种「继续」的来源

| 来源 | 入口 | 时机 | 代码 |
|---|---|---|---|
| 工具结果 | `hasMoreToolCalls` | 同一轮工具批次执行完 | `agent-loop.ts:271-286` |
| Steering | `getSteeringMessages()` | 当前 assistant 轮之后、下一次请求之前 | `agent-loop.ts:304-305`、`agent.ts:506-512` |
| Follow-up | `getFollowUpMessages()` | agent 本来要停之后 | `agent-loop.ts:311-317` |
| 显式续跑 | `finishTurn` 返回 `{ action: "continue" }` | `turn_end` 之前 | `agent-loop.ts:295-303` |

`Agent` 用两个 `PendingMessageQueue` 承载前两种（`packages/agent/src/agent.ts:149-180`）：

- `steer(message)` 把消息放进 steering 队列，下一轮请求前注入。
- `followUp(message)` 放进 follow-up 队列，只有 agent 即将停止时才注入。
- `QueueMode` 决定一次排空多少：`"one-at-a-time"` 只取最早一条，`"all"` 全部取出（`:50-55`）。

`createLoopConfig()` 里有一个巧妙的开关 `skipInitialSteeringPoll`（`agent.ts:476-514`）：从 `continue()` 恢复且已有排队 steering 时，跳过第一次轮询，避免同一轮注入两条消息。

## finishTurn 的三态决策

`FinishTurn` 返回 `{ action: "end" }`、`{ action: "continue" }` 或 `undefined`（`packages/agent/src/types.ts:146-158`）：

| 返回值 | 行为 |
|---|---|
| `end` | 直接发 `agent_end`，不轮询任何队列 |
| `continue` | 保证下一次 provider 请求；若工具结果或队列已经满足这次请求，不额外多发一次 |
| `undefined` | 保持默认调度：有工具调用或队列消息就继续 |

宿主 `AgentSession` 把 `finishTurn` 改造成扩展边界事件：`_installAgentBoundaryHooks()` 先派发 `turn_end` 边界，再合并前一个决策（`packages/coding-agent/src/core/agent-session.ts:973-983`）。这样扩展可以在轮次边界处要求「再来一轮」，也可以提交上下文编辑。

## 取消：一个信号贯穿到底

`Agent.runWithLifecycle()` 为每次运行创建独立的 `AbortController`（`packages/agent/src/agent.ts:517-540`）。`agent.abort()` 触发它，`waitForIdle()` 承诺在 `agent_end` 的所有监听器都结束后才 resolve（`:354-361`）。这是「事件发完不等于空闲」的关键区别。

工具侧的取消有两道保险：

1. `prepareToolCall()` 在信号已中止时直接返回 `isError: true` 的即时结果，跳过 hook（`agent-loop.ts:716-724`）。
2. 并行执行时每个任务在真正执行前再次检查 `signal.aborted`（`:623-631`）。

提交 4438c58ba（2026-11-13，`fix(agent): answer every tool call when a batch is aborted`）修的正是这里：被取消的批次中，**每个工具调用都必须得到一条结果消息**，否则 transcript 里会出现没有配对的 tool call，下一次请求会被 provider 拒绝。

## 状态归约：事件驱动而非命令式修改

`Agent.processEvents()`（`packages/agent/src/agent.ts:575-622`）把事件归约到公开状态：

| 事件 | 状态变化 |
|---|---|
| `message_start` / `message_update` | `streamingMessage = event.message` |
| `message_end` | `streamingMessage = undefined`，消息推入 `state.messages` |
| `tool_execution_start` / `end` | 从 `pendingToolCalls` 集合增删 id |
| `turn_end` | 若助手消息有 `errorMessage`，写入 `state.errorMessage` |
| `agent_end` | 清空 `streamingMessage` |

随后按订阅顺序 `await` 每个监听器（`:615-621`）。`subscribe()` 的注释明确说：`agent_end` 是最后一个事件，但 agent 直到这些监听器都结束才真正 idle（`:265-274`）。

失败路径也走事件：`handleRunFailure()` 合成一条空的 `AssistantMessage`，带 `stopReason: "error" | "aborted"` 和 `errorMessage`，依次发出 `message_start`、`message_end`、`turn_end`、`agent_end`（`agent.ts:542-558`）。因此 UI 不需要区分「模型报错」与「运行时抛错」。

## 并行工具的顺序保证

`executeToolCallsParallel()`（`agent-loop.ts:592-660`）把准备阶段放在循环里**串行**完成，再把可执行调用包装成函数交给 `Promise.all`。结果消息按**助手消息里的原始顺序**发出（`:649-654`），而 `tool_execution_end` 事件按实际完成顺序发出。

`types.ts:39-47` 对此有契约说明：并行模式「先串行准备，再并发执行；`tool_execution_end` 按完成顺序发，工具结果消息按来源顺序发」。这个区分让 UI 能实时反馈，同时保证 transcript 稳定可重放。

## 代理模式下的同一套语义

`packages/agent/src/proxy.ts:108-256` 提供 `streamProxy`，把远端服务器省掉的 `partial` 字段在客户端重建。它仍返回 `AssistantMessageEventStream`，所以上层循环完全不感知请求是直连还是代理。服务端提前断流时，客户端会合成 `error` 事件而不是让消费者永远等待（`:223-234`）——这是「失败必须编码进流」契约的又一次落地。

## 本课小结

- 双层循环把「工具驱动的继续」和「用户/扩展驱动的继续」分开，避免队列语义互相污染。
- steering 插在轮后，follow-up 停在终态后，两者由不同队列与模式控制。
- 取消不是丢弃结果，而是**用错误结果补齐每一个调用**，保证 transcript 完整。
- 公开状态是事件的投影；`agent_end` 之后还要等监听器结束才算 idle。
