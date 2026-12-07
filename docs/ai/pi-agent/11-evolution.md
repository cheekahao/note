# 11 · Git 演化：核心是怎样被一次次失效逼小的

> **一句话结论**：Pi 的 agent 结构经历了「单体实验 → 会话树分化 → transcript 成为事实源 → 边界与能力解耦 → 移除实验层」五个阶段；最关键的转折是 2026-09-16 的 `9e05370b2`，它把提示与工具状态从内存变量下沉为会话里的 system 消息差量。
> **前置**：[10 第一性原理与设计巧思](/ai/pi-agent/10-first-principles) ｜ **下一课**：[12 代码质量](/ai/pi-agent/12-code-quality)
> **数据来源**：本地 `.git`，`git log main`；主分支共 10965 次提交，`packages/agent` 路径 1365 次，`agent-session.ts` 340 次。未联网。

## 时间线

| 阶段 | 时间 | 代表提交 | 发生了什么 |
|---|---|---|---|
| S0 起点 | 2025-08 | `a74c5da11` Initial monorepo setup | npm workspaces + 双 TypeScript 配置 |
| S1 扩张 | 2025-09 ~ 2026-07 | 每月 8–130 次 agent 提交 | provider、工具、扩展逐步铺开 |
| S2 会话模型分化 | 2026-08 | `423e20cb7` separate sessions, branches, and lanes | 会话、分支、lane 三者概念拆开 |
| S3 事实源下沉 | 2026-09 | `9e05370b2` Mid conversation system messages；`466db0fec` canonical session context boundaries | 提示/工具写入 transcript；投影成为权威 |
| S4 解耦与精简 | 2026-10 | `7fd478a2e` remove experimental harness；`24382bedd` decouple MCP from codemode | 核心删掉实验层，能力改为声明式 |
| S5 硬化 | 2026-11 ~ 12 | `6536f8012` drop TypeBox；`4438c58ba` answer every tool call；v1.8.0 | 校验、取消、依赖安全收敛 |

`packages/agent` 按月的提交数在 2026-08 达到 414 次峰值，随后回落到 2026-11 的 18 次。这个曲线与 S2–S4 的重构节奏吻合：**先把结构铺开，再删掉不该在核心里的东西**。

## 决定性重构：`9e05370b2`

提交信息给出了动机原话：

> This change makes system prompt text and tool changes part of the transcript rather than silently rewriting its starting conditions. This lets Pi record when instructions changed or tools became available, restore that state after resuming or navigating branches, and preserve cached prompt prefixes where the upstream supports it.

它跨 `agent`、`ai`、`coding-agent` 三个包，涉及 40+ 文件。逐文件看关键变化：

| 文件 | 变化 | 意义 |
|---|---|---|
| `packages/agent/src/agent-loop.ts` | +98 行，新增 `declareToolChanges()`、`withToolChanges()` | 每次请求前计算工具差量并插入 system 消息 |
| `packages/agent/src/agent.ts` | +51 行 | 状态里 `systemPrompt` 改为从 transcript 重放 |
| `packages/agent/src/types.ts` | +44 行 | 扩展 `SystemMessage` 语义与工具状态类型 |
| `packages/ai/src/utils/transcript.ts` | 增强 | 引入 `getCurrentTools`、`getToolStateChanges`、`collapseSystemMessages` |
| `packages/ai/src/types.ts` | +101 行 | `SystemMessage.sections` / `toolsAdded` / `toolsRemoved` 等成为跨层协议 |
| `packages/ai/src/api/*.ts` | 十余个适配器改动 | 各 provider 按能力处理中途 system 消息 |
| `packages/agent/src/proxy.ts` | +8 行 | 代理路径同步新语义 |

核心 diff 把 `runAgentLoop` 从「直接把 prompts 放进新消息」改成：

```text
旧：newMessages = [...prompts]
新：initialMessages = declareToolChanges(context, prompts)
```

`AgentLoop` 内部的待插入消息也全部经过 `declareToolChanges`。这正对应 [04 消息与 transcript](/ai/pi-agent/04-message-and-transcript)讲的「可执行集与声明集对齐」。

**为什么这是决定性重构**：它改变了系统的真相来源。之前的提示与工具是「初始条件 + 静默改写」，之后是「追加事件 + 重放还原」。分支恢复、扩展热重载、prompt cache 三件事同时因此变得可判定。

## 抽象的反向流动：领域需求把类型推到基础层

同一个提交里，`SystemMessage` 的字段扩展发生在 `packages/ai/src/types.ts`，而不是 `coding-agent`。这是一个清晰的**抽象下沉**证据：

