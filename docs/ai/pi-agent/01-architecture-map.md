# 01 · 仓库地图：Pi 的分层与依赖方向

> **一句话结论**：Pi 是一条清晰的单向依赖链——`schema/telemetry` → `chord/env` → `ai/codemode/mcp` → `durable/agent` → `coding-agent`；真正属于「agent 核心」的只有 6 个 TypeScript 文件、2549 行，其余都是宿主策略与可选能力。
> **前置**：[专栏导读](/ai/pi-agent/) ｜ **下一课**：[02 一次 prompt 的旅程](/ai/pi-agent/02-one-prompt-journey)

## 本课要回答的问题

面对 14 个包、6000 多个文件的 monorepo，从哪里下手才不会迷路？答案是先看**构建顺序**和**直接依赖**：构建顺序是维护者画出的依赖拓扑，直接依赖决定哪一层可以引用哪一层。

## 用构建顺序还原分层

根 `package.json:15` 的 `build` 脚本把包按顺序列出：

```text
telemetry → schema → chord → tui → codemode → mcp → ai → durable → env → agent → coding-agent
```

去掉本系列不覆盖的 `tui`，得到四层结构：

| 层 | 包 | 源码文件数 | 源码行数 | 职责 |
|---|---|---:|---:|---|
| 基础层 | `schema`、`telemetry`、`env` | 60 | 9179 | JSON Schema 构建与校验、厂商中立的遥测契约、本地/SSH/远端执行环境 |
| 对象与模型层 | `chord`、`ai`、`codemode`、`mcp` | 638 | 122473 | 跨进程对象运行时、统一多 provider API、代码模式沙箱、MCP 客户端 |
| 运行时层 | `durable`、`agent` | 117 | 39068 | 持久化会话与任务运行时、最小 agent 循环与工具调用 |
| 应用层 | `coding-agent` | 266 | 79895 | CLI、交互/打印/JSON/RPC 模式、扩展加载、内置工具、提示与设置 |

数字来自本地脚本统计 `packages/*/src/**/*.ts`（排除 `.d.ts` 与 `tui`），口径见 [12 代码质量](/ai/pi-agent/12-code-quality)。

```mermaid
flowchart TD
    subgraph F["基础层"]
        direction TB
        T["telemetry"]
        S["schema"]
        E["env"]
        T --> S --> E
    end
    subgraph M["模型与协议层"]
        direction TB
        C["chord"]
        CM["codemode"]
        MCP["mcp"]
        A["ai"]
        C --> CM --> MCP --> A
    end
    subgraph R["运行时层"]
        direction TB
        D["durable"]
        G["agent"]
        D --> G
    end
    subgraph P["应用层"]
        direction TB
        H["coding-agent"]
    end
    F --> M --> R --> P
```

层内箭头按 `package.json:15` 的构建顺序连接，节点全部收成单行短标签，避免 Mermaid 把长标签折行后裁掉末尾文字。`env` 按职责归入基础层，但它依赖 `chord` 与 `durable`，实际构建排在第 9 位；跨层箭头表达的是职责分层，完整构建序列见上方代码块。

## 依赖方向的事实证据

分层不是靠目录名猜的，每个包的 `package.json` 都能验证：

| 包 | 直接依赖（外部 + 内部） | 说明 |
|---|---|---|
| `agent` | `pi-ai`、`pi-schema` | 核心只认识「模型调用」和「参数校验」，不认识 CLI 或会话文件 |
| `ai` | `openai`、`@anthropic-ai/sdk`、`@google/genai`、AWS SDK、`pi-schema`、`pi-telemetry` 等 11 项 | provider 适配集中在这里，向上只暴露统一类型 |
| `mcp` | `pi-schema`、`cross-spawn` | 协议客户端几乎零依赖 |
| `codemode` | `quickjs-wasi` | 沙箱运行时单一依赖 |
| `durable` | `chord`、`pi-ai`、`pi-codemode`、`pi-schema`、`pi-telemetry`、`diff`、`photon` 等 8 项 | 会话与任务依赖对象运行时，不依赖 `coding-agent` |
| `coding-agent` | `pi-agent-core`、`pi-ai`、`pi-mcp`、`pi-codemode`、`pi-schema`、`pi-tui` 等 23 项 | 唯一的「组装层」：所有下层在这里汇合 |

