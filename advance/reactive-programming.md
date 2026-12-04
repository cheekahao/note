> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# 响应式编程与背压

> 面向：前端 / JVM 开发者，重点是**背压（backpressure）**——响应式体系里最容易被忽略、也最容易导致线上事故的部分。
> 概念笔记，不绑定具体项目；示例以 Reactor / RxJS / Kotlin Flow / Web Streams 为主。

响应式编程 = 用**异步数据流**和**变化传播**来建模程序：值从上游流向下游，中间用操作符加工。

**背压只解决一个问题：下游处理不过来时，如何让上游慢下来。**

没有背压 → 队列无界增长 → 延迟上升 → 内存耗尽 → OOM。
有背压 → 下游用「信用额度」反向告诉上游「我还能收多少」，上游按额度生产。

两个心智模型：

- **信用制（Reactive Streams）**：显式拉模型，`request(n)` 是硬契约，最严格。
- **挂起制 / 水位制（Kotlin Flow、Node Stream、Web Streams）**：靠 `emit` 挂起或 `drain` 信号隐式反压，语义各不相同，最容易误用。

判断要不要管背压，只问一句：**生产速率是否可能长期高于消费速率**。会，就必须显式选一个溢出策略；不会（数据源天然有界且很小），才有资格用默认无界缓冲。

## 1. 响应式编程是什么

### 1.1 两个关键词

- **数据流（stream）**：随时间连续产生的值序列。按钮点击、行情推送、HTTP 分块响应、传感器读数都可以是流。
- **变化传播（propagation of change）**：值一旦产生，自动沿依赖链向下游传递，无需命令式地一步步调用。

```mermaid
flowchart LR
    S["数据源<br/>点击 / 行情 / 文件"] --> M["map / filter<br/>加工"]
    M --> B["buffer / debounce<br/>流控"]
    B --> C["subscribe<br/>消费"]
```

### 1.2 与命令式 / 函数式的区别

| 范式  | 关注点           | 数据节奏         |
| --- | ------------- | ------------ |
| 命令式 | 一步一步怎么做（控制流）  | 同步、拉取为主      |
| 函数式 | 对集合做什么变换（一次性） | 拉取、有限集合      |
| 响应式 | 数据来了怎么响应（数据流） | 推送为主，异步、可能无限 |

### 1.3 推模型 vs 拉模型

这是理解背压的分水岭。

| 模型      | 谁决定节奏 | 例子                                    | 天然背压     |
| ------- | ----- | ------------------------------------- | -------- |
| 拉（pull） | 消费者   | `Iterator`、同步集合、SQL 游标、Kafka `poll()` | 有：不取就不产  |
| 推（push） | 生产者   | DOM 事件、定时器、Observable、回调              | 无：生产者只管发 |

响应式系统大多是**异步推模型**——这正是背压问题的根源。所谓「响应式 = 异步 + 背压」，本质是在推模型上人为补回拉模型的流量控制：**在推和拉之间插一个有界队列，用队列的剩余空间当作反向信号**。这个队列的容量，就是你后面所有取舍的起点。

## 2. 核心抽象：Reactive Streams 规范

Reactive Streams 是 JVM 生态的跨实现互操作规范（Java 9 起收录为 `java.util.concurrent.Flow`，四个接口一一对应）。它不规定实现，只规定接口语义，外加一套 TCK 用来验证实现是否守约。

| 接口               | 职责                                                           |
| ---------------- | ------------------------------------------------------------ |
| `Publisher<T>`   | 数据源，`subscribe(Subscriber)`                                  |
| `Subscriber<T>`  | 消费者，四个回调：`onSubscribe` / `onNext` / `onError` / `onComplete` |
| `Subscription`   | 订阅凭据，桥梁：`request(n)` / `cancel()`                            |
| `Processor<T,R>` | 既是 Subscriber 又是 Publisher，即操作符节点                            |

规范里的背压契约（违约会被 TCK 判失败，线上表现为 `MissingBackpressureException` 或数据错乱）：

