# 09 · MCP 与 CodeMode：外部工具接入与「让模型写代码调工具」

> **一句话结论**：MCP 负责把外部协议变成 Pi 的 `AgentTool`，CodeMode 负责把「多次工具调用 + 大结果过滤」压缩成一次脚本执行；两者在 2026-10-12 被显式解耦，靠 `reachesTools(input)` 声明能力而不是互相解析实现细节。
> **前置**：[08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction) ｜ **下一课**：[10 第一性原理与设计巧思](/ai/pi-agent/10-first-principles)

## 本课要回答的问题

MCP 工具进来后还是普通工具吗？为什么 CodeMode 能让模型「写 JS 调工具」，沙箱里到底有什么、没有什么？两者如何避免互相依赖？

## MCP：协议客户端只做一件事

`packages/mcp/src/client.ts:267` 的 `McpClient` 是协议客户端：管理连接状态、请求 id、capabilities、订阅、进度、通知与错误监听。它支持 stdio、pipe、in-memory、streamable HTTP 等传输（`packages/mcp/src/transports/`）。

客户端同时支持有握手的标准协议与无握手的 stateless 修订版：stateless 下每个请求带 `_meta`（`client.ts:276-280`），`connect()` 按协议版本选择 `discover()` 或 `initializeOrDiscover()`（`:350-355`）。

接入 Pi 的桥在 `packages/coding-agent/src/extensions/mcp/tools.ts`：

- `toToolExposure()`（`:45`）把 MCP 的 exposure 配置映射成 Pi 的工具可见性。
- `createMcpToolDefinition()`（`:121-164`）为每个 MCP 工具生成 `ToolDefinition`，`execute` 里调 `client.callTool(name, params, options)`（`:150`）。
- `convertMcpResult()`（`:85`）把 `CallToolResult` 转成 Pi 的工具结果，保留 `isError` 与 `structuredContent`。

也就是说，**MCP 工具进入系统后走的是同一条 [06 工具管线](/ai/pi-agent/06-tool-pipeline)**：同样的 schema 校验、同样的 `beforeToolCall` 门禁、同样的 transcript 回填。区别只在执行端是远端服务器。

配置来自 `~/.pi/agent/mcp.json` 与项目 `.pi/mcp.json`；项目配置只在项目信任被授予后读取，同名项覆盖用户级配置（`docs/mcp.md`「Configure servers」）。这与 [07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills)里的信任顺序一致。

## CodeMode：把工具调用变成脚本

`docs/codemode.md` 开头说明：模型写一个 JavaScript 脚本，脚本调用 Pi 的其他工具并运行非 LLM 模型；**只有脚本输出到达模型**，所以脚本能并行调用并过滤大结果，再交给模型看。

脚本在 QuickJS 沙箱里作为 async 函数体运行，支持顶层 `await` 与 `return`。沙箱明确没有 Node API、文件系统、网络与定时器，只能通过 `tools` 与 `models` 接触外部世界。

| 全局 | 能力 |
|---|---|
| `tools.<name>(args)` | 调用工具；非法标识符字符替换为 `_` |
| `text()` / `image()` / `console.*` / `return` / `exit()` | 组织输出 |
| `store(key, value)` / `load(key)` | 跨 codemode 调用保存小 JSON |
| `ALL_TOOLS` / `searchTools()` / `describeTool()` / `describeNamespace()` | 工具发现（BM25 排序） |
| `models` | 运行 classifier 与图像模型，不能运行 chat 模型 |

工具调用是真实的：脚本失败前的调用不会回滚；结束时仍在运行的调用被取消；未 await 的 promise 被丢弃。这条语义与 [06 工具管线](/ai/pi-agent/06-tool-pipeline)里「副作用不可撤销」的前提一致。

`CodemodeSandboxBase`（`packages/codemode/src/runtime/execution.ts:460-573`）实现共用行为：工具表、默认值、进行中的执行；子类只决定 VM 在哪里跑。每次 `execute()` 获得独立 VM，sandbox 只持有工具表与默认值（`:455-459`）。

```mermaid
flowchart TD
    subgraph M["模型侧"]
        direction TB
        S["模型输出一段 JS 源码"]
        O["只接收脚本输出"]
        S --> O
    end
    subgraph V["QuickJS 沙箱"]
        direction TB
        T["tools.name 调用桥"]
        F["text 与 image 输出聚合"]
        L["store 与 load 小状态"]
        T --> F --> L
    end
    subgraph H["宿主"]
        direction TB
        TR["同一 AgentTool 管线"]
        SE["codemode-store 会话条目"]
        TR --> SE
    end
    M --> V --> H --> M
```

