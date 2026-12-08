# 14 · Plugin = Service / Context = 服务仓库

> **一句话结论**：插件不是「在某处被 import 的模块」，而是向共享 context 贡献服务的对象；工具只认 `ctx.tools` 这个稳定 key，执行世界退化成可替换的 Provider。
>
> **对照缺陷：P1（策略焊死）、P5（工具耦合执行世界）**。
>
> **本课修的是哪个 MVP 缺陷**：主修 P5——MVP 的 `runTool()` 用 `switch (call.name)` 直接调本地 `vfs`，「工具」与「执行世界」是同一个函数；顺带为 P1 铺垫，把焊死在 `stage1()` 里的五个职责拆成可独立替换的服务。
>
> **前置**：[13 · 从问题清单到 Cordis](/ai/harness/13-from-problems-to-cordis)｜**总览**：[`/ai/harness/`](/ai/harness/)｜**下一课**：[15 · `inject` 依赖门控](/ai/harness/15-inject-dependency-gating)

## 本课要回答的问题

稳定 key 是依赖声明和事件挂载的前提，但只有概念映射还没有注册实现。服务仓库把执行世界从工具函数里剥离成按 key 查找的 Provider，让「换一个远程沙箱」变成作用域内的替换；`stage1()` 焊死的职责也才能拆成可独立替换的服务。

MVP 的 `runTool()` 用 `switch (call.name)` 分发，每个分支直接对本地 `vfs` 调 `read` / `write` / `list`。它跑得很好，直到你想做三件事中的任何一件：

1. 把本地 `vfs` 换成远程沙箱；
2. 给 subagent 一个只读的、隔离的文件视图；
3. 在测试里注入一个内存文件系统。

严格说，MVP 的 `vfs` 已经是 `runTool(call, vfs)` 的参数，测试可以传入内存对象，并非只能使用 `makeVfs()`。但调用方必须知道并传递这个具体对象，三个分支也直接依赖它的方法；没有稳定服务地址、作用域覆盖和统一生命周期。因此，做上述三件事仍要改调用链或分发逻辑，而不是在某个作用域替换 Provider。

所以本课的问题是：**要让“换个远程沙箱”或“给子代理一个只读视图”变成作用域内的一次服务替换，最低需要什么结构？**

`--stage 4` 现在输出 `runTool() 内有 3 处直接 vfs 调用`。这个数字只说明分发函数的耦合点，不表示三个工具各自 `import fs`，也不表示完全不能注入假对象。

## 概念澄清

| 概念 | 是什么 | 为什么需要它 | 没有它会怎样 |
|---|---|---|---|
| **Plugin = Service** | 向共享 context 贡献服务、监听器、提示段的对象；构造即注册，随所属 fiber 卸载 | 让「注册」与「卸载」共享同一次安装，而不是两个需要人记得的动作 | 每个插件都要自己记得注销，忘记注销成为一整类 bug |
| **Context（服务仓库）** | 可实例化的作用域对象，每个自带一份服务视图；不是进程级全局单例 | 让子作用域覆盖父级服务而不污染兄弟作用域 | 全局只有一份 fs，subagent 的只读视图与测试隔离都无从谈起 |
| **稳定 key** | 服务挂在 `ctx` 上的字符串地址：`ctx.tools`、`ctx.llm`、`ctx.sessions`、`ctx.systemPrompt` | 两端只共享一个字符串契约，Consumer 不必 import 具体实现 | 依赖退回编译期硬连线，N 个工具 × M 个执行世界，改动点接近 N×M |
| **Provider** | 某个 key 背后提供具体能力的实现；同一 key 在不同作用域可由不同 Provider 提供 | 消费方按稳定地址取能力，不必 import 具体实现 | 测试只能 mock 模块路径、一重构就断；作用域之间无法替换实现 |

## 核心原理

### 先看没有服务仓库的世界

如果工具直接 `import` 本地 fs 或 `child_process`，每增加一种执行环境，都可能要修改多个工具。即使把实现作为参数传入，如果没有稳定地址和统一生命周期，调用方仍要知道该创建、传递和销毁哪个对象。