1. `onSubscribe` 必须是第一个信号，`request` 只能在其中或之后调用。
2. Publisher 发出的元素数**不得超过**下游累计请求的额度。
3. `request(n)` 的 `n` 必须为正数，传 `0` 或负数属违约。
4. `onError` 与 `onComplete` 互斥且终止流，此后不得再发信号。
5. `cancel()` 之后 Publisher 必须尽快停止发送。

```mermaid
sequenceDiagram
    participant P as Publisher
    participant S as Subscriber
    S->>P: subscribe()
    P->>S: onSubscribe(Subscription)
    S->>P: request(2)
    P->>S: onNext(a)
    P->>S: onNext(b)
    Note over P: 额度=0，即使有数据也停下
    S->>P: request(1)
    P->>S: onNext(c)
    P->>S: onComplete()
```

把 `request(n)` 理解成**充值信用额度**就通了：Subscriber 先充 2 个信用，Publisher 发完 2 个必须停；处理完再充 1 个，才能继续。任何一方违约（超发或拒收）都会破坏整条链路。

### 2.1 冷流 vs 热流

|       | 冷流（cold）                       | 热流（hot）                      |
| ----- | ------------------------------ | ---------------------------- |
| 何时生产  | 订阅时才开始                         | 创建即运行                        |
| 订阅者关系 | 每个订阅者独立一份数据                    | 共享同一份广播                      |
| 例子    | `Flux.range`、HTTP 请求、`flow {}` | `Subject`、`StateFlow`、DOM 事件 |
| 背压难度  | 容易（可逐订阅者控制）                    | 难（多订阅者速度不同，通常只能丢弃）           |

冷流的背压是「每个订阅者一根管子」，可以精确控制；热流是「一根管子接多个水龙头」，最慢的订阅者无法让源慢下来，只能选丢弃策略。**很多背压方案只在冷流上成立**，这是热流场景频繁翻车的原因。

## 3. 背压（重点）

### 3.1 定义与成因

**背压 = 下游向上游施加的反向压力，使生产速率匹配消费速率。**

成因很简单：生产者与消费者速度不匹配，且中间缓冲有上限。

- 稳态下：`生产速率 > 消费速率` 时，积压量按差值线性增长。
- 队列无界时，积压最终耗尽内存；有界时，必然要在「阻塞 / 丢弃 / 报错」之间选一个。
- 延迟会连带放大：Little's Law `队列中数量 = 到达率 × 平均等待时间`，积压越久，端到端延迟越高。

阻塞式编程里这个问题被线程隐式解决了（消费者慢，生产者线程被阻塞），代价是占用线程。响应式把选择权交给开发者，代价是**你必须显式做决策**。

> 很多「响应式服务内存暴涨」的事故，根因不是响应式本身，而是用了默认无界 `buffer()` 却没设上限——契约缺失，不是机制失效。

### 3.2 三种实现路线

```mermaid
flowchart TB
    BP["背压"]
    BP --> C["信用制<br/>request(n) 显式额度"]
    BP --> H["挂起制<br/>emit 挂起"]
    BP --> W["水位制<br/>highWaterMark"]
    C --> C1["Reactor / RxJava"]
    H --> H1["Kotlin Flow"]
    W --> W1["Node / Web Streams"]
```

**A. 信用制（显式请求）**：下游 `request(n)`，上游按额度发。Reactive Streams、Reactor、RxJava `Flowable`。
**B. 挂起制（协作式）**：`emit()` 是挂起函数，下游忙时上游自动挂起。Kotlin Flow。
**C. 水位制（信号式）**：缓冲区到水位线就返回 `false` / `desiredSize <= 0`，上游暂停，排空后 `drain` 恢复。Node.js Stream、Web Streams。

三者要解决的问题相同，差别在**违约成本**：信用制违约会报错，挂起制几乎不可能违约，水位制违约时数据会静默丢失。

