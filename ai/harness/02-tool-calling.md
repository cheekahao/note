> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# 02 · Tool Calling 的真相：意图、契约、执行三者分离

> **一句话结论**：模型只负责产出 `{ name, arguments }` 这一结构化意图；校验、授权、执行、回填全部是宿主的事。
> **定位**：Part I · Prompt × Harness 的边界
> **关联缺陷**：P5 的前置——校验只到类型，无权限、无作用域、无信任标记 → Part II 第 18 / 19 / 23 课
> **前置**：[第 01 课 · 从概率模型到行动者](/ai/harness/01-from-model-to-actor.md) ｜ **下一课**：[第 03 课 · ReAct 与终止判据](/ai/harness/03-react-and-termination.md)

## 本课要回答的问题

第 01 课在 `complete()` 前后划了一条线，并把四格分工写成表：执行归 Harness，校验归 Loop 加 Harness 门禁。但那张表只说了「谁该补」，没说「补成什么形状」——`toolCalls` 里装什么字段、宿主凭什么拒、拒完世界如何继续，这三格全是空的。本课接手的就是这三个空格中最靠前的一个。

当模型返回一个 `tool_calls` 数组时，究竟是谁在「负责任」？是模型承诺了它会执行，还是宿主替它执行？如果参数是编造的、路径越出了工作区、命令带破坏性，应该在哪个环节被挡住？

本课要给出一个可判定的答案：**一个非法工具调用，应该在哪一环节、被谁、以什么依据拒绝？** 把这条分工线画清楚，你才不会在提示词里写「请不要删除文件」这种自我安慰式的安全措施。

## 本课的逻辑主线

1. **因为**第 01 课把 `complete()` 的产物钉死为 `text` 与 `toolCalls` 两种「关于动作的描述」，**所以**这里的 `toolCalls` 只是一组 `{ name, arguments }`：它没有执行通道，也不携带任何权限或作用域。
2. **但**概率输出会编造工具名、漏必填参数、把 `path` 填成 `../../etc/passwd`，**所以**必须有一份 schema 同时当两种用途——对模型限定可表达的动作空间，对运行时充当 `validate()` 的校验依据（`mvp/harness-mvp.mjs:63-77`）。
3. **因此**三阶段被切出来：① 模型产意图 ② 宿主 `validate()` → 权限判定 → `runTool()` ③ 结果作 `role:'tool'` 消息回填。模型只占第 ① 段，后两段全在运行时。
4. **但** `validate()` 只回答「工具名认不认识、必填参数在不在、类型对不对」，**所以**形状合法不等于语义安全：「参数全是合法字符串、路径却越权」这一格原样留给第 10 课的权限层——那里会看到它如何被 D8 洗掉。
5. **又因为** `runTool()` 用 `switch (call.name)` 直接调本地 `vfs`（`mvp/harness-mvp.mjs` 里紧随 schema 的那个函数），**所以**执行世界与工具实现焊死——换远程沙箱要改函数本体，这就是 P5 的形状。

本课交付物：schema + `validate()` + `runTool()` 的三阶段分工，以及一条可复现的断言——第四种非法调用 `path: '../../etc/passwd'` 会打印 `ALLOW`。

## 概念澄清

| 概念                  | 是什么                                         | 为什么需要它                      | 没有它会怎样                                   |
| ------------------- | ------------------------------------------- | --------------------------- | ---------------------------------------- |
| **tool calling**    | 模型按 schema 产出 `{ name, arguments }` 意图；不含执行 | 把「模型填表」与「宿主办事」分成两个可追责的主体    | 以为用了 function calling 就会执行函数，安全边界只写在提示词里 |
| **schema（双向契约）**    | 同一份定义：对模型限定可表达的动作空间，对运行时充当执行前的校验边界；只管形状     | 把概率输出收窄到可校验域，让非法参数在执行前就被拒   | 参数幻觉直接落到执行；或运行时无边界，只能靠猜模型的意思             |
| **意图 / 执行 / 回填三阶段** | ① 模型产意图 ② 宿主解析、校验、判权限后真跑 ③ 结果作新消息回填 context | 让「非法调用在哪一环、被谁、以什么依据拒绝」有唯一答案 | 拒绝后静默跳过，出现没有配对结果的悬空 tool call            |

