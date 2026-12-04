> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# 06 · 上下文的经济学与 Token 计量：为什么「给更多信息」会降低表现

> **一句话结论**：上下文是有限且边际收益递减的资源；不能计量，就无法压缩、无法定预算、无法解释成本异常。
> **定位**：Part I · Context（含成本/延迟定量）
> **关联缺陷**：D5（无计量、全量入窗）→ Part II 第 22 课
> **前置**：[第 05 课 · 推理引导与结构化输出](/ai/harness/05-reasoning-and-structured-output.md) ｜ **下一课**：[第 07 课 · 上下文装配](/ai/harness/07-context-assembly.md)

## 本课要回答的问题

第 05 课把输出侧收住了：CoT 之外还有软约束与硬约束两层，失败要回填配对消息并给重试上限。但那套管的是「怎么答」，没碰「看到什么」——`stage1()` 与 `stage2()` 每步把整个 `messages` 原样塞给 `complete()`（`mvp/harness-mvp.mjs:131`、`:185`），没有任何一行代码在发送前问过一句「现在多大」。本课接手的就是这笔账。

「感觉上下文有点长了」——这句话在工程上等于什么都没说。到底多长？这次请求贵了多少？预算还能撑几步？如果用户问「这个任务最多花多少钱」，你能不能当场算出量级？

本课的目标是把直觉升级为可计算：**量化一次请求的成本与风险**，从「感觉长」变成「能算出这个 step 花了多少、超没超预算」。同时解释一个反直觉现象：为什么把更多资料塞进窗口，表现反而下降。

## 本课的逻辑主线

1. **因为** context 是采样时进入模型的全部 token，不只是那段精心写的 prompt，**所以**只盯 system 会漏掉真正的增长源——上一轮 `list_files` 的输出。
2. **但**窗口变大不等于容量变大：n 个 token 有 n² 对注意力关系，加上训练分布偏短序列与位置编码插值有损，**所以**输入越长单个关系分到的权重越低，退化是梯度（context rot）而非硬悬崖。
3. **因此**目标从「能放多少放多少」变成预算 B 内的最小高信号子集，惩罚项里同时有 token 成本与注意力稀释——多放内容即使不花钱也要付注意力代价。
4. **但**要做这个取舍，代价得先变成数字：`step_cost` 里有三处易漏项（缓存读不免费、reasoning 按输出计价、多模态折视觉 token），**所以**CAP 不该拍成「10 步」，应由 `budget / 单步均价` 反推（第 03 课那个 `runawaySteps < 12` 正是反例）。
5. **所以**计量必须两条基线并存：`usage` 权威但滞后，`estimated` 即时但近似；压缩决策发生在请求**之前**，只能拿历史 `usage` 校准 `estimated`——而 MVP 一处计量都没有（`mvp/harness-mvp.mjs:131`、`:185`），D5 就是这两行的默认形状。

本课交付物：一套可算的 token 计量（`measure()` 的三段 breakdown）+「最小高信号集合」这条选择判据。

## 概念澄清

| 概念                          | 是什么                                        | 为什么需要它                      | 没有它会怎样                                   |
| --------------------------- | ------------------------------------------ | --------------------------- | ---------------------------------------- |
| **context 与 prompt**        | context 是采样时进入模型的全部 token；prompt 只是其中指令那部分 | 成本与退化由整个集合决定，只盯提示会漏掉真正的增长源  | 只改了 system 一句话，却被上一轮 `list_files` 输出撑爆窗口 |
| **注意力预算（attention budget）** | 注意力只能分配到 n² 对 token 关系上，窗口越长单个关系分到的权重越低    | 解释「给得越多越差」的机制，而不只是溢出才变差     | 以为窗口大就等于容量大，无节制塞料，性能下滑却查不出原因             |
| **context rot**             | 输入越长表现越不稳定的梯度退化，不是硬悬崖；中部信息最易被忽略            | 它是「最小高信号集合」这个目标的直接依据，压缩才有意义 | 把退化归成模型能力问题，继续加料，越加越差仍找不到归因              |
| **KV cache**                | 复用相同前缀已算好的键值；前缀逐字相同才命中，且命中仍要付费             | 让前缀稳定性有可量化收益，决定静态内容与动态内容各放哪 | 动态事实插在中间，整段退化为全价，每步白付 token 却看不见         |

