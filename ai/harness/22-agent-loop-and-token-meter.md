> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# 22 · 主循环 turn/step 状态机与 Token 计量

> **一句话结论**：主循环用 `kick / turn / preStep / step` 四层结构把"驱动、回合、准入、请求"分开，所有跨层策略集中挂在 `agent/pre-step` waterfall；而成本没有单一上限常量，由 TokenMeasurement 在某个 `logRevision` 上给出可复现的压力快照。
>
> **对照缺陷：P1（策略焊死主循环）、D5（无计量、全量入窗）**｜**附带交付：Token 计量与成本/延迟**
>
> **本课修的是**：MVP `stage1()` 单函数五职责，没有宿主预算，runaway 只能靠测试代码 `< 12` 硬截断；第 06 课的 `len/4` 估算器只给一个数，既不区分基线，也不支持增量。
>
> 前置：[第 21 课 · 日志即真相](/ai/harness/21-log-as-truth.md) ｜ 下一课：[第 23 课 · 组合部署与信任边界](/ai/harness/23-composition-and-trust.md)

## 本课要回答的问题

第 21 课把日志立成唯一真相，压缩改 surface 不改日志，`--stage 2` 的「无任何日志可查」与「无共同祖先 seq」被推翻。但那份事件日志由谁按序写入、`turn/start` 与 `step/end` 什么时候落、成本按什么单位切，第 21 课都没有回答——把这三件事写进日志的 `stage1()` 至今是一个单函数。本课接手 P1 与 D5：把循环拆成可结算的四层，并让成本可归因。

打开 MVP `stage1()`，你会看到一个几百行的函数：装配提示、拼消息、调模型、执行工具、判断是否继续、记账——五件事挤在一起。想加一条"请求前判压"，只能在中间插一个 `if`；想知道"这次跑了多少"，只能看测试里那个 `< 12`。

本课要回答：

1. `agent.ts` 里的 `kick / preStep / turn / step` 各自负责什么？边界为什么这样划？
2. 外部新消息进来时，为什么不能直接打断正在执行的 step？
3. **这个任务最多花多少钱**——这个问题在这个架构里能不能被回答？

第 3 问的答案不是"能"或"不能"，而是"能被分段回答，但不能用一个常量回答"。这个反直觉的结论是本课的重点。

## 本课的逻辑主线

1. **因为**第 21 课的 append-only 日志需要有人按序写入，**所以**驱动层必须存在；而 MVP 的 `stage1()` 把装配、请求、执行、压缩、记账全塞进 `while (steps < 12)`，任何一条策略都得插 `if`——P1 与 D2 在这里合流。
2. **但**「拆开」不等于「拆成五个普通函数」，**所以**边界按可结算单位划：`kick()` 驱动多个 `turn()`，每个 turn 循环多个 `step()`，`preStep()` 卡在 turn 与 step 之间做准入。
3. **而**压缩、改写、拒绝都需要「模型调用前」这一个时刻，**所以**它们一起挂到 `agent/pre-step` 的 waterfall 上——第 17 课的监听器语义在这里第一次有了稳定挂载点；**而**这些挂载点产生的事件要按「是否必须能重建请求」分成持久与瞬时两类，骨架是 `turn/start → … → turn/end`。
4. **又因为**外部输入不该打断正在执行的 step，**所以**入口先落 inbox、由 phase（`idle` / `running` / `wakeRequested`）三态决定何时认领；「用户按下回车」于是不等于「消息立刻进模型」，这个延迟必须写进日志才不违反可重建。
5. **因此**「这个任务最多花多少钱」没有单一常量答案：预算分散在 `agent.ts:364-369` 的 `max-tokens` 粘滞、goal round budget、`constants.ts:6` 的单步并发上限、`compactionRetries`、`guard/timeout-policy/` 五处，成本改由 `TokenMeasurement` 在某个 `logRevision` 上给快照——双基线、带符号增量、影子价格保 O(1)。

本课交付物：`kick / turn / preStep / step` 四层结构 + inbox/phase 唤醒机 + `TokenMeasurement`，把 `steps < 12` 的假上限换成可归因的分段压力快照。

## 概念澄清

