# 21 · 日志即真相：投影、`surfaceOp` 与格式迁移

> **一句话结论**：压缩不删除或改写已有日志，而是追加摘要与可见性事件，让后续 surface 投影隐藏旧节点；送模历史与 UI 都是日志的投影，审计仍能读到原始事件。
>
> **对照缺陷：P6（压缩即删除）、P7（消息数组即状态）**
>
> **本课修的是**：MVP `--stage 2` 输出"被丢弃的消息=N 条，无任何日志可查"；`session.json` 被覆盖写回、压缩前版本已丢失；fork 出来的分支"无共同祖先 seq"。
>
> 前置：[第 20 课 · 提示段与模型适配层](/ai/harness/20-prompt-sections-and-adapter) ｜ 下一课：[第 22 课 · 主循环与 Token 计量](/ai/harness/22-agent-loop-and-token-meter)

## 本课要回答的问题

第 08、09 课已经建立了基本判断：删除式压缩会破坏可重建性，消息数组不能同时充当唯一状态，事件日志、seq、checkpoint 和相邻迁移是恢复与 fork 的基础。在此之上，dsh 还要回答三个实现问题：

1. dsh 怎样用 `surfaceOp` 精确表达“摘要替代了哪一段可见历史”？
2. 一次压缩为什么需要四个事件，而不是追加一条摘要就结束？
3. 投影缓存、失败尝试、未知事件拒读和格式迁移，怎样保证长期会话仍然可信？

## 概念澄清

| 概念 | 是什么 | 为什么需要它 | 没有它会怎样 |
|---|---|---|---|
| **事件日志（append-only）** | 只追加、带 seq 的不可变事件序列，是唯一真相；不包含任何「当前视图」 | 让压缩、fork、审计、迁移都从同一份记录派生，同时修 P6 与 P7 | `--stage 2`：被丢弃的消息=N 条，无任何日志可查；覆盖写回后旧版本不可迁 |
| **surface** | 由日志折叠出的「当前可见跨度」，回答哪些节点对模型可见；它不存消息文本，只存可见性 | 让压缩只改可见性，日志一条不删 | 压缩只能物理删除消息，审计与回滚同时失效 |
| **投影（projection）** | 从日志派生某种视图的函数及其结果，如 `deriveMessages()`、UI、审计、fork；可随时重算，不是真相 | 同一份日志同时服务送模、审计、回放，且互不篡改 | 视图被当成状态：`session.json` 被覆盖写，压缩前版本丢失，fork 无共同祖先 seq |
| **surfaceOp** | 事件上的一个字段，声明该事件如何改变 surface；只有 5 类 surface 事件带它，压缩用 `replace{startSeq, endSeq}` | 把「遮蔽」变成可计算、可校验的声明 | 遮蔽范围不可解释；两个压缩并发改 surface，区间互相踩踏 |
| **格式迁移** | 按 `SESSION_FORMAT_VERSION` 只做相邻单步 vN → vN+1 的转换包，串成链；committed generation 永不改名删除 | 让格式演进只需 n 个迁移包，每步可单独测试与回滚 | 旧客户端静默跳过未知事件，用残缺历史给出「看起来正常但错误」的答案 |

## 核心原理

### 从 Part I 模型到 dsh：新增了什么

| 问题 | Part I 已建立 | dsh 的新增实现 |
|---|---|---|
| 历史与视图 | append-only log、surface、messages 投影 | `surfaceOp` 成为事件上的显式可见性声明 |
| 压缩来源 | 摘要应能追溯到被替代的历史 | `sourceEventSeqs` 精确引用来源节点 |
| 并发 | 同一 session 需要避免并发压缩 | `compaction/start` / `end` 构成持久锁 |
| 投影性能 | 全量重放简单但会变慢 | 增量缓存、derived generation 与 fresh array |
| 失败尝试 | 审计历史与模型历史不应混同 | `assistant/attempt` 留日志但不进模型历史 |
| 格式兼容 | 相邻单步迁移、committed generation 不删除 | 未知必需事件 `ignorable` 契约与具体格式包 |

### log → surface → messages：在 dsh 中的读取路径

dsh 仍采用第 09 课的三层结构，只有最底层是真相：