- **依赖关系**：
  - 先定义 context 这个全集，注意力预算与 context rot 才有作用对象。
  - context rot 是现象层结论，注意力预算与训练分布偏差是它的成因。
  - KV cache 把结论落到工程排布：静态前缀在前、动态事实在后，四者共同支撑预算内的高信号子集。

## 核心原理

### 定义先行：context 不等于 prompt

主线第 1 条说增长源不在 prompt 里，这需要先把全集与子集分开。本节给出划分，并顺手指出 MVP 里真正把窗口撑大的是哪一行输出。

`context` = 采样时进入模型的**全部 token**，包含系统指令、工具定义与结果、检索内容、消息历史、记忆、当前输入。Prompt 工程只覆盖「怎么写指令」；上下文工程覆盖整个集合在**每个推理步**的构成。

这个区分很关键，因为成本与性能退化由整个集合决定，而不是由那段「精心写的提示」决定。你可能只改了 system 一句话，但真正把窗口撑爆的是上一轮 `list_files` 的输出。

| 组成           | 谁产生            | 是否随步数增长     |
| ------------ | -------------- | ----------- |
| 系统指令         | Prompt 层       | 否（理想情况下稳定）  |
| 工具定义与 schema | Harness        | 否（但每个工具都常驻） |
| 工具结果         | Context 回填     | 是，主要增长源     |
| 检索内容         | Context 装配     | 每步可能变化      |
| 消息历史         | Loop / Context | 是           |
| 当前输入         | 用户 / Loop      | 每步一次        |

### 注意力预算：为什么变长会变差

定义划出了全集，却没说明这个集合变大之后会发生什么。本节先给三条机制，再给一个结论：退化是梯度，不是悬崖——这个区别决定了后面所有阈值该怎么定。

1. Transformer 中每个 token 与其他所有 token 做注意力交互，n 个 token 有 **n² 对关系**；窗口变长，关系被摊薄；
2. 训练分布里短序列远比长序列常见，模型对跨全窗口依赖的经验与参数更少；
3. 位置编码插值让模型能吃下更长序列，但位置理解精度有损。

把注意力想成一间会议室：人越多，主持人越难照顾到每一句话，信号被摊薄。但要分清另一件事——「中部信息最容易被漏掉」不是摊薄的直接结果，而是位置偏差（首因/近因）的独立效应，由 _Lost in the Middle_ 实测确认。两者常同时出现，机制不同：一个来自 n² 关系被稀释，一个来自序列位置。窗口变大不是「容量变大所以更好」，而是**信号被更多噪声摊薄**。

结果是**性能梯度而非硬悬崖**：Chroma 2025-07 的 _Context Rot_ 报告在 18 个模型上测到「输入越长越不稳定」，并把这一现象命名为 context rot；Anthropic 2025-09 的文章沿用同一说法。更早的 _Lost in the Middle_（arXiv:2307.03172）则单独测到了位置偏差：中部信息更易被忽略。

```mermaid
flowchart LR
    A["窗口长度 n"] --> B["注意力关系 n²"]
    B --> C["单个关系分到的权重下降"]
    D["训练分布偏短序列"] --> C
    E["位置编码插值有损"] --> C
    C --> F["性能梯度下降：context rot"]
    F --> G["中部信息最易丢失"]
    F --> H["长程依赖更不可靠"]
```

### 工程结论：追求最小高信号集合

退化既然已经发生，剩下能做的就是决定放什么。本节把这件事写成一个带惩罚项的优化式，把「少放」从审美偏好变成可计算的取舍，对应主线第 3 条。

上下文是有限、边际收益递减的资源，目标是最小的**高信号** token 集合：

$$C_t^\* = \arg\max\_\{C \subseteq U_t,; |C| \le B} \text\{(期望任务收益)} - \lambda \cdot \text\{(token 成本 + 注意力稀释)}$$

公式有两层含义：不是「能放多少放多少」，而是「在预算 B 下选收益减成本最大的子集」；惩罚项里同时有 token 成本与注意力稀释，说明**多放内容即使不花钱也要付注意力代价**。

### 四类上下文病理

公式回答的是「该放多少」，没回答「放错了会怎么坏」。本节补上四种具体的塌法，它们的共同点是塞得越多越严重。

- **poisoning**：幻觉进入上下文并被反复引用，越滚越像事实。
- **distraction**：上下文压过训练所得，模型被眼前材料带偏。
- **confusion**：无关信息影响回答，模型把噪声当信号。
- **clash**：上下文内部互相矛盾，模型随机选一边。

