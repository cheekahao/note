> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# TS/JS 智能体框架选型：6 家横评与场景速查

> **一句话结论**：没有「最好」的框架，只有「最省事」与「最可控」的取舍。前端全栈交付看 Vercel AI SDK / Mastra，长运行与可恢复状态看 LangGraph.js / Mastra，自建可控编码 Agent 看 pi。事实基线为 2026-11-29 的官方文档与 GitHub / npm 一手元数据；star 数只反映关注度，不参与选型。

## 先给结论：三条决策规则

选型的第一刀不是「哪个框架强」，而是「你要省事还是要可控」。下面三条规则能把大多数候选直接筛掉。

- **场景定档位**：先确定交付形态，再进框架清单。做 UI 交付、做长流程、还是做编码 Agent，三条路几乎不重叠。
- **差异在编排与状态**：六家都能调 LLM，分水岭是「状态谁来管」。需要暂停恢复、人工审批、断点续跑时，图 / 工作流类省事得多。
- **pi 是 harness 不是框架**：它只给最小内核，编排与权限留给你。想要「开箱即用的多智能体审批流」就别选它。

| 你的处境                         | 先选                     | 理由                                                 |
| ---------------------------- | ---------------------- | -------------------------------------------------- |
| 前端 / 全栈交付，要 UI hooks 与流式输出   | Vercel AI SDK 或 Mastra | UI 层与 agent 层在同一套 TS 抽象里                           |
| 长运行、可暂停恢复、要人在环审批             | LangGraph.js 或 Mastra  | Checkpointer / interrupt 与 Workflow suspend/resume |
| 自建可控编码 Agent，想 own loop 与上下文 | pi                     | 极简内核，能力按扩展装配，会话可审计                                 |

## 定位光谱：编码 harness ↔ 通用编排

把六家放在「薄内核 ↔ 厚抽象」一条轴上，差异立刻可见：越靠左越接近裸 loop，越靠右越接近完整运行时。

```mermaid
flowchart TD
    subgraph THIN["薄内核 · 掌控 loop"]
        direction TB
        P["pi<br/>极简 harness · 裸 loop<br/>能力靠扩展装配"]
        O["OpenAI Agents JS<br/>Agent + handoff 原语<br/>轻量 SDK"]
        P --> O
    end
    subgraph RICH["厚抽象 · 编排与生态"]
        direction TB
        V["Vercel AI SDK<br/>全栈 UI + ToolLoopAgent"]
        M["Mastra<br/>Agent + Workflow 一体"]
        L["LangChain.js<br/>组件集市 · 需自组编排"]
        G["LangGraph.js<br/>显式状态图 + HITL"]
        V --> M --> L --> G
    end
    THIN --> RICH
```

这条轴只是一维投影。Mermaid 承载不了「抽象层级」与「Loop 控制度」的二维关系，补一张定位表：

| 框架               | 抽象层级                 | Loop 控制度    | 光谱位置 |
| ---------------- | -------------------- | ----------- | ---- |
| pi               | 低（裸 loop + 工具）       | 高           | 最左   |
| OpenAI Agents JS | 中低（Agent 原语）         | 中高          | 左中   |
| Vercel AI SDK    | 中（函数 + Agent）        | 中           | 中    |
| Mastra           | 中高（Agent + Workflow） | 中高          | 中右   |
| LangChain.js     | 高（组件集市）              | 低（编排需另配）    | 右中   |
| LangGraph.js     | 高（状态图）               | 高（显式节点 / 边） | 最右   |

LangGraph.js 是个例外：**抽象层级最高，Loop 控制度也最高**。它把控制点显式化成一个个节点，而不是把 loop 藏起来——这正是它学习曲线陡的来源。

## 选型速查矩阵

值域固定为四种：`首选` 表示该场景有现成原语；`可用` 表示能做但不省事；`需自建` 表示框架没有对应能力；`不推荐` 表示定位不匹配。这不是 benchmark，PoC 优先。

