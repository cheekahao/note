# 22 · 主循环 turn/step 状态机与 Token 计量

> **一句话结论**：主循环用 `kick / turn / preStep / step` 四层结构把"驱动、回合、准入、请求"分开，所有跨层策略集中挂在 `agent/pre-step` waterfall；而成本没有单一上限常量，由 TokenMeasurement 在某个 `logRevision` 上给出可复现的压力快照。
>
> **对照缺陷：P1（策略焊死主循环）、D5（无计量、全量入窗）**｜**附带交付：Token 计量与成本/延迟**
>
> **本课修的是**：MVP `stage1()` 单函数五职责，没有宿主预算，runaway 只能靠测试代码 `< 12` 硬截断；第 06 课的 `len/4` 估算器只给一个数，既不区分基线，也不支持增量。
>
> 前置：[第 21 课 · 日志即真相](/ai/harness/21-log-as-truth) ｜ 下一课：[第 23 课 · 组合部署与信任边界](/ai/harness/23-composition-and-trust)

## 本课要回答的问题

第 21 课把日志立成唯一真相，压缩改 surface 不改日志，`--stage 2` 的「无任何日志可查」与「无共同祖先 seq」被推翻。但那份事件日志由谁按序写入、`turn/start` 与 `step/end` 什么时候落、成本按什么单位切，第 21 课都没有回答——把这三件事写进日志的 `stage1()` 至今是一个单函数。本课接手 P1 与 D5：把循环拆成可结算的四层，并让成本可归因。

打开 MVP 的 `stage1()`，你会看到一个约 50 行的函数同时负责装配提示、调模型、校验、执行、回填和停止判断。代码不长，但职责挤在一起：想加一条“请求前判压”，只能在循环里插 `if`；正常循环没有步数上限，`< 12` 只存在于后面的 runaway 对照实验中。

本课要回答：

1. `agent.ts` 里的 `kick / preStep / turn / step` 各自负责什么？边界为什么这样划？
2. 外部新消息进来时，为什么不能直接打断正在执行的 step？
3. **这个任务最多花多少钱**——这个问题在这个架构里能不能被回答？

## 概念澄清

| 概念 | 是什么 | 为什么需要它 | 没有它会怎样 |
|---|---|---|---|
| **`kick()`** | 驱动层：循环调用 `turn()` 直到不再唤醒，在外层收口异常并 `finally` 复位 phase；自己不发请求 | 把「驱动与异常收口」从回合体里拿出来 | 异常散落在循环体里，phase 停在错误值，后续唤醒判定失真 |
| **`turn()`** | 一个回合，内部循环多个 step，负责写 `turn/start` / `turn/end`；它本身不直接调模型 | 给「一次用户意图」一个可结算的边界 | 没有回合边界，压缩、唤醒、结算都找不到挂载点 |
| **`step()`** | 一次模型请求加其工具调用，写 `step/start` / `step/end`；它是 turn 的内层单位，**一个 turn 含多个 step** | 让请求与工具执行成为可数、可计量的最小单元 | 步数只能靠测试代码 `< 12` 硬截断，预算无处对齐 |
| **`preStep()`（admission）** | 进入 step 前的准入点：认领 inbox、取 model selection、`tools.resolve()`、`systemPrompt.assemble()`、跑 `agent/pre-step` waterfall，返回 enter 或 reject | 把压缩、改写、拒绝集中到唯一挂载点，是 P1 的落点 | 策略只能塞进循环体，加一条「请求前判压」就要改主循环 |
| **inbox / phase** | inbox 是外部输入的排队处，不直接进模型；phase 是 `idle` / `running` / `wakeRequested` 三态唤醒机 | 让新输入不打断正在执行的 step，同时唤醒不丢、不重复驱动 | 输入直接打断 step；或唤醒丢失、同一 turn 被重复驱动 |
| **`TokenMeasurement`** | 某个 `logRevision` 上的 detached immutable 压力快照：双基线、带符号增量、节点明细与总量 | 让成本可复现且支持 O(1) 增量，替代 `len/4` 单点估算 | 只有一个数：分不清基线、不支持增量，压不动 O(n) 全量扫描 |

## 核心原理

### 如果没有这个机制会怎样

MVP 的正常循环把驱动、请求、校验、执行和回填焊在同一个函数体里。下面是保留职责关系的简化伪代码，不是逐行源码：