- **依赖关系**：
  - 三阶段是按时间排的主干：意图必须先于执行，执行结果必须先于回填。
  - schema 横跨前两段：它既是第 ① 段模型能表达的范围，也是第 ② 段校验的依据。
  - 回填的结果进入下一次请求的 context，成为下一轮意图的条件，循环由此闭合。

## 核心原理

### 先建立直觉：模型填表，宿主办事

主线第 1 条说 `toolCalls` 没有执行通道，这句话先需要一个能记住的形状。本节用「填表」与「办事」这一对角色把它固定下来，下一节再把这条分界切成三段。

把 tool calling 想成去政务大厅办事。模型是那位趴在柜台上填申请表的市民：它能写「我要办理 A 事项，材料是 B、C」，字迹可以很工整，表格格式可以完全正确。但**表格不会自己生效**——窗口里的工作人员要核对材料是否齐全、事项是否在受理范围、申请人有没有权限，然后才真正盖章办理。

function calling 的全部魔法，就是通过训练与解码约束，让模型成为一个非常擅长填表的市民。它填得再准，也不等于事情办了。

### 三阶段模型

填表与办事分开之后，紧接着的问题是这条分界线上到底有几次交接、每次归谁。本节把它切成三段，并确认模型只落在第 ① 段——这张三段图是全课后面所有代码与故障归因的坐标系。

```text
① 意图：模型生成结构化片段 { name, arguments }        ← 模型唯一做的事
② 执行：宿主解析 → 校验 → 权限判定 → 实际执行        ← 运行时
③ 回填：结果作为新消息进入下一次请求的 context       ← 运行时 + Context 层
```

模型**从不执行工具**。所谓 function calling，是训练与解码约束共同让模型可靠地产出某种结构化意图；`arguments` 是否符合 schema、命令能不能跑、跑完有没有副作用，全部是宿主责任。

```mermaid
sequenceDiagram
    participant M as 模型
    participant H as 宿主运行时
    participant W as 执行世界（vfs / 沙箱）
    participant C as Context 层
    M->>H: 结构化意图 name=read_file（arguments 省略）
    Note over M: 只完成第 ① 阶段
    H->>H: validate() 形状校验
    H->>H: 权限与策略判定（MVP 缺失）
    H->>W: runTool() 真正执行
    W-->>H: 结果或错误
    H->>C: 回填 role=tool 消息
    C->>M: 下一次请求携带观察
```

这三段里，模型只占第一段。把后两段也算成「模型的功劳」或「模型的责任」，是绝大多数误解的来源。

### schema 是双向契约

三段拆开后，schema 横跨前两段，但上一节只把它标在 ① 与 ② 之间，没说明它凭什么两处都能用。本节回答这一点：同一份定义对模型是动作空间，对运行时是校验边界。

很多人把 schema 当成给模型看的说明书，其实它对两端同时生效：

- **对模型**：定义可表达的动作空间。写不进 schema 的动作，不可能被可靠调用；描述含糊，模型就会在多个工具之间乱猜。
- **对运行时**：它是输入校验边界。非法参数必须在执行前被拒，而不是执行到一半才发现。

因此结构化输出不是「格式美化」，而是**把概率输出收窄到可校验域**。这句话是第 05 课软/硬约束讨论的伏笔：schema 越严格，模型可表达的空间越小，宿主的校验负担越轻；但 schema 再严，也只管形状，不管语义。

### 工具设计是上下文工程的一部分

契约收紧了单个工具怎么写，但「该给模型几个工具」还没有答案。主线第 2 条说 schema 定义了模型可表达的动作空间；动作空间的**大小**由工具数量决定，本节把数量与描述分工放进同一笔上下文账里算。

Anthropic 的判据很锋利：_如果一个人类工程师都不能确定某种情况下该用哪个工具，就别指望模型能做得更好_。工具不是越多越好，因为每个工具都同时消耗两样稀缺资源：选择时的注意力，以及窗口里的 token。

