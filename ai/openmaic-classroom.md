> For AI agents: the complete documentation index is available at /llms.txt, the full documentation bundle is available at /llms-full.txt.

# OpenMAIC 源码实战：从建课工作流到 DSL 契约与 WorkBuddy 接入

> **一句话结论**：OpenMAIC 的核心不是「把主题变成幻灯片」，而是把一次长时生成的课堂，收敛成一份可校验、可持久化、可离线再生产的 DSL 文档（`Stage` + `Scene[]`）；理解它就抓住两条主线——服务端的 lease 租约状态机，和 `@openmaic/dsl` 的纯契约防线。
>
> 事实基线为 2026-12-02 源码核对：OpenMAIC `1.5.0`、`@openmaic/dsl` `0.13.0`、`DSL_VERSION=0.3.0`、`RUNTIME_DSL_VERSION=0.1.0`。版本和 API 仍在演进，接入生产前重新核对。

## 定位：它解决的到底是什么问题

OpenMAIC（Open Multi-Agent Interactive Classroom，清华 MAIC 团队开源，MIT，对应 JCST'26）把一段主题或一批文档，一键生成有智能体、有交互动作的课堂。技术栈是 Next.js 16 / React 19 / TypeScript 5 / Tailwind CSS 4，状态用 Zustand，画布用 PPTist 体系，服务侧是 PostgreSQL 16 + 长驻 Node 进程 + `render-service` 媒体渲染，`pnpm` workspace 管理 7 个 `@openmaic/*` 包。

对工程读者，关键的一句话是：**生成是过程，DSL 是产物**。所有能力——生成、导入 PPTX、渲染、离线 HTML 导出、持久化——都围着一个纯数据契约转。这也是为什么它不适合 Serverless：1.2.0 起建课依赖长驻进程 + PG 租约，浏览器关掉也能继续跑。

| 能力包                    | 版本     | 职责                     |
| ---------------------- | ------ | ---------------------- |
| `@openmaic/dsl`        | 0.13.0 | 零运行时依赖的纯契约与校验层         |
| `@openmaic/generation` | 0.3.35 | 生成场景、内容、动作             |
| `@openmaic/renderer`   | 0.2.4  | 渲染 DSL 元素              |
| `@openmaic/importer`   | 0.3.1  | PPTX 导入为 DSL `Slide[]` |
| `@openmaic/storage`    | 0.39.5 | `MaicDocument` 持久化     |
| `@openmaic/editor`     | 0.0.14 | 编辑器能力                  |
| `@openmaic/geometry`   | 0.1.0  | 几何计算                   |

## 分层架构

七层自上而下，跨层只通过契约与 API 通信。注意 provider 中立性：具体模型与 Key 只由服务端自己的 `openmaic.yml` / `.env.local` 决定，共享层不硬编码任何厂商。

```mermaid
flowchart TD
    subgraph UI["交互层 · Next.js 16 / React 19"]
        direction TB
        W["Web 工作台<br/>课程与对话并置"]
        F["全屏课堂<br/>学习 + 编辑"]
        W --> F
    end
    subgraph SRV["服务端 · 长驻 Node 进程"]
        direction TB
        API["API 路由<br/>generate-classroom / generation-runs"]
        RUN["GenerationRunner<br/>租约 · 心跳 · checkpoint"]
        API --> RUN
    end
    subgraph PKG["@openmaic/* 能力包"]
        direction TB
        DSL["dsl · 契约基石"]
        GEN["generation · 生成"]
        RND["renderer · 渲染"]
        DSL --> GEN --> RND
    end
    subgraph ST["存储与渲染"]
        direction TB
        PG["PostgreSQL 16<br/>courses / sessions / runs"]
        RS["render-service<br/>媒体渲染"]
        PG --> RS
    end
    UI --> SRV --> PKG --> ST
```

## 建课工作流：两条入口与一台状态机