```mermaid
flowchart TD
    C["压缩追加事件"] --> E["事件日志（唯一真相）"]
    E --> S["surface：可见跨度"]
    S --> M["messages：送模投影"]
    E --> P["审计 / fork / resume"]
    C -.->|"replace"| S
```

图中指向日志的实线表示压缩也会追加事件；指向 surface 的虚线表示它改变的是后续投影的可见性，而不是删除日志原文。`surfaceOp` 不是绕过日志的暗门，而是随事件一起写入、可供校验的声明。

第 09 课的不变量在 dsh 中仍然适用：

> **Model-visible means logged.** Every model request must be reconstructable from the log. New model-visible inputs require session events.

容易被违反的是第三句：随手往请求里塞一段没有对应事件的动态文本，就会破坏可重建性。

### 压缩 = 追加可见性声明：四事件序列

一次成功压缩不删除、不改写已有日志，而是追加一组事件，并在后续投影中用**一个 summary 节点替换选中的 surface 跨度**。它由四个事件组成：

```text
compaction/start        （持久锁：阻止同 session 并发压缩）
compaction/summary      （摘要内容 + sourceEventSeqs 引用被遮蔽节点）
user/message            （surfaceOp: { op:'replace', startSeq, endSeq }）
compaction/end          （释放锁）
```

逐个读：

| 事件 | 作用 | 少了它会怎样 |
|---|---|---|
| `compaction/start` | 持久锁，声明"我在压缩" | 两个压缩并发改 surface，遮蔽区间互相踩踏 |
| `compaction/summary` | 摘要本体 + `sourceEventSeqs` 指向被遮蔽节点 | 摘要与原文失去关联，审计无法回溯 |
| `user/message` + `surfaceOp` | 声明用摘要替换 `[startSeq, endSeq]` | 模型看不到 checkpoint，或遮蔽范围不可解释 |
| `compaction/end` | 释放锁 | 后续压缩永久阻塞 |

于是同一个日志产生两种视图：日志完整保留（可审计、可回放、可撤销策略），而 `deriveMessages()` 投影时旧节点被遮蔽，模型看到 checkpoint。**遮蔽不是删除**，这是全部要点。

surface 事件一共只有 **5 类**（`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result`），**每一类都必须带 `surfaceOp`**；log-only 事件则禁止带。`surfaceOp` 的两种取值是 `'append'` 与 `{ op: 'replace', startSeq, endSeq }`——绝大多数事件是 `append`，`replace` 专为压缩而存在。范围化表达让"遮蔽"成为可计算、可验证的声明，而不是"哪几条被删了我也不记得"。

### 摘要本身是提示词工程

`COMPACTION_INSTRUCTION` 要求输出八节固定结构：

| 节 | 目的 |
|---|---|
| Primary Request | 用户真正要什么 |
| Key Technical Concepts | 不可重新推导的领域知识 |
| Files and Code | 精确路径与关键片段 |
| Errors and Fixes | 踩过的坑，避免重复 |
| Pending Jobs | 未完成事项 |
| Current Work | 当前进度 |
| Next Step | 下一步 |
| Critical Context | 其他不可丢的事实 |

配套三条元规则，全部服务于"下游能续接"：

1. 空节写 `(none)` **不许省略**——结构缺失会让后续读取方误判"这一节不重要"；
2. 保留精确路径、命令、错误串、用户纠正——这些是无法从摘要语境重新推导的事实；
3. **不得提及"本次压缩"**，遇到旧 checkpoint 要**合并**而非逐字复制——避免摘要层数越叠越像"会议纪要"，丢失原始语义。

整条指令作为**最后一条 user message** 追加，复用主请求前缀以命中 KV cache（第 06、08 课）。这是"提示词工程"与"缓存工程"的合流：指令放最后，前面全部不变，缓存才有意义。

### 投影与 surface 的四个细节

| 细节 | 内容 | 为什么重要 |
|---|---|---|
| `deriveMessages()` | 沿 surface 有序 seq 投影；返回 fresh array + 共享的 deep-frozen `Message` | 调用方无法篡改共享对象，投影不可变 |
| 增量缓存 | `derived/derivedNodes/derivedGeneration`；尾部增长只处理新节点 | 长会话不必每次全量重算 |
| 失败尝试 | `assistant/attempt` 留在日志供审计，但**不进入模型历史**；成功的 `assistant/message` 内嵌紧凑 timed stream | 审计要全量，送模要干净 |
| `ignorable` | 未知且必需的未知事件必须**拒读**，不能静默跳过 | 旧版本读新日志不会给出错误历史 |