### 3.3 溢出策略：必须做出的选择

当生产者无视额度、或消费者持续跟不上，缓冲满了怎么办？这是每个响应式开发者都要回答的问题。

| 策略                               | 行为          | 数据完整性     | 内存 | 延迟    | 适用场景                 |
| -------------------------------- | ----------- | --------- | -- | ----- | -------------------- |
| **Buffer（有界）**                   | 排队，满则触发上限策略 | 上限内完整     | 中高 | 增加    | 短时突发、数据不可丢           |
| **Buffer（无界）**                   | 无限排队        | 完整        | 高危 | 持续恶化  | 仅用于已知有界的小源           |
| **Drop**                         | 丢弃新到的数据     | 有损        | 低  | 低     | 监控指标、日志采样            |
| **Latest / Conflate**            | 只保留最新的，旧值丢弃 | 有损        | 最低 | 低     | UI 状态、配置推送、仪表盘       |
| **Error**                        | 溢出即抛异常终止流   | 明确失败，不静默丢 | 可控 | 可控    | 强一致业务，宁停勿错           |
| **Block / 挂起**                   | 生产者等待直到有名额  | 完整        | 低  | 反压到上游 | 可阻塞的生产者（协程、文件读取）     |
| **Throttle / Debounce / Sample** | 按时间降频       | 有损        | 低  | 低     | 高频用户事件（点击、输入、resize） |

选择决策树：

```mermaid
flowchart TD
    Q1["这个数据能丢吗？"] -->|不能| Q2["能容忍短时积压吗？"]
    Q1 -->|能| Q3["只关心最新值吗？"]
    Q2 -->|能| BUFFER["有界 buffer<br/>设上限 + 溢出策略"]
    Q2 -->|不能| ERR["Error / 挂起<br/>宁停勿错"]
    Q3 -->|是| LATEST["Latest / Conflate<br/>保留最新"]
    Q3 -->|否| DROP["Drop<br/>丢新到"]
```

三句话记忆法：

- **不能丢 → buffer 或 error**（一定要设上限）。
- **能丢且只要最新 → latest / conflate**。
- **高频事件源 → 先 throttle / debounce 降频**，别把背压问题留给下游。

### 3.4 各实现的背压机制对比

| 框架 / API             | 背压支持           | 机制                                                            | 典型 API / 行为                                              |
| -------------------- | -------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| Reactive Streams（规范） | 原生、核心          | 信用制 `request(n)`                                              | `Publisher` / `Subscription`                             |
| Reactor（Flux/Mono）   | 原生             | 信用制，prefetch 默认 256                                           | `onBackpressureBuffer/Drop/Latest/Error`、`limitRate`     |
| Spring WebFlux       | 原生（复用 Reactor） | 信用制                                                           | 控制器返回 `Flux<T>` 时由 Reactor Netty 按下游 request 写出          |
| RxJava 2/3（Flowable） | 原生             | 信用制                                                           | `Flowable` 支持；`Observable` **不支持**                       |
| RxJS（Observable）     | **无原生背压**      | 纯 push，靠操作符做流控                                                | `throttleTime` / `debounceTime` / `buffer` / `takeUntil` |
| Kotlin Flow          | 原生、协作式         | `emit` 挂起，天然无损                                                | `buffer` / `conflate` / `collectLatest`                  |
| Node.js Stream       | 原生             | 水位 `highWaterMark`（字节流默认 16KB），`write()` 返回 `false` + `drain` | `pause()` / `resume()` / `pipe()`                        |
| Web Streams API      | 原生             | `desiredSize` + `pull`，`highWaterMark`                        | `ReadableStream` / `pipeThrough`                         |
| Kafka 消费者            | 原生（拉取式）        | 消费者主动 `poll`                                                  | `max.poll.records`                                       |

几个容易踩的坑：

