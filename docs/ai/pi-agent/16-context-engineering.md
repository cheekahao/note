# 16 · 上下文工程：从 transcript 到 provider 请求的四层管线

> **一句话结论**：Pi 不把上下文当成「把历史消息塞进窗口」，而是建成一条可插拔管线：会话投影 → 扩展变换 → LLM 消息转换 → provider 能力适配。提示词与工具声明以差量形式贯穿其中，压缩则是写回 transcript 的显式检查点，而不是悄悄截断。
> **前置**：[15 提示词工程](/ai/pi-agent/15-prompt-engineering) ｜ [08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction) ｜ **回看**：[14 全景导图](/ai/pi-agent/14-mindmap)

## 本课要回答的问题

同一个会话，Claude 与 OpenAI 收到的请求结构可能完全不同；扩展想裁剪历史，又不能把提示词和工具声明一起裁掉；上下文快满时，压缩不是删消息而是生成检查点。这些事分别由谁负责、按什么顺序发生？这一章把从会话文件到 HTTP 载荷的链路拆开。

## 核心原理：四层管线

```mermaid
flowchart TD
    subgraph S["会话层"]
        direction TB
        S1["JSONL 会话树"]
        S2["buildSessionProjection"]
        S1 --> S2
    end
    subgraph X["变换层"]
        direction TB
        X1["context 事件"]
        X2["transformContext"]
        X3["context_with_system"]
        X1 --> X2 --> X3
    end
    subgraph C["转换层"]
        direction TB
        C1["convertToLlm"]
        C2["normalizeContext"]
        C1 --> C2
    end
    subgraph A["适配层"]
        direction TB
        A1["resolveTranscript"]
        A2["resolveTranscriptTools"]
        A1 --> A2
    end
    S --> X --> C --> A
```

| 层 | 输入 → 输出 | 谁可以改 | 证据 |
|---|---|---|---|
| 会话层 | 会话条目树 → `AgentMessage[]` | 会话管理器，按 branch/压缩边界投影 | `packages/coding-agent/src/core/session-manager.ts` |
| 变换层 | `AgentMessage[]` → `AgentMessage[]` | 扩展 `context` / `context_with_system`、`prepareRequest` | `packages/coding-agent/src/core/sdk.ts:430-434` |
| 转换层 | `AgentMessage[]` → `Message[]` → `TranscriptContext` | `convertToLlm`、`normalizeContext` | `packages/agent/src/agent-loop.ts:399-406` |
| 适配层 | `TranscriptContext` → provider 载荷 | `resolveTranscript`、`resolveTranscriptTools` | `packages/ai/src/utils/transcript.ts:115-120, 252-263` |

`prepareRequest`（`agent-loop.ts:228-248`）夹在消息准备与流式请求之间，可以整体替换 `context`、模型与思考档位。它是「按模型改上下文」的官方插槽，例如把虚拟模型路由到不同真实模型。

## 第一层：会话投影决定「哪些消息算当前上下文」

上下文不是会话文件里的全部条目，而是 `buildSessionProjection` 对当前分支的投影：压缩边界之前的消息被摘要替代，`context_edit` 按目标覆盖内容，分支摘要替换被放弃的分支。这部分在 [08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction) 已经讲过，这里只强调一点：**投影结果是上下文工程的输入**，后面所有变换都作用在投影后的消息列表上，而不是原始 JSONL。

## 第二层：transformContext 与双阶段扩展注入

`transformContext` 是 agent-loop 里唯一的上下文变换插槽（`agent-loop.ts:397-401`）。宿主在 SDK 层把它接给扩展 runner（`sdk.ts:430-434`），于是每次请求前都会跑 `emitContext`。

`emitContext`（`runner.ts:1318-1370`）刻意分成两阶段：

| 阶段 | 事件 | 看到的消息 | 处理器改了会怎样 |
|---|---|---|---|
| 1 | `context` | 只有非 system 消息 | Pi 用 `restoreSystemMessages` 把提示词与工具声明恢复回来（`runner.ts:1325-1335`） |
| 2 | `context_with_system` | 完整 transcript，含 system 消息 | 输出原样使用，处理器自己负责保留首条 system 消息（`runner.ts:1349-1364`） |

类型注释把边界写得很直白（`extensions/types.ts:905-925`）：`context` 处理器「不能丢掉提示词与工具状态，也不需要保留它们」；`context_with_system` 处理器「拥有提示词与工具声明」。如果第二阶段把首条 system 消息删了，runner 只报错不回滚——因为 provider 从首条 system 消息读提示和初始工具声明，丢掉就意味着请求没有 prompt。

这是一条清晰的能力分级：**普通扩展只能裁剪对话，高级扩展才被允许碰系统状态**，而且后者要自己承担破坏 prompt cache 的后果。

`before_agent_start` 发生在更早的 `_prepareRun`（`agent-session.ts:2033-2084`）：它拿到 `systemPromptOptions`，可以改工具集合、追加消息、设置 `forceSystemPrompt`，然后 Pi 才应用 loadout 并生成提示词差量。所以「改提示词」和「改上下文」是两个不同时机、不同权限的操作。

## 第三层：工具状态也是上下文的一部分

工具不是每轮重复全量声明。`transcript.ts` 把工具状态建模成 system 消息上的差量：

- `toolsAdded` / `toolsRemoved` 记录在 system 消息里（`transcript.ts:57-66`）；
- `getToolStateChanges` 比较两版工具定义，定义变化算「先删后加」（`transcript.ts:150-167`）；
- `declarationsEqual` 用 JSON 序列化比较声明，特意避开 deep-equal 依赖（`transcript.ts:132-142`）。

provider 对「中途改工具」的支持被归为三档（`transcript.ts:221-230`）：