服务仓库解决的是更基础的问题：**能力在哪里注册、消费方从哪里取得、作用域之间如何隔离、卸载时由谁回收。**

```mermaid
flowchart LR
    A["插件安装"] --> B["向 Context 的稳定 key 注册能力"]
    C["消费方"] -->|"按 key 获取当前作用域实现"| B
    B --> D["随所属 fiber 卸载"]
```

至于文件系统、shell 和 subprocess 怎样组成一个可替换的“执行世界”，是第 19 课的能力缝隙主题。本课只需要理解：没有服务仓库，Provider 就没有统一的挂载和查找位置。

### 服务以稳定 key 挂载

Cordis 把「谁提供能力」变成运行时的 key 查找：

```text
ctx.tools      → 工具注册表（谁注册了哪些工具、怎么执行）
ctx.llm        → 模型适配缝隙
ctx.sessions   → 会话日志与投影
ctx.systemPrompt → 提示段装配
```

消费者不再 `import` 具体实现，而是向 context 查找服务；Provider 把自己注册到某个稳定 key。两端只共享 key 和接口契约。以 `ctx.tools` 为例，它承载的是工具注册表，不等于“所有工具的执行器都叫 tools”。

```mermaid
flowchart LR
    TOOL["工具插件"] -->|"注册工具定义"| K["ctx.tools"]
    LOOP["Agent Loop"] -->|"解析并调用工具"| K
    FS["文件系统服务"] -->|"注册到 ctx.fs 等能力 key"| Ctx["当前 Context"]
    TOOL -->|"执行时消费能力 key"| Ctx
```

图中要区分两类关系：工具定义注册到 `ctx.tools`，而工具执行所需的文件、shell 等能力通过各自的服务 key 获取。**Consumer 不直接 import Provider**；运行时按 key 和当前作用域解析实现。MVP 缺的正是这层稳定解析和生命周期，而不是简单的 `vfs` 参数。

### 两个性质

收益有两条：

1. **接口与实现解耦**。`tool-bash` 消费的是「在某个执行世界里跑命令」这个契约，不感知本地路径语义。它不需要知道对面是 `vfs`、容器还是 SSH。
2. **实现可替换且作用域可控**。服务挂在一个 Context 上，子 Context 可以覆盖父级服务而不影响兄弟作用域——这正是 subagent 上下文隔离与测试隔离的基础。

第二条值得单独画一遍，因为它常被误解成「全局单例」：

```mermaid
flowchart TB
    ROOT["根 Context<br/>ctx.tools = 可写本地执行器"]
    ROOT --> A["子 Context A（subagent）<br/>覆盖为只读视图"]
    ROOT --> B["子 Context B（测试）<br/>覆盖为内存 fs"]
    ROOT --> C["子 Context C<br/>继承父级，不受 A/B 影响"]
```

覆盖是**沿作用域向下**生效的：A 的只读不会污染 B，也不会反向改根。这就是为什么「服务仓库」和「全局单例注册表」是两种东西。

### Plugin = Service

从 Provider 一侧看，「贡献」解释了 `Service` 为什么在构造时就绑定生命周期。定义需要逐字读：

> 插件不是「在某处被 import 的模块」，而是**向共享 context 贡献服务的对象**。

这句话有两层含义：

- **贡献**：插件的工作是往 context 上放东西（服务、监听器、提示段），而不是被谁调用；
- **对象**：贡献出去的是一等对象，有名字、有生命周期，能被框架追踪。

`Service` 基类的构造函数里就完成了注册，并在所属 fiber 卸载时自动移除。注意这里已经埋下了第 16 课的答案——**注册与卸载不是两件事，而是一次安装的两端**。

### 服务仓库解决了哪一部分 P5

回到 MVP 的 `case 'read_file': return vfs.read(...)`。服务化之后，工具可以从当前 Context 取得文件系统服务，而不必在分发函数里持有固定的 `vfs` 对象：

