> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# 09 · 持久化、检查点与格式演进：状态到底是什么

> **一句话结论**：状态不是「当前那个消息数组」，而是「全部不可变事件的折叠结果」；数组只是某个时刻的一个投影。
>
> 定位：Part I · 四层位置：Context × Harness
> 关联缺陷：**D7：消息数组即状态、无 seq、无法合并**（→ P7）
> 前置：[第 08 课](/ai/harness/08-compaction-and-isolation.md) · 下一课：[第 10 课](/ai/harness/10-reliability-and-trust.md) · [课程总览](/ai/harness/index.md)

## 本课要回答的问题

第 08 课交付了 `surface = fold(log)` 这个分工，以及「摘要作为带 `covers` 的事件、log 一个字节不删」的正确压缩语义。它留下的缺口是形状问题：既然 log 必须留着，那「保留」在有一个数据模型之前只是一句口号——你无法用它做 fork，也无法在半年后把旧文件读回来。

上一课证明了「删掉历史」是灾难，但只说「要保留」还不够工程化：保留成什么形状？存在哪里？什么时候必须落盘？具体要能判定地回答三问：**「已提交」的边界在哪**（写到什么程度才算真的发生了）？**fork 与 resume 从哪一步开始**（分叉点和恢复点的锚是什么）？**格式升级时旧数据怎么办**（半年前的文件今天还能读吗）？

这三问的答案构成一个统一的数据模型，而不是三套各自补丁。

## 本课的逻辑主线

1. **因为**第 08 课已经确立 `surface = fold(log)`，**所以**「状态」不应该是某个时刻的数组，而是全部不可变事件的折叠结果；**但** MVP 的 `JSON.stringify(after)`（`harness-mvp.mjs:198-205`）把数组直接当状态覆盖写回，无 seq、无 append、无版本号，D7 就是这样长出来的。
2. **因为**从历史里要派生的东西有七种以上（surface、messages、fork、resume、遥测、审计、格式迁移），**所以** log 必须是唯一真相；各存一份必然漂移，出现「审计里有、送模里没有」这种无法归因的矛盾。
3. **因此**需要一条能写进代码评审的不变量收口：Model-visible means logged——任何进入窗口的新输入必须先成为事件，「请求可否重建」于是从主观判断变成能或不能的二值题。
4. **但**写进日志不等于已提交，还要定义屏障：一次完成的 flush 才算落盘、每 session 单写者、`assertContiguous` 拒绝序号空洞；三个 checkpoint 时机（模型请求前、顶层副作用前、下一步之前）全部 fail-closed。
5. **而**格式必然演进，**所以**迁移只做相邻单步 `vN → vN+1` 串成链，已提交 generation 永不改名删除；投影快照只能落后于日志，超前等于恢复后「看见没发生过的事」。

本课交付物：事件折叠的状态模型（`log` / `surface` / `messages`）+ 持久化屏障三条纪律 + 相邻单步迁移链，代码落在 `scratch-09.mjs` 的 `appendFileSync` + `seq` + `migrate1to2`。它交付的是「记录可信」，不涉及「谁被允许做」。

## 概念澄清

| 概念                    | 是什么                                  | 为什么需要它                             | 没有它会怎样                      |
| --------------------- | ------------------------------------ | ---------------------------------- | --------------------------- |
| **事件日志（append-only）** | 只追加、不可变、带单调 seq 的事件序列，是唯一真相          | 让 fork、resume、遥测、审计、迁移从同一份事实派生而不漂移 | 各存一份状态，出现「审计里有、送模里没有」       |
| **检查点（checkpoint）**   | 屏障触发的持久化点，flush 成功才算「已提交」；不含缓冲区里的写入  | 定义「写到什么程度才算真的发生了」                  | 重启后不知道模型被问过什么、文件为何被改        |
| **fork / resume**     | 都以 seq 为锚：fork 显式记分叉点，resume 重放到最后事件 | 多分支实验与断点续跑共用同一条时间线                 | 用数组复制冒充 fork，两个分支从哪一步分开无法回答 |
| **格式迁移**              | 只做相邻单步 vN → vN+1 串成链，读时升版、不改写原始事件    | 旧客户端、旧快照、备份都可能被引用，只能小步可重放地演进       | 升级后老会话读不出来，代码里到处猜字段         |