| 场景            | pi  | LangChain.js | LangGraph.js | Vercel AI SDK | Mastra | OpenAI Agents JS |
| ------------- | --- | ------------ | ------------ | ------------- | ------ | ---------------- |
| 前端 / 全栈 AI 功能 | 不推荐 | 可用           | 可用           | 首选            | 首选     | 可用               |
| 长运行 / 持久化工作流  | 需自建 | 需自建          | 首选           | 可用            | 首选     | 可用               |
| 编码 Agent      | 首选  | 可用           | 可用           | 可用            | 可用     | 可用               |
| 多智能体协作        | 不推荐 | 可用           | 首选           | 可用            | 首选     | 首选               |
| 强合规 / 审批 / 审计 | 需自建 | 可用           | 首选           | 可用            | 可用     | 首选               |
| 语音实时          | 不推荐 | 需自建          | 需自建          | 可用            | 需自建    | 首选               |
| 快速原型          | 首选  | 可用           | 需自建          | 首选            | 可用     | 可用               |

几条读表提醒：

- 「编码 Agent」一行里多数框架标 `可用`，但只有 pi 是为此而生——其余是把通用 agent 能力套到编码场景。
- 「强合规」一行要看清代价：LangGraph.js 的 `interrupt` 和 OpenAI Agents JS 的 `guardrails` 是现成原语，pi 需要你在容器层与审批层自己造。
- 同一场景出现两个 `首选` 时，按团队已有栈选：Next.js 团队选 Vercel AI SDK，Node 后端团队选 Mastra / LangGraph.js。

## 核心 6 家横向对比

一张表铺开七个维度。这里刻意不放 star 数——它衡量关注度，不衡量与你的场景的适配度。

| 框架               | 定位           | 抽象模型                         | 多智能体                      | 状态持久化                        | 生态集成                      | 上手成本 | 许可证                      |
| ---------------- | ------------ | ---------------------------- | ------------------------- | ---------------------------- | ------------------------- | ---- | ------------------------ |
| pi               | 极简编码 harness | LLM API + agent loop + 扩展    | 刻意不含                      | JSONL DAG 会话                 | 多供应商 LLM、npm / git 扩展     | 低-中  | MIT                      |
| LangChain.js     | 通用 LLM 组件库   | Chain / 组件组合                 | 需另配                       | 需另配                          | 集成最多、LangSmith            | 中-高  | MIT                      |
| LangGraph.js     | 有状态图编排       | StateGraph 节点 / 边            | 强                         | Checkpointer + Store         | LangChain 全家桶、LangSmith   | 高    | MIT                      |
| Vercel AI SDK    | 全栈 AI SDK    | generateText / ToolLoopAgent | agent-as-tool             | WorkflowAgent durable steps  | UI hooks + AI Gateway     | 低-中  | Apache-2.0               |
| Mastra           | 一站式 Agent 平台 | Agent + Workflow             | Supervisor                | suspend/resume、rewind/replay | MCP / RAG / evals / 多部署目标 | 中    | 核心 Apache-2.0 / `ee/` 商用 |
| OpenAI Agents JS | 轻量 Agent 原语库 | Agent + handoff + guardrail  | handoff / agents as tools | Sessions + Tracing           | OpenAI 生态、MCP、Realtime    | 中    | MIT                      |

怎么读这张表：

- 组件库、编排框架、harness 是三个物种。LangChain.js 卖零件，LangGraph.js 卖流程，pi 卖最小内核——直接比「功能多少」会得出错误结论。
- 「多智能体」列问的是「是否内置」，不是「能否实现」。标 `需另配` 不等于做不到，只等于你要多写一个适配层。
- 「状态持久化」决定长运行工作流要不要自己造轮子。这一列是 LangGraph.js 与 Mastra 的核心护城河。
- 许可证列的 Mastra 必须读双轨：核心 Apache-2.0，`ee/` 目录单独商用授权，别当成纯 Apache 项目。