| 原则                     | 理由                                   |
| ---------------------- | ------------------------------------ |
| 最小完备集、职责不重叠            | 工具越多选择熵越高，误选率上升；描述本身占 context budget |
| 返回 token 高效、可截断        | 工具结果是上下文增长的主要来源（第 06、07 课）           |
| 描述写「何时用/何时不用」，示例写「怎么用」 | 静态指引与单次调用语义分开承载                      |

注意第三行其实是在讲信息架构：描述块负责**策略**，示例块负责**用法**。把两者混在一段话里，模型就分不清哪句是普适规则、哪句只适用于这次调用。

### 典型失败模式

前面四节假定工具集合理、schema 写对、三阶段齐备，然后讨论分工。本节反过来看：这层分工在实际运行里最常见的四种塌法，其中三种无论 schema 多严都拦不住。

- **参数幻觉**：编造不存在的路径、字段或枚举值。
- **该调用时不调用**：明明缺信息，却直接编一个答案。
- **同参重复调用**：结果已经拿到，仍用完全相同的参数再调一次。
- **工具结果与调用 ID 不配对**：中断、异常、被校验拒绝时尤其常见（[第 11 课](/ai/harness/11-streaming-and-cancellation.md)）。

这四种里，只有第一种能在 `validate()` 层被部分拦住。其余三种都需要 Loop 或 Context 层配合，这也是为什么「工具调用」不是单纯 Harness 话题。

## 代码与实现

主线第 2、3、4 条都需要一段能跑的代码来钉住：schema 到底收窄了什么、三段各由哪个函数承担、形状校验又在哪里失效。`mvp/harness-mvp.mjs` 用三个小函数把这三件事一次摊开。这段代码验证的是主线第 4 条的前半句——校验只到形状；它没证明什么：没证明被放行的调用是安全的，也没证明拒绝之后流程还能继续。

`mvp/harness-mvp.mjs:43-47` 三个工具的 schema，`63-77` 的 `validate()`，`79-86` 的 `runTool()`。

```js
function validate(call) {
  const schema = TOOLS.find((t) => t.name === call.name);
  if (!schema) return `unknown tool: ${call.name}`;
  const args = call.arguments || {};
  for (const key of schema.parameters.required) {
    if (!(key in args)) return `missing argument: ${key}`;
  }
  for (const [key, value] of Object.entries(args)) {
    const spec = schema.parameters.properties[key];
    if (!spec) return `unexpected argument: ${key}`;
    if (spec.type === 'string' && typeof value !== 'string') return `bad type: ${key}`;
  }
  return null;                 // null = 通过校验，可以执行
}
```

这段代码只回答三个问题：工具名认不认识、必填参数在不在、参数类型对不对。**它不回答「该不该让它跑」**——没有路径白名单、没有权限、没有副作用评估。作者有意把这条线停在这里，让后面第 10 课用一次越权写入把缺口演示出来（D8）。

返回值的设计也值得看：用 `null` 表示通过，用字符串表示拒绝原因。好处是拒绝原因可以直接变成可读消息喂回模型；坏处是调用方很容易只判断真伪，然后 `continue` 掉——这正是本课与第 05 课都会点名的「悬空 tool call」源头。

`runTool()` 用 `switch (call.name)` 直接调用本地 `vfs` —— 这是 P5 的伏笔：**工具与执行世界焊死**。每个 `case` 分支里没有「去哪执行」这一层抽象，只有对本地文件系统的直接调用。要换成远程沙箱、容器或 MCP 服务，你得改这个函数本体；要加审计、超时、配额，也得改这里。P5 说的「执行世界不可替换」，指的就是这个形状。

## 权衡与失效模式

三阶段跑通之后，代价落在两处：校验放宽会漏，校验放严也管不到语义；拒绝之后不回填又会破坏消息配对。本节把这些坏法逐条列出，它们大多不是「代码写错」，而是分界线本身的位置问题。