| 角色 | 负责什么 | 本课是否展开 |
|---|---|---|
| Context 与稳定 key | 提供查找、作用域和生命周期 | 是 |
| Consumer | 声明依赖并调用服务接口 | 只建立概念 |
| Provider | 实现某个服务 | 只建立概念 |
| Definition 与跨能力执行世界 | 规定方法契约、非功能语义，以及 fs/shell/subprocess 的一致性 | 第 19 课 |

因此，本课的验收不是“已经完成执行世界迁移”，而是：**替换实现时有了统一的注册和查找位置，子作用域可以覆盖父级实现，卸载时服务能自动移除。** 只把 `vfs` 换成 `ctx.fs.read()`，并不自动证明 fs 与 shell 已共享同一个远程环境；那是第 19 课要处理的完整性问题。

## dsh 源码精读

`Service` 的类注释写明「立即注册 + 随 owning fiber 自动移除」，注册与卸载被绑在同一次安装上。这不能证明换掉 Provider 后工具一定不用改：只换 fs 不换 subprocess 仍然会撕裂，需要第 19 课的三角色与共享执行世界。

### `vendor/cordis/src/service.ts:1-40`：服务基类的契约

```ts
/**
 * Base class for services that expose a named API on `ctx`.
 * Subclasses call `super(ctx, name)` from their constructor. The service is
 * registered immediately and is automatically removed with the owning fiber.
 */
export abstract class Service<out T = never> {
  static readonly init: unique symbol = symbols.init
  static readonly check: unique symbol = symbols.check
  static readonly invoke: unique symbol = symbols.invoke
  ...
  /**
   * Register this instance as `name` in the current context.
   * Calls `ctx.reflect.provide(name, this, this[Service.check])`, so the
   * service is unregistered automatically when the owning fiber unloads.
   */
```

逐段读：

- **类注释的前三行**定义了整套机制的契约：子类在构造函数里调用 `super(ctx, name)`，服务**立即注册**，并**随所属 fiber 自动移除**。这三句话就是「Plugin = Service」的全部。
- **`init` / `check` / `invoke` 三个 symbol** 是基类预留的三个扩展点：构造后要跑的初始化、提供给 `ctx.provide()` 的可用性判定、让服务本身可被调用（例如 `ctx.logger()`）。它们解释了为什么「服务」不只是 `ctx.foo = obj` 这么简单。
- **第二段注释**给出了实现方式：`ctx.reflect.provide(name, this, this[Service.check])`。注册动作被收敛到 `reflect` 这一层，所以卸载时也只需要在同一层回收。

类注释还强调：

> **注意这一句**：服务「automatically removed with the owning fiber」——它已经把第 16 课的 P3 答案提前埋在服务基类里了。

这句话值得反复看。很多框架的「注册」是主动动作、「注销」是另一个需要人记得的动作；Cordis 把两者绑在 fiber 生命周期上，于是「忘记注销」这个 bug 类别在结构上消失了。

### `vendor/cordis/src/context.ts`：Context 既是仓库也是入口

四个源码位置分别回答不同问题：

| 位置 | 内容 | 读它解决什么疑问 |
|---|---|---|
| 16 行 | `export interface Context` | Context 的公开形状：服务都以属性形式出现 |
| 32 行 | `registry: RegistryService`（注释「Its methods are mixed onto `ctx`（`ctx.plugin`, `ctx.inject`）」） | 为什么插件里可以直接写 `ctx.plugin(...)` |
| 42 行 | `export class Context` | 实现类：context 是可创建的，不是全局单例 |
| 81 行 | `this.registry = new RegistryService(self)` | 每个 Context 自带一个 registry，作用域由此而来 |

第三、四行合起来回答了本课最容易被忽略的问题：**Context 不是进程级全局对象，而是可实例化的**。每个子作用域 `new` 一个 Context，就有自己的一份服务视图；`registry` 里的方法被 mix 到 `ctx` 上，所以写插件时看到的是 `ctx.plugin` / `ctx.inject`，而不是 `ctx.registry.plugin`。

### `packages/core/tools/src/index.ts:98-100`：一个真实服务