这四类不是「窗口不够大」造成的，反而常因塞得太多而加剧。这个分类沿用 Chroma _Context Rot_ 报告（2025-07）的四种失效命名；它解释了为什么「把全部文档都给它」经常不如「检索三条最相关」。在原仓库里可以逐条对照：poisoning 对应第 21 课「摘要投毒」，confusion 对应第 07 课「检索噪声」。

### 成本模型：本课的可计算部分

病理说清了代价在哪，代价却还没有数字。本节把 `step_cost` 与 `latency` 写成公式，并把第 03 课的 CAP 从策略偏好改写成预算反推的结果——对应主线第 4 条。

```text
step_cost ≈ uncached_input_tokens × p_in
          + cached_input_tokens × p_cache_read
          + output_tokens × p_out
          + reasoning_tokens × p_out
latency   ≈ TTFT(input_len, cache_hit) + output_tokens / decode_rate
```

这里 `uncached_input` 与 `cached_input` 互斥，加总才是全部输入。三个容易漏的项：**缓存读比全价便宜但不免费**；**reasoning token 按输出计价**（第 01 课的 effort 直接进账单）；**多模态输入按视觉 token 折算**。

于是 CAP 不该是拍脑袋的「10 步」，而应从预算反推。反推时必须把刚列的三个易漏项带上，否则缓存命中率一高就会系统性高估可用步数：

```text
CAP_steps ≈ budget / (avg_uncached × p_in + avg_cached × p_cache_read
                      + avg_output × p_out + avg_reasoning × p_out)
```

这条反推公式把「成本」和「终止」连了起来：CAP 不是策略偏好，而是预算除以单步均价的结果。预算变了、单步均价变了、缓存命中率变了，CAP 就该跟着变。把 reasoning 与 cacheRead 从分母里删掉，就是最常见的算错账方式——它恰好也是本课开头说「三个易漏项」的原因。

### 两条计量基线必须并存

成本模型默认你能拿到全部价格与用量，实际上权威用量是滞后的。本节说明两条基线各自在哪个时点才有用，以及为什么缺一条就会算错账。

**计量数据来源**：`usage`（供应商回报，权威但滞后）与 `estimated`（本地估算，即时但近似）两条基线必须并存，因为触发压缩的决策发生在请求**之前**，拿不到本次 usage。

这解释了一个常见困惑：既然 `usage` 更准，为什么还要估算？因为决策时点不同。压缩发生在发请求之前，你只能拿历史 `usage` 校准 `estimated`，再用 `estimated` 做当下判断。

## 代码与实现

主线第 5 条要在两行调用点上被看见：`stage1()` 与 `stage2()` 都把 `messages` 原样全量塞进 `complete()`。这段代码验证的是 `len/4` 粗估能拆出 system / tools / messages 三段并反推步数上限；它没证明什么——没证明估算值接近真实 tokenizer，也没证明有了估算就能触发压缩。

MVP 在这课是**反面标本**：`stage1()` / `stage2()` 都把 `messages` 原样全量塞给 `complete()`，没有任何计量（`mvp/harness-mvp.mjs:131`、`:185`）。`stage2()` 的证据行写着「工具结果原样入窗：第 1 次 list_files 结果占用 38 字符，无溢出外置」——这个数字取的是 stage 2 结束时的工作区（此时已有 `report.txt`），首次工具输出本身是 29 字符；两个数字都不大，重点是**没有任何代码在发送前问过它多大**，而不是这次恰好很小。

这两处调用点说明 D5 不是「忘了写一个函数」，而是**主循环的默认形状就是全量入窗**：`messages` 只增不减，也没有任何代码在发送前问一句「现在多大」。

**手写补全**（贴进 `scratch-06.mjs`，不进 MVP 主干）：一个最小但可计算的计量器。

```js
const PRICE = { in: 1, cacheRead: 0.1, out: 4 };          // 相对单位，便于口算
const estimateTokens = (s) => Math.ceil(String(s).length / 4);
function measure(messages, system, tools) {
  const parts = [system, ...tools.map(t => JSON.stringify(t)),
                 ...messages.map(m => m.content ?? JSON.stringify(m.toolCalls ?? ''))];
  const input = parts.reduce((n,p) => n + estimateTokens(p), 0);
  return { input, estimated: true, breakdown: {
    system: estimateTokens(system),
    tools: tools.reduce((n,t)=>n+estimateTokens(JSON.stringify(t)),0),
    messages: input - estimateTokens(system) - tools.reduce((n,t)=>n+estimateTokens(JSON.stringify(t)),0),
  }};
}
const m = measure([{role:'user',content:'统计 .ts 文件'}], '你是研究助手。', [{name:'list_files'}]);
const capSteps = Math.floor(1000 / (m.input * PRICE.in + 80 * PRICE.out));
console.log(m, '→ CAP ≈', capSteps, '步');
```