| 档位 | 语义 | `resolveTranscriptTools` 的做法 |
|---|---|---|
| `none` | 只有顶层工具列表，始终是当前工具集 | 顶层放当前工具，折叠全部 system 消息 |
| `additions` | 可以中途加工具，不能删或重定义 | 顶层放到最后一次非加法变更后的工具状态，之后的加法就地保留 |
| `changes` | 每条 system 消息就地声明工具，同名覆盖 | 顶层留空，全部就地声明 |

`additions` 档的折叠点由 `findLastNonAdditiveToolChange` 决定（`transcript.ts:204-219`）。注释里记了一个 2026-10 实测的坑：Kimi K3 会忽略「被删除后又用同名重新声明」的工具，所以同名重定义也算非加法变更。**缓存前缀只在真正必要时失效一次**，这是工具差量设计的直接收益。

## 第四层：provider 能力适配

`resolveTranscript`（`transcript.ts:115-120`）根据模型的 `supportsMidConvoSystemMessages` 决定：

- 支持 → 原样保留所有 system 消息；
- 不支持 → `collapseSystemMessages` 把重放后的系统消息放到头部，丢掉其余 system 消息（`transcript.ts:108-112`）。

调用点集中在各 API 实现里，例如 `openai-completions.ts:219`、`anthropic-messages.ts:701`、`openai-responses.ts:156`。这意味着**同一份 transcript 在不同 provider 下会呈现不同结构**，但重放出的当前提示语义一致。

`normalizeContext`（`transcript.ts:30-34`）则是进入 provider 前的统一入口：把 `systemPrompt` 与 `tools` 折成一条带头 system 消息，保证下游只需要处理 `TranscriptContext`。

## 运行时注入：steering 与 followUp

上下文不仅在请求前被变换，也会在**运行中**被插入。`AgentSession` 维护两个队列（`agent-session.ts:447-450`）：

| 队列 | 语义 | 投递时机 |
|---|---|---|
| `steering` | 打断当前回合，插入新指令 | agent-loop 在工具批次之间优先消费 |
| `followUp` | 等当前回合结束再处理 | 没有更多工具调用与 steering 消息时投递 |

`prepareRun` 还会把 `_pendingNextTurnMessages` 作为本轮上下文一起注入（`agent-session.ts:2066-2068`）。这三者与 [03 Agent 循环](/ai/pi-agent/03-agent-loop) 的双层循环配合：外层决定要不要再开一次运行段，内层在一轮里处理流式响应和工具批次。

## 压缩：显式检查点，不是隐式截断

`shouldCompact`（`compaction.ts:267`）用三个量判断：当前 token 估计、上下文窗口、`reserveTokens`。默认配置是 `reserveTokens=16384`、`keepRecentTokens=20000`（`compaction.ts:126-129`）。

切点选择在 turn start（`findCutPoint`，`compaction.ts:448-474`），从后往前累积 token，达到 `keepRecentTokens` 就切。这样保住的是完整的最近几轮，而不是从消息中间劈开。

摘要不是自由发挥。`SUMMARIZATION_PROMPT`（`compaction.ts:509-537`）规定了固定结构：

```text
## Goal
## Constraints & Preferences
## Progress (Done / In Progress / Blocked)
## Key Decisions
## Next Steps
## Critical Context
```

已有摘要时走 `UPDATE_SUMMARIZATION_PROMPT`（`compaction.ts:542-584`），要求保留旧信息、更新进度与下一步。生成结果经 `getSummarizationFailure` 检查：如果因 token 上限截断，摘要不会被写成检查点（`compaction.ts:587-592`）。最后摘要作为 `CompactionEntry` 写回会话树，成为后续投影的事实源。

**压缩是写操作，不是读时裁剪**——这是它和普通「消息窗口截断」最大的区别。

## 权衡与失效模式

| 设计 | 收益 | 代价 / 边界 |
|---|---|---|
| 双阶段 context 事件 | 普通扩展碰不到提示词与工具声明 | 高级扩展要自己保证首条 system 消息不丢 |
| 工具差量声明 | prompt cache 前缀尽量稳定 | provider 支持分三档，行为需在真机验证 |
| `resolveTranscript` 折叠 | 兼容不支持中途 system 消息的 provider | 中途注入的 system 内容会被折叠逻辑处理，扩展需理解语义 |
| 压缩写成检查点 | 可回放、可分支、可审计 | 摘要质量依赖 LLM；截断会被拒绝写入 |
| steering / followUp 队列 | 运行中可改上下文 | 时序复杂，调试要看队列状态而不只是消息列表 |

## 常见误区

- **误以为上下文就是消息数组**。提示词与工具声明也在上下文里，只是以 system 消息差量的形式存在。
- **误以为所有 provider 看到一样的请求**。`supportsMidConvoSystemMessages` 与工具支持档位会改变实际载荷结构。
- **误以为压缩是「删旧消息」**。它生成摘要检查点并写回会话树；原始分支仍可恢复。
- **误以为 `context` 处理器能改提示词**。它只能改对话部分，Pi 会在返回后恢复系统状态。

## 本课小结

- 上下文是一条四层管线：会话投影 → 扩展变换 → LLM 转换 → provider 适配；每层都有明确的输入、输出与可改方。
- 提示词与工具状态以差量存在于 transcript，`resolveTranscript` / `resolveTranscriptTools` 把它们适配到不同 provider 能力。
- 压缩是把摘要写成检查点的显式操作，配合 steering / followUp 队列，构成运行时的上下文治理。

至此本系列从一次请求走到完整运行时：链路 → 循环 → 边界 → 演化 → 提示词与上下文工程。回到 [专栏导读](/ai/pi-agent/) 重读三条不变量，或用 [14 全景导图](/ai/pi-agent/14-mindmap) 做一次 3 分钟复述。