## 逐家拆解

每家只回答三件事：最适场景、不适合、主要代价。顺序与主表一致，便于对照。

### pi

它把「编码 Agent 最小可用内核」做到极致，代价是把编排、权限、沙箱全部留给你。

| 维度   | 内容                                                    |
| ---- | ----------------------------------------------------- |
| 最适场景 | 自建编码 Agent、要完全掌控 loop 与上下文、要求会话可审计与回放                 |
| 不适合  | 多智能体编排、开箱即用的审批流、无容器化条件下的生产部署                          |
| 主要代价 | 无内置 sub-agent / plan mode / 权限系统；需 Node ≥ 22.19；沙箱靠自建 |

### LangChain.js

它是集成最多的组件集市，但「组件齐全」不等于「编排现成」。

| 维度   | 内容                                                 |
| ---- | -------------------------------------------------- |
| 最适场景 | 已有 TS 聊天机器人或 RAG 管线、需要大量现成集成                       |
| 不适合  | 长运行可恢复流程、强可观测性要求、想少引入抽象层的项目                        |
| 主要代价 | 高级编排要另学 LangGraph.js；监控评估依赖 LangSmith；集成包版本兼容需自行验证 |

### LangGraph.js

它用显式状态图换来了暂停、恢复与人工审批，代价是概念负担。

| 维度   | 内容                                                                                       |
| ---- | ---------------------------------------------------------------------------------------- |
| 最适场景 | 长运行客服 / 业务流程、断点续跑、人在环审批、故障恢复                                                             |
| 不适合  | 团队不熟图模型、简单一次性任务、追求快速原型                                                                   |
| 主要代价 | 须理解 StateGraph / Checkpointer / Store；与 LangChain / LangSmith 生态绑定较深；TS 版社区规模小于 Python 版 |

### Vercel AI SDK

它是前端与全栈团队的最短路径，但 7.x 的版本节奏需要认真对待。

| 维度   | 内容                                                                             |
| ---- | ------------------------------------------------------------------------------ |
| 最适场景 | Next.js / React 全栈 AI 功能、流式聊天、生成式 UI、MCP 接入                                    |
| 不适合  | 强 input/output guardrail 需求、要求长期版本稳定、非 TS 栈                                    |
| 主要代价 | 仅 TypeScript；7.x 要求 Node ≥ 22；无内置 guardrail 原语；sandbox 与 stdio MCP 仍实验性；大版本迭代快 |

### Mastra

它把 agents、workflows、RAG、evals 打成一包，省去拼装，也一并接过了抽象面广的成本。

| 维度   | 内容                                                          |
| ---- | ----------------------------------------------------------- |
| 最适场景 | 单一 TS 框架覆盖原型到生产、要内置 memory / evals / tracing / MCP          |
| 不适合  | 只想引入轻量 SDK、坚持纯开源无商用模块、团队规模小到用不上平台能力                         |
| 主要代价 | 抽象面广；核心 Apache-2.0 但 `ee/` 商用；托管平台按事件 / CPU 计费；Node ≥ 22.13 |

### OpenAI Agents JS

它把 handoff / guardrail / session 做成一等公民，是最精简的多智能体原语库之一。

| 维度   | 内容                                                         |
| ---- | ---------------------------------------------------------- |
| 最适场景 | OpenAI 技术栈、handoff 式多智能体、Realtime 语音 agent                 |
| 不适合  | 强数据中立性要求、需要社区驱动贡献、非 OpenAI 模型为主                            |
| 主要代价 | 虽宣称 provider-agnostic，设计仍围绕 OpenAI 生态；外部 PR 不接受；社区规模小于主流框架 |

## 补充速览