```ts
/** Concrete tool registry and scoped executor dispatcher. */
export class ToolsService extends Service {
  static inject = ['systemPrompt']
```

三行代码，三种机制：

- `extends Service`：构造即注册，随 fiber 卸载——第 14 课的机制；
- `static inject = ['systemPrompt']`：声明依赖，第 15 课的机制；
- 类名与注释 `ToolsService`：它向 context 贡献的 key 是 `ctx.tools`，这是工具注册表与执行分发的入口。

也就是说，**一个真实的服务同时用到了三课的内容**。这些机制不是分开的教学玩具，而是同一行代码里的三个维度。

这里还有一个跨层事实值得注意：工具注册表（Harness 层）依赖提示服务（Prompt 层）。为什么？因为工具 schema 要自动进入提示。这条依赖在第 15 课会被再次拿出来当「跨层依赖实例」。

## 权衡与失效模式

- **间接性的代价**：定位「某个 key 当前由谁提供」需要装配树，不能靠 IDE 跳转。这也是 `--dump-config` 与启动诊断为什么是一等工具，而不是调试时临时想起来的技巧。
- **服务命名是契约**：key 一旦发布就难改，破坏性变更要更新所有 consumer。在 pre-stable 阶段这是现实成本——你会看到改名比改实现更痛。
- **作用域覆盖的风险**：子 Context 覆盖父级服务时，如果语义不一致（例如只读 view 冒充可写），会出现难以归因的行为差异。工具以为自己能写，实际被只读视图挡住，报错位置离根因很远。
- **只换一半会撕裂**：换掉 fs 但没换 subprocess，于是「读文件在沙箱、跑命令在本地」。这不是服务仓库的错，而是 Provider 集合没换全——第 19 课会用「三角色 + 共享执行世界」补齐这个设计。

## 四层定位

| 层 | 内容 |
|---|---|
| Harness | 服务仓库与生命周期是基座 |
| Prompt | `ctx.systemPrompt` 的服务 presence 决定 schema 能否进入提示 |
| Context | `ctx.sessions` 提供投影 |
| Loop | `ctx.agents` / `ctx.agentLoop` 本身也是服务，可被替换 |

最后一行值得停一下：如果连主循环都是服务，那么「换一个 agent 循环实现」也不需要改核心——这是第 13 课「Everything is a Plugin」的具体落点。

## 动手实验

```bash
cd "$DSH_REPO"                       # 先按导读设置 DSH_REPO
sed -n '1,40p' vendor/cordis/src/service.ts
sed -n '16,45p' vendor/cordis/src/context.ts
sed -n '96,104p' packages/core/tools/src/index.ts
ls packages/core/ | tr '\n' ' '        # 看脊柱六包
```

**预期观察**：

1. `service.ts` 前 40 行里，类注释与构造函数注释应该把「立即注册 + 随 fiber 卸载」说全。如果只看到类定义没看到第二段注释，说明 `sed` 范围选窄了，往后看几行。
2. `context.ts` 的 16–45 行应能同时看到 `interface Context`、`registry: RegistryService` 的注释、`class Context` 的开头。三者在同一段里，正好对应「仓库 / 入口 / 实现」三层。
3. `tools/src/index.ts` 的 96–104 行应输出 `ToolsService extends Service` 与 `static inject = ['systemPrompt']`。请把这两行与你刚读的基类注释对上：`extends Service` 解释了它为什么能 `ctx.tools`。
4. `ls packages/core/` 的输出是一串包名。先确认 `tools`、`session`、`system-prompt`、`agent-loop` 这些第 13 课提到过的名字都在，说明你找对了目录，不必急着给每个包分类。

补一个对照实验：回到 MVP，把 `runTool()` 里的 `vfs` 换成 `remoteVfs`，数一数改了几处。再想想如果工具是 20 个、执行世界是 3 个，改动量是多少——这个乘法就是本课要消灭的东西。

## 常见误区