| 需求来源 | 原 belonged | 下沉后位置 |
|---|---|---|
| 会话中途切换工具集 | `AgentSession` 内部状态 | `pi-ai` 的 `SystemMessage` / `ToolStateChanges` |
| provider 能否接受中途 system 消息 | 各适配器自己猜 | `pi-ai` 的 `resolveTranscript` / `Compat` |
| 客户端身份归属 | `Agent` 与 provider 各自处理 | `pi-ai`（提交 `adc5fa9f8`，2026-10-21） |
| 工具参数校验 | `coding-agent` 依赖 TypeBox | `pi-schema`（提交 `6536f8012`，2026-11-01） |

规律：**当两个以上层都需要同一种语义时，它会被推到依赖链的下游包**。这也解释了为什么 `pi-ai` 有 30137 行源码、221 个文件——它不只是「API 客户端」，而是整个系统的协议层。

## 重命名与移除对照

| 旧 | 新/状态 | 提交 |
|---|---|---|
| `ShouldStopAfterTurnContext` | `AgentTurnContext` | `466db0fec` |
| `shouldStopAfterTurn`（返回 boolean） | `finishTurn`（返回 `{ action: "continue" \| "end" }`） | `466db0fec` |
| `packages/ai/src/utils/typebox-helpers.ts` | `string-enum.ts` | `6536f8012` |
| `MCP_TYPESCRIPT_PREAMBLE`、`mcpStructuredContentSchema()` | 删除，改为结果自描述 | `24382bedd` |
| `packages/agent/src/harness/**` 实验层 | 从 `pi-agent-core` 移除 | `7fd478a2e` |
| Pico 实验实现 | 独立为 `packages/durable` | `080160162` |

`466db0fec` 的类型 diff 很能说明问题：`shouldStopAfterTurn` 只能说「停不停」，而 `finishTurn` 能表达「保证下一次请求」——后者是前面 [03 Agent 循环](/ai/pi-agent/03-agent-loop)里「工具结果/队列已满足时不额外多发一次」的前提。类型变强，是因为调度规则变细了。

`7fd478a2e` 一次性删掉 agent 包里的实验 harness、benchmark 与大量文档，说明维护者明确选择「核心只保留被产品验证过的机制」。这与 README 里 "skips features like sub-agents and plan mode" 的产品立场一致。

## 演化前后对比（7 个维度）

| 维度 | 2026-08 之前 | 2026-12 现状 |
|---|---|---|
| 提示与工具状态 | 进程内变量，可在请求前静默改写 | transcript 里的 system 消息差量，重放还原 |
| 会话结构 | 线性 / 简单分叉 | 树 + leaf + 压缩边界 + context_edit |
| 停止决策 | `shouldStopAfterTurn: boolean` | `finishTurn` 三态 + 边界事件 |
| 模型选择 | 固定 model | virtual model + `prepareRequest` 路由 + 分支状态条目 |
| 校验依赖 | TypeBox 运行时 | `pi-schema`，无 TypeBox 运行时依赖 |
| 能力识别 | codemode 解析 MCP 脚本与 schema | `reachesTools(input)` 声明，单向依赖 |
| agent 核心 | 含实验 harness、session 实现 | 6 个文件 2549 行，只剩循环与协议 |

## 演化规律

1. **失败驱动，而非规划驱动**：`4438c58ba` 修取消后漏结果、`f715a15c1` 修流式参数解析、`c0b022eb1` 修并run期间提交的 prompt——都是具体 bug 推动结构变化。
2. **领域需求反向驱动基础层**：会话需要重放 → `pi-ai` 增加 transcript 工具；扩展需要校验 → `pi-schema` 独立；provider 需要身份 → `pi-ai` 接管 attribution。
3. **删减与新增同样重要**：2026-10 的 harness 移除、2026-10 的 MCP 解耦、2026-11 的 TypeBox 移除，都是「把不属于这一层的东西拿出去」。
4. **版本节奏稳定**：v1.0.0 在 2026-10-01，v1.8.0 在 2026-12-03，两个月八个 minors；每个版本前都有 `Add [Unreleased] section` 提交，文档与代码同步。

## 如何自己复核

```bash
cd /Users/cheeka/code/pi
git log main --format="%h %ad %s" --date=short -- packages/agent | head -50
git show 9e05370b2 -- packages/agent/src/agent-loop.ts
git show 466db0fec -- packages/agent/src/types.ts
git show 24382bedd --stat
```

## 本课小结

- 五阶段演化把「核心变小」和「协议变厚」同时完成。
- `9e05370b2` 是真相来源的转折点，`466db0fec` 是调度语义的转折点。
- 抽象下沉的触发条件是「两个以上层需要同一种语义」。
- 下一章用实测数字评估这套结构现在还能不能改。
