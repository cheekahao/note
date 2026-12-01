# Agent 工程原理：先手写 Harness，再读懂 DeepSeek Harness

> 一句话问题：**一个只会预测下一个 token 的模型，怎样被组织成「能可靠完成工作」的系统？**
>
> 本笔记系列基于 DeepSeek Harness（dsh）配套课程扩写：Part I 脱离框架手写一个 315 行的传统 harness MVP，Part II 带着 Part I 归纳出的问题清单精读 dsh 的架构与源码。
>
> 规模：2 部分 · 24 课 · 1 个可运行 MVP（源码在 dsh 仓库 `dsh-agent-course/mvp/`，见第 6 节）· 1 个结业项目。

## 0. 这门课要讲明白的三件事

一门技术课讲得清不清楚，取决于它有没有把「结论」「得出过程」「适用边界」分开。本系列只承诺三件事：

| 层次 | 要讲明白的东西 | 在哪交付 |
|---|---|---|
| **世界观** | 模型是一个可配置的条件分布，不是一个会完成任务的主体；可靠性、可复现、可审计全部来自宿主结构 | 01–03 建立，13 收口成 `Agent = Model + Harness` |
| **方法** | 每一个机制都是对一种具体失效的结构化回答。所以学习顺序必须是「先制造失效，再看机制」，而不是「先背 API，再找用途」 | Part I 制造，Part II 回答 |
| **可迁移结论** | 机制会过时，三条不变量不会：模型可见即可重建、注册即可逆、扩展不改核心 | 第 1 节列出，第 24 课验收 |

判断这门课有没有讲明白，标准只有一条：**读完能否针对一个陌生 agent 系统，指出它违反了哪条不变量、会在什么条件下坏、该在哪一层补结构**。

### 0.1 为什么写两遍

只讲原理，容易停在「Prompt / Context / Loop / Harness」这组名词上；直接读工业级源码，又会把 Cordis 的五个概念当成需要背诵的 API。这门课用 **build-it-twice（写两遍）** 把两者扣在一起：

```mermaid
flowchart LR
    subgraph PI["Part I · 手写 Harness（01–12）"]
        P1A["只借 dsh 的问题域与不变量<br/>不借它的结构<br/>手写每一层的核心机制"]
    end
    subgraph PII["Part II · 精读 dsh（13–24）"]
        P2A["重走同一片地形<br/>换成 Cordis 的坐标系<br/>看机制如何被组合化"]
    end
    PI -->|"手写实现"| MVP["传统 harness MVP<br/>能用，但不对"]
    MVP -->|"P1–P10 问题清单"| PII
```

两遍的必要性在于：**结构只有在你亲手用过更差的结构之后才可理解**。没写过 `while` 里塞满五个职责的循环，`admission` + `waterfall` 就只是两个英文单词；没被「压缩即删除」坑过，`surfaceOp` 就只是一个字段名。

### 0.2 两遍的坐标系不一样，这是设计而不是失误

这是本系列最容易被误读的地方，也是大纲必须交代清楚的地方。

- **Part I 按「四层」走**：模型 → 工具 → 循环 → 提示 → 上下文 → 可靠性 → 可替换性。这是一个**工程关注点**的顺序，读者不需要知道任何框架就能跟上。
- **Part II 按「Cordis 概念」走**：服务 → 依赖 → 可逆 effect → 事件 → 管线 → 缝隙 → 提示 → 日志 → 主循环 → 组合 → 门禁。这是一个**运行时依赖**的顺序，前者是后者的前提。

两次走法的对应关系如下。**按 P 编号追踪问题**的读者应该以这张表为主要导航，而不是课时顺序：