- **RxJS 没有 Reactive Streams 意义上的背压**。它是纯 push，操作符只能「降频 / 缓冲 / 丢弃」，无法让 DOM 事件源慢下来。高频事件必须在源头处理。
- **RxJava 的 `Observable` 不支持背压**，只有 `Flowable` 支持。用错类型会在溢出时抛 `MissingBackpressureException`。
- **Kotlin Flow 默认是无损的**：`emit` 直接挂起上游。加 `buffer()` 才引入缓冲；`conflate()` 只留最新；`collectLatest` 会取消前一个尚未完成的处理。
- **Web Streams 的 `desiredSize` 为 0 表示队列满**，为负表示超满；`pipeThrough` 中间环节的队列策略也要设小，否则背压在中间断掉。
- **`onBackpressureXxx` 只作用于它下游的溢出**，放到链尾等于没加：溢出早已在中间的 `publishOn` 队列里发生。

### 3.5 链路在哪里断：背压断点

**背压不会自动穿透整条链路，它只在有「有界队列 + 反向信号」的地方换手。** 一处断掉，上游就再也感知不到下游的慢。

```mermaid
flowchart LR
    SRC["事件源<br/>DOM / MQ / HTTP"] --> OP["操作符<br/>map / filter"]
    OP --> T["线程边界<br/>publishOn"] --> CO["消费者<br/>DB / UI"]
```

| 断点                                     | 为什么背压到不了下游                                                                       | 处理方式                                 |
| -------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------ |
| 线程边界（`publishOn` / `subscribeOn`）      | 两侧是不同线程，中间是有界队列（prefetch 默认 256）；队列满了上游才发现，表现为延迟或 `MissingBackpressureException` | 调小 prefetch，下游加 `limitRate`          |
| 有损操作符（`onBackpressureLatest` / `Drop`） | 到这里已经选择丢弃，上游仍按自己的节奏跑                                                             | 只在源无法减速时用，并显式接受丢失                    |
| 组合操作符（`flatMap` / `concatMap`）         | 只向上游要 `concurrency × prefetch`，内层 N 个订阅各自独立                                      | 收紧 `maxConcurrency` / `prefetch`     |
| 外部系统（Kafka / HTTP / DB 游标）             | 对端不懂 `request(n)`，各有各的拉取语义                                                       | 消费者侧限流：`max.poll.records`、分页、TCP 窗口  |
| DOM 事件 / WebSocket 发送队列                | 事件源无 request 概念；发送缓冲只有应用层能看到                                                     | 源头 throttle，或用 `bufferedAmount` 自行判断 |
| 冷热边界（热流多订阅者）                           | 最慢的订阅者无法让共享源慢下来                                                                  | 改用 `latest` / `conflate`，按广播语义选丢弃策略  |

实战结论：**排查背压问题先画链路，标出每个队列的位置和容量，再问「哪个队列先涨」**。第一个涨满的队列，就是断点。

### 3.6 代码示例

**Reactor —— 显式策略与额度控制**

```java
// 1) 源头有损降频：只保留最新，不让队列涨
Flux.interval(Duration.ofMillis(1))
    .onBackpressureLatest()
    .subscribe(v -> slowProcess(v));

// 2) 有界缓冲 + 显式溢出策略：宁可丢最旧，也不 OOM
Flux.interval(Duration.ofMillis(1))
    .onBackpressureBuffer(1_000, BufferOverflowStrategy.DROP_OLDEST)
    .subscribe(v -> slowProcess(v));

// 3) 按批续费：上游每批最多发 10 个，消费 75% 时再续费
Flux.range(1, 1_000_000)
    .limitRate(10)
    .subscribe(this::process);

// 4) 手动控制：初始 10 个，处理完一个再要一个
//    同步源上逐个 request 会形成递归调用，量级大时优先用上面的 limitRate
Flux.range(1, 1000)
    .subscribe(new BaseSubscriber<Integer>() {
        @Override
        protected void hookOnSubscribe(Subscription s) {
            request(10);
        }

        @Override
        protected void hookOnNext(Integer v) {
            process(v);
            request(1);
        }
    });
```