- **校验前置的收益**：非法参数不产生副作用，错误可以回填成一条可读消息让模型自纠（[第 05 课](/ai/harness/05-reasoning-and-structured-output.md)）。
- **类型校验的局限**：`write_file` 的 path 是合法字符串，也可以是 `../../etc/passwd`。形状正确 ≠ 语义安全。
- **validate 失败后的处理**：MVP 里 `continue` 跳过该调用但**不回填任何消息**，下一次请求里 assistant 消息带着一个没有配对的 tool call —— 这是[第 11 课](/ai/harness/11-streaming-and-cancellation.md)「悬空 tool call」的种子。

| 失效模式           | 症状                | 归因                     |
| -------------- | ----------------- | ---------------------- |
| 类型校验冒充安全       | 参数全过，越权路径仍被写      | schema 只管形状，不管授权       |
| 拒绝后静默 continue | 下一次请求 API 报错或模型困惑 | 缺少配对的 `role:'tool'` 消息 |
| 工具爆炸           | 误选率上升、schema 占满预算 | 工具集不是最小完备集             |
| 同参重复调用         | 步数与成本翻倍           | Loop 没有去重/缓存策略         |

## 四层定位

本课把执行从模型里剥出来交给了 Harness，但这条剥离在四层地图上牵动的箭头比预想多：工具集一变，Prompt 的 token、Context 的增长、Loop 的步数会同时跟着变。

| 方向          | 内容                                       |
| ----------- | ---------------------------------------- |
| Prompt → 模型 | `tools` schema 与 description 进入窗口，定义动作空间 |
| Harness     | `validate()` 是执行前的输入边界；`runTool()` 是执行器  |
| Context     | 工具结果作为 `role:'tool'` 消息回填                |
| Loop        | 校验失败要不要继续、要不要重试，由主循环决定                   |

**传导**：工具集变大 → Prompt 的 schema token 变多（Context 预算）→ 选择熵上升（Prompt 质量）→ 误调用变多（Loop 步数）。所以「加一个工具」从来不是纯 Harness 改动。

这条传导链有一个很实用的推论：当你想加工具时，先问「能不能合并进现有工具的一个参数」。合并省下的是三层的成本，而不是一层的代码。

## 动手实验

```bash
cd /Users/cheeka/code/deepseek-harness/dsh-agent-course/mvp
sed -n '43,86p' harness-mvp.mjs
node harness-mvp.mjs --stage 1 | head -20
```

**你会看到什么**：`sed` 段会把 schema、`validate()`、`runTool()` 一次展开，你能直观看到「校验」和「执行」是两个相邻但职责不同的函数；`--stage 1` 的前 20 行会展示正常任务里调用被接受、结果被回填的轨迹。留意事件流里有没有「schema 拒绝」——在正常脚本里通常没有，这恰好说明校验分支需要专门的非法脚本来覆盖。

**手写补全练习**：把下面代码贴进 `scratch-02.mjs`，亲手让三种非法调用在 `validate()` 前被挡住，并观察「挡住之后没有回填消息」会造成什么。

```js
const TOOLS = [
  { name: 'read_file', parameters: { type: 'object',
      properties: { path: { type: 'string' } }, required: ['path'] } },
];
function validate(call) {
  const s = TOOLS.find(t => t.name === call.name);
  if (!s) return 'unknown tool';
  for (const k of s.parameters.required) if (!(k in (call.arguments||{}))) return 'missing '+k;
  for (const [k,v] of Object.entries(call.arguments||{}))
    if (!s.parameters.properties[k]) return 'unexpected '+k;
    else if (typeof v !== 'string') return 'bad type '+k;
  return null;
}
for (const c of [
  { name: 'rm_rf', arguments: {} },
  { name: 'read_file', arguments: {} },
  { name: 'read_file', arguments: { path: 42 } },
  { name: 'read_file', arguments: { path: '../../etc/passwd' } },  // 形状合法！
]) console.log(JSON.stringify(c), '→', validate(c) ?? 'ALLOW');
```

最后一行会打印 `ALLOW` —— 这就是本课要记住的画面。前三行分别被 `unknown tool`、`missing path`、`bad type path` 拒绝，第四行却一路放行，因为 `'../../etc/passwd'` 确实是一个字符串。类型系统能保证「这是一个路径形状的东西」，但保证不了「这是你有权读的路径」。