先看结论：两条入口都返回 `202`，生成在后台跑；真正的进度单位是 `GenerationRun` 的 7 个持久化状态，而不是 API job 视图里的 `queued`。把这两套状态混为一谈，是读这类系统时最常见的误判。

| 入口                             | 用途            | 大纲确认                                             |
| ------------------------------ | ------------- | ------------------------------------------------ |
| `POST /api/generate-classroom` | headless 一键生成 | 自动确认，适合 API 调用                                   |
| `POST /api/generation-runs`    | Agent 工作台     | `outlineReview` 支持 `wait` / `countdown` / `auto` |

run 状态只有 7 个：`preparing`、`outlining`、`awaiting_outline_confirmation`、`generating`、`paused`、`completed`、`ended`。`queued` 是 API job 的映射值，`interrupted` 是本次执行的返回结果（失租或进程停止），**都不是持久化的 run 状态**。

```mermaid
flowchart TD
    subgraph SETUP["准备阶段"]
        direction TB
        P["preparing 准备"] --> O["outlining 大纲"]
    end
    subgraph CONFIRM["确认阶段"]
        direction TB
        W["awaiting_outline_confirmation<br/>等待大纲确认"]
    end
    subgraph BUILD["生成阶段"]
        direction TB
        G["generating 生成"] --> PA["paused 暂停<br/>可单步 retry"]
        PA --> G
    end
    subgraph END["终态"]
        direction TB
        C["completed 完成"]
        E["ended 结束"]
    end
    SETUP --> CONFIRM --> BUILD --> END
```

步骤序列是固定的：`material-analysis`（有材料才有）→ `research` → `outline` → 大纲确认 → `agents` → 每个场景的 `content` → `actions` → `narration`。一个容易踩的坑是**媒体（图片 / 视频 / 语音）不是 plan 里的步骤**，而是并行 lane：失败通常只汇总进 `result.warning`，不会让整个 run 失败；但 narration provider 失败且重试不恢复时，job 会被判 `failed`。

可靠性来自三个东西：`GenerationRunner` 的 lease 租约 + heartbeat + checkpoint。失租后本次执行以 `interrupted` 结束，下次 claim 从 checkpoint 续跑；单步失败则进入 `paused`，通过 `POST /retry` 只重试那一步。这套「持久化 + 可恢复」的思路，和 [Agent Harness 的 checkpoint 机制](/ai/harness/09-persistence-and-checkpoint.md) 是同一类问题。

## DSL：整个平台的契约基石

`@openmaic/dsl` 是这套系统的重心：纯 TypeScript 类型 + 纯函数，零运行时依赖，JSON Schema 由 build 期生成，运行时靠手写 `validate*` / `normalize*`。它不是 zod 方案，也几乎没有运行时框架。

数据模型的关键在两处：

- `MaicDocument = { stage, scenes, outline?, dslVersion? }`，`Stage` 本身**不含** `scenes`，二者是分离的聚合。
- `Scene<TAction, TContent>` 是分配式条件类型，把 `scene.type` 与 `content.type` 强绑定；`type` 改成 `slide` 而 `content.type` 还是 `quiz`，校验就直接报错。

场景共 4 类：`slide`、`quiz`、`interactive`、`pbl`。但 `SceneContent` 的默认兼容子集只有 `SlideContent | QuizContent`，`InteractiveContent` 和 `PBLContent` 是应用侧用泛型扩展进去的——这解释了为什么包里明明有 PBL 类型，默认校验却可能不认。Slide 的画布对象是 PPTist 模型，`PPTElement` 是 10 类判别联合（`text / image / shape / line / chart / table / latex / video / audio / code`）；`viewportSize`、`viewportRatio`、`theme` 必填。

Action 是「智能体驱动课堂」的播放动词，共 21 类，分 6 组：