| 概念                         | 是什么                                                                                                                                 | 为什么需要它                            | 没有它会怎样                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------- |
| **`kick()`**               | 驱动层：循环调用 `turn()` 直到不再唤醒，在外层收口异常并 `finally` 复位 phase；自己不发请求                                                                         | 把「驱动与异常收口」从回合体里拿出来                | 异常散落在循环体里，phase 停在错误值，后续唤醒判定失真  |
| **`turn()`**               | 一个回合，内部循环多个 step，负责写 `turn/start` / `turn/end`；它本身不直接调模型                                                                            | 给「一次用户意图」一个可结算的边界                 | 没有回合边界，压缩、唤醒、结算都找不到挂载点          |
| **`step()`**               | 一次模型请求加其工具调用，写 `step/start` / `step/end`；它是 turn 的内层单位，**一个 turn 含多个 step**                                                         | 让请求与工具执行成为可数、可计量的最小单元             | 步数只能靠测试代码 `< 12` 硬截断，预算无处对齐     |
| **`preStep()`（admission）** | 进入 step 前的准入点：认领 inbox、取 model selection、`tools.resolve()`、`systemPrompt.assemble()`、跑 `agent/pre-step` waterfall，返回 enter 或 reject | 把压缩、改写、拒绝集中到唯一挂载点，是 P1 的落点        | 策略只能塞进循环体，加一条「请求前判压」就要改主循环      |
| **inbox / phase**          | inbox 是外部输入的排队处，不直接进模型；phase 是 `idle` / `running` / `wakeRequested` 三态唤醒机                                                           | 让新输入不打断正在执行的 step，同时唤醒不丢、不重复驱动    | 输入直接打断 step；或唤醒丢失、同一 turn 被重复驱动 |
| **`TokenMeasurement`**     | 某个 `logRevision` 上的 detached immutable 压力快照：双基线、带符号增量、节点明细与总量                                                                       | 让成本可复现且支持 O(1) 增量，替代 `len/4` 单点估算 | 只有一个数：分不清基线、不支持增量，压不动 O(n) 全量扫描 |

- **依赖关系**：
  - 嵌套关系先记牢：`kick()` 驱动多个 `turn()`，每个 turn 内部循环多个 `step()`，四层是包含关系不是并列。
  - admission 卡在 turn 与 step 之间：每个 step 之前都要过一次 `preStep()`，策略只在这一处生效。
  - inbox 与 phase 是准入的两侧：输入先进 inbox，phase 决定何时认领，所以「用户按下回车」不等于「消息立刻进模型」。
  - 计量挂在日志之后：`TokenMeasurement` 用 `logRevision` 对齐已消费事件，描述的是「读到第几个事件时」的压力，不是实时值。

## 核心原理

### 如果没有这个机制会怎样

主线第 1 条说 `while (steps < 12)` 把驱动、请求、执行、压缩、记账焊进了同一个循环体。先把反例贴着读一遍，后面每一节都可以看作在拆其中的一行。

先看单函数循环的代价：

```js
// 反例：五职责焊死
while (steps < 12) {          // 预算就是测试代码里的魔法数
  const prompt = renderSystem() + renderHistory();   // 装配
  const res = await callModel(prompt);               // 请求
  runTools(res.toolCalls);                           // 执行
  history = compactIfNeeded(history);                // 压缩
  steps++;
}
```

四件事互相牵连：没有准入层，压缩只能塞在循环体里；没有 phase，唤醒语义不清；没有计量，预算只能拍一个数。

### 主循环结构

反例里没有边界，五个职责只能靠注释区分。这一节给出四层的真实形状（`agent.ts:274 / 289 / 333 / 441`），回答主线第 2 条：边界为什么按「可结算单位」而不是按「代码块」划。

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

四层结构确定了「在哪准入」，没确定「准入做什么」。这一节把 `preStep()` 的五件事与 `agent/pre-step` waterfall 对上，主线第 3 条的落点即此。

`preStep()` 做五件事，然后跑 `agent/pre-step` **waterfall**，得到 `enter` 或 `reject`：

1. 认领 inbox；
2. 取 model selection；
3. `tools.resolve()`；
4. `systemPrompt.assemble()`；
5. 跑 `agent/pre-step` waterfall。

因此三种此前散落的策略有了同一个挂载点：

| 策略 | 在 admission 里的形态     |
| -- | -------------------- |
| 压缩 | 请求前判压，必要时先压缩再进入 step |
| 改写 | 监听器改写本批消息            |
| 拒绝 | 在模型调用前一刻返回 reject    |

