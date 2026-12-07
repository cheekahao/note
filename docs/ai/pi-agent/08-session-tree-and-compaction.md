# 08 · 会话树与压缩：日志是真相，投影才是视图

> **一句话结论**：Pi 从不删除会话历史——分支靠 `id`/`parentId` 共存于同一 JSONL，压缩只是追加一个 `compaction` 条目并改变「从哪个点开始读取」，`context_edit` 也只改投影不改原条目；因此任意时刻都能回到压缩前的现场。
> **前置**：[07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills) ｜ **下一课**：[09 MCP 与 CodeMode](/ai/pi-agent/09-mcp-and-codemode)

## 本课要回答的问题

压缩会不会丢掉历史？切到另一条分支后，旧分支的上下文怎么处理？扩展改了一条旧消息，原始内容还在吗？

## 会话文件是一棵追加树

格式文档 `packages/coding-agent/docs/session-format.md:1-5` 说得很直接：JSONL 每行一个带 `type` 的 JSON 对象，条目用 `id` / `parentId` 连成树，分支不需要新文件。

| 版本 | 变化 |
|---|---|
| v1 | 线性序列，加载时自动迁移 |
| v2 | 树结构，`id`/`parentId` |
| v3 | `hookMessage` 角色改名为 `custom`，统一扩展消息 |

条目类型共 11 种（`packages/coding-agent/src/core/session-manager.ts:183-194`）：`message`、`thinking_level_change`、`model_change`、`usage`、`compaction`、`branch_summary`、`custom`、`custom_message`、`context_edit`、`label`、`session_info`。

`SessionManager` 维护一个 leaf 指针；从 leaf 回溯到 root 的路径就是**活动分支**，它提供下一次模型请求的历史（`docs/how-pi-works.md:3-5`）。从更早条目继续会创建新分支，而不是截断旧分支。

```mermaid
flowchart TD
    subgraph T["同一 JSONL 文件内的树"]
        direction TB
        U1["user 消息"]
        A1["assistant"]
        T1["toolResult"]
        L1["当前 leaf 分支"]
        BS["branch_summary"]
        L2["另一分支 leaf"]
        U1 --> A1 --> T1 --> L1
        T1 --> BS --> L2
    end
    subgraph P["投影"]
        direction TB
        CE["buildContextEntries 处理压缩边界"]
        ED["context_edit 按目标覆盖内容"]
        PR["buildSessionProjection 输出可发给模型的消息"]
        CE --> ED --> PR
    end
    T --> P
```

## 投影：从原始条目到模型可见消息

`docs/session-format.md:225-245` 给出精确规则：

1. `buildContextEntries()` 从 leaf 走到 root 收集路径。
2. 若路径上有 `CompactionEntry`，只取**最后一个**：包含它本身、从 `firstKeptEntryId` 到它之前的非 system 条目、以及它之后的条目。
3. `buildSessionProjection()` 对每个目标应用最新的 `context_edit`。
4. `buildSessionContext()` 把条目转成消息：`compaction` → 完整 system checkpoint + 摘要；`branch_summary` → 摘要消息；`usage` / `custom` / `context_edit` 自身不产出上下文消息。

`ProjectedSessionEntry` 同时保留 `sourceEntry` 与 `messages`（`session-manager.ts:209-214`）。注释写明 `messages` 是「应用 context edits 后模型可见的消息」，原始条目不被修改。

这正是 [04 消息与 transcript](/ai/pi-agent/04-message-and-transcript)里「状态由重放推导」的持久化版本：**投影是视图，日志才是事实**。

## 压缩：追加摘要，不删除旧条目

`docs/compaction.md` 给出触发条件：

```text
contextTokens > contextWindow - reserveTokens
```

默认 `reserveTokens = 16384`，可配置。它只决定何时开始压缩；摘要请求本身用模型输出上限，并按需要缩减以保证输入输出都装得下。

检查点分布在四个位置（`packages/coding-agent/src/core/agent-session.ts`）：

| 时机 | 入口 | 代码 |
|---|---|---|
| 工具批次结束后、下一轮请求前 | `prepareNextTurnWithContext` | `:991-993` |
| 每次请求前的模型路由后 | `prepareRequest` | `:925-927` |
| 新用户 prompt 之前 | `_prepareRun` | `:2033-2039` |
| run 结束后的 overflow 恢复 | `_checkCompaction` | `:3234-3300` |