第四条是**兼容性契约**，不是容错技巧。静默跳过未知事件看似"健壮"，实际是让旧客户端用残缺历史继续推理——错得无声无息。拒读是刻意 fail-closed。

### 持久化与迁移

第 09 课已经讲过单写者、`assertContiguous`、相邻单步迁移、committed generation 和“快照不能超前日志”。在 dsh 中读这些实现时，重点核对它们落在哪一层：

- `SESSION_FORMAT_VERSION` 是格式契约的单一来源；
- `session-format-v0-to-v1/` 等目录把每一步迁移做成独立包；
- `session-projection` 记录投影对应的最后事件 seq，恢复时从已提交日志补齐落后部分。

相邻单步的价值仍是组合性：n 个版本只需要 n 个迁移包，而不是 n² 个“任意版本到任意版本”的转换器。实验时应实际运行或阅读一个迁移包及其测试，确认它不修改源 generation，并分清“读取时的逻辑转换”和“持久化层发布后继 generation”分别由谁负责。

### 不变量的适用边界

这里要修正一个常见的绝对化表述："模型可见即可重建"约束的是**送模内容**，不是所有元数据。两个已验证的合法例外：

1. `docs/subsystems/skills.md` 明确 *Skills are optional instructions, not session events*——渐进式披露加载的是可选指令，不作为会话事实入日志；
2. `docs/deepseek-llm-api-wire-extensions.md` 的 `dsh_*` 字段在 `messages` 之外传递，**不占 model-input tokens**。

把不变量说成"一切都必须进日志"会误伤这两类设计；说成"只有消息要进日志"又会让可重建性失去牙齿。准确表述是：**进入模型的输入必须可重建**。

## dsh 源码精读

源码重点核对 `surfaceOp: replace` 的写入点、`COMPACTION_INSTRUCTION` 和相邻单步迁移包。静态阅读不能证明遮蔽区间永不重叠；并发互踩仍要靠 `compaction/start` 的持久锁在运行时阻止。

| 锚点 | 读什么、为什么关键 |
|---|---|
| `packages/core/session/src/index.ts:778` | `deriveMessages()` 投影入口。看它如何按 surface 有序 seq 遍历、如何处理增量缓存 |
| `packages/core/session/src/surface.ts` | surface 与 `surfaceOp` 语义。这是"改 surface 而非删日志"的类型定义处 |
| `packages/core/session/src/types.ts:90` | `SESSION_FORMAT_VERSION`。格式契约的单一来源 |
| `packages/compaction/compaction-basic/src/region.ts:513` | `surfaceOp: replace` 的写入点。压缩真正"落地"的那一行 |
| `packages/compaction/compaction-basic/src/summarizer.ts:35` | `COMPACTION_INSTRUCTION` 与前缀亲和设计。八节结构与"放最后"都在这里 |
| `packages/compaction/compaction-basic/src/index.ts:162` | `_registerAutomaticCompaction()`：注册 pressure / 模型切换 / overflow 三种触发。回答"什么时候压" |
| `packages/session/session-format-v0-to-v1/` | 相邻单步迁移链的第一环。看一个迁移包的最小形状 |
| `docs/session-format-status.md` | 当前写入格式与历史版本状态 |

`docs/architecture.md` 段落还写明：`assistant/message` 内嵌紧凑 timed stream，`assistant/attempt` 保留失败/重试/取消/流错尝试但不加模型历史，fork / resume / transcripts / telemetry / persistence 全部从这些 durable settlements 派生——第 09、11 课手写时漏掉的东西一次补齐。

建议先读 `surface.ts` 的类型，再看 `region.ts:513` 的写入和 `index.ts:778` 的读取，对照同一份日志如何产生两种视图。

## 权衡与失效模式