- **依赖关系**：事件日志是地基，checkpoint、fork/resume、迁移都是它的派生结果或锚点。
- **先判据后派生**：没有「已提交」的判据，快照就没有可落后的权威，一致性只能靠猜。
- **锚都是 seq**：fork 与 resume 共用同一个锚，缺了它两者分别退化为复制与猜测。
- **迁移挂在读取链**：任意旧世代在读取时折成当前形状，写侧一个字节都不动。

## 核心原理

### 事件溯源：唯一真相 + 多个投影

主线第 1、2 条要从一个公式开始：上一课只要求「保留 log」，但没说 log 与那些派生结果是什么关系。本节用 `fold` 把关系写死，后面的 checkpoint、fork、迁移才有地方挂。

```text
log     = [e1, e2, e3, ...]                  ← 唯一真相，只追加
surface = fold(log, projection)             ← 当前可见 surface
messages= derive(log)                       ← 送模历史（又一个投影）
```

`log` 是唯一真相，只追加、不可变。`surface` 和 `messages` 都是它的**派生结果**，各自用不同的折叠函数算出来。

为什么要这样？因为需要从历史里派生的东西太多了：fork、resume、转写、遥测、审计、压缩、格式迁移——七种以上的消费方。如果每一种都「自己存一份」，它们迟早漂移：审计记录里有的消息，送模历史里没有；遥测统计的步数与实际 step 不符。**各存各的，必然漂移**；从同一份事实派生，才可能永远一致。这就像会计：不保存「当前余额」，只保存流水；余额永远是流水求和的结果，任何一次差错都能追溯到具体一笔。

```mermaid
flowchart TD
    L["log（只追加，不可变，唯一真相）"]
    L --> S["surface = fold(log, projection)"]
    L --> M["messages = derive(log)"]
    L --> F["fork：以某 seq 为分叉点"]
    L --> R["resume：重放到最后事件"]
    L --> T["遥测 / 审计"]
    L --> G["格式迁移：vN → vN+1"]
    S --> U["模型可见集合"]
    M --> U
```

### 核心不变量：Model-visible means logged

主线第 3 条。log 与投影的分工定下来之后，还缺一条判据来防止有人绕过 log 直接往窗口里塞输入——这条不变量就是那道闸。

这是全课程最重要的一句话，原文如下：

> _Model-visible means logged. Every model request must be reconstructable from the log. New model-visible inputs require session events._

翻译成工程语言：任何进入窗口的新输入，都必须先成为事件。不存在「临时塞进去、不记录」的输入。这条不变量把上下文工程从**字符串管理**升级为**数据模型管理**：以前你关心「这个字符串拼得对不对」，现在你关心「这个输入有没有对应的事件类型」。判据从主观变成可断言——给一条请求，问「能不能从 log 重建」，答案只有能或不能。

第 08 课的 `scratch-08.mjs` 之所以成立，就是因为它遵守了这条不变量：摘要不是凭空出现的一句话，而是一条带 `covers` 的事件。

### 持久性屏障：什么时候算「已提交」

主线第 4 条。不变量保证了「进窗口的都被记」，没保证「记了的不会丢」——进程崩在写回中途，事件就没了。本节定义写到什么程度才算真的发生。

有了日志，还要定义「怎么算写成功」。三条纪律：

- **一次完成的 flush 才算屏障**。写进缓冲区不算，只有落盘返回成功才算。
- **每 session 单写者**。多个写者并发追加会破坏顺序与连续性。
- **追加批次必须连续**（`assertContiguous`）。序号出现空洞就说明丢了事件，必须报错而不是跳过。

接着是**语义 checkpoint 的三个时机**：

1. **模型请求前**（否则「问了但没记」——重启后不知道模型被问过什么）；
2. **顶层工具副作用前**（否则「改了文件但没记下意图」——留下无法解释的副作用）；
3. **下一步之前**（否则恢复后状态不连续，可能重复执行或跳过）。

这三个点全部 **fail-closed**：落盘失败就不继续。代价是延迟（每次都要等 fsync 级别的确认），收益是**崩溃后不会留下无法解释的副作用**。用类比说：这相当于数据库的 WAL（预写日志）——先记「我要做什么」，再真的去做；区别只在于 Agent 的「事务」边界是「一步」。

### 版本演进：相邻单步迁移

主线第 5 条的前半。屏障解决的是「当下不丢」，没解决「半年后老文件还读得出」；本节给出迁移的唯一合法形状。

格式必然演化。规则只有两条，但都很硬：

- 迁移只做**相邻单步** `vN → vN+1`，多个迁移串成链；
- 已提交的 generation **永不改名、永不删除**。