| Part I 建了什么 | 课 | Part II 工业实现 | 课 | 重走时多出来的东西 |
|---|---|---|---|---|
| 模型边界、意图与执行的分界 | 01 | 模型适配层、reasoning 双轨 | 20 | 换模型不改上层 |
| 工具契约与执行世界 | 02 | 工具四段管线、能力缝隙 | 18 / 19 | 策略与执行环境都可换 |
| 循环与终止判据 | 03 | 主循环状态机、admission | 22 | 预算分散到插件 |
| 提示词的信息架构 | 04–05 | 提示段注册表 | 20 | 段可排序、可卸载、可重建 |
| 上下文装配与计量 | 06–07 | Token 计量、提示段注册表 | 22 / 20 | 成本成为一等公民 |
| 压缩、遗忘与隔离 | 08 | 日志即真相、`surfaceOp` | 21 | 压缩不改事实 |
| 持久化与检查点 | 09 | 会话格式与相邻单步迁移 | 21 | 状态有版本、可前进 |
| 预算、审批与信任边界 | 10 | 单调 guard、凭证与沙箱 | 18 / 23 | deny 不可被洗掉 |
| 流式、取消与结算 | 11 | 事件域分层、结算语义 | 17 / 22 | UI 流与日志流分离 |
| 可替换性、插件化与评测 | 12 | 组合部署、不变量门禁 | 23 / 24 | 配置即组合，门禁即证明 |

一句话：**Part I 教你「为什么需要结构」，Part II 教你「结构为什么长成这个样子」**。前者决定你能不能诊断，后者决定你能不能改造。

### 0.3 本系列不承诺什么

把边界写清楚，比多写十节课更有用：

- **不教提示词技巧清单**。04–05 讲的是信息架构与约束强度，不是「20 个神奇 prompt」。
- **不覆盖多 agent 编排**。08 只讲 fork 与子代理隔离的原语；任务分解、角色协商、跨 agent 记忆不在本系列范围。
- **不覆盖检索与记忆工程**。07 讲了「检索结果作为一类上下文来源」和溢出外置，RAG 的召回、重排、索引不在范围。
- **不是 Cordis 教程**。14–17 讲的是 Cordis 中与 agent 可靠性有关的五个机制，不是框架全貌。
- **不保证 dsh 目录结构稳定**。仓库处于 developer preview，包族归属会变；上课前先 `ls packages/` 校准锚点。

## 1. 核心框架：四层是承载关系，不是并列知识点

把 agent 轨迹中的**单个 step** 拆开，四层同时在工作：

| 层 | 这一步回答的问题 | 输入 | 输出 |
|---|---|---|---|
| **Harness** | 这一步**能做什么、多安全**？ | 任务、策略、权限、运行环境 | 可用工具集、沙箱、审计与恢复机制 |
| **Loop** | **要不要再走一步**？ | 上一步结果、停止条件、预算 | continue / retry / escalate / stop |
| **Context** | 这一步**看到什么**？ | 日志、检索、记忆、环境状态 | 本次请求的最小高信号 token 集 |
| **Prompt** | 这一步**问什么、要什么格式**？ | 指令、示例、schema | system + tools + messages 的装配结果 |

**一句话记忆**：*Loop 决定走不走，Context 决定看什么，Prompt 决定问什么，Harness 决定能做什么。*

```mermaid
flowchart TB
    subgraph H["Harness · 把下面三层固化成可替换、可观测、可治理的基座"]
        direction TB
        subgraph L["Loop · 跨调用的状态转移与终止"]
            direction TB
            subgraph C["Context · 每次调用的信息策展"]
                direction TB
                P["Prompt · 单次请求的指令"]
            end
        end
    end
```

四层是**同心环而非流水线**：压缩策略（Context）会改变提示前缀稳定性与 KV cache 命中（Prompt），也会改变循环里「还剩多少预算」（Loop）；把工具执行换成远程沙箱（Harness）会连带改变工具描述与结果格式。因此每课都设「四层定位」栏，追踪这种传导；也都有「权衡与失效」栏，因为四层各有自己的失效模式。

### 四层工程的工作定义

| 层 | 优化对象 | 主要手段 | 典型失效症状 |
|---|---|---|---|
| **Prompt Engineering** | 一次请求中的指令 | 角色与消息分层、指令高度、少样本、CoT/ReAct、结构化输出、tool description | 语气/格式不稳定、指令冲突、工具选错 |
| **Context Engineering** | 每次推理时进入窗口的 token 集 | 上下文分层、JIT 检索、压缩、结构化笔记、子代理隔离、溢出外置 | 忘记约束、幻觉、context rot、成本失控 |
| **Loop Engineering** | 跨多步的控制流 | 终止判据、预算与步数上限、重试/回退、循环检测、HITL、检查器与生成器分离 | 停不下来、静默失败、重试风暴、烧钱 |
| **Harness Engineering** | 模型周围的控制基础设施 | 执行环境与沙箱、提示/上下文生命周期、可观测与追踪、策略执行、故障恢复 | 越权副作用、不可复现、无法审计、扩不动 |

