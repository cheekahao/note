# 10 · 第一性原理与设计巧思：这些结构为什么是必然的

> **一句话结论**：Pi 的设计不是「聪明的选择」堆砌，而是四条不可回避的基本事实逼出来的结果——模型输出不可信、副作用不可撤销、上下文有限且要跨进程恢复、外部能力不可被核心依赖；凡是看起来多余的机制，都能映射回其中一条。
> **前置**：[09 MCP 与 CodeMode](/ai/pi-agent/09-mcp-and-codemode) ｜ **下一课**：[11 Git 演化](/ai/pi-agent/11-evolution)

## 根本问题

**一个概率性、无执行通道的模型，怎样可靠地操作一个有真实副作用、有历史、有权限边界的计算机？**

Pi 的回答不是「让模型更聪明」，而是把模型放在一条受控管道的入口：它只产出结构化意图，宿主负责把意图变成动作，并把每一次动作的结果写回可重放的历史。

## 四条基本事实及其推翻的表面答案

| # | 基本事实 | 推翻的表面答案 | 必然设计 |
|---|---|---|---|
| F1 | 模型输出是概率性的，参数可能编造、截断、越界 | 「用了 function calling 就能信」 | schema 校验 + `beforeToolCall` + 错误结果回填 |
| F2 | 工具副作用真实且不可撤销，中止可能发生在任何时刻 | 「取消就是丢掉没跑完的调用」 | 全批次补齐结果 + 文件写队列 + await 后检查信号 |
| F3 | 上下文窗口有限，会话必须跨进程、分支、模型恢复 | 「把当前状态存成对象就行」 | transcript 作为事实源 + 投影 + 压缩边界 |
| F4 | provider、扩展、沙箱都属于外部世界，核心无法控制其可用性 | 「核心直接调用具体实现」 | 插槽注入 + 能力声明 + 事件化失败 |

## 巧思全景（12 项，覆盖 4 层）

### ① 把工具集变化写成 transcript 差量（F3）

`declareToolChanges()`（`packages/agent/src/agent-loop.ts:342-372`）把 `context.tools` 与 transcript 已声明工具的差写成 system 消息的 `toolsAdded` / `toolsRemoved`。`getCurrentSystemMessage()` 重放后恰好得到当前工具集（`packages/ai/src/utils/transcript.ts:73-96`）。

**为什么必然**：会话要能恢复和分叉。如果工具集只存在内存里，跳到旧分支时模型会看到不属于那条历史的动作空间。

### ② 可执行工具集与已声明工具集分离（F3）

transcript 声明模型**可以调用**什么，`context.tools` 决定运行时**能够执行**什么（`packages/agent/src/types.ts:513-519`）。宿主在 `prepareRequest` 里把两者对齐（`packages/coding-agent/src/core/agent-session.ts:881-886`）。

**为什么必然**：扩展可以中途注册或隐藏工具，而模型需要一个稳定、可审计的声明时序。

### ③ 取消后仍补齐每个工具结果（F2）

`prepareToolCall()` 在信号已中止时返回即时错误结果（`agent-loop.ts:716-724`）；并行执行前再次检查（`:623-631`）。提交 4438c58ba（2026-11-13）专门修这个问题。

**为什么必然**：provider 要求每个 `toolCall` 都有配对结果。少一条，下一次请求直接被拒；这不是用户体验问题，而是协议正确性问题。

### ④ 批次终止要求全票通过（F1）

`shouldTerminateToolBatch()` 只有整批结果都 `terminate === true` 才提前终止（`agent-loop.ts:690-692`）。

**为什么必然**：一个工具被拒不代表整轮工作失败。若单个拒绝就停，模型失去自主纠错机会；若永不提前停，权限拒绝后的重试会继续烧钱。全票是两者的折中。

### ⑤ 文件写按真实路径串行（F2）

`withFileMutationQueue()` 用 `realpath` 作为 key（`packages/coding-agent/src/core/tools/file-mutation-queue.ts:16-45`），不同文件仍并行。`edit` 工具在每次 `await` 后检查中止，而不是在 abort 监听器里抛错（`edit.ts:159-165`）。

**为什么必然**：并行工具调用是默认模式，而文件系统不是事务型资源。锁必须在操作真正 settle 后才释放，否则取消会留下半写入。

### ⑥ 输出截断时拒绝执行整批工具（F1）

`stopReason === "length"` 时，所有工具调用被转成错误结果让模型重发（`agent-loop.ts:481-513`）。

**为什么必然**：流式参数经过尽力修补后可能「能解析但不完整」。执行这种调用比拒绝它危险得多。

### ⑦ 同步返回流，异步失败也进流（F4）

`lazyStream()`（`packages/ai/src/api/lazy.ts:60-93`）同步返回 `AssistantMessageEventStream`，认证、懒加载在后台 setup；setup 失败合成 `error` 事件与空 `AssistantMessage`。

**为什么必然**：上层循环只写了一处失败处理（`stopReason === "error" | "aborted"`）。若 setup 抛错，就会绕过这条统一路径，每个调用方都得写 try/catch。