为什么不做「一步到位」的 v1 → v5 大迁移？两个理由：

1. **任何历史版本都可能被引用**——旧客户端、旧快照、备份文件。你无法确认「没人还在读 v1」。
2. **单步迁移可独立测试、可组合、可回滚**。v1→v2 是一个小函数，v2→v3 是另一个；链起来就是任意跨度，坏了能定位到具体一跳。

这和 Git 的提交链、数据库的 migration 文件是同一个思路：小步、单向、可重放。

### 投影快照：只能落后，不能超前

主线第 5 条的后半。迁移管数据的形状，快照管重放的速度，两者都必须服从「log 仍权威」这一条。

日志全量重放会越来越慢，所以需要快照。快照的定义要精确：**从已提交事件折叠出的当前值 + 「反映到的最后事件 seq」**。关键约束：**日志仍权威；checkpoint 只会落后、绝不会超前，落后部分靠重放补齐**。

为什么不能超前？如果快照比日志新，意味着快照里包含了「日志中不存在的事实」。恢复后系统会「看见没发生过的事」——这是最难查的一类 bug，因为它无法通过重放复现。

## 代码与实现

主线第 1 条需要一个能逐行对上的反面样本，主线第 4、5 条需要一段正面对照。这一节先看 MVP 的覆盖写回能推出哪四个答不出的问题，再看 `scratch-09.mjs` 怎么把 append、seq 与迁移补上。

`mvp/harness-mvp.mjs:198-205` 的全部持久化就是一行覆盖写回：

```text
const sessionJson = JSON.stringify(after);   // 没有 seq、没有 append、没有版本号
const forkA = clone(after), forkB = clone(after);
```

它无法回答四个问题，每一个都对应一个真实场景：

1. **这次写回之前是什么？**——事故复盘要对比前后状态，没有历史。
2. **两个 fork 的共同祖先是哪一步？**——多分支实验要合并结论，没有锚点。
3. **崩溃在写回中途怎么办？**——撕裂写，文件既不是旧状态也不是新状态。
4. **半年后加了一个字段，旧文件怎么读？**——没有版本号，只能到处猜。

**手写补全**（`scratch-09.mjs`）：JSONL 追加 + seq + 版本号 + 单步迁移。

```js
import { appendFileSync, readFileSync } from 'node:fs';
const FILE = '/tmp/session-course.jsonl';
const VERSION = 2;
let seq = 0; const nextSeq = () => ++seq;
const append = (e) => appendFileSync(FILE, JSON.stringify({ v: VERSION, seq: nextSeq(), ...e }) + '\n');

// 相邻单步迁移：v1 的 {text} → v2 的 {content, trust}（返回新对象，不改写原始事件）
const migrate1to2 = (e) => e.v === 1 ? { ...e, v: 2, content: e.text, trust: 'user' } : e;
const readAll = () => readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean)
                        .map(JSON.parse).map(migrate1to2);
```

逐段解读：

- `appendFileSync` 是关键选择：**追加**而不是覆盖。只有 append 才能让「压缩前版本」继续存在。这行代码和第 08 课的 `append` 是同一个设计的两面。
- 每条记录都带 `v` 与 `seq`。`v` 供迁移链识别，`seq` 供连续性校验与 fork 锚定。
- `migrate1to2` 用展开运算返回**新对象**，注释特意强调「不改写原始事件」。原始事件的不可变性是迁移安全的前提：迁移可以反复执行，不会产生副作用累积。
- `readAll` 把「读取」定义为「解析 + 迁移」的流水线。读入即升版，内存里永远是当前版本。

注意这段代码的诚实之处——它没有实现 `assertContiguous`、没有 torn tail 处理、没有 generation 管理。它是**形状**的演示，不是完整实现。补全练习正是让你补上这些缺口。它也没证明「有 seq 就不会丢事件」：连续性此刻只是字段存在，不是被强制，两个进程同时追加仍会把顺序打乱。

## 权衡与失效模式

主线 1–5 每条都有一个更便宜的替代做法，也每条都要为该做法付一笔固定代价。这一节把两边的账并排放，顺带说明「覆盖写回」在什么范围内其实够用。

**覆盖写回的好处**要承认：实现一行、文件小、读起来直观。单用户短会话（比如一次十分钟的问答）确实够用。问题出在「把它当成通用方案」。四类失效：