> 术语诚实声明：Prompt / Context Engineering 有较公认定义；Loop / Harness Engineering 是 2025–2026 年兴起的从业者术语、尚无标准规范。本笔记给的是可操作的工作定义。工具链语法会变，四层的责任边界不会。

### 术语底座：先分清这 11 个词

这些词在 24 课里反复出现，但含义常被混用。先建立最小定义，再进入任何一课都不会迷路：**是什么**决定你怎么用，**为什么需要**决定它该不该存在，**没有它会怎样**决定它值不值得学。

| 术语 | 是什么 | 为什么需要 | 没有它会怎样 | 展开 |
|---|---|---|---|---|
| **模型（Model）** | 给定前缀续写下一个 token 的系统 | 提供理解、推理与生成能力 | 连一个动作意图都产不出来 | [01](/ai/harness/01-from-model-to-actor) |
| **Agent** | 围绕目标持续推进任务的系统，可概括为「模型 + Harness」 | 把「回答一次」变成「完成多步工作」 | 只会聊天，不能可靠使用工具、保留状态或恢复任务 | [01](/ai/harness/01-from-model-to-actor) / [13](/ai/harness/13-from-problems-to-cordis) |
| **Harness** | 模型之外的工程控制层：执行、上下文、循环、权限、记录、恢复 | 把概率输出变成受控、可检查的工作 | 越权执行、无法复现、中断即丢失进度 | [13](/ai/harness/13-from-problems-to-cordis) |
| **Runtime** | Harness 的具体实现与部署形态 | 明确谁装配能力、谁执行、谁是状态权威 | 组件边界混乱，客户端、工具与数据库各存一份真相 | [23](/ai/harness/23-composition-and-trust) |
| **Turn / Step** | turn 是一个回合，step 是一次模型请求加工具执行 | 把「回合」与「请求」分开，才能定义唤醒、准入与预算 | 边界含糊，外部输入会打断执行，预算无处安放 | [03](/ai/harness/03-react-and-termination) / [22](/ai/harness/22-agent-loop-and-token-meter) |
| **Tool calling** | 模型产出 `{ name, arguments }` 意图，宿主校验并执行 | 把概率输出接进真实世界，同时保留宿主控制权 | 模型「说」了却没做，或绕过校验直接执行 | [02](/ai/harness/02-tool-calling) |
| **Context** | 一次采样进入模型的全部 token | 决定模型这一步能看到什么 | 忘记约束、重复劳动、context rot | [06](/ai/harness/06-context-economics) / [07](/ai/harness/07-context-assembly) |
| **Compaction** | 不删除日志，只用摘要遮蔽一段送模历史 | 长任务超出窗口时继续工作，同时保留审计能力 | 要么截断丢事实，要么删日志不可回滚 | [08](/ai/harness/08-compaction-and-isolation) / [21](/ai/harness/21-log-as-truth) |
| **Projection（投影）** | 从事件日志按规则折叠出的某个视图，如送模历史、UI、审计 | 同一份事实服务多个消费者，且随时可重建 | 各端各存一份状态，必然漂移 | [21](/ai/harness/21-log-as-truth) |
| **Capability seam（能力缝隙）** | 由契约、Provider、Consumer 三角色构成的替换点 | 换实现只改一处，不必 fork 所有工具 | N 个工具 × M 个执行环境，改动面爆炸 | [19](/ai/harness/19-capability-seams) |
| **不变量（Invariant）** | 系统在任何路径下都必须成立的性质 | 机制可以换，不变量不能；它是验收与回归的标准 | 只能靠口口相传，破坏时说不清是哪一条 | [13](/ai/harness/13-from-problems-to-cordis) / [24](/ai/harness/24-invariants-and-regression) |

> 用法建议：读某一课时，先在这个表里确认它依赖的词，再读该课的「概念澄清」表；两张表合起来就是这一课的最小前置。

### 三条贯穿全课的不变量

Part I 逐条违反，Part II 逐条兑现：

1. **模型可见即可重建** —— 每次请求必须能从日志重建；新输入必须先成为事件。
2. **注册即可逆** —— 任何注册都能精确撤销，卸载后不留幽灵。
3. **扩展不改核心** —— 新行为挂在缝隙上，靠组合而不是 patch 主循环。

