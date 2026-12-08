# Agent 工程原理：先手写 Harness，再读懂 DeepSeek Harness

> 一个只会预测下一个 token 的模型，怎样被组织成能可靠完成工作的系统？
>
> 本系列先用零依赖的传统实现拆解 Harness 的各个部件，再带着真实故障清单精读 DeepSeek Harness（dsh）。两部分共 24 课，配套一个可运行 MVP 和一个结业项目。

## 1. 这门课解决什么问题

会调用模型不等于能完成任务。一个 Agent 真正开始工作后，立刻会遇到另一组问题：工具谁来执行、何时停止、上下文放什么、中断后如何恢复、越权如何拦截、改动后怎样证明没有回归。

这些问题大多不属于模型本身，而属于模型外面的 **Harness**。学完本系列，你应当能够：

- 把一个 Agent 故障定位到 Loop、Context、Prompt 或 Harness，而不是只说“模型不够强”；
- 解释工具调用、ReAct 循环、上下文压缩、检查点、审批与取消结算为什么存在；
- 判断一个扩展点是否可逆、可替换、可审计，以及一次 deny 是否可能被后续策略覆盖；
- 用可复现实验和回归测试验证工程判断，而不是只引用框架名词。

本系列不教提示词技巧清单，也不展开多 Agent 协商、RAG 召回和模型训练。dsh 处于 developer preview，包路径和行号可能变化，源码阅读应以“文件 + 函数名”为主、行号为辅。

## 2. 为什么要写两遍

直接读工业级源码，容易把 Cordis 的服务、依赖、effect 和事件当成需要背诵的 API；只讲手写原理，又容易停在名词层面。因此课程采用 **build-it-twice**：

```mermaid
flowchart LR
    subgraph PI["Part I · 手写 Harness（01–12）"]
        P1A["不借用框架结构<br/>逐层实现模型、工具、循环、上下文与恢复"]
    end
    subgraph PII["Part II · 精读 dsh（13–24）"]
        P2A["带着已暴露的故障<br/>学习服务化、事件管线、日志投影与组合门禁"]
    end
    PI -->|"可复现的失败证据"| MVP["传统 MVP<br/>能跑通任务，但工程保证不足"]
    MVP -->|"P1–P10 问题清单"| PII
```

Part I 按工程关注点展开，Part II 按运行时依赖展开。两次不是简单重复：第一遍回答“为什么需要这个结构”，第二遍回答“工业实现如何把它变成可组合的保证”。

| Part I 建立的能力 | 课 | Part II 的工业实现 | 课 |
|---|---|---|---|
| 模型边界、意图与执行 | 01 | 模型适配与 reasoning 双轨 | 20 |
| 工具契约与执行世界 | 02 | 工具管线、能力缝隙 | 18 / 19 |
| ReAct 循环与终止 | 03 | 主循环状态机、admission | 22 |
| 提示词信息架构 | 04–05 | 可注册、排序、撤销的提示段 | 20 |
| 上下文计量与装配 | 06–07 | Token 计量、动态提示段 | 20 / 22 |
| 压缩、遗忘与隔离 | 08 | 日志真相与 `surfaceOp` | 21 |
| 持久化与检查点 | 09 | 会话投影与格式迁移 | 21 |
| 预算、审批与信任 | 10 | 单调 guard、凭证与沙箱 | 18 / 23 |
| 流式、取消与结算 | 11 | 事件分层与一致性结算 | 17 / 22 |
| 可替换性、插件化与评测 | 12 | 组合部署、不变量门禁 | 23 / 24 |

## 3. 四层模型与三条不变量

把一次模型请求拆开，四层同时工作：

| 层 | 回答的问题 | 典型失效 |
|---|---|---|
| **Loop** | 要不要继续、重试、停止或等待人工介入？ | 停不下来、重试风暴、成本失控、静默失败 |
| **Context** | 这一步应该让模型看到哪些信息？ | 忘记约束、重复劳动、上下文膨胀、压缩后无法审计 |
| **Prompt** | 这次请求怎样组织指令、示例、工具和输出格式？ | 指令冲突、格式漂移、工具选错 |
| **Harness** | 模型能碰什么系统，副作用如何治理、记录和恢复？ | 越权写入、无法复现、中断丢失、扩展牵一发动全身 |

一句话记忆：**Loop 决定走不走，Context 决定看什么，Prompt 决定问什么，Harness 决定能做什么。**

```mermaid
flowchart TB
    subgraph H["Harness · 执行、权限、记录、恢复与扩展基座"]
        direction TB
        subgraph L["Loop · 跨请求的状态转移与终止"]
            direction TB
            subgraph C["Context · 每次请求的信息策展"]
                direction TB
                P["Prompt · 指令、工具与输出契约"]
            end
        end
    end
```

四层是承载关系，不是流水线。例如压缩策略会改变前缀稳定性和 Token 成本，也会影响循环剩余预算；把工具换进远程沙箱，则会改变工具描述、结果大小和失败语义。