这段代码做了三件事：用 `len/4` 粗估 token、把输入拆成 system/tools/messages 三段、用预算反推步数上限。它刻意返回 `estimated: true`，提醒你这个数字永远不是权威值。`capSteps` 则会随预算单调变化——这是验收时最容易验证的性质。

**前缀亲和**：把第 04 课的 `commonPrefix()` 接进来，就能给出「本步是否命中缓存前缀」的近似判据；静态头逐字稳定时 `cacheRead` 成立，动态事实插在中间时整段退化成全价 `in`。

## 权衡与失效模式

计量器一落地，误差与开销会同时出现：`len/4` 对中文、代码、JSON 偏差很大，而每步精确数一遍 token 本身就是一次 O(n) 扫描。本节把这两笔成本与 D5 的直接后果一起算清。

- **估算器的误差**：`len/4` 对中文、代码、JSON 偏差很大；生产要用供应商 tokenizer 或供应商回报的 `usage` 校准（Part II 第 22 课）。
- **估算的成本本身**：每步都精确数 token 会变成 O(n) 扫描，长会话里不可接受——需要增量或影子价格（shadow price）。
- **只有估算会误判**：流式输出、reasoning、视觉 token 都可能在请求前估不准；因此 `estimated` 与 `usage` 必须能对照，而不是二选一。
- **D5 的直接后果**：没有计量就无法触发压缩（[第 08 课](/ai/harness/08-compaction-and-isolation.md)）、无法回答「这个任务最多花多少钱」、成本异常时没有第一证据。

| 症状            | 归因                              |
| ------------- | ------------------------------- |
| 长会话突然变慢、变贵    | 全量入窗，无计量（D5）                    |
| 中文/代码场景估算偏差离谱 | `len/4` 不适配字符分布                 |
| 想压缩却不知何时触发    | 只有 `usage` 事后值，缺请求前 `estimated` |
| 预算超支才发现       | 无累计成本，无 CAP 反推                  |

## 四层定位

计量看起来只是 Context 内部的一个小工具，一动手就会发现它同时改四层。本节逐格对照，随后用一个阈值数字把这条传导链走一遍。

| 方向      | 内容                                       |
| ------- | ---------------------------------------- |
| Context | 计量决定何时压缩、保留多少、什么溢出外置                     |
| Prompt  | 前缀稳定性决定缓存读比例                             |
| Loop    | CAP 从预算反推；触发 `agent/pre-step` 的压力判据      |
| Harness | 计量器是基础设施，且要区分 `usage` / `estimated` 两个基线 |

**传导**：改压缩阈值看似 Context 改动，实际同时改 Prompt 前缀、Loop 的步数预算、Harness 的计量口径。这就是每课都要写「四层接口」的原因。

一个具体例子：把阈值从 80% 降到 60%，压缩更早发生 → 前缀更频繁变化 → 缓存命中率下降 → 单步成本结构改变 → 原本反推的 CAP 不再准确。一个数字牵动四层。

## 动手实验

```bash
cd /Users/cheeka/code/deepseek-harness/dsh-agent-course/mvp
node harness-mvp.mjs --stage 2 | grep '证据'
sed -n '128,143p' harness-mvp.mjs        # 看 messages 全量入窗
```

**你会看到什么**：证据行里会出现「工具结果原样入窗：第 1 次 list_files 结果占用 38 字符，无溢出外置」——注意这是讲义刻意加的**自述式证据**，不是 MVP 自己「知道问题在哪」。`sed` 段里能看到完整的 `messages` 被直接传入 `complete()`，没有任何截断、外置或计量调用。

**手写补全练习**：把 `scratch-06.mjs` 的 `measure()` 接到 `stage1()` 的副本上，每步打印 `input` 与累计成本，然后回答两个问题：

1. 第几步会超过 1000 单位预算？
2. 若把 system 换成含时间的动态串，`cacheRead` 从哪一步开始失效？

第一个问题的答案取决于工具返回体量，通常会在几次 `list_files` 之后突然跳变；第二个问题的答案是「第一步就失效」，因为前缀第一段每步都不同，之后全部退化为全价。两个问题合起来说明：**增长不是线性的，缓存也不是免费的**。

