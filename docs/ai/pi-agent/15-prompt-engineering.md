# 15 · 提示词工程：把 system prompt 建成可重放的状态

> **一句话结论**：Pi 不把 system prompt 当成一次性拼好的大字符串，而是拆成**有名字的节**，每轮只把变化的节写成 transcript 里的差量消息；重放这些消息就能还原当前提示。这样分支恢复、扩展热改提示、prompt cache 前缀判定才同时成立。
> **前置**：[04 消息与 transcript](/ai/pi-agent/04-message-and-transcript) ｜ [07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills) ｜ **下一课**：[16 上下文工程](/ai/pi-agent/16-context-engineering)

## 本课要回答的问题

一个能给用户改提示词的 agent harness，最怕两件事：提示词改了但模型看到的还是旧的；提示词散落在内存变量里，会话重开就丢。Pi 的答案是把提示词纳入 transcript 的状态机——但具体怎么做到的？这一章拆开 `system-prompt.ts` 与 `prompt-templates.ts` 看实现。

## 核心原理：分节 + 差量 + 重放

系统提示词的状态被建模成三层：

| 层 | 数据结构 | 代码位置 |
|---|---|---|
| 期望态 | `SystemPromptSections`：节名到文本的映射 | `packages/coding-agent/src/core/system-prompt.ts:56` |
| 差量态 | `SystemMessage.sections`：变更的节，删除用 `null` | `packages/coding-agent/src/core/system-prompt.ts:216-228` |
| 重放态 | `getCurrentSystemMessage(messages)` 折叠所有 system 消息 | `packages/ai/src/utils/transcript.ts:73-96` |

节名必须是小写字母开头、只含小写字母/数字/下划线或连字符（`system-prompt.ts:58`），且保留名 `preamble` 不允许自定义——这个约束保证差量消息能被按名匹配，也保证首节的位置固定。

```mermaid
flowchart TD
    subgraph I["输入"]
        direction TB
        R1["资源加载器"]
        R2["工具清单与 snippets"]
        R3["AGENTS.md 与 skills"]
        R4["扩展 before_agent_start"]
    end
    subgraph B["构建"]
        direction TB
        B1["buildSystemPromptSections"]
        B2["分节化构建"]
        B3["diffSystemPromptSections"]
        B1 --> B2 --> B3
    end
    subgraph T["transcript"]
        direction TB
        T1["system 消息差量"]
        T2["getCurrentSystemMessage 重放"]
        T1 --> T2
    end
    subgraph P["请求"]
        direction TB
        P1["resolveTranscript"]
        P2["provider 载荷"]
        P1 --> P2
    end
    I --> B --> T --> P
```

## 代码与实现：分节构建

`buildSystemPromptSections` 接收 `BuildSystemPromptOptions`（`system-prompt.ts:9-37`），输出 `SystemPromptSections`。各节的含义与来源：

| 节名 | 内容 | 来源 |
|---|---|---|
| `preamble` | 角色定义，默认是一句「coding assistant running inside pi」 | `customPrompt` 覆盖，否则用默认文本（`system-prompt.ts:152-156`） |
| `tools` | 一行一个工具快照，格式 `- name: snippet` | `toolSnippets`，无 snippet 的工具不列（`system-prompt.ts:157-160`） |
| `rules` | 行为规则列表 | `buildRules` 合并工具规则 + 用户规则 + 两条默认规则（`system-prompt.ts:88-125`） |
| `docs` | Pi 自身文档路径与查阅条件 | 硬编码常量（`system-prompt.ts:162-168`） |
| `addendum` | 用户配置追加文本 | `appendSystemPrompt`（`system-prompt.ts:171`） |
| `project_context` | 项目指令 | 每个 `AGENTS.md` 包成 `<project_instructions path="...">`（`system-prompt.ts:79-86, 172`） |
| `skills` | 可用技能广告 | `formatSkillsForPrompt`（`system-prompt.ts:173-181`） |
| `cwd` | 当前工作目录，反斜杠转正斜杠 | `system-prompt.ts:182` |
| 自定义节 | 扩展注入的 XML 包裹节 | `sections`，覆盖同名节（`system-prompt.ts:183-185`） |