- **撕裂写（torn write）**：进程在写一半时崩溃，文件既不是旧状态也不是新状态。这是覆盖写的固有风险，只有 append-only + 世代发布才能避免。
- **格式漂移**：没有版本号时，新旧字段只能靠 `if (e.text ?? e.content)` 到处猜。这种判断会散落到全代码，最后没人知道哪个字段才是真的。
- **快照超前风险**：如果允许快照比日志新，恢复后会「看见没发生过的事」。
- **单写者缺失**：两个进程同时追加，seq 交错，连续性断言失效，日志的因果序被破坏。

症状到归因：

| 症状             | 归因                |
| -------------- | ----------------- |
| 崩溃后文件无法解析      | 撕裂写，无 append-only |
| 升级后老会话读不出来     | 无版本号 / 无迁移链       |
| 恢复后出现了「没做过的操作」 | 快照超前于日志           |
| 遥测步数与实际不符      | 多份状态各自存储，漂移       |

## 四层定位

主线 3 决定了 Context 格的形状，主线 4 的 checkpoint 时机决定了 Loop 格的恢复点，主线 5 的迁移链落在 Harness 格。最后一行还藏着一条容易被忽略的判据，它是 Prompt 格唯一的入口。

| 方向      | 内容                               |
| ------- | -------------------------------- |
| Context | 投影决定模型可见内容                       |
| Loop    | checkpoint 时机决定恢复后从哪个 step 继续    |
| Harness | 持久化后端、单写者、迁移链、fail-closed 都属基础设施 |
| Prompt  | 格式变化不应影响送模文本（迁移的正确性判据）           |

最后一行值得强调：**格式迁移的正确性判据是「送模文本不变」**。如果你的 v1→v2 迁移改变了模型看到的内容，那它不是格式迁移，而是语义变更——应该作为显式事件记录，而不是藏在迁移函数里。

```mermaid
sequenceDiagram
    participant L as Loop
    participant H as Harness（日志）
    participant M as Model
    L->>H: checkpoint（请求前）flush 成功？
    H-->>L: 是，继续
    L->>M: 发起请求
    M-->>L: 决策：调用写工具
    L->>H: checkpoint（副作用前）flush 成功？
    H-->>L: 是，执行工具
    L->>H: 追加 tool/result
    Note over L,H: 任一次 flush 失败 → fail-closed 停止
```

## 动手实验

```bash
cd /Users/cheeka/code/deepseek-harness/dsh-agent-course/mvp
node harness-mvp.mjs --stage 2 | grep 'session.json'
sed -n '198,206p' harness-mvp.mjs     # 覆盖写回 + 两个独立 fork
node harness-mvp.mjs --json | python3 -c \
  "import json,sys; s=json.load(sys.stdin)[2]; print('\n'.join(s['evidence']))"
```

**你会看到什么**：第一条命令打印出「session.json 长度=279 字节，压缩前版本已丢失」，第三条命令把 stage 2 的全部证据逐条列出。第二条命令打开的源码里，你能看到 `JSON.stringify(after)` 与两个 `clone` 并排——「覆盖写回」和「复制式 fork」其实是同一个数据模型的两种症状。

**手写补全练习**：下面的脚本把「迁移」与「撕裂写」两件事一次验证完——它造一条 v1 事件混进 v2 日志，再故意把最后一行截断：

```js
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const FILE = '/tmp/session-course.jsonl';
writeFileSync(FILE, '');
appendFileSync(FILE, JSON.stringify({ v: 1, seq: 1, text: '统计 .ts 文件' }) + '\n');
appendFileSync(FILE, JSON.stringify({ v: 2, seq: 2, content: '改用 JSON', trust: 'user' }) + '\n');
appendFileSync(FILE, '{"v":2,"seq":3,"content":"被截');        // 模拟写到一半崩溃

const migrate = (e) => (e.v === 1 ? { ...e, v: 2, content: e.text, trust: 'user' } : e);
const readAll = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean)
  .flatMap((line) => { try { return [migrate(JSON.parse(line))]; } catch { return []; } });

const events = readAll(FILE);
console.log('可恢复事件数:', events.length, 'seq:', events.map((e) => e.seq));
console.log('全部有 content/trust:', events.every((e) => 'content' in e && 'trust' in e));
```

预期输出：

```text
可恢复事件数: 2 seq: [ 1, 2 ]
全部有 content/trust: true
```

