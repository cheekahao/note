# 06 · 工具管线：从模型意图到受控副作用

> **一句话结论**：Pi 把一次工具调用拆成「准备 → 门禁 → 执行 → 收尾 → 回填」五段，并在每一段封堵一种具体失效：参数幻觉、越权、半写入、结果失配、悬空调用；而权限本身不是内置能力，而是扩展通过 hook 注入的策略。
> **前置**：[05 Provider 抽象](/ai/pi-agent/05-ai-provider) ｜ **下一课**：[07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills)

## 本课要回答的问题

模型说「删掉 `node_modules`」，Pi 在哪里拦？两个工具同时改同一个文件会不会互相覆盖？工具失败时为什么不直接抛异常？

## 五段管线

| 段 | 实现 | 封堵的失效 |
|---|---|---|
| ① 准备参数 | `prepareToolCallArguments:694-706` | 兼容旧调用形状；`prepareArguments` 返回同一对象时跳过复制 |
| ② 校验与门禁 | `prepareToolCall:708-779` | 未知工具、schema 不合法、已取消、`beforeToolCall` 拒绝 |
| ③ 执行 | `executePreparedToolCall:824-860` | 抛错转 `isError`，记录耗时，聚合增量更新 |
| ④ 收尾 | `finalizeExecutedToolCall:862-913` | `afterToolCall` 覆盖结果，异常兜底 |
| ⑤ 回填 | `createToolResultMessage:933-947` | 空 content 归一化，配对 `toolCallId` |

行号都指 `packages/agent/src/agent-loop.ts`。

```mermaid
flowchart TD
    subgraph C["核心循环 · 与具体工具无关"]
        direction TB
        P["prepareArguments 与 schema 校验"]
        B["beforeToolCall 扩展门禁"]
        X["tool.execute 带 signal 与 onUpdate"]
        A["afterToolCall 结果覆盖"]
        R["toolResult 消息回填"]
        P --> B --> X --> A --> R
    end
    subgraph S["宿主策略 · coding-agent"]
        direction TB
        H["tool_call 与 tool_result 事件"]
        G["project trust 与容器边界"]
        H --> G
    end
    S --> C
```

## 校验：schema 是双向契约

`validateToolArguments(tool, preparedToolCall)`（`agent-loop.ts:736`）来自 `pi-ai`。参数 schema 同时是「模型可表达的动作空间」和「运行时执行前的校验边界」。2026-11-01 的提交 6536f8012 把校验从 TypeBox 迁到 `pi-schema`，去掉了运行时依赖 TypeBox；`pi-schema` 的 `Static<T>` 仍能推导 TypeBox 构建的类型（提交 6291b9bcc）。

`AgentTool.prepareArguments` 是校验**之前**的兼容垫片（`packages/agent/src/types.ts:481-485`），签名要求返回对象且匹配参数类型。内置 `edit` 工具用它归一化编辑输入（`packages/coding-agent/src/core/tools/edit.ts:153`）。

## 门禁：拒绝也是一种结果

`beforeToolCall` 返回 `{ block: true, reason, terminate? }`（`packages/agent/src/types.ts:60-74`）。被拒时循环**不执行工具**，而是生成一条 `isError: true` 的结果消息，让模型看到拒绝原因并自行调整（`agent-loop.ts:754-764`）。

`terminate` 采用「全票通过」规则：只有整批工具的所有最终结果都带 `terminate: true`，循环才提前终止（`:690-692`）。单个工具不能掐断整轮。

在宿主侧，`AgentSession._installAgentToolHooks()` 把 `beforeToolCall` / `afterToolCall` 指向自己的方法（`packages/coding-agent/src/core/agent-session.ts:739-742`），后者转发给扩展的 `tool_call` / `tool_result` 事件（`:745-811`）。注释特别说明：回调在**执行时**读取 `_extensionRunner`，因此扩展热重载不需要重装 hook。

**重要边界**：Pi README 明确写明它**没有内置权限系统**（`README.md:88-96`）。默认以启动进程的用户权限运行；需要边界就用微 VM、Docker 或策略沙箱。所以「拒绝」策略来自扩展或外部环境，不是核心保证。

## 执行：取消不能留下半写入

`bash` 工具在 signal 中止时杀掉整个进程树，并把信号终止按 shell 惯例记为 `128 + signal`（`packages/coding-agent/src/core/tools/bash.ts:175-189`）。