以下项目各有明确侧重，但没有进入核心横评——要么不是通用 agent 框架，要么活跃度不足。star 数为 2026-11-29 快照，数量级仅供参考。

| 项目                      | 定位                 | 活跃度 | 备注                                            |
| ----------------------- | ------------------ | --- | --------------------------------------------- |
| Trigger.dev（约 1.7 万）    | durable 后台任务 / 工作流 | 活跃  | 长运行、重试、队列强；非 Agent 专用编排                       |
| VoltAgent（约 1.1 万）      | Agent 工程平台         | 活跃  | supervisor 多智能体 + observability + Hono server |
| Inngest AgentKit（约 1 千） | 多智能体网络 + 确定性路由     | 存疑  | 最近提交 2026-04-29，需自行评估维护风险                     |
| Genkit                  | Google 全栈 AI 框架    | 活跃  | 与 Firebase / Google Cloud 协同                  |
| Strands Agents          | AWS 模型驱动 Agent     | 活跃  | 偏 AWS 生态，Python + TypeScript                  |
| BeeAI / KaibanJS        | 多智能体 / 角色团队        | 活跃  | 抽象各异，适合特定团队结构                                 |
| Agent-Native / Chidori  | 轻量构建 / 可回放运行时      | 早期  | 适合原型验证，生产就绪度待评估                               |

一个避坑项单独说：**LlamaIndex.TS 已弃用**。README 顶部明示 `This project is deprecated and no longer maintained.`，最后 release 停在 0.12.2（2026-03）。新 TS 项目不要选它；需要深度 RAG 数据索引时用 Python 版 LlamaIndex，或转到 LangChain.js / Mastra。

## 反直觉澄清：pi 为什么不是通用编排框架

把 pi 和 LangGraph.js 放在一起比「功能全不全」会得出错误结论——它们不是同一物种。先看定义：

| 概念      | 提供什么                            | 代表                  | 不提供什么                 |
| ------- | ------------------------------- | ------------------- | --------------------- |
| harness | LLM API + loop + 工具 + TUI / CLI | pi                  | 多智能体编排、plan mode、内置权限 |
| 编排框架    | 显式状态 / 图 / 中断 / 恢复              | LangGraph.js、Mastra | 不替你定义编码场景的上下文策略       |
| 组件库     | 可组合的零件                          | LangChain.js        | 不规定最终编排形态             |

pi 官方 README 的两句原文足以定调：

> Pi ships with powerful defaults but skips features like sub-agents and plan mode.

> Pi does not include a built-in permission system for restricting filesystem, process, network, or credential access.

这些是**刻意不做**，不是「功能不全」。它的赌注是：上下文窗口才是真正瓶颈，所以宁可把系统提示与工具集压到最小，让模型自己推理，把编排与权限留给使用方按场景装配。社区资料称其默认工具集约 4 个、系统提示控制在千 token 内——这是二手描述，未在一手 README 逐条核对，引用时需注明。

何时这个取舍是对的：

- 你要的不是「跑一次流程」，而是「一个能改造的编码 Agent 内核」。
- 你愿意自己管沙箱与审批，换取对上下文的完全掌控。
- 你需要可审计、可回放的会话——pi 用 append-only JSONL DAG 存会话，天然服务于这个诉求。

反过来，如果诉求是开箱即用的多智能体审批流，pi 是错误选择，别在这上面较劲。

## 什么时候不该用，以及代价

用触发信号判断，比抽象评价更可执行。看到左列情况，直接避开右列框架。

| 出现这个信号        | 别选                  | 你要付出的代价                             |
| ------------- | ------------------- | ----------------------------------- |
| 需要审批流与断点续跑    | pi、裸用 LangChain.js  | 自建 Checkpointer 与 human-in-the-loop |
| 团队不熟图模型       | LangGraph.js        | 学习曲线陡，误用 StateGraph 反而增加复杂度         |
| 强数据合规、拒绝外部 PR | OpenAI Agents JS    | 生态围绕 OpenAI，外部贡献通道受限                |
| 要求版本可复现       | Vercel AI SDK       | 大版本 churn 快，必须锁版本并建回归测试             |
| 想全栈开源、不接受商用模块 | Mastra              | 要么避开 `ee/`，要么接受托管计费                 |
| 只需要一次性脚本      | LangGraph.js、Mastra | 引入的抽象比业务逻辑还重                        |