两个落点都在这几行里：**迁移是读时升版**（`migrate` 派生新对象，原事件不动），**恢复容忍最后一行不完整**（`try/catch` 跳过 torn tail，前两条仍然可读）。反例也很清楚：把读取写成 `JSON.parse(整个文件)` 或「写时改历史」，一次断电就毁掉整条会话。

## 常见误区

- **「快照就是为了不用日志」**。快照是加速手段，权威永远是日志。删掉日志只留快照，等于放弃了可重建与可迁移。
- **「加个 version 字段就够了」**。还需要迁移链、拒读未知必需事件、generation 不改名。版本号只是入口，不是方案。
- **「迁移就是把旧数据改一遍」**。迁移应该是读时派生新对象，原始事件保持不可变，这样迁移才能重复执行、可回滚。
- **「一条会话一个文件，随便写」**。单写者与连续性断言是日志可信的前提，缺了它们，seq 只是装饰。

## 本课小结

1. 事件溯源：`log` 唯一真相，`surface`/`messages` 都是折叠出的投影（主线 1、2）。
2. 核心不变量：**模型可见必已记录**，每个请求必须能从日志重建（主线 3）。
3. 持久化屏障 = 完成的 flush + 单写者 + 连续 seq；三个 checkpoint 时机全部 fail-closed（主线 4）。
4. 迁移只做相邻单步，generation 永不改名/删除；快照只能落后（主线 5）。
5. MVP 的 `JSON.stringify` 覆盖写回，至少留下四个无法回答的问题（主线 1）。

留下的缺口：日志可以让每一次写入都「有据可查」，但它只是在记录，不参与决策——一条越权写入在日志里同样是一条格式完美的记录。第 10 课要回答的是「谁允许它发生」，以及两个策略冲突时谁赢（D8）。

| 能力        | 消息数组覆盖写 | 事件日志         |
| --------- | ------- | ------------ |
| 压缩前可重建    | 否       | 是            |
| fork 可找祖先 | 否       | 是（seq）       |
| 崩溃可恢复     | 撕裂写风险   | 跳到 torn tail |
| 格式演进      | 到处猜字段   | 单步迁移链        |

## 自测

**1. 为什么 fork / resume / 遥测 / 审计都要从同一份日志派生？**

<details><summary>参考答案</summary>

因为它们描述的是同一段事实的不同视角。各存一份会因写入时机、崩溃、版本差异而漂移，导致「审计里有、送模里没有」这类矛盾。同一份日志派生保证永远一致，且任一派生逻辑可独立演进。

</details>

**2. 三个 checkpoint 时机分别防止哪种「无法解释」？**

<details><summary>参考答案</summary>

请求前：防止「问了但没记」，重启后不知道模型被问过什么；副作用前：防止「改了文件但没记下意图」，留下无法解释的写入；下一步之前：防止恢复后状态不连续，导致重复或跳过执行。

</details>

**3. 为什么迁移只做相邻单步，而不是一步到位？**

<details><summary>参考答案</summary>

一是任何历史版本都可能被旧客户端、旧快照、备份引用，无法确认可以跳过；二是单步迁移可独立测试、可组合成任意跨度、坏了能定位到具体一跳并回滚。

</details>

**4. 快照为什么必须「只能落后、不能超前」？**

<details><summary>参考答案</summary>

快照超前意味着包含了日志中不存在的事实，恢复后系统会「看见没发生过的事」，且无法通过重放复现或纠正。落后则是安全的，重放补齐即可。

</details>

**5. 迁移的正确性判据为什么是「送模文本不变」？**

<details><summary>参考答案</summary>

格式迁移只应改变数据的表示（字段名、结构），不应改变语义。若迁移后模型看到的内容变了，那是一次语义变更，必须作为显式事件记录，否则不可审计。

</details>

## 延伸阅读与下一课

- Martin Fowler, _Event Sourcing_——本课数据模型的经典表述。
- Part II 第 21 课将精读 `packages/core/session/src/types.ts` 的 `SESSION_FORMAT_VERSION` 与 `packages/session/session-format-v0-to-v1/` 的相邻单步迁移链；并看 `SessionEvent` 单一真相如何派生 fork/resume/遥测/迁移，以及 `ignorable` 兼容性契约——未知且必需的未知事件必须**拒读**，不能静默跳过。
- 下一课 [第 10 课 · 可靠性与信任边界](/ai/harness/10-reliability-and-trust.md)：记录得再完整，如果权限检查能被后续 handler 洗掉，日志里只会留下一条「越权但合规」的记录。