- **误区：「服务仓库 = 全局单例」**。它按 Context 分层，子作用域可覆盖。全局单例恰恰是本课要避免的：一旦只有一份，subagent 的隔离就无从谈起。
- **误区：「插件就是 npm 包」**。插件是运行时向 context 贡献服务的对象，发布单位（bundle）是另一回事——那是第 23 课的内容。一个 npm 包里可以有多个插件，一个插件也可以来自不同包。
- **误区：「有了 `ctx.tools` 就等于可替换」**。key 只是接口；如果 Provider 内部仍然写死本地路径语义，换实现时照样撕裂。可替换性取决于契约是否真的抽象掉了执行环境。

## 本课小结

1. Consumer 按稳定 key 获取当前作用域的服务，不必 import 具体 Provider；同一 key 可在子 Context 中替换。
2. 服务仓库同时提供查找、作用域隔离与生命周期回收，不等同于进程级单例注册表。
3. `Service` 在构造时注册，并随所属 fiber 卸载；注册与注销属于同一次安装。
4. 换 Provider 不改工具以完整的接口契约为前提；只替换 fs 而遗漏 subprocess，仍会造成执行世界撕裂。

服务仓库不决定 key 之间的加载顺序；`ToolsService` 已声明 `static inject = ['systemPrompt']`，但依赖还需要门控执行。

| 问题 | MVP 的做法 | 服务仓库的做法 |
|---|---|---|
| 换执行世界 | 改每个工具函数 | 换一个 Provider |
| 隔离测试 | mock 模块 | 子 Context 覆盖 |
| 定位实现 | 全局搜索 | 装配树 / `--dump-config` |
| 复用工具 | 复制粘贴 | 同一 Consumer 对不同 Provider |

## 自测

**1. 画出「Consumer → ctx key → Provider」三段图，并说明 MVP 的 `runTool()` 缺哪两段。**

<details><summary>参考答案</summary>

MVP 只有「Consumer 直接调用具体实现」一段：`case 'read_file': return vfs.read(...)`。缺的是中间的稳定 key（`ctx.tools` 之类的解析层）和右侧可替换的 Provider（执行器/文件系统服务）。因此消费者与实现被编译期绑定。

</details>

**2. 引用 `service.ts` 的注释说明「服务为什么会自动随 fiber 卸载」。**

<details><summary>参考答案</summary>

类注释写明子类在构造函数里 `super(ctx, name)`，服务立即注册且「automatically removed with the owning fiber」；构造函数注释进一步说明它调用 `ctx.reflect.provide(name, this, this[Service.check])`，所以所属 fiber 卸载时服务被注销。注册与卸载共享同一个生命周期。

</details>

**3. 举出三个真实 `ctx.*` key 及其职责。**

<details><summary>参考答案</summary>

`ctx.tools`：工具注册表与执行分发；`ctx.llm`：模型适配缝隙；`ctx.sessions`：会话日志与投影。另一个可选答案是 `ctx.systemPrompt`：提示段装配。

</details>

**4. 「换 Provider 不改工具」为什么成立？什么情况下仍会撕裂？**

<details><summary>参考答案</summary>

成立的前提是工具只消费契约（“在某个执行世界里读一个路径”），schema、描述、回填格式都不含本地语义。若只替换 fs 而不同时替换 subprocess，或 Provider 内部仍假设本地路径语义，就会出现「读在沙箱、跑在本地」的撕裂，第 19 课用三角色与共享执行世界解决。

</details>

## 缺陷闭环与下一课

- **P5 → 服务仓库的第一步**。能力现在可以按 key 和作用域替换，并随 fiber 回收；接口的非功能契约、Provider/Consumer 的完整分工，以及 fs 与 subprocess 的一致迁移，留给 [第 19 课](/ai/harness/19-capability-seams)。
- **P1 → 服务仓库打地基**。`stage1()` 中焊死的职责可拆成独立服务；策略如何挂到事件上，交给 [第 17 课](/ai/harness/17-typed-events-waterfall)。

下一课解决服务仓库带来的新问题：服务多了，谁先加载？答案是 [15 · `inject` 依赖门控](/ai/harness/15-inject-dependency-gating)——用依赖图代替手写数组。