## 2. 铰链：P1–P10 是怎么来的

Part I 的第 12 课交付「传统 harness MVP + 架构问题清单」。这里必须把一件事说透，否则整门课的论证是假的。

**Part I 的 MVP 不是一份自然演化出来的朴素实现，而是一次故障注入实验**：我们先写一个能跑通任务的 315 行版本，再在 8 个位置把它「按最常见的朴素写法写坏」，每个位置都能用 `--stage N` 复现。

这么做的理由不是省事，而是教学效率：真实项目里这些缺陷是三年长出来的，你不可能在 12 节课里重新经历三年。但故障注入有一个代价必须承认——**注入的缺陷天然比真实缺陷更"整齐"，也天然更像框架功能的反面**。所以第 12 课的清单不叫「你会遇到的问题」，而叫「这份 MVP 违反了什么」。

因此清单里有两类条目，读的时候要分清：

| 类型 | 编号 | 来源 |
|---|---|---|
| **注入型**：为演示机制而刻意写坏 | D1–D8 → P1–P8 | MVP 代码里能指到具体行 |
| **实践型**：来自部署与验收，不是代码里的坑 | P9、P10 | 多运行形态、回归门禁，MVP 只是没做，谈不上写坏 |

### 8 个注入点与它们的「局部最优诱惑」

缺陷本身不值钱，值钱的是**为什么一个理性工程师会写出它**。这一列才是本系列真正的教学内容：

| 编号 | 缺陷 | 朴素实现为什么这么做（局部最优） | 证据 | 解法课 |
|---|---|---|---|---|
| **D1** | 意图 ≠ 动作 | 模型已经"说"了要调用工具，再写一层执行像重复劳动 | S0 工具执行 0 次 | 14 / 22 |
| **D2** | 无宿主预算 | 停止条件交给模型最省事，也最符合"让模型自己判断"的直觉 | S1 12 步后仍无终态 | 22 |
| **D3** | 单函数五职责 | 一个 `while` 写完全流程，读起来比五个文件清楚 | S1 `stage1()` | 17 / 22 |
| **D4** | 提示词是模板字符串 | 字符串拼接零成本、所见即所得，且能立刻调 | S1 `renderSystem()` | 20 |
| **D5** | 无计量、全量入窗 | 上下文越长信息越全，这是最符合直觉的错误 | S2 38 字符无外置 | 22 / 06 |
| **D6** | 压缩即删除 | 窗口满了就丢旧的，是唯一不需要额外结构的选择 | S2 丢弃 2 条无日志 | 21 |
| **D7** | 消息数组即状态 | 数组就是对话本身，持久化等于 `JSON.stringify` | S2 覆盖写回 | 21 |
| **D8** | deny 被后续 handler 洗掉 | 策略写成数组、后注册者生效，是最自然的插件模型 | S3 最终 allow | 18 |

### 10 条架构问题与解法归属

| 编号 | 问题 | 根因归类 | 证据（MVP stage） | Part II 解法课 |
|---|---|---|---|---|
| **P1** | 控制流焊死在主循环，策略不可组合 | 无策略挂载点 | S1 / S3 | 17、18、22 |
| **P2** | 提示词是模板字符串，不能按段注册 / 排序 / 卸载 | 无注册表 | S1 / S4 | 20 |
| **P3** | 注册不可逆，热重载与作用域留下幽灵注册 | 无 disposer | S4 | 16 |
| **P4** | 加载顺序靠手写数组，无依赖门控 | 无依赖声明 | S4 | 15 |
| **P5** | 工具直接耦合本地执行世界，换 Provider 要 fork 所有工具 | 无稳定 key / 无缝 | S4 | 19 |
| **P6** | 压缩即删除 → 请求不可重建、不可审计、不可回放 | 无日志真相 | S2 | 21 |
| **P7** | 消息数组即状态 → fork/resume/迁移/遥测各存各的，必然漂移 | 无投影 | S2 / S4 | 21 |
| **P8** | 策略无单调性保证，deny 可被后续 handler 洗掉 | 事件可任意改写 | S3 | 18 |
| **P9** | 配置散落，多运行形态靠 if 分支而非组合 | 无组合层 | S3 / S4 | 23 |
| **P10** | 不变量只靠运行时约定，没有类型 / 静态门禁 / 回归测试 | 无门禁 | 全阶段 | 24 |