这就是第 17 课 P1 的落点：**策略不再写进循环体，而是挂在 waterfall 上**。顺序与 `next()` 纪律成为新的关键（第 17 课）。

### inbox 与 phase

admission 是同步的准入口，外部输入却是异步到达的，两者之间需要一个缓冲与一个状态机。这一节回答主线第 4 条：新消息为什么不能直接打断 step，以及那个延迟为什么是语义而非实现细节。

外部输入不打断正在执行的 step，而是排队认领；`phase` 状态机（`idle` / `running` / `wakeRequested`）保证唤醒不丢、不重复驱动。

代价是："新消息在哪一步对模型可见"必须被精确定义并写入日志，否则违反可重建不变量。这不是实现细节，而是语义承诺——用户按下回车的那一刻，消息并没有立刻进模型，它先进 inbox，在下一个 admission 才可能被认领。

### 事件序列与两类事件

准入与唤醒都有了位置，还需确认它们如何落进第 21 课那份日志。这一节用「是否必须能重建请求」区分两类事件，判据仍是模型可见即可重建。

持久日志骨架：

```text
turn/start → agent/pre-step → step/start → agent/request → llm/stream
→ assistant/message → tool/call* → tool/result* → step/end → turn/end
```

要严格区分两类事件：

| 类型            | 例子                                             | 是否进日志 | 作用      |
| ------------- | ---------------------------------------------- | ----- | ------- |
| 持久 session 事件 | `turn/start`、`assistant/message`、`tool/result` | 是     | 必须能重建请求 |
| 瞬时运行时事件       | dispatch / UI 观察帧                              | 否     | 观察与渲染   |

混用会破坏"模型可见即可重建"：把 UI 的临时状态写进日志会污染真相，把持久事件只发给 UI 会让回放缺证据。

### 分散式预算：没有集中式 `maxSteps`

日志骨架说明一次 turn 会产生哪些事件，没说明它什么时候必须停。这一节列出五个分散的约束位置，回答主线第 5 条的前半段：为什么没有单点 CAP，以及 `steps < 12` 为什么是假安全感。

这是一个反直觉事实：dsh **没有集中式 `maxSteps` 硬上限**。约束分散在五个位置：

| 约束                     | 位置                                                                              |
| ---------------------- | ------------------------------------------------------------------------------- |
| `max-tokens` 粘滞结束 turn | `agent.ts:364-369`（注释与 `turnEnds` 赋值）                                           |
| goal round budget      | `packages/goal/goal/src/fold.ts`、`packages/goal/goal-round-driver/src/index.ts` |
| 单步工具并发上限               | `index.ts:202` 只是 re-export，定义在 `packages/core/agent-loop/src/constants.ts:6`   |
| 压缩重试预算                 | `packages/compaction/compaction-basic/src/index.ts` `compactionRetries`         |
| 协作式工具超时                | `packages/guard/timeout-policy/`                                                |

分散的好处是各能力域可插拔：加一个 goal 就自带它的预算，不必改主循环。代价是**很难回答"这个任务最多花多少钱"**——诊断成本异常必须逐个检查这些位置，而不是找一个全局常量。

这和 [第 03 课](/ai/harness/03-react-and-termination.md)的判据表看起来冲突，其实是两次走法的差异，值得停一下。03 把「宿主策略：预算与步数上限」列为强终止判据，说的是**边界必须由宿主掌握，而不是由模型自述完成**；22 说的是 dsh 选择**不把边界收敛成一个常量**。两者不矛盾：dsh 满足了「宿主掌握边界」，只是把它按能力域拆开，让每个能力自带预算。真正的教训是——**「有宿主预算」是必要条件，「有单一 CAP」只是一个实现选择**。如果你把 03 的判据读成「必须有一个 `maxSteps`」，就读反了。

所以在 MVP 里 `steps < 12` 那种"看起来有个上限"的写法，是一种假安全感：它既不是宿主预算，也无法覆盖 token、并发、重试。

### Token 计量

预算分散意味着成本必须能分段归因，否则「查五处」等于查不了。这一节给出 `TokenMeasurement` 的双基线与影子价格，落主线第 5 条的后半段，也是第 06 课 `len/4` 估算器的正式替代。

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

