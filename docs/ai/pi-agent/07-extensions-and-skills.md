# 07 · 扩展与 Skill：把策略注入核心，而不是改写核心

> **一句话结论**：Pi 的扩展不是「插件挂载点」这么简单——它是一套覆盖 40+ 生命周期事件、可拦截工具调用、可提交上下文边界草稿、可热重载的进程内机制；Skill 则走另一条更轻的路：只提供按需加载的指令文件。
> **前置**：[06 工具管线](/ai/pi-agent/06-tool-pipeline) ｜ **下一课**：[08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction)

## 本课要回答的问题

想给 `rm -rf` 加确认，应该改核心循环吗？扩展和 Skill 看起来都能「加能力」，该选哪个？扩展热重载后，之前注册的 hook 会不会失效？

## 两条扩展路径

| 维度 | 扩展（Extension） | Skill |
|---|---|---|
| 形态 | TypeScript 模块，在 Pi 进程内执行 | `SKILL.md` + 附属文件 |
| 能力 | 注册工具/命令/provider/MCP、拦截事件、改上下文、自定义渲染 | 提供描述与指令文本，按需读取 |
| 信任要求 | 与 Pi 进程同权限，只加载可信来源 | 只是文本，风险低 |
| 发现位置 | `~/.pi/agent/extensions/`、`.pi/extensions/`、npm/git 包 | 用户级/项目级 skill 目录 |
| 核心机制 | `ExtensionAPI.on(...)` + `ExtensionRunner` | `formatSkillsForPrompt()` 注入提示 |

`packages/coding-agent/docs/extensions.md` 的开头直接警告：扩展能检查提示、工具调用、文件、凭证和会话历史，只加载可信来源。这与 README 的「无内置权限系统」是同一条边界。

## 扩展能做什么

`ExtensionAPI`（`packages/coding-agent/src/core/extensions/types.ts:1647` 起）提供四类能力：

| 类别 | 代表方法/事件 |
|---|---|
| 注册 | `registerTool`（`:1726`）、`registerCommand`、`registerProvider`、`registerMcpServer` |
| 生命周期 | `session_start`、`session_shutdown`、`agent_start`、`agent_end`、`turn_start`、`turn_end` |
| 拦截 | `context`、`context_with_system`、`tool_call`、`tool_result`、`input`、`before_provider_headers` |
| 会话操作 | `newSession`、`switchSession`、`fork`、`appendEntry` |

`ExtensionEvent` 联合类型从 `types.ts:1435` 开始，覆盖了从项目信任到 provider 流的全链路。

一个典型用法：权限扩展监听 `tool_call`，检查 `toolName` 与 `input`，返回 `{ block: true, reason }`。这条结果经过 [06 工具管线](/ai/pi-agent/06-tool-pipeline)里的 `beforeToolCall` 插槽变成错误结果，模型会看到拒绝理由。核心不需要知道这条策略存在。

## 上下文注入的两个层级

`types.ts:905-925` 刻意区分了两个事件：

| 事件 | 时机 | 谁负责系统提示与工具声明 |
|---|---|---|
| `context` | 每次 LLM 调用前 | Pi 会在 handler 返回后**恢复**系统提示与工具状态 |
| `context_with_system` | 所有 `context` handler 之后 | handler 拿到完整 transcript，结果**原样发送**，自己负责提示与工具 |

这个区分是「扩展不能破坏不变量」的工程实现：普通扩展改消息，但无法丢掉工具声明；需要完全控制的扩展走 `context_with_system`，代价是自己承担正确性。

## 边界事件：可提交的草稿

`TurnEndEvent` 与 `AgentBeforeSettleEvent` 是 `BoundaryEvent`（`types.ts:1095` 起）。`ExtensionRunner.emitBoundary()`（`runner.ts:1049-1078`）让多个 handler 依次提交 `SessionBoundaryDraft[]`，每次 handler 都能看到前一次的结果：

```text
baseEvent → handler1(entries=[]) → entries1 → handler2(entries1) → entries2 → 提交
```