```js
// 反例：职责焊死的简化伪代码
while (true) {                        // 正常循环没有宿主步数预算
  const prompt = renderSystem() + renderHistory();   // 装配
  const res = await callModel(prompt);               // 请求
  runTools(res.toolCalls);                           // 校验、执行、回填
  if (!res.toolCalls?.length) break;                 // 只依赖自然停止
}
```

这些职责互相牵连：没有准入层，上下文改写和请求前拒绝只能塞进循环体；没有 phase，唤醒语义不清；没有计量，预算只能拍一个数。

### 主循环结构

以下伪代码依据 `packages/core/agent-loop/src/agent.ts`：

```ts
kick():      while (await this.turn()) {}          // 驱动边界收口异常，finally 复位 phase
turn():      append('turn/start')
             while (true) {
               preStep() -> { enter | reject }     // admission
               append('step/start')
               step()                              // 一次模型请求 + 工具调用
               append('step/end')
               if (!shouldContinue) break
             }
             append('turn/end'); return shouldWakeAgain
step():      renderPrompt() → prepareRequest()/refreshContext() → 流式请求
             → assistant/message → tool/call* → 结算
```

四层的职责可以用一句话概括：`kick()` 驱动多个 turn 直到不再唤醒，并在外层收口异常、`finally` 复位 phase；`turn()` 是一个回合，内部多个 step，负责写 `turn/start` / `turn/end`；`preStep()` 是准入，决定 enter 还是 reject；`step()` 是一次模型请求加工具调用，负责写 `step/start` / `step/end`。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Running: kick 启动
    Running --> Running: 准入通过
    Running --> WakeRequested: 新输入入 inbox
    WakeRequested --> Running: 当前 turn 结束后认领
    Running --> Idle: 不再唤醒
    Idle --> [*]