- **append-only 的代价**：日志会一直长；需要压缩、溢出、投影缓存来控制读放大，但**不能删原始事件**。存储成本换来可审计性，这是有意识的交换。
- **压缩并发**：`compaction/start` 是持久锁，两个压缩同时改 surface 会破坏遮蔽区间；必须等到 `compaction/end`。锁失效的后果是区间错乱，而不是简单报错。
- **摘要投毒**：摘要由模型生成，一次幻觉会被后续步骤反复引用（poisoning）。八节结构与"保留用户纠正"是对抗手段，不是根治；关键事实仍需可回溯到源事件。
- **拒读未知事件**：旧客户端读新日志会失败而不是给错答案——这是刻意的 fail-closed。代价是需要维护迁移链与版本治理。
- **投影缓存滞后**：checkpoint 只落后不超前，读取方必须能接受"我看到的不是最新"，否则会把缓存当真相。

## 四层定位

| 层 | 本课的落点 |
|---|---|
| Context | 本课本体：投影决定模型可见内容 |
| Prompt | 摘要指令措辞与位置决定保真度、缓存命中 |
| Loop | `agent/pre-step` 判压触发压缩；压缩重试预算 |
| Harness | JSONL 持久化、单写者、迁移链、拒读策略 |

**跨层责任登记**：compaction 横跨四层。遇到"长会话约束丢失"这类症状，先问"责任写在 Prompt（摘要指令）还是 Loop（触发阈值）"，再改，别在措辞上反复试（第 05 课诊断矩阵）。压得太早是 Loop 问题，摘要漏字段是 Prompt 问题，写不进去是 Harness 问题。

## 动手实验

```bash
cd "$DSH_REPO"                       # 先按导读设置 DSH_REPO
sed -n '1075,1090p' packages/core/session/src/index.ts
sed -n '500,515p'   packages/compaction/compaction-basic/src/region.ts
sed -n '30,55p'     packages/compaction/compaction-basic/src/summarizer.ts
sed -n '126,134p'   docs/architecture.md
ls packages/session/ | grep 'format' | tr '\n' ' '

# 与手写标本并排对照
node $NOTE_REPO/dsh-agent-course/mvp/harness-mvp.mjs --stage 2
cat $DSH_REPO/dsh-agent-course/part-1b-context-to-harness.md | grep -A6 'append-only 日志'
```

**预期观察**：

1. `index.ts` 一段应看到投影沿 seq 推进，以及 `derived*` 缓存字段的使用痕迹；注意它返回的是新数组。
2. `region.ts:500-515` 应出现 `surfaceOp` 与 `replace`、`startSeq`、`endSeq`——确认"写的是 surface，不是删日志"。
3. `summarizer.ts` 一段应能数出八节结构名，并看到指令被放在最后的构造方式。
4. `architecture.md` 一段应含 "Model-visible means logged" 那句；这是不变量原文。
5. `ls | grep format` 应看到形如 `session-format-v0-to-v1` 的目录——每个目录就是一个相邻单步迁移包。
6. `--stage 2` 的输出是本课的反面证据：注意"被丢弃的消息"与"无日志可查"两处措辞。

**对照练习**：把第 08 课“摘要需要记录来源范围”的思考答案，与 `region.ts` 的 `replace{startSeq, endSeq}`、`summary/sourceEventSeqs` 并排。教学版只要求表达“替代了哪些历史”，工业版还多了三件事：

1. **持久锁**（`compaction/start`）防止并发压缩互踩；
2. **摘要节点引用源事件**（`sourceEventSeqs`），让摘要可回溯；
3. **投影增量缓存**（`derived*`），让长会话不必全量重算。

## 常见误区

- **误区：压缩就是省 token。** 它是**有损的 surface 变换**，可审计性是设计要求。省 token 是结果，不是语义。
- **误区：快照等于真相。** checkpoint 只会落后，权威仍是日志；把投影当真相会在崩溃恢复时丢事件。
- **误区：未知事件跳过更健壮。** 拒读是契约；静默跳过会让旧版本产出错误历史。
- **误区：fork 就是复制消息数组。** fork 是"按 seq 派生新会话"，共同祖先由 seq 表达，不靠数组下标。

延伸阅读：`docs/subsystems/session.md`、`docs/session-format-status.md`、`docs/cookbook/adding-a-session-format-version.md`、Martin Fowler, *Event Sourcing*。

## 本课小结