**RxJS —— 纯 push，只能降频**

```typescript
fromEvent(button, 'click').pipe(
  throttleTime(500),     // 每 500ms 最多一次
  debounceTime(200),     // 停止操作 200ms 后才发
).subscribe(handleClick);

// 缓冲成批：每 100ms 或满 10 条发一批
interval(10).pipe(bufferTime(100, null, 10)).subscribe(batch => handle(batch));
```

**Kotlin Flow —— 挂起式天然背压**

```kotlin
flow {
    while (true) {
        val event = source.next()
        emit(event)          // 下游忙时自动挂起，无损
    }
}
    .buffer(capacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)  // 需要并行时才加
    .collect { handle(it) }

// 只关心最新状态：丢弃中间值
sensorFlow().conflate().collectLatest { render(it) }
```

**Node.js Stream —— 水位与 drain**

```javascript
const readable = fs.createReadStream('big.txt');
const writable = fs.createWriteStream('out.txt');

readable.on('data', chunk => {
  if (!writable.write(chunk)) {  // false = 缓冲区超过 highWaterMark
    readable.pause();            // 暂停读取
    writable.once('drain', () => readable.resume());
  }
});

// 简单场景直接用 pipe()，Node 会自动处理背压
readable.pipe(writable);
```

**Web Streams —— desiredSize 与 pull**

```javascript
// pull 只在 desiredSize > 0 时被调用，队列满就自动停止拉取
const rs = new ReadableStream({
  async pull(controller) {
    const chunk = await fetchChunk();       // 慢生产者
    if (chunk === null) controller.close();
    else controller.enqueue(chunk);
  },
}, { highWaterMark: 4 });

await rs.pipeTo(writable);  // 背压沿管道自动传回 pull
```

## 4. 常用操作符速查

| 类别   | 操作符                                                      | 作用                        |
| ---- | -------------------------------------------------------- | ------------------------- |
| 变换   | `map` / `flatMap` / `switchMap` / `concatMap`            | 转换；平铺并发 / 取最新 / 保序        |
| 过滤   | `filter` / `take` / `takeWhile` / `distinctUntilChanged` | 筛选、截断、去重                  |
| 流控   | `throttleTime` / `debounceTime` / `sample` / `buffer`    | 降频、防抖、采样、批处理              |
| 背压   | `onBackpressureBuffer/Drop/Latest/Error` / `limitRate`   | 溢出策略与按批续费（Reactor/RxJava） |
| 组合   | `merge` / `zip` / `combineLatest` / `withLatestFrom`     | 多流合并                      |
| 容错   | `catchError` / `retry` / `onErrorResume`                 | 错误处理与重试                   |
| 调度   | `subscribeOn` / `observeOn` / `flowOn`                   | 切换执行线程与上下文                |
| 生命周期 | `takeUntil` / `finally` / `cancel`                       | 取消与清理                     |

`flatMap` vs `switchMap` vs `concatMap` 是高频考点：

- `flatMap`：并发多个内层流，谁先到发谁。
- `switchMap`：新值到达就取消旧的内层流（搜索联想）。
- `concatMap`：严格顺序，前一个完成才订阅下一个。

## 5. 实战建议

1. **默认不要无界 buffer**。任何 `buffer()` 都要带容量上限与溢出策略。
2. **源头降频优先**：高频事件（滚动、输入、点击）先 throttle/debounce，不要指望下游消化。
3. **明确数据语义**：能丢还是不能丢、要不要最新值——把决策写进代码注释，而不是依赖默认行为。
4. **prefetch 是隐式缓冲**。`flatMap`/`publishOn` 的 prefetch 越大吞吐越高，但内存与延迟也一起涨；慢消费者场景先调小，再用 `limitRate` 让上游按批续费。
5. **热流慎用有界缓冲**：多订阅者速度不一，通常 `latest` / `conflate` 更合适。
6. **监控积压指标**：队列长度、最老元素滞留时间，比 CPU/内存更早预警。
7. **pipeline 全链路策略对齐**：`pipeThrough` 每一段的队列策略都要设，否则背压在 weakest link 断裂。
8. **区分「响应式」与「并发」**：响应式解决异步编排与流控，不等价于 parallelism；`flowOn` / `subscribeOn` 才是线程切换。