**这张表的正确用法**：不是记住机制名，而是能回答「哪个机制、在哪个文件、怎么保证」。第 24 课的表就是按这个口径验收的。

### Cordis 回答不了的三件事

一个诚实的系列必须标出框架的能力边界。以下三件事不是 Cordis 的设计目标，本系列也不假装它们被解决了：

1. **模型的不确定性**。结构能保证「同一条日志重建出同一个请求」，不能保证「同一个请求得到同一个答案」。第 12、24 课的评测口径是为这件事准备的，机制层无解。
2. **语义保真**。压缩能保证「摘要事件可追溯」，不能保证「摘要没有丢掉关键约束」。21 课把摘要生成当提示词工程处理，但它仍是概率输出。
3. **多 agent 的任务分解与协商**。dsh 提供 subagent 原语与隔离边界，本系列只到「隔离为了什么」，不到「如何编排」。

## 3. 课程地图（24 课）

### Part I · 手写 Harness（01–12，零依赖）

| 课 | 主题 | 手写什么 | 刻意保留的缺陷 |
|---|---|---|---|
| [01](/ai/harness/01-from-model-to-actor) | 自回归、采样、ICL、推理模型与测试时计算 | `ScriptedModel.complete()`、Stage 0 | D1 意图 ≠ 动作 |
| [02](/ai/harness/02-tool-calling) | Tool calling 三阶段、schema 双向契约 | `TOOLS` schema + `validate()` + `runTool()` | 校验边界只到类型 |
| [03](/ai/harness/03-react-and-termination) | ReAct、turn/step、四类终止判据、复合误差 | `stage1()` 的 while + 回填 + CAP 对照 | D2 无宿主预算、D3 单函数五职责 |
| [04](/ai/harness/04-prompt-architecture) | 消息角色、指令层级、指令高度、顺序效应 | `renderSystem()`、静态/动态分段实验 | D4 提示词是模板字符串 |
| [05](/ai/harness/05-reasoning-and-structured-output) | CoT、软约束 vs grammar 硬约束、tool description | schema 失败重试 + 模拟 token 屏蔽 | 结构化输出的可校验域 |
| [06](/ai/harness/06-context-economics) | attention budget / context rot、Token 计量与成本模型 | 手写 token 估算、预算触发、cache 前缀亲和 | D5 无计量、全量入窗 |
| [07](/ai/harness/07-context-assembly) | 上下文六来源、静态/动态分离、溢出外置 | 手写装配函数 + 工具结果截断 | 最小高信号集 |
| [08](/ai/harness/08-compaction-and-isolation) | 压缩三法（compaction / 笔记 / 子代理） | 朴素压缩 + fork | D6 压缩即删除，请求不可重建 |
| [09](/ai/harness/09-persistence-and-checkpoint) | 持久化、checkpoint、fork/resume、格式演进 | JSONL 追加 vs 整体覆盖写回对照 | D7 消息数组即状态、无 seq |
| [10](/ai/harness/10-reliability-and-trust) | 预算 / 重试 / HITL、最小权限与信任边界 | handler 数组 + 审批 + 只读 guard | D8 deny 被覆盖，越权写入成功 |
| [11](/ai/harness/11-streaming-and-cancellation) | 双轨流式、取消传播、一致性结算 | settle 骨架 + 悬空 tool call 补齐 | `TOOL_OUTCOME_UNKNOWN` 语义 |
| [12](/ai/harness/12-extensibility-and-eval) | 可替换性、插件化、非确定性系统的评测方法 | 插件 install/uninstall、换执行世界尝试 | MVP 终版 + P1–P10 清单 |

### Part II · DeepSeek Harness（13–24，Cordis → 关键源码）