除了表里的具体代价，还有几类通用成本要提前认账：

- **供应商锁定**：UI hooks 绑 Vercel、状态存储绑 LangSmith、模型绑 OpenAI 的程度各不相同，迁移时要写适配层。
- **护栏自建**：多数框架不内置 input/output guardrail，安全边界要自己补。
- **状态运维**：一旦启用 Checkpointer 或 durable steps，就要为状态存储准备容量、备份与清理策略。
- **可观测性接入**：tracing 往往要额外接 OpenTelemetry 或厂商平台，不是选了框架就自动有。

## 落地建议

- 先用「先给结论」的三条规则定档位，再从速查矩阵取两个候选，不要一次横评六家。
- 用真实任务做 PoC，比较三件事：任务完成率、失败后可恢复性、调试成本。不比 star，不比 README 长度。
- 把选中的版本号写进锁文件；Vercel AI SDK 与 Mastra 尤其要锁，避免大版本 breaking change。
- 无论选谁，都补齐 input/output guardrail 与 per-tool 审批，别把安全边界寄希望于框架默认。
- 给状态与会话存储预留运维边界，长运行工作流尤其要先想清楚持久化位置。
- 保留一层薄适配层封装模型调用与工具注册，降低未来迁移成本。
- 若选 pi，先确认容器化方案；官方明确不提供内置权限系统，隔离要靠 OpenShell 等外部机制。

## 验证基线与参考

事实基线：2026-11-29，官方文档与 GitHub / npm 一手元数据。精确版本号集中列在这里，正文只写能力不写「最新版」——这些项目迭代很快，请以官方 releases 为准。

| 项目                                   | 写作时版本标签            | Node 要求 | 许可证                  |
| ------------------------------------ | ------------------ | ------- | -------------------- |
| pi                                   | v1.7.0（2026-11-27） | ≥ 22.19 | MIT                  |
| LangChain.js（`langchain`）            | 1.6.8              | ≥ 20    | MIT                  |
| LangGraph.js（`@langchain/langgraph`） | 1.7.5              | ≥ 18    | MIT                  |
| Vercel AI SDK（`ai`）                  | 7.0.184            | ≥ 22    | Apache-2.0           |
| Mastra（`@mastra/core`）               | 1.86.0（2026-11-25） | ≥ 22.13 | Apache-2.0（`ee/` 商用） |
| OpenAI Agents JS（`@openai/agents`）   | 0.22.0             | 见官方文档   | MIT                  |

一手来源：

- pi：`earendil-works/pi` README 与 releases
- LangChain.js / LangGraph.js：`langchain-ai/langchainjs`、`langchain-ai/langgraphjs`
- Vercel AI SDK：`vercel/ai` 与 `ai-sdk.dev`
- Mastra：`mastra-ai/mastra` 与 `mastra.ai`
- OpenAI Agents JS：`openai/openai-agents-js`
- 弃用状态：`run-llama/LlamaIndexTS` README 顶部公告

站内延伸阅读：[Agent 设计模式](/ai/agent/index.md)、[Agent Harness 原理](/ai/harness/index.md)、[MCP](/ai/mcp/index.md)、[RAG 与知识工程](/ai/rag-wiki-ontology.md)、[生成式 UI](/ai/generative-ui.md)。

本文未做性能 benchmark，结论来自官方文档与能力边界对比；社区二手描述已单独标注。归属变更后的许可证状态需复核，本文只陈述写作时的快照。