## 常见误区

- **误区**：「窗口够大就不用管 token」。性能退化是梯度，不是溢出才发生。
- **误区**：「缓存命中 = 免费」。缓存读有价，且前缀中间插入动态内容会让后续全部失效。
- **误区**：「有了 `usage` 就不需要估算」。压缩决策发生在请求前，拿不到本次 `usage`。
- **误区**：「CAP 拍一个 10 步就行」。CAP 应从预算与单步均价反推，否则既可能浪费也可能超支。

## 本课小结

回扣主线的五条：增长源不在 prompt 里（1）→ 退化是梯度不是悬崖（2）→ 目标是最小高信号子集（3）→ CAP 由预算反推（4）→ 双基线缺一不可（5）。

- context 是采样时进入模型的全部 token，不只 prompt（主线 1）。
- 注意力有 n² 关系与训练分布偏差，窗口变长导致梯度退化（context rot）（主线 2）。
- 目标是预算内的高信号子集，多放内容即使免费也要付注意力稀释代价（主线 3）。
- 成本模型含缓存读、reasoning、视觉 token 三个易漏项，CAP 由预算反推（主线 4）。
- `usage` 与 `estimated` 双基线并存，前者校准、后者决策（D5 的解法起点，主线 5）。

留下的缺口：计量只回答「现在多大」，没回答「下一次请求到底该装哪几样、静态与动态怎么分层、装不下往哪外置」——`measure()` 只给出总量，装配顺序还没人负责。

```mermaid
flowchart TB
    A["system + tools"] --> D["本次输入 token"]
    B["消息历史"] --> D
    C["工具结果 / 检索 / 记忆"] --> D
    D --> E{"是否有计量?"}
    E -->|"MVP：无（D5）"| F["全量入窗"]
    F --> G["成本上升 + 注意力稀释"]
    E -->|"补齐：estimated"| H["拆分 breakdown"]
    H --> I{"超阈值?"}
    I -->|"否"| J["发送请求"]
    I -->|"是"| K["压缩 / 外置 / 截断"]
    J --> L["usage 回填，校准估算"]
```

## 自测

**Q1**：写出 step_cost 公式，并指出三个容易漏的计价项。

<details><summary>参考答案</summary>

`step_cost ≈ input_tokens × p_in + cached_input_tokens × p_cache_read + output_tokens × p_out + reasoning_tokens × p_out`。三个易漏项：缓存读（便宜但不免费）、reasoning token（按输出计价）、多模态输入（按视觉 token 折算）。

</details>

**Q2**：`measure()` 返回的 `breakdown` 有什么结构性缺陷？如果要验证估算器准不准，应该拿什么对照？

<details><summary>参考答案</summary>

`breakdown.messages` 是用 `input` 减去 system 与 tools 得到的，因此「三段之和等于 total」是定义上的恒等式，不构成任何验证。真正要验的是**估算值 vs 供应商回报的 `usage`**：同一条请求跑一次真实模型，把 `estimated` 与 `usage.input_tokens` 相比，得到误差率；再按中文、代码、JSON 三种内容分别统计，才知道 `len/4` 在哪类材料上不可用。

</details>

**Q3**：为什么压缩触发只能用 `estimated` 基线？

<details><summary>参考答案</summary>

压缩决策发生在发送请求之前，而 `usage` 是供应商在请求完成后才回报的值，此时拿不到本次请求的用量。只能先用本地 `estimated` 判断是否接近阈值，再用历史 `usage` 校准估算偏差。

</details>

**Q4**：MVP 的 `--stage 2` 证据里哪一条直接证明 D5？

<details><summary>参考答案</summary>

「工具结果原样入窗：第 1 次 list_files 结果占用 38 字符，无溢出外置」这一条。它同时说明结果被完整塞进窗口、没有任何计量或外置机制，对应 D5 的「无计量、全量入窗」。

</details>

## 延伸阅读与下一课

- Anthropic, _Effective context engineering for AI agents_（2025-09）。
- Chroma, _Context Rot_（2025-07）。
- Liu et al., _Lost in the Middle_, arXiv:2307.03172。
- 源码：`mvp/harness-mvp.mjs:128-143`、`:131`、`:185`。

知道了上下文贵在哪，下一步是决定「这一轮到底该放哪些东西进去」。见[第 07 课 · 上下文装配](/ai/harness/07-context-assembly.md)。