`edit` 工具用 `withFileMutationQueue()` 对**同一真实路径**串行化写操作（`packages/coding-agent/src/core/tools/edit.ts:158`、`file-mutation-queue.ts:28-61`）。队列 key 用 `realpath`，所以符号链接指向同一文件时也会串行；不同文件仍可并行。

`edit` 里还有一个很细的取舍（`edit.ts:159-165`）：不在 abort 事件监听器里抛错，因为那会在文件系统操作还没结束时释放队列锁；改为每个 `await` 之后检查 `signal.aborted`。这样既保留取消语义，又不破坏互斥。写入前先生成 diff（`:193-194`），避免「写成功但 diff 计算失败」导致结果丢失。

## 增量更新与输出截断

工具的 `onUpdate` 回调有生命周期约束：`executePreparedToolCall()` 用 `acceptingUpdates` 标志，promise settle 后忽略迟到的更新，并在返回前 `await Promise.all(updateEvents)`（`agent-loop.ts:829-859`）。这防止工具结束后还有 UI 更新事件乱入。

大型输出由 `truncate.ts` 兜底：默认 `DEFAULT_MAX_LINES = 2000`、`DEFAULT_MAX_BYTES = 50 * 1024`（`packages/coding-agent/src/core/tools/truncate.ts:11-12`），提供 head/tail/line 三种截断。工具结果进入上下文前被限制在可控范围内，这是 [04 消息与 transcript](/ai/pi-agent/04-message-and-transcript)里「工具结果是上下文增长主要来源」的具体解法。

## 内置工具与包装层

`packages/coding-agent/src/core/tools/index.ts:95-105` 定义八个内置工具：`read`、`bash`、`powershell`、`edit`、`write`、`grep`、`find`、`ls`。同时提供三组预设：

| 预设 | 工具 | 用途 |
|---|---|---|
| `createCodingTools` | read / bash / edit / write | 最小编码集 |
| `createReadOnlyTools` | read / grep / find / ls | 只读场景 |
| `createAllTools` | 全部八个 | 完整能力 |

`ToolDefinition` 与 `AgentTool` 之间由 `tool-definition-wrapper.ts` 桥接：`wrapToolDefinition()` 把扩展定义的工具补上上下文工厂，转成核心可执行的 `AgentTool`（`:24-47`）；`createToolDefinitionFromAgentTool()` 反向补出提示元数据与渲染器（`:60` 起）。这让「核心注册表永远是 definition-first」，即便调用方只给了裸 `AgentTool`。

`ToolDefinition` 除 `name`、`description`、`parameters` 外，还带 `promptSnippet`、`promptGuidelines`、`renderShell`、`constrainedSampling`（见 `edit.ts:143-152`）。也就是说，**工具描述本身就是提示工程的一部分**，和 schema 一起进入模型请求。

## 嵌套工具调用

工具内部可以调用另一个工具：`AgentSession._executeNestedToolCall()`（`packages/coding-agent/src/core/agent-session.ts:817-851`）通过 `runToolCall()`（`packages/agent/src/agent-loop.ts:804-822`）走**同一条管线**，携带父 `toolCallId`，因此权限 hook 对嵌套调用同样生效。

`runToolCall` 的注释写明它**永不因工具失败而 reject**：中止、未知工具、校验错误、被拒、抛错都返回 `isError: true`（`agent-loop.ts:804-813`）。

## 常见误区

| 误区 | 事实 |
|---|---|
| 用了 function calling 就等于工具会被执行 | `toolCall` 只是意图，执行全在宿主 |
| 权限是 Pi 内置能力 | README 明确否认；要靠扩展或容器 |
| 并行工具可以随便改同一文件 | 只有 `withFileMutationQueue` 覆盖的内置写操作会串行 |
| 工具抛错会中断 agent | 异常被转成错误结果回填给模型 |
| `afterToolCall` 是深合并 | 字段级覆盖，`content` 替换时未同时给 `structuredContent` 会丢弃后者 |

## 本课小结

- 五段管线各自封堵一种失效，拒绝、异常、截断都转成结构化结果而不是中断。
- 权限是宿主策略，核心只提供 hook 插槽。
- 文件写入按真实路径串行，取消检查放在 `await` 之后而非事件监听器里。
- 工具定义同时承载 schema 与提示片段，是上下文工程的一部分。
- 下一章看扩展如何用这些 hook 把能力注入系统。