| 分组   | 代表动作                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------- |
| 舞台   | `spotlight`、`laser`、`play_video`、`speech`                                                               |
| 白板   | `wb_open`、`wb_draw_text`、`wb_draw_shape`、`wb_draw_chart`、`wb_draw_latex`、`wb_draw_table`、`wb_draw_line` |
| 白板代码 | `wb_draw_code`、`wb_edit_code`、`wb_clear`、`wb_delete`、`wb_close`                                         |
| 讨论   | `discussion`                                                                                            |
| 组件   | `widget_highlight`、`widget_setState`                                                                    |
| 组件进阶 | `widget_annotation`、`widget_reveal`                                                                     |

生成侧有一道防线很实用：`scene-actions.ts` 用 `isActionType()` 丢弃模型臆造的未知 action type，全部被丢弃时回退到空数组。这保证「模型幻觉」不会污染持久化文档。

三道契约防线按「发现 → 修复」分工：

1. **build 期 JSON Schema**：`stage.schema.json` / `scene.schema.json` / `action.schema.json`，供非 TS 或自带校验器的消费者使用。
2. **运行时校验**：`validate.ts` 导出 7 个 `validate*`（`validateStage` / `validateScene` / `validateAction` / `validateInteractiveContent` / `validatePBLContent` / `validateRuntimeSession` / `validateRuntimeRecord`），报告问题不修改文档。
3. **运行时标准化**：`normalize*` 系列按 `ELEMENT_DEFAULTS` 补齐缺省字段，修复文档。

版本线要单独记，因为四套版本号互不跟踪：npm 包 `0.13.0`、`DSL_VERSION=0.3.0`、`RUNTIME_DSL_VERSION=0.1.0`，另有 `SlideContent.schemaVersion` 与 `PBLProject.schemaVersion`。迁移阶梯是 `0.0.0 → 0.1.0 → 0.2.0 → 0.3.0`，`migrate()` 幂等、前向兼容、fail-loud；runtime 信封有独立的 `runtimeDslVersion` 与跨线守卫。DSL 不存二进制，`AssetRef` 只是字符串，`enumerateAssetManifest()` 纯 IO-free 地枚举文档触及的资产，供 ZIP / PPTX / 视频导出共用。

## 接入 WorkBuddy：离线优先的 skill 形态

把上面这套能力接入 WorkBuddy，选的是「总入口 skill + 离线优先」：不连任何 OpenMAIC 服务，可离线用的是 DSL 工具链，建课 API 与自托管内容作为「有服务端时」的操作手册内置。

skill 装在用户级 `~/.workbuddy/skills/openmaic/`，6 个文件：

| 文件                               | 作用                                                  |
| -------------------------------- | --------------------------------------------------- |
| `SKILL.md`                       | 入口、能力路由、离线优先边界、回复风格                                 |
| `references/architecture.md`     | 系统定位 + 两张 Mermaid（架构 / 建课流程）                        |
| `references/dsl-guide.md`        | DSL 离线核心 + CLI 用法 + 8 条踩坑                           |
| `references/generate-api.md`     | 建课 API 契约（标注「需服务端」）                                 |
| `references/setup-and-extend.md` | 自托管 + provider + 二开 / SDK                           |
| `scripts/openmaic-dsl.mjs`       | 离线 CLI：`validate` / `normalize` / `assets` / `info` |

CLI 直接驱动已构建的 `@openmaic/dsl`，四个子命令覆盖离线主流程：

```bash
# 校验一份课堂文档（stage + 各 scene），任一不合法即退出码 1
node ~/.workbuddy/skills/openmaic/scripts/openmaic-dsl.mjs validate doc.json
# 标准化一个 slide，输出到文件
node ~/.workbuddy/skills/openmaic/scripts/openmaic-dsl.mjs normalize slide.json --kind slide --out slide.fixed.json
# 枚举文档引用的全部资产
node ~/.workbuddy/skills/openmaic/scripts/openmaic-dsl.mjs assets doc.json
# 查看 DSL 版本与 Action 数量
node ~/.workbuddy/skills/openmaic/scripts/openmaic-dsl.mjs info
```