`packages/agent/src/stream-fn.ts:3-19` 是依赖倒置的极端例子：核心把默认流函数做成可注入的模块级变量，没有配置就抛错。这样 `pi-agent-core` 不需要依赖模型目录或 provider 工厂。

## 核心包内部：六文件骨架

| 文件 | 行数 | 职责 | 关键入口 |
|---|---:|---|---|
| `packages/agent/src/types.ts` | 551 | 定义 `AgentMessage`、`AgentTool`、`AgentEvent` 与全部 hook 契约 | `AgentLoopConfig:193`、`AgentTool:478`、`AgentEvent:528` |
| `packages/agent/src/agent-loop.ts` | 952 | 双层循环、工具批次、事件发射 | `runLoop:172`、`executeToolCalls:518` |
| `packages/agent/src/agent.ts` | 623 | 有状态封装：订阅、队列、取消、状态归约 | `Agent:194`、`processEvents:575` |
| `packages/agent/src/proxy.ts` | 398 | 把远端 SSE 重建为本地标准事件流 | `streamProxy:108` |
| `packages/agent/src/stream-fn.ts` | 20 | 默认流函数插槽 | `setDefaultStreamFn:11` |
| `packages/agent/src/index.ts` | 5 | 统一导出 | — |

`packages/agent/README.md` 明说它是 "agent runtime with tool calling and state management"；它不含提示模板、会话持久化、认证或终端渲染。这些都在应用层。

## 应用层内部：谁组装谁

`coding-agent` 的关键目录可以按「策略」与「通道」两类理解：

| 目录 | 性质 | 代表文件 |
|---|---|---|
| `src/core/` | 宿主策略 | `agent-session.ts`（4616 行）、`session-manager.ts`（2055 行）、`skills.ts`、`settings-manager.ts` |
| `src/core/tools/` | 内置工具实现 | `bash.ts`、`edit.ts`、`read.ts`、`grep.ts`、`write.ts`、`file-mutation-queue.ts` |
| `src/core/extensions/` | 扩展加载与事件分发 | `loader.ts`、`runner.ts`、`types.ts`、`jiti-loader.ts` |
| `src/extensions/` | 一等扩展 | `mcp/`、`codemode/`、`tool-search/`、`llama/` |
| `src/modes/` | 交互通道 | `interactive/`、`print-mode.ts`、`json-event.ts`、`rpc/` |
| `src/cli/` | 启动与参数 | `args.ts`、`setup.ts`、`project-trust.ts` |

`packages/coding-agent/docs/how-pi-works.md:33-39` 给出一句话总结：交互、打印、JSON、RPC 和 TypeScript SDK **共用同一套 agent 与 session 机制**。差别只在事件如何呈现，不在循环如何运转。

## 分层成立的证据与代价

**成立证据**：

- `agent` 的依赖表只有两项，且都不是宿主包；核心不引用 `coding-agent`。
- `mcp`、`codemode` 各自只有 1–2 个直接依赖，能力可独立替换。
- 所有 provider 实现集中在 `packages/ai/src/api/`，核心只见 `AssistantMessageEventStream`（`packages/agent/src/types.ts:27-37`）。

**代价**：

- 组装成本集中到 `coding-agent`：23 个直接依赖、4616 行的 `AgentSession`，它同时承担持久化、扩展、压缩、模型路由与队列调度，是全仓库最大的重构靶点。
- 层次多导致一次请求要跨 4 层才能解释清楚；这正是下一章用「一次 prompt 的旅程」串起全局的原因。
- `chord` 虽然是基础层，但源码 85,802 行，规模超过核心包 30 倍；它不是 agent 的必需路径，读 agent 时可以完全跳过。

## 本课小结

- 构建顺序就是依赖拓扑，`package.json` 的直接依赖是验证分层的硬证据。
- 真正需要精读的核心只有 `packages/agent` 的 6 个文件；其余包按「需要时再读」处理。
- `coding-agent` 是策略组装层，不是核心；把它的行为当成设计本质，是读源码最常见的误判。