除 `preamble` 外，每节都被包成 `<name>\n...\n</name>`（`system-prompt.ts:187-190`）。这个 XML 包裹不是给模型「看得更清楚」，而是让后续差量更新有明确的锚点：模型先前见过的节可以被同名新文本替换，也可以在重放时被删除。

几个容易被忽略的细节：

- `buildRules` 用 `Set` 去重（`system-prompt.ts:94-100`）；多个工具贡献同一条规则时只出现一次。
- 只有当 bash/PowerShell 存在且 grep/find/ls 都不可用时，才追加「用 shell 做文件操作」的规则（`system-prompt.ts:108-116`）——规则取决于实际工具组合，而不是写死。
- `hiddenTools` 里的工具既从工具清单也不从规则里排除（`system-prompt.ts:150, 161`），但 skill 提示仍保留：隐藏工具可能通过别的工具间接到达。
- 一旦提供 `customPrompt`，默认的 `tools`、`rules`、`docs` 三节**不再生成**（`system-prompt.ts:152-169`），而 `addendum`、`project_context`、`skills`、`cwd` 仍会追加。这是自定义提示词最容易踩的语义变化。

### Skill 广告：只给索引，不给正文

`formatSkillsForPrompt`（`packages/coding-agent/src/core/skills.ts:364-394`）生成的是 `<available_skills>` 索引，每个技能只列 `name`、`description`、`location` 三项。完整 `SKILL.md` 要等模型判断任务匹配后自己用 read/bash 去读。

这是一次典型的上下文分层：**系统提示词里放路由信息，详细信息按需加载**。代价是模型可能漏加载，所以 Pi 同时提供 `/skill:name` 强制命令兜底（`packages/coding-agent/docs/skills.md`）。

## 代码与实现：差量写回与重放

`_preparePromptAndToolLoadout`（`packages/coding-agent/src/core/agent-session.ts:1858-1870`）做三件事：

1. 应用工具 loadout，同步 `selectedTools` 与 `hiddenTools`；
2. 取当前 transcript 重放出的节（`getCurrentSystemMessage(messages)?.sections`）与期望节做 diff；
3. 有变化才返回一条 `{ role: "system", content: "", sections, timestamp }`。

`diffSystemPromptSections`（`system-prompt.ts:216-228`）的语义是：新增或变化的节写新文本，期望态里没有的节写 `null`。这条 system 消息在 `_prepareRun` 里被 `unshift` 到本轮消息最前面（`agent-session.ts:2080-2082`），随下一轮请求一起进 transcript。

重放侧 `getCurrentSystemMessage`（`transcript.ts:73-96`）顺序扫描所有 system 消息：`content` 追加，`sections` 按名覆盖或删除，`toolsAdded`/`toolsRemoved` 按名更新工具表。因此**当前提示词从来不是某个变量的值，而是对所有 system 消息 fold 的结果**。这也解释了为什么 [04 消息与 transcript](/ai/pi-agent/04-message-and-transcript) 说「transcript 是事实源」。

## 强制提示词：不改 transcript，改投影

`before_agent_start` 处理器可以返回 `systemPrompt`，要求这段文本精确出现在请求头部。但如果在会话中间插一条 system 消息，模型会同时看到旧提示和新提示。Pi 的做法是不写 transcript，而是在 `transformContext` 里投影（`agent-session.ts:1907-1922`）：

- 取当前重放出的 system 消息；
- 造一条新 head，`content` 设为 forced 文本，保留工具声明与时间戳；
- 丢掉 transcript 里其余所有 system 消息。

结构化节仍在 transcript 里照常 diff 和持久化，只是给模型看的那一份被替换。这是一种「**内部状态与对外呈现解耦**」的技巧：既满足扩展对精确文本的要求，又不破坏可重放性。

## 提示词模板：把 Markdown 变成 `/` 命令