**3. 影子价格保 O(1) fold。** `heuristicTokens` 是"与路由无关的固定启发式价"，_shadow-price protocol 用它给替换定价，使 O(1) 投影 fold 与自身 append 保持一致_。这正是第 06 课"每步精确数 token 会变成 O(n) 扫描"的解法：增量用影子价，校准靠 usage。

## dsh 源码精读

四层与计量都要在源码里对上锚点，否则 `finally` 复位、`O(1)` fold 都只是说法。这一节验证主线第 2 条的四个函数行号、第 5 条的 `DEFAULT_MAX_PARALLEL_TOOL_CALLS`（`index.ts:202`）与 `TokenMeasurement` 类型定义。它没证明的是「五个约束合起来给出成本上界」——每个约束各自有效，不等于它们的合取能回答「这个任务最多花多少钱」。

| 锚点                                                               | 读什么、为什么关键                                                       |
| ---------------------------------------------------------------- | --------------------------------------------------------------- |
| `packages/core/agent-loop/src/agent.ts:274 / 289 / 333 / 441`    | `kick` / `preStep` / `turn` / `step` 四个函数。对照伪代码看真实分支与 `finally` |
| `packages/core/agent-loop/src/assistant-stream.ts`               | 双轨流式与紧凑 timed stream。理解 `step()` 内部如何落块                         |
| `packages/core/agent-loop/src/index.ts:202`                      | `DEFAULT_MAX_PARALLEL_TOOL_CALLS`。分散预算中最容易被忽略的一个                |
| `packages/llm/token-meter/src/types.ts`                          | `TokenMeasurement` / `TokenSurfaceNode` 类型。字段含义的权威定义            |
| `docs/subsystems/token-meter.md`                                 | 计量语义与双基线说明。读它比读实现更快建立直觉                                         |
| `packages/telemetry/otel/src/event-log.ts`                       | 轨迹与遥测。观察"每一步发生了什么"的入口                                           |
| `docs/subsystems/otel.md`、`docs/subsystems/session-telemetry.md` | 可观测子系统的设计说明                                                     |

## 权衡与失效模式

四层与计量的好处是每条策略有位置、每份成本有快照，代价同时出现。这一节四条里，admission 的 `next()` 纪律对应主线第 3 条的反面，分散预算的归因成本对应第 5 条的代价。

- **admission 的代价**：所有策略集中在一个 waterfall 点，监听器顺序与 `next()` 纪律变得关键（第 17 课）。一个忘记 `next()` 的监听器会静默截断整条准入链。
- **分散式预算的代价**：没有单点 CAP，成本异常归因要查多处；这是"可插拔"换来的可回答性损失。
- **usage 锚点的前提**：必须是"相同 canonical request envelope"；一旦请求结构变化（换了工具集、改了提示段），锚点失效，退回 `estimated`。
- **估算与真实账单的差距**：reasoning token、视觉 token、缓存读价都可能让 `estimated` 偏离；因此计量要能对照 usage 校准，而不是二选一。

## 四层定位

把 turn / step 与 `TokenMeasurement` 放回四层，会看到本课同时动了 Loop、Context 与 Prompt 三格。这一节确认的是：四层各自接手了什么，以及计量为什么必须挂在日志之后（`logRevision`）。

| 层       | 本课的落点                                             |
| ------- | ------------------------------------------------- |
| Loop    | 本课本体：turn/step、admission、终止与预算                    |
| Context | `preStep` 判压触发压缩；`logRevision` 保证计量与日志对齐          |
| Prompt  | `systemPrompt.assemble()` 在 preStep 完成；前缀稳定影响缓存计价 |
| Harness | 计量器、遥测、超时 guard 都是基础设施                            |

## 动手实验