```

### admission：所有跨层策略的统一挂载点

`preStep()` 做五件事，然后跑 `agent/pre-step` **waterfall**，得到 `enter` 或 `reject`：

1. 认领 inbox；
2. 取 model selection；
3. `tools.resolve()`；
4. `systemPrompt.assemble()`；
5. 跑 `agent/pre-step` waterfall。

因此三种此前散落的策略有了同一个挂载点：

| 策略 | 在 admission 里的形态 |
|---|---|
| 压缩 | 请求前判压，必要时先压缩再进入 step |
| 改写 | 监听器改写本批消息 |
| 拒绝 | 在模型调用前一刻返回 reject |

这就是第 17 课 P1 的落点：**策略不再写进循环体，而是挂在 waterfall 上**。顺序与 `next()` 纪律成为新的关键（第 17 课）。

### inbox 与 phase

外部输入不打断正在执行的 step，而是排队认领；`phase` 状态机（`idle` / `running` / `wakeRequested`）保证唤醒不丢、不重复驱动。

代价是："新消息在哪一步对模型可见"必须被精确定义并写入日志，否则违反可重建不变量。这不是实现细节，而是语义承诺——用户按下回车的那一刻，消息并没有立刻进模型，它先进 inbox，在下一个 admission 才可能被认领。

### 事件序列与两类事件

持久日志骨架：

```text
turn/start → agent/pre-step → step/start → agent/request → llm/stream
→ assistant/message → tool/call* → tool/result* → step/end → turn/end
```

要严格区分两类事件：

| 类型 | 例子 | 是否进日志 | 作用 |
|---|---|---|---|
| 持久 session 事件 | `turn/start`、`assistant/message`、`tool/result` | 是 | 必须能重建请求 |
| 瞬时运行时事件 | dispatch / UI 观察帧 | 否 | 观察与渲染 |

混用会破坏"模型可见即可重建"：把 UI 的临时状态写进日志会污染真相，把持久事件只发给 UI 会让回放缺证据。

### 分散式预算：没有集中式 `maxSteps`

这是一个反直觉事实：dsh **没有集中式 `maxSteps` 硬上限**。约束分散在五个位置：

| 约束 | 位置 |
|---|---|
| `max-tokens` 粘滞结束 turn | `agent.ts:364-369`（注释与 `turnEnds` 赋值） |
| goal round budget | `packages/goal/goal/src/fold.ts`、`packages/goal/goal-round-driver/src/index.ts` |
| 单步工具并发上限 | `index.ts:202` 只是 re-export，定义在 `packages/core/agent-loop/src/constants.ts:6` |
| 压缩重试预算 | `packages/compaction/compaction-basic/src/index.ts` `compactionRetries` |
| 协作式工具超时 | `packages/guard/timeout-policy/` |

分散的好处是各能力域可插拔：加一个 goal 就自带它的预算，不必改主循环。代价是**很难回答"这个任务最多花多少钱"**——诊断成本异常必须逐个检查这些位置，而不是找一个全局常量。

这和 [第 03 课](/ai/harness/03-react-and-termination)的判据表看起来冲突，其实是两次走法的差异，值得停一下。03 把「宿主策略：预算与步数上限」列为强终止判据，说的是**边界必须由宿主掌握，而不是由模型自述完成**；22 说的是 dsh 选择**不把边界收敛成一个常量**。两者不矛盾：dsh 满足了「宿主掌握边界」，只是把它按能力域拆开，让每个能力自带预算。真正的教训是——**「有宿主预算」是必要条件，「有单一 CAP」只是一个实现选择**。如果你把 03 的判据读成「必须有一个 `maxSteps`」，就读反了。

所以，MVP 的 runaway 实验里那个 `< 12` 只是测试侧熔断，不是系统预算；即使给主循环加一个 `maxSteps`，也无法覆盖 Token、并发、重试和工具超时。

### 选读专题：Token 计量与成本归因

> 选读边界：如果你现在只关心 Agent Loop 的唤醒、准入和终止，可先读到这里，直接进入第 23 课。需要做上下文优化、成本看板或预算诊断时，再回来读 `TokenMeasurement`。

预算分散要求成本能够分段归因。`TokenMeasurement` 用双基线与影子价格提供可复现的压力快照，替代第 06 课 `len/4` 的单点估算。

`docs/subsystems/token-meter.md` 定义 `TokenMeasurement`——一份"在某个 logRevision 上的 detached immutable 压力快照"：

```ts
interface TokenMeasurement {
  readonly logRevision: SessionLogOffset   // 已消费的 durable 事件数
  readonly baseline: TokenMeasurementBaseline
  readonly surfaceDeltaTokens: number     // 相对锚点的带符号重定价
  readonly totalTokens: number            // 请求 + 响应压力
  readonly surfaceTokens: number          // 仅 surface 的路由计价总量
  readonly nodes: readonly TokenSurfaceNode[]
}
```

逐字段读：

- `logRevision` 把计量与日志对齐——这份快照说的是"读到第几个事件时"的压力；
- `baseline` 说明"用哪种基准算的"，这是可复现性的前提；
- `surfaceDeltaTokens` 是**带符号**的增量，不是全量；
- `totalTokens` 含请求与响应两侧压力；
- `surfaceTokens` 只算 surface 的路由计价；
- `nodes` 保留每个表面节点的明细，让合计可验证。

三个把第 06 课手写估算器升级成工业实现的关键：

**1. 双基线。** `baseline.kind === 'usage'` 表示"最近一次成功调用具有相同 canonical request envelope"，且总量不低于该次完整锚点；`estimated` 表示没有可复用锚点，服务自行完整计价。压缩触发在请求**之前**，拿不到本次 usage，所以两条基线必须并存。

**2. 位置计价与视觉 token。** `TokenSurfaceNode.tokens` 按**路由声明的定价**计价；图片出现按该路由的 visual token 价格 + 实际送模文本计价；没有声明定价的路由退回固定启发式。

**3. 影子价格保 O(1) fold。** `heuristicTokens` 是"与路由无关的固定启发式价"，*shadow-price protocol 用它给替换定价，使 O(1) 投影 fold 与自身 append 保持一致*。这正是第 06 课"每步精确数 token 会变成 O(n) 扫描"的解法：增量用影子价，校准靠 usage。

## dsh 源码精读

先读主循环的四个入口，对照伪代码理解唤醒、准入、执行和 `finally` 复位：

| 锚点 | 读什么、为什么关键 |
|---|---|
| `packages/core/agent-loop/src/agent.ts` | 搜索 `kick` / `preStep` / `turn` / `step` 四个函数。行号随版本变化，以函数名为准 |
| `packages/core/agent-loop/src/assistant-stream.ts` | 双轨流式与紧凑 timed stream，理解 `step()` 内部如何落块 |
| `packages/core/agent-loop/src/index.ts` | 搜索 `DEFAULT_MAX_PARALLEL_TOOL_CALLS`，查看并行工具调用上限 |
| `packages/telemetry/otel/src/event-log.ts` | 轨迹与遥测，观察“每一步发生了什么” |
| `docs/subsystems/otel.md`、`docs/subsystems/session-telemetry.md` | 可观测子系统的设计说明 |

如果你正在读 Token 计量选读专题，再看：

| 锚点 | 读什么 |
|---|---|
| `packages/llm/token-meter/src/types.ts` | `TokenMeasurement` / `TokenSurfaceNode` 的权威字段定义 |
| `docs/subsystems/token-meter.md` | 计量语义与双基线，比直接读实现更快建立直觉 |

这些约束各自有效，不等于它们的合取能给出“整个任务最多花多少钱”的全局上界；成本诊断仍要结合具体能力预算和真实轨迹。

## 权衡与失效模式

- **admission 的代价**：所有策略集中在一个 waterfall 点，监听器顺序与 `next()` 纪律变得关键（第 17 课）。一个忘记 `next()` 的监听器会静默截断整条准入链。
- **分散式预算的代价**：没有单点 CAP，成本异常归因要查多处；这是"可插拔"换来的可回答性损失。
- **usage 锚点的前提**：必须是"相同 canonical request envelope"；一旦请求结构变化（换了工具集、改了提示段），锚点失效，退回 `estimated`。
- **估算与真实账单的差距**：reasoning token、视觉 token、缓存读价都可能让 `estimated` 偏离；因此计量要能对照 usage 校准，而不是二选一。

## 四层定位

| 层 | 本课的落点 |
|---|---|
| Loop | 本课本体：turn/step、admission、终止与预算 |
| Context | `preStep` 判压触发压缩；`logRevision` 保证计量与日志对齐 |
| Prompt | `systemPrompt.assemble()` 在 preStep 完成；前缀稳定影响缓存计价 |
| Harness | 计量器、遥测、超时 guard 都是基础设施 |

## 动手实验

```bash
cd "$DSH_REPO"                       # 先按导读设置 DSH_REPO
sed -n '270,300p' packages/core/agent-loop/src/agent.ts
sed -n '330,345p' packages/core/agent-loop/src/agent.ts
sed -n '438,450p' packages/core/agent-loop/src/agent.ts
sed -n '1,55p'   docs/subsystems/token-meter.md
grep -rn 'DEFAULT_MAX_PARALLEL_TOOL_CALLS' packages/core/agent-loop/src/index.ts

