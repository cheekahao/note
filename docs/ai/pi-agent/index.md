# Pi Agent 源码解读：从一次请求读到一个可演化系统

> **一句话结论**：Pi 的核心不是「一个会调用工具的 AI」，而是**把模型输出当作不可信意图、把 transcript 当作唯一事实源、把宿主职责拆成可替换插槽**的一套运行时；读懂它的顺序应该是「链路 → 循环 → 边界 → 演化」，而不是从目录树字母序开始。
>
> **分析对象**：`/Users/cheeka/code/pi`，main 分支，2026-12-05 的工作副本（版本 1.8.0）。
> **数据来源**：本地源码直读 + 本地 `.git` 历史；未联网，未采集依赖漏洞数据。
> **范围**：`packages/agent`、`ai`、`coding-agent`、`mcp`、`codemode`、`durable`、`schema`、`env`、`telemetry`、`chord`、`evals`。按约定**不覆盖 `packages/tui`**，交互终端的渲染细节不在本系列内。
> **路径约定**：下文所有 `packages/...` 路径相对于 `/Users/cheeka/code/pi`；行号以本次分析的副本为准。

## 为什么值得按这个顺序读

Pi 是一个「最小、可扩展、可被用户改造」的 agent harness。它故意不做计划模式和子代理，却把扩展、会话树、工具管线、provider 归一这些底层结构做得相当完整。直接读 `packages/coding-agent/src/core/agent-session.ts`（4616 行）会被淹没；先从 2549 行的 `packages/agent` 建立骨架，再看宿主如何往骨架的插槽里填东西，才不会把「宿主策略」误认成「核心机制」。

本系列按四层递进，每一层都回答一个具体问题：

| 层 | 回答的问题 | 章节 | 读完应能做什么 |
|---|---|---|---|
| L1 建立地图 | 这个系统由哪些部分组成，一次请求怎么走完 | [01 仓库地图](/ai/pi-agent/01-architecture-map)、[02 一次 prompt 的旅程](/ai/pi-agent/02-one-prompt-journey) | 在任意日志里定位事件来自哪一层 |
| L2 核心机制 | 循环怎么转、消息怎么表示、模型怎么归一、工具怎么执行 | [03 Agent 循环](/ai/pi-agent/03-agent-loop)、[04 消息与 transcript](/ai/pi-agent/04-message-and-transcript)、[05 Provider 抽象](/ai/pi-agent/05-ai-provider)、[06 工具管线](/ai/pi-agent/06-tool-pipeline) | 说清一个工具调用从意图到回填经过哪些门禁 |
| L3 边界与扩展 | 会话如何持久化、扩展如何注入、外部工具如何接入 | [07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills)、[08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction)、[09 MCP 与 CodeMode](/ai/pi-agent/09-mcp-and-codemode) | 判断一个需求该改核心、写扩展还是换模型 |
| L4 深度剖析 | 这些设计为什么必然、如何演化、代码能否二开 | [10 第一性原理与设计巧思](/ai/pi-agent/10-first-principles)、[11 Git 演化](/ai/pi-agent/11-evolution)、[12 代码质量](/ai/pi-agent/12-code-quality)、[13 技术栈](/ai/pi-agent/13-tech-stack)、[14 全景导图](/ai/pi-agent/14-mindmap) | 用三条不变量评审任意 agent 系统 |
| L5 工程专题 | 提示词与上下文这两块「看不见的状态」如何被工程化 | [15 提示词工程](/ai/pi-agent/15-prompt-engineering)、[16 上下文工程](/ai/pi-agent/16-context-engineering) | 追踪一次提示词改动如何进入 transcript 与 provider 请求 |

```mermaid
flowchart TD
    subgraph L1["L1 建立地图"]
        direction TB
        A1["01 仓库地图"]
        A2["02 一次 prompt 的旅程"]
        A1 --> A2
    end
    subgraph L2["L2 核心机制"]
        direction TB
        B1["03 Agent 循环"]
        B2["04 消息与 transcript"]
        B3["05 Provider 抽象"]
        B4["06 工具管线"]
        B1 --> B2 --> B3 --> B4
    end
    subgraph L3["L3 边界与扩展"]
        direction TB
        C1["07 扩展与 Skill"]
        C2["08 会话树与压缩"]
        C3["09 MCP 与 CodeMode"]
        C1 --> C2 --> C3
    end
    subgraph L4["L4 深度剖析"]
        direction TB
        D1["10 第一性原理"]
        D2["11 Git 演化"]
        D3["12 代码质量"]
        D4["13 技术栈"]
        D5["14 全景导图"]
        D1 --> D2 --> D3 --> D4 --> D5
    end
    subgraph L5["L5 工程专题"]
        direction TB
        E1["15 提示词工程"]
        E2["16 上下文工程"]
        E1 --> E2
    end
    L1 --> L2 --> L3 --> L4 --> L5
```

## 贯穿全系列的三条不变量

后面每一章都会回到这三条，它们是区分「Pi 的设计」与「Pi 的实现细节」的标尺：

1. **transcript 是事实源，状态由重放推导**：系统提示和被声明的工具不是旁路变量，而是系统消息写在会话里；重放这些消息就能还原当前提示与工具集（`packages/ai/src/utils/transcript.ts:57-96`）。
2. **模型只产意图，宿主负责执行与记账**：`toolCall` 只是 `{ name, arguments }`；校验、hook、执行、错误回填全在 `runLoop` 里（`packages/agent/src/agent-loop.ts:518-660`）。
3. **核心不依赖宿主策略**：`pi-agent-core` 只依赖 `pi-ai` 与 `pi-schema`，默认流函数由宿主注入（`packages/agent/src/stream-fn.ts:3-19`）；模型目录、认证、扩展、持久化都属于外层。

## 与已有笔记的关系

- [pi 与 dsh Agent Loop 对比](/ai/pi-vs-dsh-agent-loop)把本系列的循环实现与 deepseek-harness 逐项横评；本系列只讲 Pi 自己的设计与代码位置。
- [Agent Harness 原理](/ai/harness/)用手写 MVP 建立「Loop / Context / Prompt / Harness」四层概念；本系列是拿一个真实实现逐层对号入座，不重复讲概念。
- [Agent 设计模式](/ai/agent/)讨论通用模式；本系列只讲 Pi 的具体取舍与代码位置。
- [MCP](/ai/mcp/)讲协议本身；[09 MCP 与 CodeMode](/ai/pi-agent/09-mcp-and-codemode)只讲 Pi 如何把协议接进工具系统。

## 边界声明

- 不覆盖 `packages/tui` 的差分渲染、键位与主题实现；只在说明宿主如何消费事件时提到事件名。
- 不覆盖 `apps/p2`、`apps/p4` 等上层应用的产品逻辑。
- 不运行需要 API key 的端到端测试；所有结论来自静态源码、包内文档与本地 git 历史。
- 代码质量数据由本地脚本统计，圈复杂度是**控制流关键字计数的近似值**，不是工具产出的 McCabe 值；口径在 [12 代码质量](/ai/pi-agent/12-code-quality)中写明。