机制会变化，本系列用三条不变量判断改造是否成立：

1. **模型可见即可重建**：每次请求都能从日志重建，新输入先成为事件。
2. **注册即可逆**：任何注册都能精确撤销，卸载后不留幽灵行为。
3. **扩展不改核心**：新能力挂在稳定缝隙和事件上，不靠修改主循环。

Part I 逐个暴露它们被破坏的方式，Part II 看 dsh 如何把其中一部分从“口头约定”变成结构保证。框架并不能解决模型不确定性、摘要语义保真和多 Agent 任务协商。

## 4. 课程地图

### Part I · 手写 Harness（01–12）

| 课 | 主题 | 核心收获 |
|---|---|---|
| [01](/ai/harness/01-from-model-to-actor) | 从概率模型到行动者 | 模型输出只是意图，执行、状态、终止和验证在宿主 |
| [02](/ai/harness/02-tool-calling) | Tool Calling 的真相 | 工具 schema、参数校验、执行和结果回填的完整契约 |
| [03](/ai/harness/03-react-and-termination) | ReAct 与终止判据 | 观察如何回到下一次决策，以及 turn、step、预算和停止条件 |
| [04](/ai/harness/04-prompt-architecture) | 提示词的信息架构 | 指令层级、指令位置、消息角色和前缀稳定性 |
| [05](/ai/harness/05-reasoning-and-structured-output) | 推理引导与结构化输出 | 软提示、可校验契约、grammar 硬约束与失败回填 |
| [06](/ai/harness/06-context-economics) | 上下文经济学与 Token 计量 | 窗口、成本、注意力退化与缓存的权衡 |
| [07](/ai/harness/07-context-assembly) | 上下文装配 | 多来源信息如何按预算、时效和相关性进入本次请求 |
| [08](/ai/harness/08-compaction-and-isolation) | 压缩、遗忘与隔离 | 摘要、外置笔记、子代理 fork 的边界与数据损失 |
| [09](/ai/harness/09-persistence-and-checkpoint) | 持久化与检查点 | 消息数组为什么不是可靠状态，以及恢复、fork 和迁移要求 |
| [10](/ai/harness/10-reliability-and-trust) | 可靠性与信任边界 | 预算、验证、重试、审批、提示注入和最小权限 |
| [11](/ai/harness/11-streaming-and-cancellation) | 流式、取消与一致性结算 | UI 流与事件日志分离，取消后悬空调用如何收尾 |
| [12](/ai/harness/12-extensibility-and-eval) | 可替换性、插件化与评测 | 可逆注册、依赖门控、能力缝隙，以及 P1–P10 问题清单 |

### Part II · 精读 DeepSeek Harness（13–24）

| 课 | 主题 | 核心收获 |
|---|---|---|
| [13](/ai/harness/13-from-problems-to-cordis) | 从问题清单到 Cordis | 服务、依赖、effect、事件如何组成一条因果链 |
| [14](/ai/harness/14-plugin-as-service) | Plugin = Service | 稳定服务 key、上下文与生命周期 |
| [15](/ai/harness/15-inject-dependency-gating) | inject 依赖门控 | 加载顺序如何由依赖图推导，而不是靠数组下标 |
| [16](/ai/harness/16-reversible-effect) | 注册是可逆 effect | 精确 disposer、作用域卸载与 HMR 安全 |
| [17](/ai/harness/17-typed-events-waterfall) | Typed Events 与 waterfall | 类型化事件、多种派发语义和策略叠加 |
| [18](/ai/harness/18-tool-pipeline-guard) | 工具管线与单调 guard | 为什么 deny 不能被后续处理器覆盖，以及在哪一层执行 |
| [19](/ai/harness/19-capability-seams) | 能力缝隙三角色 | Definition、Provider、Consumer 与共享执行世界 |
| [20](/ai/harness/20-prompt-sections-and-adapter) | 提示段与模型适配 | 提示如何成为可排序、可撤销的程序，模型差异如何隔离 |
| [21](/ai/harness/21-log-as-truth) | 日志即真相 | 事件、投影、`surfaceOp`、压缩和会话迁移 |
| [22](/ai/harness/22-agent-loop-and-token-meter) | 主循环与 Token 计量 | kick/turn/step、inbox、准入、分散预算和用量统计 |
| [23](/ai/harness/23-composition-and-trust) | 组合部署与信任边界 | profile、bundle、patch，以及凭证、权限和沙箱 |
| [24](/ai/harness/24-invariants-and-regression) | 不变量前移与回归评测 | 静态门禁、真实入口、统计评测和结业验收 |

[Agnes Harness 速读](/ai/harness/agnes-harness)是外部项目参照，不属于 dsh 主线，可在读完 Part I 后选读。

### 依赖关系