| 课 | 主题 | 先修（Part I） | 对照缺陷 |
|---|---|---|---|
| [13](/ai/harness/13-from-problems-to-cordis) | 从问题清单到 Cordis 五概念总图；`Agent = Model + Harness` | 12 | P1–P10 全景 |
| [14](/ai/harness/14-plugin-as-service) | Plugin = Service / Context = 服务仓库 | 02、12 | P1、P5 |
| [15](/ai/harness/15-inject-dependency-gating) | `inject` 依赖门控与加载顺序推导 | 12 | P4 |
| [16](/ai/harness/16-reversible-effect) | 注册是可逆 effect；HMR-safety 怎么测 | 12 | P3 |
| [17](/ai/harness/17-typed-events-waterfall) | Typed Events 五种派发；waterfall 策略叠加 | 03、10 | P1 |
| [18](/ai/harness/18-tool-pipeline-guard) | 工具执行四段管线与单调 guard | 02、10 | P1、P8 |
| [19](/ai/harness/19-capability-seams) | 能力缝隙三角色与共享执行世界 | 02 | P5 |
| [20](/ai/harness/20-prompt-sections-and-adapter) | 提示段作为可组合程序；模型适配层与推理模型 | 04、05 | P2 |
| [21](/ai/harness/21-log-as-truth) | 日志即真相：投影、`surfaceOp`、格式迁移 | 08、09 | P6、P7 |
| [22](/ai/harness/22-agent-loop-and-token-meter) | 主循环 turn/step 状态机；Token 计量 | 03、06 | P1、D5 |
| [23](/ai/harness/23-composition-and-trust) | 组合部署；信任边界：凭证 / 权限预设 / 沙箱 | 10 | P9、D8 |
| [24](/ai/harness/24-invariants-and-regression) | 不变量前移；评测与回归；端到端对照 | 12 | P10 |

### 课程依赖关系

```mermaid
flowchart LR
    subgraph PI["Part I · 01–12"]
        direction TB
        A1["01–02<br/>模型与工具契约"] --> A2["03<br/>循环与终止"]
        A2 --> A3["04–05<br/>提示与约束"]
        A3 --> A4["06–09<br/>上下文与状态"]
        A4 --> A5["10–11<br/>可靠性"]
        A5 --> A6["12<br/>可替换性与评测"]
    end
    A6 -->|"P1–P10"| B0["13 映射"]
    subgraph PII["Part II · 13–24"]
        direction TB
        B0 --> B1["14–17<br/>Cordis 核心机制"]
        B1 --> B2["18–22<br/>运行时关键路径"]
        B2 --> B3["23–24<br/>交付与门禁"]
    end
```

**四层在两段的分布**（按课的主归属计）：Prompt 3 课（04–05、20）、Context 5 课（06–09、21）、Loop 6 课（03、10–11、17–18、22）、Harness 8 课（12–16、19、23–24），另有 2 课是地基（01–02）。Harness 课最多，不是因为概念重要，而是因为它承载了「可组合、可观测、可恢复」三类互相独立的工程问题。

**附录 · 项目架构对照**：[Agnes Harness（AGH）速读](/ai/harness/agnes-harness)，从 FDE 交付、运行时分层、Bundle / Plugin、接缝与证据链，看本系列机制如何落进一个开源产品。附录只保留正文没有的增量（两套更新语义、缺接缝即拒启动、证据链的「能证明/不能证明」），不复述正文结论。

## 4. 每篇笔记的固定结构

骨架固定是为了可比，不是为了填满。下表区分两类小节：**必选**的对读者有独立价值，**按需**的没有内容就该删掉，不要为了整齐写套话。

| 栏目 | 必选 / 按需 | 作用 |
|---|---|---|
| 本课要回答的问题 | 必选 | 这一层要解决的工程问题，可判定表述；开头先交代上一课留下了什么缺口 |
| 本课的逻辑主线 | 必选 | 4–5 条因果链（因为 / 但 / 所以），最后一句写清本课交付物 |
| 概念澄清 | 按需 | 只在有 ≥3 个易混词时保留，否则并进核心原理 |
| 核心原理 | 必选 | 机制、公式、状态图、对照表；先讲「为什么成立」 |
| 代码与实现 / dsh 源码精读 | 必选 | MVP 行段或真实文件路径 + 函数/行号 + 短代码；**行号必须可核对** |
| 权衡与失效模式 | 必选 | 代价、症状、什么条件下会坏 |
| 四层定位 | 按需 | 只有在传导关系非平凡时保留；只复述本课主题的表格一律删 |
| 动手实验 | 必选 | 可执行命令；必须写出预期输出，不得只写「你会看到」 |
| 常见误区 | 按需 | 只在有反直觉点时保留 |
| 本课小结 | 必选 | 可背诵的 3–5 条结论 |
| 自测 | 必选 | 带参考答案的检查题，且每题对应一条主线 |
| 缺陷闭环 | 必选 | 「刻意保留的 D?」或「对照缺陷 P?」→ 后面哪课怎么解 |