`_runAutoCompaction()` 的 `reason` 只有两种：`"threshold"` 与 `"overflow"`（`:3315`）。手动 `/compact` 走 `AgentSession.compact()`，最终调用同一个底层 `compact()` 函数，区别是手动入口不支持重试。

压缩流程（`docs/compaction.md`「How It Works」）：

1. 从投影末尾向前累计 token 估算，到 `keepRecentTokens`（默认 20k）处确定切点。
2. 收集从上一个压缩边界到切点之间的消息。
3. 调 LLM 生成结构化摘要，若有上一次摘要则作为迭代上下文传入。
4. 追加 `CompactionEntry`，记录 `summary`、`firstKeptEntryId`、`tokensBefore`、边界 `systemMessage`。
5. 下次请求时，用摘要替代切点之前的内容。

`CompactionEntry.systemMessage`（`session-manager.ts:91-104`）保存压缩边界处完整的提示与工具状态。因此压缩不会让「模型以为工具集回到过去」——边界自带快照。

`packages/coding-agent/src/core/compaction/compaction.ts:1-6` 强调它是纯函数：I/O 由 SessionManager 负责，压缩后会话重新加载。这让压缩逻辑可以独立测试。

## 文件操作随摘要累积

`compaction.ts:45-80` 的 `extractFileOperations()` 把前一次压缩的 `readFiles` / `modifiedFiles` 与本轮消息中的工具调用合并，写进新条目的 `details`。所以经过多次压缩，Pi 仍知道整个会话读过、改过哪些文件。

摘要请求禁用 prompt-cache 写入（`docs/compaction.md`）：这类一次性 prompt 几乎不会被复用，写入是浪费。这是 [05 Provider 抽象](/ai/pi-agent/05-ai-provider)里成本意识在压缩路径上的延伸。

## 分支摘要：换路时带走上下文

`branch_summary` 在 `/tree` 切换分支时生成，摘要被放弃的路径直到共同祖先（`docs/session-format.md:149-157`）。`fromId` 指向旧 leaf，`parentId` 是新分支起点。原始分支仍在文件里，可以随时切回。

`AgentSessionRuntime.fork()`（`packages/coding-agent/src/core/agent-session-runtime.ts:285-374`）支持两种位置：

- `position: "at"`：从选中的条目开始分叉，`targetLeafId` 就是它的 id。
- `position: "before"`：要求选中的是 user 消息，分叉点是它的 parent，并把选中文本带回编辑器（`:305-309`）。

切换 session 前会先 `abort()` 并 settle 当前响应，让被中止的轮次（含工具结果）写入旧会话（`agent-session-runtime.ts:186-197`）。这是「切换不丢数据」的关键顺序。

## context_edit：只改视图的追加操作

`ContextEditEntry`（`session-manager.ts:174-180`）带 `targetId` 与 `replacement`：`null` 表示从模型上下文省略目标，非 null 只替换内容。`docs/session-format.md:147` 补充了三条语义：

- 多条 edit 指向同一条目时，活动分支上最新的一条生效。
- edit 是分支相对的：跳到 edit 之前的节点，原内容会重新出现。
- 原始条目不被修改。

这给扩展提供了「修正上下文而不篡改历史」的原语，与 [07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills)里的边界草稿一起构成可审计的上下文治理。

## 常见误区

| 误区 | 事实 |
|---|---|
| 压缩是删除旧消息 | 只是追加摘要并改变读取起点 |
| 分叉会复制或截断会话 | 同一 JSONL 内共存多条路径 |
| 扩展改消息会覆盖原文 | `context_edit` 是追加条目，原文保留 |
| 切换 session 直接换文件句柄 | 先 abort、settle、写盘，再重建 runtime |

## 本课小结

- 会话是树，投影是路径 + 压缩边界 + context edits 的计算结果。
- 压缩追加摘要条目，`firstKeptEntryId` 决定新起点，原历史不动。
- 边界自带 system 快照，压缩不会让工具声明错位。
- 分支切换先 settle 再重建，保证旧会话完整。
- 下一章看外部工具（MCP）与代码模式（CodeMode）如何接入这套体系。