`prompt-templates.ts` 实现的是另一类提示词工程——用户可编辑的复用提示。

加载位置（`prompt-templates.ts:243-318`）：

| 优先级 | 路径 | 说明 |
|---|---|---|
| 1 | `~/.pi/agent/prompts/` | 全局模板 |
| 2 | `<cwd>/.pi/prompts/` | 项目模板，需项目信任 |
| 3 | 显式 `--prompt-path` | 文件或目录，非递归扫描 `.md` |

模板文件用 frontmatter 提供 `description`、`argument-hint`，正文即提示内容（`prompt-templates.ts:126-175`）。`/name arg1 arg2` 由 `expandPromptTemplate` 展开（`prompt-templates.ts:325-341`），参数替换语法：

| 语法 | 含义 |
|---|---|
| `$1`、`$2` | 位置参数 |
| `$@`、`$ARGUMENTS` | 全部参数 |
| `${1:-default}` | 缺失或空时用默认值 |
| `${@:N}`、`${@:N:L}` | bash 风格切片 |
| 引号 | 仅参数开头生效，词中撇号保持字面 |

参数解析还有一个细节：未闭合的引号会退回字面文本，而不是报错丢弃（`prompt-templates.ts:63-70`）。替换只做一遍，参数值里出现的 `$1` 不会被递归展开（`prompt-templates.ts:89-90`）。

**模板与 Skill 的分工**：模板是「一条可复用的提示」，展开后直接进入当前轮；Skill 是「一套按需加载的指令与文件」，只在系统提示词里留索引。前者省输入，后者省上下文。

## 项目指令如何进入提示词

`resource-loader.ts:215` 的候选文件名依次是 `AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD`，命中即停。加载器会沿目录链收集祖先目录下的指令文件，加上全局指令，一起作为 `contextFiles` 传给 `buildSystemPromptSections`（`agent-session.ts:1833, 1838`）。

这意味着项目指令不是一条运行时规则，而是**系统提示词的一个节**——它参与 diff，改动会触发新的 system 消息，也会进入 prompt cache 的计算范围。

## 权衡与失效模式

| 设计 | 收益 | 代价 / 边界 |
|---|---|---|
| 分节 + 差量 | 只传变化部分，prompt cache 前缀稳定 | 节名受正则约束，扩展不能任意命名 |
| 自定义提示词替换 preamble | 完全掌控角色定义 | 默认 tools/rules/docs 节同时消失，需自行补齐 |
| forced prompt 投影 | 扩展可精确控制请求头文本 | 模型看到的与 transcript 里的不一致，调试需同时看两处 |
| Skill 只给索引 | 上下文按需占用 | 模型可能漏加载，需 `/skill:name` 兜底 |
| 提示词模板 | 用户可改、无需写代码 | 参数替换非递归，复杂转义需自己测试 |

## 常见误区

- **误以为 system prompt 是一段固定文本**。它是一条可被多次 patch 的节集合；同一会话里模型见到的提示会随工具 loadout、项目指令、扩展注入而变。
- **误以为 `customPrompt` 只是改第一句话**。它会关掉默认的工具、规则、文档三节。
- **误以为 `context` 事件能改提示词**。普通 `context` 处理器看不到 system 消息，Pi 会在处理器返回后恢复它们（`runner.ts:1322-1347`）；改提示词要用 `before_agent_start` 或 `context_with_system`。

## 本课小结

- Pi 的提示词是**期望节集合 → 差量 system 消息 → 重放结果**三段式，transcript 始终是权威。
- 分节 XML 包裹与 `diffSystemPromptSections` 是这套机制的核心；forced prompt 通过 `transformContext` 投影，不污染 transcript。
- Skill 用索引换上下文，模板用展开换输入成本，项目指令则是普通的一个节——三者共享同一套差量机制。

下一章看上下文如何在这套提示词之上被变换、压缩并最终送进 provider 请求：[16 上下文工程](/ai/pi-agent/16-context-engineering)。
