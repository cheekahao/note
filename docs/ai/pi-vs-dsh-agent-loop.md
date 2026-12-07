# pi 与 deepseek-harness 的 Agent Loop 对比：极简嵌入与可恢复状态机

> **一句话结论**：两者都是 turn-based ReAct 循环，但「状态放在哪里」决定了分野——pi 把状态留在内存消息数组与回调钩子里，追求嵌入自由；deepseek-harness（下称 dsh）把状态提升为 append-only Session 事件日志加显式 Phase 状态机，追求可恢复、可审计、可治理。两者不是同源实现，只是解决的问题集高度重合。
> **事实基线**：2026-12-04 的本地源码快照（`/Users/cheeka/code/pi`、`/Users/cheeka/code/deepseek-harness`）。核心实现 pi 6 文件 2549 行、dsh 6 文件 2051 行；本文所有行号按该快照核对。pi 侧背景见 [Pi Agent 源码解读](/ai/pi-agent/)，dsh 侧机制见 [Agent Harness 原理](/ai/harness/)，本文不重复两条主线。

## 先给结论：三条判断

| 判断 | 结论 | 依据强度 |
| --- | --- | --- |
| 是不是同一套代码 | 不是。pi 独有标识（`PI_ATTRIBUTION`、`agentLoopContinue`、`AgentEventSink` 等）在 dsh 的 `packages/` + `apps/` 源码中命中为 0，dsh 的 `vendor/` 只有 Cordis 框架族 | 强 |
| 有没有关系 | 有，但限于 LLM 协议层。dsh 显式依赖 `@earendil-works/pi-ai@1.3.0`，通过 `llm-pi-ai` 适配层使用其模型目录与流式 API，并带补丁；agent 核心自研 | 强 |
| 谁更好 | 不存在绝对优劣。pi 赢在简单与可嵌入，代价是状态易失；dsh 赢在可恢复与可治理，代价是概念负荷与灵活性收紧 | 取决于场景 |

第二条容易被误读：dsh 用 pi 的是 provider/协议层，不是 loop。这一点决定了本文的比较对象——**两套独立设计的 agent loop**，而非上下游关系。

## 两套循环的骨架

两者的共同外壳都是「模型流式输出 → 工具调用 → 结果回填 → 判断终止」，差异集中在谁来驱动、状态存哪里。

```mermaid
flowchart TD
    S["共同外壳：流式请求与工具回填"] --> PI
    S --> DSH
    subgraph PI["pi-agent-core"]
        direction TB
        P1["Agent 类：内存 state 与双队列"]
        P2["runLoop：外层 follow-up 与内层工具批次"]
        P3["StreamFn 注入 provider"]
        P1 --> P2 --> P3
    end
    subgraph DSH["dsh core/agent-loop"]
        direction TB
        D1["AgentLoop 服务：工厂与生命周期"]
        D2["ReactLoopAgent：idle/running/maintenance"]
        D3["Session 事件日志：唯一事实源"]
        D1 --> D2 --> D3
    end
```

pi 的 `runLoop()`（`packages/agent/src/agent-loop.ts:172-330`）是两层 `while`：外层轮询 follow-up，内层处理工具与 steering 注入。dsh 的 `ReactLoopAgent`（`packages/core/agent-loop/src/agent.ts:111`）由 `kick()` 驱动 `turn()` → `preStep()` → `step()` → 单次 LLM `attempt`，是显式状态机而非嵌套循环。

## 相同点：共同解决的那批问题

| 问题 | pi 的做法 | dsh 的做法 |
| --- | --- | --- |
| 中途插入用户消息 | steering 队列在轮后注入，follow-up 在停止前注入（`agent.ts:149-180`） | inbox projection 分 `next-turn` / `next-step`，支持 splice / replace / remove（`inbox.ts`） |
| 工具批处理 | 先串行准备、再 `Promise.all` 并发，结果消息按来源顺序发（`agent-loop.ts:646-654`） | 有界滚动池，默认 10（`constants.ts:6`），独占工具设屏障 |
| Provider 解耦 | `StreamFn` 由宿主注入，核心只依赖 `pi-ai` / `pi-schema`（`stream-fn.ts:3-19`） | 模型适配层在 `llm/` 包，主循环只认 `AgentModel` 接口 |
| 取消传播 | 一条 `AbortSignal` 贯穿，被取消的批次也补齐错误结果（`agent-loop.ts:488-513`） | Phase 的 abort controller + `wakeDriver` latch（`agent.ts:232-254`） |
| 事件化可观测 | `AgentEventSink` 发出 message / tool / turn / agent 事件 | Session 日志 + Cordis `waterfall` / `serial` 事件链 |
| 上下文构造 | 边界处 `transformContext` → `convertToLlm`（`agent-loop.ts:398-404`） | `canonicalHeader` + surface generation + `deepFreeze`（`agent.ts:652-660,714-722`） |

两行「取消传播」尤其值得对照：它们解决的是同一个 bug 类别——**工具调用必须有配对结果，否则下一次请求会被 provider 拒绝**。pi 用错误结果兜底，dsh 用 `ToolCallRecovery` 从 session 事件回放未完成结果（`agent.ts:359-377`）。