# 对照第 06 课手写估算器
node $NOTE_REPO/dsh-agent-course/mvp/harness-mvp.mjs --stage 1
```

**预期观察**：

1. `270,300p` 应看到 `kick` 与 `turn` 的交界，重点找 `finally` 里的 phase 复位。
2. `330,345p` 应看到 `preStep` 的准入逻辑与 waterfall 调用；数一数进入 step 前做了几件事。
3. `438,450p` 应看到 `step()` 内部从渲染到结算的顺序，确认工具调用在模型请求之后。
4. `token-meter.md` 前 55 行应出现双基线（`usage` / `estimated`）与影子价格的说法。
5. `grep` 应命中 `index.ts:202` 的一行 re-export 与 `constants.ts:6` 的真实定义，确认它是模块常量而非配置中心。
6. `--stage 1` 的输出是本课反面证据：留意"单函数五职责""无宿主预算""`< 12` 硬截断"。

**定量练习**：用第 06 课 `scratch-06.mjs` 的 `measure()` 造 10 步轨迹，回答：

- (a) 若每步 `input` 增长 15%，第几步超过 1000 单位预算？
- (b) 把系统提示改成每步带时间，缓存读比例如何变化？
- (c) 对照 `TokenMeasurement.surfaceDeltaTokens`，解释为什么"带符号"比"每步重算总量"更适合增量 fold。

提示：(a) 用等比数列推；(b) 关键在"前缀是否稳定"；(c) 增量只需对变化节点定价。

## 常见误区

- **误区：找个 `maxSteps` 常量就能封顶成本。** 该常量不存在，且成本还受 effort、缓存、视觉 token 影响。
- **误区：usage 权威就够了。** 请求前的决策拿不到本次 usage，必须保留 estimated。
- **误区：入站消息立刻进模型。** 它先进 inbox，在下一个 admission 才可能被认领；这个延迟是语义的一部分。

延伸阅读：`docs/subsystems/token-meter.md`、`docs/subsystems/otel.md`、`docs/subsystems/session-telemetry.md`、`docs/cookbook/extension-cookbook.md`。

## 本课小结

- `kick / turn / preStep / step` 按驱动、回合、准入和请求划分职责；压缩、改写与拒绝集中挂在 `agent/pre-step` waterfall。
- inbox 与 `idle / running / wakeRequested` 相位让外部输入不打断正在执行的 step，并保留可见时机的日志证据。
- 预算分散在多个能力域，没有集中式 `maxSteps`；“有宿主预算”是必要条件，“只有一个 CAP”不是。
- 持久 session 事件与瞬时运行时事件必须分开，否则破坏请求可重建性或污染日志。
- （Token 选读）计量提供 `logRevision` 上的不可变快照、双基线、位置计价、视觉 token 与影子价格，使增量 fold 和成本归因可复现。

循环可驱动之后，交付形态仍被 `stage3()` 硬编码为 `if (readOnly)`，`deny` 也可能在装配途中被洗掉。下一课讨论组合部署与信任边界。

## 自测

**1. 画出 kick/turn/step/preStep 的调用关系，并说明 admission 为什么是统一挂载点。**

<details><summary>参考答案</summary>

`kick()` 循环调用 `turn()`；`turn()` 内部循环调用 `preStep()` 与 `step()`。`preStep()` 认领 inbox、取 model selection、`tools.resolve()`、`systemPrompt.assemble()`，再跑 `agent/pre-step` waterfall 得到 enter/reject。因为压缩、改写、拒绝都需要"在模型调用前"介入，集中在这一个 waterfall 上就避免了把策略写进循环体（P1）。

</details>

**2. 列出至少三个分散式预算位置，并解释"没有集中式 maxSteps"的利弊。**

<details><summary>参考答案</summary>

例如：`max-tokens` 粘滞结束 turn（`agent.ts:364-369`）、goal round budget（`packages/goal/`）、单步工具并发上限（`constants.ts:6`，由 `index.ts:202` re-export）、压缩重试预算（`compactionRetries`）、协作式工具超时（`packages/guard/timeout-policy/`）。利：各能力域自带边界、可插拔；弊：没有单点 CAP，"这个任务最多花多少钱"难以一句话回答，诊断要逐处检查。

</details>

**3.（Token 选读）说清 `usage` / `estimated` 两条基线的判定条件，以及为什么压缩触发只能用 estimated。**

<details><summary>参考答案</summary>

`usage` 表示最近一次成功调用具有相同 canonical request envelope，且总量不低于该次完整锚点；`estimated` 表示没有可复用锚点，由服务完整计价。压缩触发发生在请求**之前**，本次请求尚未发出，拿不到本次 usage，因此只能基于 estimated（或历史锚点失效后的估算）。

</details>

**4.（Token 选读）解释 `heuristicTokens` 影子价格如何保持 O(1) 投影 fold 一致。**

<details><summary>参考答案</summary>

`heuristicTokens` 是与路由无关的固定启发式价。每次 append/replace 时按它对新增或被替换节点定价，写入带符号的 `surfaceDeltaTokens`，因此增量更新只需处理变化节点，不必扫描全表；同时这份影子价与 append 自身使用同一套价格，保证 fold 结果与逐条追加一致。真实价格则通过 usage 锚点校准，避免估算漂移。

</details>

## 缺陷闭环与下一课

- **P1 / D2 / D3**：`stage1()` 聚合多项职责，正常循环缺少宿主预算。`agent/pre-step` waterfall 让判压、改写和拒绝可插拔，turn/step 与 phase/inbox 明确结算和唤醒语义，各能力域分别承担预算。
- **D5**：`len/4` 单点估算缺少基线和增量。`TokenMeasurement` 以 `logRevision` 对齐，提供双基线、位置计价、视觉 token 与影子价格，使计量可复现并支持 O(1) fold。
- **P10**：`surfaceTokens === sum(node prices)` 等恒等式可由类型文档、测试和静态检查验证，第 24 课继续讨论。

下一课：[第 23 课 · 组合部署与信任边界](/ai/harness/23-composition-and-trust)，讨论同一运行时的多种交付形态，以及凭证、权限和沙箱如何组成边界。