脚本定位 OpenMAIC 仓库用三级回退：`OPENMAIC_REPO` 环境变量 → 内置绝对路径 `/Users/cheeka/code/OpenMAIC` → 相对路径回退。这一点是安装到用户级目录后必须做的适配：原本按「项目级放置」推导仓库根，装到 `~/.workbuddy/skills/` 后会落到 home 而找不到 DSL 包。

端到端验证结果（用已安装的用户级脚本实测）：

- `info`：`DSL_VERSION=0.3.0`、`RUNTIME_DSL_VERSION=0.1.0`、`ACTION_TYPES=21`，且第 12–16 位顺序正确。
- `validate`：合法文档两个对象全绿、退出码 0；非法文档准确报出 `createdAt` 非数字、`content.type="quiz"` 与 `scene.type="slide"` 不匹配。
- `assets`：枚举出 `asset://diagram.png` 及引用计数；`normalize --kind stage`：正确写出标准化文件。

验证前提要说清：本机的沙箱禁止跨路径 symlink，`pnpm install` 在链接阶段失败（`ERR_PNPM_EIO`），所以是直接用 store 里真实的 `tsc` 把 `@openmaic/dsl` 编译出 `dist/`（80 个文件）后再跑通 CLI 的。**换机器时先保证 `dist/` 已构建**，否则脚本首次运行会尝试自动 build。

## 事实校正清单

整理资料时逐条比对了源码，下面是几处最容易以讹传讹的点。这类清单的价值在于：当文档、博客与源码冲突时，以可执行代码为准。

| 常见误述                              | 源码事实                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `queued` / `interrupted` 是 run 状态 | run 只有 7 态；`queued` 是 API job 映射，`interrupted` 是执行结果                             |
| 有 `manual` 大纲确认模式                 | 不存在，只有 `wait` / `countdown` / `auto`                                             |
| 提交函数是 `commitGenerationRun`       | 实际是 `commitGenerationRunIn`                                                      |
| `result.warning` 是失败计数            | 是一段汇总文本                                                                          |
| CopilotKit 负责 agent 编排            | 仅依赖声明，未使用                                                                        |
| 快速启动不用配数据库                        | 必须手动取消 `.env.local` 中 `DATABASE_URL` 的注释                                         |
| 白板 action 顺序 `wb_close` 在前        | 12–16 位是 `wb_draw_code` → `wb_edit_code` → `wb_clear` → `wb_delete` → `wb_close` |
| `validate*` 有 6 个                 | 实为 7 个，见上文                                                                       |

## 小结

- 读懂 OpenMAIC 只需抓住「长驻进程 + PG 租约的生成状态机」和「零依赖 DSL 契约」两条主线；产物是 DSL 文档，不是幻灯片。
- run 7 态与 API job 视图是两套状态；媒体是并行 lane，`result.warning` 是汇总文本而非计数。
- DSL 用泛型把 `scene.type` 与 `content.type` 强绑定，用 7 个 `validate*` 加 `normalize*` 守契约，四套版本号互不跟踪。
- 接入 WorkBuddy 走离线优先的 skill：CLI 四子命令已端到端验证，前提是 `@openmaic/dsl` 的 `dist/` 已构建。
- 契约型系统与 Agent Harness 的边界高度相似，可对照 [可靠性与信任](/ai/harness/10-reliability-and-trust.md) 与 [Agent 框架选型](/ai/agent-frameworks-comparison.md) 一起读；DSL 的通用概念见 [领域特定语言](/architecture/dsl.md)。

## 参考

- 官方仓库：[https://github.com/THU-MAIC/OpenMAIC](https://github.com/THU-MAIC/OpenMAIC)
- Live Demo：[https://open.maic.chat/](https://open.maic.chat/)
- 源码锚点：`lib/server/generation/run/{types,engine,runner,plan}.ts`、`packages/@openmaic/dsl/src/{stage,action,validate,normalize,version}.ts`
- 站内：[Agent Harness · 持久化与检查点](/ai/harness/09-persistence-and-checkpoint.md)、[领域特定语言](/architecture/dsl.md)