- `log` 是真相，`surface` 决定可见跨度，`messages`、UI、审计与 fork 都是不同用途的投影。
- 压缩通过 `surfaceOp: replace` 和 start / summary / message / end 四事件遮蔽旧节点，不删除原始日志；持久锁与 `sourceEventSeqs` 分别保证并发安全和来源可追溯。
- 摘要质量取决于固定结构、空节占位、精确事实和前缀亲和；摘要本身不是真相，关键事实要能回到源事件。
- 增量投影控制读放大，未知必需事件拒读避免残缺历史被静默采用；格式迁移与 checkpoint 都不能取代日志的权威地位。
- “模型可见即可重建”约束进入模型的输入，而非所有元数据；skills 与 `dsh_*` 是已说明的例外。

日志成为唯一真相后，还需要拆解按序产生事件的主循环：`stage1()` 仍把装配、请求、校验、执行和回填放在一个函数里。下一课讨论循环状态机与成本计量。

## 自测

**1. 画出 `log → surface → messages` 三层，并说明压缩改的是哪一层。**

<details><summary>参考答案</summary>

`log` 是不可变事件序列（唯一真相）；`surface` 是从日志折叠出的当前可见跨度；`messages` 是沿 surface 有序 seq 投影出的送模历史。压缩改的是 **surface**：通过带 `surfaceOp: replace{startSeq, endSeq}` 的事件遮蔽旧节点，日志本身只追加。

</details>

**2. 复述 `surfaceOp: replace` 的四事件序列，并解释为什么日志不删。**

<details><summary>参考答案</summary>

`compaction/start`（持久锁）→ `compaction/summary`（摘要 + `sourceEventSeqs`）→ `user/message`（`surfaceOp: { op:'replace', startSeq, endSeq }`）→ `compaction/end`（释放锁）。日志不删是为了可审计、可回放、可撤销策略，并让 fork / 遥测 / 转写都能从 durable 事件派生；删除会同时破坏 P6 与 P7。

</details>

**3. 说出 `COMPACTION_INSTRUCTION` 至少三条"为了下游可续接"的元规则。**

<details><summary>参考答案</summary>

八节固定结构且空节写 `(none)` 不许省略；保留精确路径、命令、错误串、用户纠正；不得提及"本次压缩"；遇到旧 checkpoint 要合并而非逐字复制；整条指令作为最后一条 user message 追加以复用前缀缓存。（任答三条即可。）

</details>

**4. "模型可见即可重建"的两个合法例外是什么？为什么它们不破坏不变量？**

<details><summary>参考答案</summary>

一是 skills 的渐进式披露——`docs/subsystems/skills.md` 明确 "Skills are optional instructions, not session events"，它是可选指令而非会话事实；二是 `dsh_*` 带外字段，在 `messages` 之外传递且不占 model-input tokens。不变量约束的是送模输入，这两类不进入模型输入或不属于会话事实，因此不冲突。

</details>

**5. 为什么旧客户端遇到未知且必需的事件应当拒读，而不是跳过？**

<details><summary>参考答案</summary>

因为跳过会让旧客户端用残缺历史继续推理，产出"看起来正常但错误"的结果；拒读是 fail-closed，保证宁可不工作也不给错答案。代价是需要迁移链与版本治理，但错误历史在生产中几乎无法归因。

</details>

## 缺陷闭环与下一课

- **P6**：`--stage 2` 的"被丢弃的消息=N 条，无任何日志可查"来自删除式压缩。`surfaceOp: replace` 只改变后续投影的可见性，审计、回放与撤销仍可读原始事件；摘要指令和 `compaction/start` 分别处理信息丢失与并发。
- **P7**：覆盖写回与缺少 seq 使旧版本和共同祖先丢失。`SessionEvent` 与有序 seq 让 fork、resume、遥测、迁移和转写都从日志派生，相邻单步迁移负责格式演进。
- **P10**：`ignorable` 拒读与 `SESSION_FORMAT_VERSION` 同时属于类型和读取契约，第 24 课继续讨论不变量的保证位置。

下一课：[第 22 课 · 主循环 turn/step 状态机与 Token 计量](/ai/harness/22-agent-loop-and-token-meter)，讨论主循环如何结算，以及成本为什么没有单一常量上限。