```mermaid
flowchart LR
    subgraph PI["Part I · 01–12"]
        direction TB
        A1["01–03<br/>模型、工具与循环"] --> A2["04–07<br/>提示、输出与上下文"]
        A2 --> A3["08–11<br/>状态、可靠性与流式"]
        A3 --> A4["12<br/>扩展与评测"]
    end
    A4 -->|"P1–P10"| B0["13<br/>机制总图"]
    subgraph PII["Part II · 13–24"]
        direction TB
        B0 --> B1["14–17<br/>运行时底座"]
        B1 --> B2["18–22<br/>关键执行路径"]
        B2 --> B3["23–24<br/>部署与验收"]
    end
```

## 5. 出问题时先定位哪一层

| 症状 | 优先检查 | 常见证据 |
|---|---|---|
| 语气或格式漂移、工具选错 | Prompt | 实际 system 文本、工具描述、消息顺序、schema |
| 忘记约束、重复提问、后期表现下降 | Context | 送模消息、压缩结果、Token 分布、检索与外置笔记 |
| 停不下来、重试风暴、成本异常、静默失败 | Loop | step 轨迹、停止原因、预算、重试与验证结果 |
| 越权副作用、无法审计、换环境就崩 | Harness | guard 决策、审批、事件日志、执行环境与恢复记录 |

“换个更强的模型”有时能掩盖症状，但不能修复错误的层。例如 deny 被后续策略覆盖、压缩直接删除事实、取消后工具结果未结算，都不是模型能力问题。

## 6. 实验准备

### Part I：零依赖 MVP

源码位于本站仓库的 `dsh-agent-course/mvp/`，无需访问 dsh 仓库。以下命令均从本站仓库根目录执行：

```bash
export NOTE_REPO="$(pwd)"     # 在本站仓库根目录执行
cd dsh-agent-course/mvp
node -v                       # 无需安装依赖；本次在 Node.js 26.13.1 下验证
node harness-mvp.mjs          # 依次运行 stage 0–4
node harness-mvp.mjs --stage 3
node eval-mvp.mjs             # 校验可复现的反面证据
```

也可以用 JSON 输出检查五个阶段和证据数量：

```bash
node harness-mvp.mjs --json | python3 -c \
  "import json,sys; d=json.load(sys.stdin); assert [x['stage'] for x in d]==[0,1,2,3,4]; \
   print('5 stages OK,', sum(len(x['evidence']) for x in d), 'evidences')"
```

当前版本共输出 15 条证据。这里的“反面回归集”保护的是教学故障：断言用于确认缺陷仍可复现，不代表系统已经达到生产质量。

### Part II：dsh 源码

dsh 源码需要单独克隆。用环境变量指向你的本地仓库，避免把个人路径写进每条命令：

```bash
export NOTE_REPO=/path/to/note        # 本站仓库根目录
export DSH_REPO=/path/to/deepseek-harness
cd "$DSH_REPO"

node -p "require('./package.json').engines.node"
node -p "require('./package.json').packageManager"
```

本系列核对过的基线为 `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`（2026-11-22）。后续版本可能移动文件或修改行号；先搜索函数名，再把行号当参考。改动型实验请在独立分支或 fork 中进行，并先记录基线输出。

## 7. 选择适合的读法

| 目标 | 建议路径 |
|---|---|
| 第一次系统学习 | 01 → 24 顺读；Part I 每课先跑对应 stage，再读机制 |
| 带着具体故障来 | 先用第 5 节定位层，再到第 12 课查 P1–P10，直接跳转解法课 |
| 已经懂 Agent 基础，只想读实现 | 03、08、09 快速回顾后，读 14–19、21、22、24 |

顺读时不必记住所有编号。D1–D8 是 Part I 的注入故障，P1–P10 是第 12 课归纳出的架构问题；编号只用于回查，不是额外的学习目标。

结业时，选择 MVP 中的一条能力迁移为 dsh 插件，至少完成：一个明确的能力接缝、一次可逆注册、一份基线与改动后的评测报告，并说明它如何影响四条层边界和三条不变量。

## 8. 延伸阅读

| 文献 | 对应课 |
|---|---|
| Wei et al., *Chain-of-Thought Prompting*, 2022, arXiv:2201.11903 | 05 |
| Yao et al., *ReAct*, ICLR 2023, arXiv:2210.03629 | 03 / 22 |
| Schick et al., *Toolformer*, 2023, arXiv:2302.04761 | 02 |
| Liu et al., *Lost in the Middle*, TACL 2024, arXiv:2307.03172 | 06 |
| Shinn et al., *Reflexion*, 2023, arXiv:2303.11366 | 10 / 18 |
| Packer et al., *MemGPT*, 2023, arXiv:2310.08560 | 08 |
| Yang et al., *SWE-agent*, 2024, arXiv:2405.15793 | 19 |

工程背景可继续读 Anthropic 的 *Building effective agents* 与 *Effective context engineering for AI agents*、12-Factor Agents 的 *own your control flow*，以及 Chroma 的 *Context Rot* 报告。

> 模型提供能力，Harness 把能力组织成可执行、可验收、可演进的工作。先观察失败，再理解机制，最后用证据验收。