## 6. 常见误区

- ❌ 「用了 RxJS 就有背压」→ 它只有操作符级流控，不能让事件源变慢。
- ❌ 「背压就是阻塞」→ 阻塞只是实现之一；信用制和挂起制都不占线程。
- ❌ 「buffer 越大越安全」→ 只是把 OOM 时间推后，同时抬高延迟。
- ❌ 「prefetch 调大能提升吞吐」→ 吞吐上升是真的，代价是内存和延迟，且慢消费者会把缓冲直接打满。
- ❌ 「`onBackpressureLatest` 随便放哪都生效」→ 它只管下游溢出；放在链尾，中间队列早就爆了。
- ❌ 「响应式一定更快」→ 操作符链有状态与调度开销，优势在资源可控和组合性，不是裸吞吐。
- ❌ 「热流和冷流背压一样处理」→ 冷流可逐订阅者控制，热流常需广播级丢弃策略。

## 7. 术语表

| 术语                | 含义                              |
| ----------------- | ------------------------------- |
| Backpressure      | 背压，下游反向控制上游速率的机制                |
| Credit / demand   | 信用 / 需求额度，`request(n)` 申请的数量    |
| Prefetch          | 预取，操作符提前请求的一批数量（Reactor 默认 256） |
| Cold / Hot stream | 冷流（订阅才生产）/ 热流（创建即广播）            |
| Conflate          | 合并，只保留最新值丢弃中间值                  |
| highWaterMark     | 水位线，缓冲区触发背压信号的空间阈值              |
| Operator          | 操作符，流之间的变换节点                    |
| Subscription      | 订阅凭据，承载 request/cancel          |
| Marble diagram    | 弹珠图，用时间轴可视化流行为的测试/文档工具          |

## 自测

**1. 一个 `Flux.interval` 被 `publishOn` 接到很慢的消费者上，为什么运行一段时间后会抛 `MissingBackpressureException`？**

`interval` 是时间驱动的热源，不响应 `request(n)`；`publishOn` 跨线程时带一个容量 256 的有界队列。消费者长期跟不上时队列写满，就以上述异常终止。修法是换成有背压的源，或在 `publishOn` 之前加显式溢出策略。

**2. RxJS 的 `fromEvent` 加上 `observeOn` 能不能获得背压？**

不能。RxJS 没有背压协议，`observeOn` 只是换调度器并引入异步队列，没有 `request(n)` 让事件源减速。高频事件只能在源头用 `throttleTime` / `debounceTime` / `sample` 降频。

**3. 有人说「我用了 `buffer(1000)`，所以有背压」。这句话哪里有问题？**

背压是「下游让上游减速」，`buffer(1000)` 是「给上游一个 1000 格的池子」。池子满了必须回答「怎么办」（丢弃 / 报错 / 阻塞），没有这一层决策就只是把 OOM 推后；而不带参数的 `buffer()` 连池子边界都没有。

## 参考

- Reactive Streams 规范与 TCK：[https://www.reactive-streams.org/](https://www.reactive-streams.org/)
- Project Reactor 参考文档：[https://projectreactor.io/docs/core/release/reference/](https://projectreactor.io/docs/core/release/reference/)
- RxJS 官方文档：[https://rxjs.dev/](https://rxjs.dev/)
- Kotlin Flow 文档：[https://kotlinlang.org/docs/flow.html](https://kotlinlang.org/docs/flow.html)
- MDN Streams API：[https://developer.mozilla.org/en-US/docs/Web/API/Streams_API](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API)
- Node.js Stream 文档：[https://nodejs.org/api/stream.html](https://nodejs.org/api/stream.html)