## 常见误区

- **误区**：「用了 function calling，模型就会执行函数」。执行永远在宿主，模型只填表。
- **误区**：「schema 越详细越安全」。schema 是**表达力**与**校验边界**，不是授权；细 schema 只是让非法形状更容易被拒。
- **误区**：「校验失败直接跳过就行」。跳过而不回填，会让下一次请求出现悬空 tool call，破坏消息配对。
- **误区**：「工具越多能力越强」。每多一个工具，选择熵与上下文成本同时上升，误选率往往先于能力提升到来。

## 本课小结

回扣主线的五条：意图没有执行通道（1）→ schema 双向（2）→ 三阶段切分（3）→ 形状之外还有语义（4）→ 执行世界焊死（5）。

- tool calling 是三段式：模型产意图，宿主校验并执行，结果回填 context（主线 3）。
- schema 是双向契约：定义模型可表达的动作空间，也定义运行时的校验边界（主线 2）。
- 工具设计属于上下文工程：最小完备集、返回精简、描述分「何时用」与「怎么用」（主线 2）。
- 校验收紧只能挡住形状错误；权限、作用域、信任标记是另一层问题（主线 4）。
- `runTool()` 直接绑定本地 `vfs`，是执行世界不可替换的伏笔（P5，主线 5）。

留下的缺口：三段分工每一段都只跑一轮——`mvp/harness-mvp.mjs` 里没有一处会拿工具结果去发第二次请求，`role:'tool'` 消息回填完就没人读。多步任务做不成，也没人决定何时停。

```mermaid
flowchart LR
    A["模型：生成 name + arguments"] --> B{"validate：形状对吗?"}
    B -- "否" --> C["拒绝（但必须回填错误消息）"]
    B -- "是" --> D{"策略：该不该跑?"}
    D -- "MVP 缺失" --> E["runTool：直接执行"]
    D -- "Part II 第 18 课" --> F["审批 / guard / 权限"]
    F --> E
    E --> G["role:tool 结果回填"]
    G --> A
```

## 自测

**Q1**：画出三阶段模型，并指出模型只负责哪一阶段。

<details><summary>参考答案</summary>

① 意图：模型生成 `{ name, arguments }`；② 执行：宿主解析、校验、权限判定、实际执行；③ 回填：结果作为新消息进入下一次请求。模型只负责第 ① 阶段，后两段完全在运行时。

</details>

**Q2**：补全练习里第四条 `../../etc/passwd` 为什么打印 `ALLOW`？类型系统为什么拦不住它？

<details><summary>参考答案</summary>

因为它是一个类型完全正确的字符串，满足 `path: { type: 'string' }` 与 `required: ['path']`。类型系统只检查值的形状，不检查值的语义与访问权限；路径穿越需要白名单、规范化与授权策略，属于 Harness 的策略层。

</details>

**Q3**：工具结果回填属于哪一层？为什么说它是上下文增长的主要来源？

<details><summary>参考答案</summary>

属于 Context 层，以 `role:'tool'` 消息进入消息数组。工具结果通常包含文件内容、目录列表、命令输出，体量远大于一句模型回复，且会随步数累积，因此是窗口膨胀的主因（第 06、07 课展开）。

</details>

**Q4**：`runTool()` 里 `switch` 直接引用本地 `vfs`，换远程沙箱时会导致什么？

<details><summary>参考答案</summary>

执行世界与工具实现焊死：要换沙箱就得改 `runTool()` 本体，无法通过配置或插件替换；审计、超时、配额也只能继续往这个函数里堆。第 19 课会用 Provider 把「执行世界」抽成可替换角色。

</details>

## 延伸阅读与下一课

- Schick et al., _Toolformer_, 2023, arXiv:2302.04761。
- Anthropic, _Building effective agents_ 的 tool design 章节。
- 源码：`mvp/harness-mvp.mjs:43-47`、`:63-77`、`:79-86`。

至此模型能产出意图、宿主能校验执行，但还缺一个把两者串起来的东西：谁在反复发请求？谁决定停？见[第 03 课 · ReAct 与终止判据](/ai/harness/03-react-and-termination.md)。