## 核心差异：状态放在哪里

| 维度 | pi agent loop | dsh agent loop |
| --- | --- | --- |
| 状态载体 | 内存 `AgentMessage[]`，工具结果原地 push（`agent-loop.ts:284`） | append-only Session 事件日志，每次请求 `deriveMessages()`（`agent.ts:718`） |
| 调度粒度 | turn / tool 两层 | turn / step / attempt 三层，`max-tokens` 跨 step 粘滞（`agent.ts:369`） |
| 工具并发 | `Promise.all` 无上限，per-tool `executionMode` 覆盖 | 有界池 + 独占屏障 + 启动前重新分类 |
| 中断语义 | abort → 合成 error tool result，硬退出 | 结构化 cause + latch 唤醒，保留可见前缀并结算（`assistant-stream.ts:122-125`） |
| 失败恢复 | 全局 catch 合成一条 error message（`agent.ts:542-558`） | 从 session 事件回放未完成 tool result，批内部分失败保留已完成结果 |
| 扩展方式 | 8+ 配置回调（before/afterToolCall、finishTurn、prepareRequest…） | Cordis 事件 + projection 注册，不改核心即可拦截每步 |
| 持久化与回放 | 核心无；SessionManager 在上层 coding-agent | 内建 crash repair、resume、fork（`index.ts:761-841`） |
| 测试投入 | 5 文件 4238 行 | 32 文件 15303 行 |

`max-tokens` 粘滞是个小细节，但很能说明设计取向：dsh 一旦某 step 触顶，后续正常完成的 step 不允许把 turn 结论降级为 completed（`agent.ts:369-377`）。这类「不让局部成功掩盖全局失败」的约束，在纯内存模型里通常靠外层 if 补，在有状态机里可以变成不变量。

## 强项与代价

pi 的强项是**认知负荷低、嵌入自由**：6 个文件可以读完，`StreamFn` 让 provider 完全可插拔，无框架锁定，回调钩子改行为不用碰核心，没有持久化开销。代价也直接对应：进程崩溃即丢状态，长任务无法续跑；`Promise.all` 并发无上限，几十个工具同时执行容易打爆资源；多进程 / 多 agent 协调要自己造；token 超限靠「失败所有工具调用」兜底，是防御式修补而非结构性保证。

dsh 的强项是**日志即事实源**：任意时刻可重建请求、审计、回放、崩溃恢复；并发有界，负载可控；插件事件链允许不改核心拦截每步；取消/唤醒状态机区分 disposed / user / parent / hook，避免清理期间被误唤醒。代价是**概念成套**：Phase、projection、surface、fiber、scope 要一起理解，强依赖 Cordis 全家桶不可拆用；每请求 `deepFreeze` 与派生消息有固定开销；灵活性被约束——`agent/request` 钩子在 preStep 已选定模型后不允许再改 provider / model（`agent.ts:625-630`）。

| 你的处境 | 更适合 | 原因 |
| --- | --- | --- |
| 嵌入式 SDK、短会话、provider 实验 | pi | 状态易失可接受，注入点足够多 |
| 一次性深度研究，失败重跑整轮 | pi | 不需要 resume / fork，省掉持久化的固定成本 |
| 长会话生产 harness、多 agent 平台 | dsh | resume、审计与崩溃恢复是刚需 |
| 强合规、逐步可解释、人在环 | dsh | 事件日志让每步可回放，preStep 可插拔拦截 |

## 证据索引

| 主题 | pi | dsh |
| --- | --- | --- |
| 主循环 | `packages/agent/src/agent-loop.ts:172-330` | `packages/core/agent-loop/src/agent.ts:271-600` |
| Agent 类与状态 | `packages/agent/src/agent.ts:149-180,542-558` | `packages/core/agent-loop/src/agent.ts:52-60,111,232-254` |
| 工具执行 | `packages/agent/src/agent-loop.ts:488-513,646-654` | `packages/core/agent-loop/src/constants.ts:6`、`core/tools/src/batch.ts` |
| 上下文与冻结 | `packages/agent/src/agent-loop.ts:398-404` | `packages/core/agent-loop/src/agent.ts:652-660,714-722` |
| 生命周期服务 | `packages/agent/src/agent.ts` | `packages/core/agent-loop/src/index.ts:290,761-841` |

## 参考与延伸阅读

- 站内：[Pi Agent 源码解读](/ai/pi-agent/) · [03 双层循环与取消语义](/ai/pi-agent/03-agent-loop) · [Agent Harness 原理](/ai/harness/) · [21 日志即真相](/ai/harness/21-log-as-truth) · [22 主循环状态机](/ai/harness/22-agent-loop-and-token-meter) · [Agent框架选型](/ai/agent-frameworks-comparison)
- 上游仓库：`earendil-works/pi` 的 `packages/agent`、`deepseek-ai/deepseek-harness` 的 `packages/core/agent-loop`
- 口径说明：本文是静态源码对比，未运行端到端 agent；行数与测试规模为上述快照的 `wc -l` / `find` 结果，随上游提交会变化。