### 缺陷与问题编号速查

- **D1–D8**（Part I 的注入缺陷）：D1 意图无执行 / D2 无宿主预算 / D3 单函数五职责 / D4 模板字符串提示 / D5 无计量全量入窗 / D6 压缩即删除 / D7 消息数组即状态 / D8 deny 被覆盖。
- **P1–P10**（第 12 课交付的架构问题清单）：D 是「代码里留的坑」，P 是从坑里抽象出的架构问题。**两者不是一一对应**：D5 升级为横切的成本议题，P9、P10 来自实践而非代码。

## 5. 诊断矩阵：出问题先归因到层

| 症状 | 优先归因层 | 第一证据（Part I） | 第一证据（Part II） |
|---|---|---|---|
| 输出语气/格式漂移、工具选错 | **Prompt** | `renderSystem()` 拼出的文本 | `systemPrompt.assemble()` 段顺序、tool description |
| 忘记用户约束、重复提问、后期越答越差 | **Context** | `messages` 数组压缩后内容 | `deriveMessages()` 投影结果、压缩阈值 |
| 停不下来、重试风暴、成本异常、静默失败 | **Loop** | `while(true)` 的步数与截断 | `agent.ts` stop reason、goal round budget |
| 越权副作用、不可复现、无法审计、换环境就崩 | **Harness** | handler 决策日志、`session.json` | guard/审批、profile 组合、`scripts/run-gates.ts` |
| 「换个更强的模型就好了」 | **归因错误** | 用本表重新定位 | 换模型通常掩盖而非修复层缺陷 |

**工程含义**：*修错层比不修更贵*——它会引入新机制去补偿一个本不该存在的缺陷，然后这套补偿本身成为下一个故障源。

**成熟度自评**：L0 调提示词 → L1 模板 + 检索 → L2 动态上下文与压缩 → L3 工具/沙箱/追踪 → L4 停止条件、恢复、HITL、eval 门禁。本课目标是把读者从 L1/L2 带到 L4。

## 6. 实验环境与证据契约

### Part I：零依赖，本机即可跑

MVP 源码不在本站仓库，在 dsh 仓库的 `dsh-agent-course/mvp/` 下。如果你只有本站、没有该仓库，Part I 的课程仍可读，但实验无法执行——这一点必须先说清，本系列不提供「跑不了但看起来能跑」的实验。

```bash
cd /Users/cheeka/code/deepseek-harness/dsh-agent-course/mvp
node -v                                  # >=18 即可（本机实测 v26.13.1）
node harness-mvp.mjs                     # 依次跑 stage 0..4，看 15 条缺陷证据
node harness-mvp.mjs --stage 3           # 只看 guard 被覆盖
node harness-mvp.mjs --json | python3 -c \
  "import json,sys; d=json.load(sys.stdin); assert [x['stage'] for x in d]==[0,1,2,3,4]; \
   print('5 stages OK,', sum(len(x['evidence']) for x in d), 'evidences')"
```

**唯一硬规矩**：手写版只借 dsh 的**问题域与不变量**，禁止借**结构**（Context / Service / effect / inject、append-only 数据模型、包划分）。下面的 grep 就是自动检测线，结果应为空：

```bash
grep -nE 'ctx\.|effect\(|inject|surfaceOp|Service' harness-mvp.mjs | grep -v '\*'
```

### 证据契约：四条不许破的规矩

这门课的方法论是「先有失败证据，再有架构答案」，所以证据本身必须可查。以下四条贯穿 24 课：

1. **命令可执行**：每条命令都写明工作目录与前提；跑不通就标注「本机不可验证」，不写「应该能看到」。
2. **输出有预言**：实验必须给出预期输出的关键片段，而不是「你会看到一些证据」。
3. **不造恒真证据**：像 `coupled = TOOLS.length` 这种把常量当证据的写法，一律换掉或删除。
4. **行号可核对**：源码锚点必须用 `grep -n` 复验；仓库是 developer preview，锚点失效时以「函数名 + 文件」为准，行号标注为参考。