## 上下文经济学：为什么需要代码模式

一次调用十个工具，模型要承担十次工具描述、十次参数生成和十份完整结果。CodeMode 把它变成「一次描述 + 一段脚本 + 一份过滤后的输出」。

具体预算（`docs/codemode.md`）：

| 项 | 默认值 |
|---|---|
| `max_output_tokens` | 10000 |
| 输出的硬上限 | 16777216 字符（文本 + base64 图片） |
| `text()` / `image()` / `console` 调用次数 | 100000 |
| codemode 描述中内联声明的预算 | 3000 估算 token |
| 单条 store 值 | 262144 字符 JSON |
| store 总量 | 1048576 字符 |

`bash` 工具在脚本里拿到的 output 可达 1 MiB（保留首尾各 512 KiB），而模型直接调用时只有 2000 行 / 50KB。这是「同一工具、两种消费方式」的有意设计。

`codemode.mode` 决定其他工具如何呈现：`on`（默认）保留声明并在描述里说明如何脚本调用；`only` 从模型视野隐藏其他工具，只列在 codemode 描述里，强制走脚本。

## store 与分支语义

`store()` / `load()` 保存小状态，但**只有脚本成功时写入才保留**：每个成功的脚本追加一条 `codemode-store` custom entry 到会话（见 `docs/codemode.md`「Store values」）。由于 custom entry 是树上的普通条目，恢复会话后值仍在，且每条分支只看到自己路径上写入的值。

这是 [08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction)机制的又一次复用：扩展状态不需要单独的数据库，挂在会话树上就自然获得分支语义。

## 解耦：2026-10-12 的决定性重构

提交 24382bedd `refactor(codemode,coding-agent): decouple MCP from codemode` 的提交信息写得非常清楚：

> Tools that reach other tools declare it with `reachesTools(input)`; MCP uses it to wait for the servers a call needs and to decide which codemode or tool_search tool to activate, instead of parsing codemode scripts and comparing parameter schemas. `pi-codemode` no longer knows MCP: `MCP_TYPESCRIPT_PREAMBLE` and `mcpStructuredContentSchema()` are removed.

重构前后对比：

| 维度 | 重构前 | 重构后 |
|---|---|---|
| 能力声明 | codemode 解析脚本、比较参数 schema | 工具用 `reachesTools(input)` 声明 |
| MCP 感知 | `pi-codemode` 内置 MCP preamble 与结果 schema | `pi-codemode` 完全不知道 MCP |
| 命名空间 | codemode 用 `__` 后缀特判 MCP | 统一 alias 机制 |
| 结果 schema | MCP 专用 schema | MCP 结果自描述，局部 `$ref` 重定位 |
| 依赖方向 | codemode ↔ mcp 双向耦合 | codemode 独立，mcp 是宿主的一种来源 |

`packages/codemode/src/declarations.ts` 从 150 行的删除量也能看出这次「删掉特判、改为通用声明」的方向。

## 确定性执行：CodeMode 的另一面

`CodemodeSandboxBase.start()`（`execution.ts:519-566`）提供确定性模式：同样的脚本、起始时间、种子、工具、全局量与 store，按同样 `seq` 顺序给出同样结果，在任何相同指纹的 VM 上都产生同样调用与输出。时钟读 `startedAt` 与逐步 `now`，随机来自 `seed`，`WeakRef` 与 `FinalizationRegistry` 不存在。

这让脚本可以在重启后被宿主重放——本质上是把「一段工具编排」变成可持久化的事务日志。它与 [08 会话树](/ai/pi-agent/08-session-tree-and-compaction)里的日志哲学是同一条思路在不同层次的体现。

## 本课小结

- MCP 工具最终是普通 `AgentTool`，走同一条校验、门禁与回填管线。
- CodeMode 用「脚本输出替代多次工具结果」压缩上下文成本，沙箱无 Node API、无网络、无定时器。
- store 写入挂在会话树上，天然获得恢复与分支语义。
- 解耦靠 `reachesTools(input)` 声明能力，避免能力消费方解析能力提供方的实现。
- 下一章把这些现象收束成第一性原理与设计巧思。