宿主 `AgentSession._dispatchTurnEndBoundary()`（`packages/coding-agent/src/core/agent-session.ts:933-971`）在拿到结果后调用 `_commitBoundaryDrafts()`，并且校验 `continue` 请求是否合法——如果当前边界上下文不允许继续，就报告「无效续跑」而不是照做（`:966-969`）。

这比「扩展直接改 transcript」安全：草稿可以被校验、可以被拒绝、可以按序合并。

## 热重载为什么不会让 hook 失效

`AgentSession._installAgentToolHooks()` 的注释（`packages/coding-agent/src/core/agent-session.ts:731-742`）说得很清楚：hook 只在安装时指向 `_beforeToolCall` / `_afterToolCall`，但这两个方法在**执行时**读取 `this._extensionRunner`。因此 `/reload` 换掉 runner 后，新扩展自动生效，不需要重装 hook。

这是「固定插槽 + 可变实现」的典型用法：核心持有稳定的间接层，宿主替换间接层背后的对象。

## Skill：描述进提示，正文按需读

`packages/coding-agent/src/core/skills.ts` 的流程：

1. `loadSkillsFromDir()` 扫描目录，遇到含 `SKILL.md` 的目录就当作 skill 根，不再递归（`skills.ts:160-171`）。
2. 解析 frontmatter，`name` 仅限小写字母、数字和连字符，最长 64；`description` 必填且最长 1024（`:10-14`、`:92-127`）。
3. `formatSkillsForPrompt()` 把 skill 的**名字与描述**放进 `<available_skills>`，正文不进提示（`:344` 起）。
4. `disable-model-invocation: true` 的 skill 从提示中排除，只能通过 `/skill:name` 显式调用。

提示里明确告诉模型：任务匹配描述时，用 `read` 工具加载 skill 文件，并以 skill 目录为相对路径基准。这就是「渐进式披露」：用少量 token 告诉模型有哪些能力，真正需要时才付全文的 token 成本。

一个性能细节：`copyString()` 用 `` ` ${value}`.slice(1) `` 强制复制字符串（`skills.ts:335-338`）。注释解释 V8 会让长子串保持对父字符串的 slice 引用，导致整份 `SKILL.md` 被 skill 对象长期持有（#12649）。

## 扩展加载的技术底座

`packages/coding-agent/src/core/extensions/loader.ts:2` 起说明扩展用 jiti 加载 TypeScript 模块；`createJitiImpl` 按是否使用内嵌模块选择静态或动态 loader（`:54`、`:611-616`）。2026-09-29 的提交 4259686d9 把内置扩展解析统一为 `builtin:<name>` 路径，避免内置与用户扩展混淆。

## 项目信任：加载前的门禁

`packages/coding-agent/docs/how-pi-works.md:47-49`：Pi 在加载项目设置与资源**之前**先解析项目信任；信任决策和项目资源加载完成后才加载 context 文件。扩展在该进程内以同权限运行。

因此扩展是「可信代码」，Skill 与 prompt template 是「可信文本」。这两类资源的信任级别不同，不能混为一谈。

## 选型建议

| 需求 | 选择 | 理由 |
|---|---|---|
| 给危险命令加确认 | 扩展 `tool_call` hook | 需要运行时判断参数并阻断执行 |
| 团队规范说明 | Skill | 只需按需加载的指令文本 |
| 接入外部工具服务 | 扩展 + MCP（见 [09](/ai/pi-agent/09-mcp-and-codemode)） | 需要注册工具并处理协议 |
| 改提示词布局 | `context_with_system` 扩展 | 需要完全掌控 transcript |
| 记录每轮成本 | `turn_end` 边界扩展 | 需要确定性提交点 |

## 本课小结

- 扩展是进程内可信代码，靠事件与固定 hook 插槽注入策略；Skill 是按需读取的文本资源。
- `context` 与 `context_with_system` 的分界，体现「扩展默认不能破坏工具声明不变量」。
- 边界事件以草稿形式提交，可校验、可拒绝、可合并。
- hook 在执行时读取 runner，因此热重载不需要重装。
- 下一章看会话树如何让这些策略在恢复与分叉后依然成立。