### Part II：源码精读不依赖运行环境

```bash
cd /Users/cheeka/code/deepseek-harness

# 环境预检（package.json 实测值）
node -p "require('./package.json').engines.node"     # ^24.22.3 || >=26.13.1
node -p "require('./package.json').packageManager"  # pnpm@11.28.5

# 只读观察型（Part II 主力实验）
ls packages/core/agent-loop/src/
sed -n '274,310p' packages/core/agent-loop/src/agent.ts
sed -n '443,465p' vendor/cordis/src/fiber.ts
sed -n '1,15p'   packages/bundle/base/cordis.patch.yml
```

> 本机实测 Node v26.13.1，满足要求，因此 `--dump-config` 一类命令可运行；但仓库处于 developer preview，包路径随版本变动，讲义中的目录以首次 `ls` 结果为准。

**纪律**：改动型实验一律在 fork / 独立分支做，先记录基线输出。

## 7. 怎么学：三条读法

同一套 24 课，三种读法解决三种需求。**不要按课时顺序硬读**，先选读法。

| 读法 | 适合 | 路径 | 读到什么 |
|---|---|---|---|
| **主线顺序** | 第一次系统学 | 01 → 24 顺读，每课先跑实验再读原理 | 完整的世界观与方法 |
| **按问题追踪** | 带着具体故障来 | 诊断矩阵定位层 → 第 2 节 P 表 → 直接跳到解法课 | 一个问题的完整答案 |
| **只看机制** | 已知原理，要读实现 | 14–18（Cordis 核心）→ 19 → 21 → 22 | 可迁移的结构手法 |

主线顺序的可执行版本：

```mermaid
flowchart TD
    A["先读 01–03<br/>建立模型边界与循环"] --> B["跑 MVP stage 0–2<br/>看到 D1–D6"]
    B --> C["读 04–07<br/>提示 / 上下文 / 计量"]
    C --> D["跑 stage 3–4<br/>看到 D8 与 P1–P10"]
    D --> E["读 13–16<br/>Cordis：服务 / 依赖 / 可逆"]
    E --> F["读 17–22<br/>事件 / 管线 / 缝隙 / 提示 / 日志 / 主循环"]
    F --> G["读 23–24 + 结业项目<br/>组合部署与门禁"]
```

三条通用纪律：

1. **先跑再读**：Part I 每课先执行实验，记录输出，再读「核心原理」，带着失败现象找解释。
2. **每课只回答一个问题**：读完能用自己的话回答「这层缺了会怎样、这个机制怎么补」。
3. **用 P1–P10 做索引**：Part II 读完后，为每条 P 写一句「哪个机制、在哪个文件、怎么保证」，不许只写机制名。

**结业项目**：把 MVP 里的一条能力迁移成 dsh 插件，要求四层各留一处可验证改动、证明三条不变量未破坏、提交基线 vs 改动后的 eval 报告。

## 8. 延伸阅读

**经典论文**（按课程出现顺序）

| 文献 | 对应课 |
|---|---|
| Wei et al., *Chain-of-Thought Prompting*, 2022, arXiv:2201.11903 | 05 |
| Yao et al., *ReAct*, ICLR 2023, arXiv:2210.03629 | 03 / 22 |
| Schick et al., *Toolformer*, 2023, arXiv:2302.04761 | 02 |
| Liu et al., *Lost in the Middle*, TACL 2024, arXiv:2307.03172 | 06 |
| Shinn et al., *Reflexion*, 2023, arXiv:2303.11366 | 10 / 18 |
| Packer et al., *MemGPT*, 2023, arXiv:2310.08560 | 08 |
| Yang et al., *SWE-agent*, 2024, arXiv:2405.15793 | 19 |

**工程文献**

- Anthropic, *Building effective agents*（2024-12）：workflow vs agent、五种组合模式
- Anthropic, *Effective context engineering for AI agents*（2025-09）：attention budget、context rot、长任务三法
- 12-Factor Agents（humanlayer）：*own your control flow*
- Chroma, *Context Rot* report（2025-07）：输入变长后的性能退化实测

> **模型提供能力，四层工程把能力组织成可执行、可验收、可演进的工作。** 先有失败证据，再有架构答案——这是本系列与「框架源码导读」的根本区别。