### ⑧ hook 在执行时读取 runner，实现热重载（F4）

`_installAgentToolHooks()` 的回调执行时读 `this._extensionRunner`（`packages/coding-agent/src/core/agent-session.ts:731-742`），因此 `/reload` 换掉 runner 后 hook 无需重装。

**为什么必然**：核心插槽必须稳定，否则热重载会漏掉已注册的回调，造成「扩展显示已加载但权限不生效」这类静默故障。

### ⑨ context 与 context_with_system 分层（F4）

`context` handler 改消息后 Pi 会恢复系统提示与工具状态；`context_with_system` 才把完整控制权交给 handler（`packages/coding-agent/src/core/extensions/types.ts:905-925`）。

**为什么必然**：扩展的可信度低于核心。默认给一把「只能改内容」的受限工具，把「能改不变量」的能力单独开给明确知道后果的扩展。

### ⑩ 边界事件用可校验草稿提交（F3 + F4）

`emitBoundary()` 让 handler 依次提交 `SessionBoundaryDraft[]`（`runner.ts:1049-1078`）；宿主提交前校验 `continue` 是否合法（`agent-session.ts:966-969`）。

**为什么必然**：多个扩展同时改上下文时，直接写入会互相覆盖且无法回滚；草稿是可合并、可拒绝的中间表示。

### ⑪ CodeMode store 挂在会话树上（F3）

`store()` 只在脚本成功时追加 `codemode-store` custom entry，恢复后值仍在，每条分支只看自己路径上的写入（`packages/coding-agent/docs/codemode.md`「Store values」）。

**为什么必然**：扩展状态如果需要独立持久化，就要自己处理分支与恢复；挂在会话树上等于免费获得这两项语义。

### ⑫ 能力声明替代实现解析（F4）

提交 24382bedd 把 MCP/CodeMode 的互相识别改成 `reachesTools(input)` 声明，`pi-codemode` 不再内置 MCP preamble 与结果 schema。

**为什么必然**：能力消费方解析能力提供方的脚本或 schema，会形成双向依赖。让提供方声明「我够到了别的工具」，依赖方向单向化。

## 巧思 → 基本事实映射

| 巧思 | F1 不可信输出 | F2 不可撤销副作用 | F3 有限且可恢复的上下文 | F4 外部不可控 |
|---|:---:|:---:|:---:|:---:|
| ① 工具集差量 | | | ✓ | |
| ② 可执行/声明分离 | | | ✓ | ✓ |
| ③ 取消补齐结果 | ✓ | ✓ | | |
| ④ 全票终止 | ✓ | | | |
| ⑤ 文件写队列 | | ✓ | | |
| ⑥ 截断拒绝执行 | ✓ | ✓ | | |
| ⑦ 事件化 setup 失败 | | | | ✓ |
| ⑧ 执行时读 runner | | | | ✓ |
| ⑨ 上下文事件分层 | ✓ | | | ✓ |
| ⑩ 边界草稿 | | | ✓ | ✓ |
| ⑪ store 挂树 | | | ✓ | |
| ⑫ 能力声明 | | | | ✓ |

覆盖四层：协议/适配层（⑦⑫）、核心循环层（②③④⑥）、宿主策略层（①⑤⑧⑨⑩）、会话与能力层（⑪）。

## 代价：Pi 为这些不变量付了什么

| 代价 | 证据 | 判断 |
|---|---|---|
| 组装复杂度集中 | `agent-session.ts` 4616 行、近似 CC 671；[12 代码质量](/ai/pi-agent/12-code-quality) | 核心小是以宿主大换来的；二次开发的主要成本在这里 |
| 调试链路长 | 一次请求跨 CLI → Session → Agent → ai → api → 工具 → SessionManager 六段 | 事件名是唯一稳定坐标系，见 [02](/ai/pi-agent/02-one-prompt-journey) |
| 无内置权限系统 | `README.md:88-96` 明确要求容器化 | 「可扩展」与「默认安全」在这里冲突，Pi 选了前者 |
| prompt cache 受差量影响 | 中途 system 消息设计目的之一就是保住缓存前缀（提交 9e05370b2） | 工具频繁变化会制造新前缀，缓存收益不稳定 |
| 抽象层次多 | `ToolDefinition`、`AgentTool`、wrapper、extension view、compat schema 并存 | 读起来绕，但换 provider/换沙箱时确实只改一层 |

## 一条判断准则

面对 Pi 的一个看似复杂的设计，先问：**它堵的是哪条基本事实导致的失效？** 答不上来，才可能是过度设计。以这条准则回看 12 项巧思，没有一项是纯粹为了「看起来先进」。

## 本课小结

- 四条基本事实足以推出 Pi 的大部分结构，不需要逐条背 API。
- 巧思的共同形态是「把不确定性转成可校验的结构」：差量、结果、草稿、事件、声明。
- 代价真实存在，尤其是宿主层的复杂度与默认安全的缺位。
- 下一章用 git 历史验证：这些结构不是一次设计出来的，而是被具体失效一步步逼出来的。