```bash
cd /Users/cheeka/code/deepseek-harness
sed -n '270,300p' packages/core/agent-loop/src/agent.ts
sed -n '330,345p' packages/core/agent-loop/src/agent.ts
sed -n '438,450p' packages/core/agent-loop/src/agent.ts
sed -n '1,55p'   docs/subsystems/token-meter.md
grep -rn 'DEFAULT_MAX_PARALLEL_TOOL_CALLS' packages/core/agent-loop/src/index.ts

# 对照第 06 课手写估算器
node /Users/cheeka/code/deepseek-harness/dsh-agent-course/mvp/harness-mvp.mjs --stage 1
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

1. 四层结构 `kick / turn / preStep / step` 把驱动、回合、准入、请求分开；策略集中在 `agent/pre-step` waterfall（主线 2、3）。
2. inbox + phase（`idle` / `running` / `wakeRequested`）让外部输入不打断执行，且唤醒不丢不重（主线 4）。
3. 预算分散在五个位置，**没有集中式 `maxSteps`**；可插拔换来了可回答性的损失（主线 5）。
4. `TokenMeasurement` 是 `logRevision` 上的不可变快照：双基线、位置计价、视觉 token、影子价格 O(1) fold；持久事件与瞬时事件必须分开，否则破坏"模型可见即可重建"（主线 5）。

留下的缺口：循环能被驱动了，但它只跑在一种交付形态上——`stage3()` 把运行形态硬编码成 `if (readOnly)`，`deny` 还会在装配途中被洗掉，第 23 课接这段。

## 自测

**1. 画出 kick/turn/step/preStep 的调用关系，并说明 admission 为什么是统一挂载点。**

<details><summary>参考答案</summary>

`kick()` 循环调用 `turn()`；`turn()` 内部循环调用 `preStep()` 与 `step()`。`preStep()` 认领 inbox、取 model selection、`tools.resolve()`、`systemPrompt.assemble()`，再跑 `agent/pre-step` waterfall 得到 enter/reject。因为压缩、改写、拒绝都需要"在模型调用前"介入，集中在这一个 waterfall 上就避免了把策略写进循环体（P1）。

</details>

**2. 列出至少三个分散式预算位置，并解释"没有集中式 maxSteps"的利弊。**

<details><summary>参考答案</summary>

例如：`max-tokens` 粘滞结束 turn（`agent.ts:364-369`）、goal round budget（`packages/goal/`）、单步工具并发上限（`constants.ts:6`，由 `index.ts:202` re-export）、压缩重试预算（`compactionRetries`）、协作式工具超时（`packages/guard/timeout-policy/`）。利：各能力域自带边界、可插拔；弊：没有单点 CAP，"这个任务最多花多少钱"难以一句话回答，诊断要逐处检查。

</details>

**3. 说清 `usage` / `estimated` 两条基线的判定条件，以及为什么压缩触发只能用 estimated。**

<details><summary>参考答案</summary>

`usage` 表示最近一次成功调用具有相同 canonical request envelope，且总量不低于该次完整锚点；`estimated` 表示没有可复用锚点，由服务完整计价。压缩触发发生在请求**之前**，本次请求尚未发出，拿不到本次 usage，因此只能基于 estimated（或历史锚点失效后的估算）。

</details>

**4. 解释 `heuristicTokens` 影子价格如何保持 O(1) 投影 fold 一致。**

<details><summary>参考答案</summary>

`heuristicTokens` 是与路由无关的固定启发式价。每次 append/replace 时按它对新增或被替换节点定价，写入带符号的 `surfaceDeltaTokens`，因此增量更新只需处理变化节点，不必扫描全表；同时这份影子价与 append 自身使用同一套价格，保证 fold 结果与逐条追加一致。真实价格则通过 usage 锚点校准，避免估算漂移。

</details>

## 缺陷闭环与下一课

- **P1 / D2 / D3 → MVP 证据 → 本课修法**：`stage1()` 单函数五职责、无宿主预算、runaway 只能靠测试代码 `< 12` 硬截断。`preStep()` 的 `agent/pre-step` waterfall 把装配、判压、改写、拒绝拆成可插拔监听器；turn/step 状态机与 phase/inbox 让外部输入有明确语义；分散式预算让每个能力域自己承担边界。
- **D5 → 本课修法**：第 06 课手写 `len/4` 估算器只给了一个数。本课的 `TokenMeasurement` 给出双基线、位置计价、视觉 token、影子价格与 `logRevision` 对齐——**从"能算"升级到"算得可复现且 O(1)"**。
- **P10 伏笔**：`surfaceTokens === sum(node prices)` 这类恒等式写进了类型文档，可被测试与静态检查验证（第 24 课）。

下一课从"跑起来"转到"怎么交付"：[第 23 课 · 组合部署与信任边界](/ai/harness/23-composition-and-trust.md)。同一套运行时如何变成 web / headless / sdk / acp 多种形态，以及凭证、权限、沙箱如何组成边界。
