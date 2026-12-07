# 12 · 代码质量评估：核心很轻，宿主很重

> **一句话结论**：按实测口径，非 TUI 的 11 个包共 1086 个 TypeScript 文件、254362 行源码、1561 个测试文件；真正的高风险不在 `agent` 核心（6 文件 / 2549 行），而在 `agent-session.ts`——近似 CC 671、近一年 340 次提交、13296 行变更，是复杂度与变更频率交叉后的唯一 P0 靶点。
> **前置**：[11 Git 演化](/ai/pi-agent/11-evolution) ｜ **下一课**：[13 技术栈](/ai/pi-agent/13-tech-stack)
> **数据来源**：本地源码与 `git log main`，统计日期 2026-12-05。未联网，未运行依赖漏洞扫描与覆盖率采集。

## 统计口径与诚实边界

| 项 | 口径 |
|---|---|
| 纳入 | `packages/{agent,ai,chord,codemode,coding-agent,durable,env,evals,mcp,schema,telemetry}/src/**/*.ts` |
| 排除 | `packages/tui`（按范围约定）、`.d.ts`、`node_modules`、`dist`、测试目录 |
| 近似 CC | `1 + 控制流关键字与逻辑运算符出现次数`，先剥离注释与字符串不敏感，实际剥离块/行注释 |
| 圈复杂度阈值 | 业界通行函数级阈值（≤10 良好 / 11–20 警戒 / >20 高风险）；**本统计是文件级近似值，只用于排序，不做达标判定** |
| 变更频率 | `git log main --since=2025-12-01 --numstat -- <path>` |
| 未采集 | 行覆盖率、重复率、循环依赖数、npm audit 漏洞数、Biome/tsc 告警数 |

采集命令（覆盖率与漏洞需要联网或安装工具，本次未执行）：

```bash
cd /Users/cheeka/code/pi
npx vitest run --coverage
npx madge --circular --extensions ts,js packages/coding-agent/src
npx jscpd packages --min-lines 10 --min-tokens 70
npm audit --json
npm run check
```

## 指标总览

| 维度 | 实测值 | 档位 | 说明 |
|---|---|---|---|
| 源码规模 | 1086 文件 / 254362 行 | — | 仅作规模，不作质量判断 |
| 测试文件数 | 1561 | 数量充足 | 不等于覆盖率；`chord` 681、`coding-agent` 397 |
| 文件级近似 CC 合计 | 39300 | — | 平均 36.2 / 文件 |
| 最大文件 | `interactive-mode.ts` 7462 行 | 高风险 | 属于 TUI 渲染，不在本系列范围 |
| 范围内最大文件 | `agent-session.ts` 4616 行 | 高风险 | 超出 800 行上限 5.8 倍 |
| 最大类 | `AgentSession` | 高风险 | 超出 300 行/20 方法参考值 |
| 核心包复杂度 | `agent` 257 / 6 文件 | 低 | 平均 42.83，但文件职责单一 |
| 依赖规模 | 直接外部依赖并集 37 个 | 警戒 | 其中 13 个是内部 workspace 包 |
| 循环依赖 / 重复率 / 覆盖率 | 未采集 | — | 见上方命令 |

## 各包规模

| 包 | 文件 | 行数 | 近似 CC | 平均 CC | 测试文件 | 直接依赖数 |
|---|---:|---:|---:|---:|---:|---:|
| agent | 6 | 2549 | 257 | 42.83 | 8 | 2 |
| ai | 221 | 30137 | 5548 | 25.10 | 210 | 11 |
| chord | 368 | 85802 | 12048 | 32.74 | 681 | 2 |
| codemode | 16 | 3032 | 496 | 31.00 | 8 | 1 |
| coding-agent | 266 | 79895 | 12310 | 46.28 | 397 | 23 |
| durable | 111 | 36519 | 5579 | 50.26 | 187 | 8 |
| env | 9 | 2697 | 497 | 55.22 | 17 | 2 |
| evals | 5 | 1447 | 325 | 65.00 | 6 | 0 |
| mcp | 33 | 5802 | 1061 | 32.15 | 20 | 2 |
| schema | 43 | 4852 | 1065 | 24.77 | 19 | 0 |
| telemetry | 8 | 1630 | 114 | 14.25 | 8 | 0 |

`chord` 占非 TUI 源码行数的 33.7%，但它不是 agent 必需路径；读 agent 时可以完全跳过。`evals` 平均 CC 最高（65），但只有 5 个文件，属于评测脚本，影响面小。

## 复杂度热点 Top-10（含范围标注）

| 文件 | 近似 CC | 行数 | 是否在范围 |
|---|---:|---:|---|
| `coding-agent/src/modes/interactive/interactive-mode.ts` | 1221 | 7462 | 否（TUI 渲染） |
| `durable/src/harness/scheduler.ts` | 783 | 3401 | 是 |
| `coding-agent/src/core/agent-session.ts` | 671 | 4616 | 是 |
| `chord/src/delta/tracker.ts` | 620 | 2319 | 是 |
| `coding-agent/src/core/package-manager.ts` | 569 | 3032 | 是 |
| `ai/src/api/openai-completions.ts` | 480 | 1687 | 是 |
| `ai/src/api/openai-codex-responses.ts` | 436 | 1726 | 是 |
| `chord/src/host/attempt.ts` | 418 | 1856 | 是 |
| `ai/src/api/anthropic-messages.ts` | 410 | 1856 | 是 |
| `durable/src/env/node.ts` | 367 | 1318 | 是 |

适配器类文件（`api/*`）复杂度高是可预期的：它们要把厂商协议分支映射到统一事件，分支天然多。真正需要警惕的是**复杂度与变更频率同时高**的文件。

## 复杂度 × 变更频率交叉

| 文件 | 近似 CC | 行数 | 近一年提交 | 近一年变更行 | 判定 |
|---|---:|---:|---:|---:|---|
| `coding-agent/src/core/agent-session.ts` | 671 | 4616 | 340 | 13296 | **P0**：又大又常改 |
| `coding-agent/src/core/session-manager.ts` | 292 | 2055 | 106 | 5837 | P1：会话核心，变更密集 |
| `agent/src/agent.ts` | 未进 Top20 | 623 | 53 | 2274 | P1：每次改都要回归事件语义 |
| `ai/src/models.ts` | 未进 Top20 | 1357 | 51 | 2468 | P1：协议层，影响所有 provider |
| `agent/src/agent-loop.ts` | 未进 Top20 | 952 | 40 | 1968 | 可接受：行数可控且职责单一 |

`agent-session.ts` 平均每月约 28 次提交，承载了扩展、压缩、模型路由、队列、持久化与边界事件六类职责。它的复杂度不是「写得差」，而是**职责太多**——这是 [01 仓库地图](/ai/pi-agent/01-architecture-map)里「核心小是以宿主大换来的」的量化证据。

## 结构性强项

| 强项 | 证据 | 意义 |
|---|---|---|
| 核心无隐式依赖 | `agent` 仅依赖 `pi-ai`、`pi-schema`；默认流函数需显式注入（`stream-fn.ts:3-19`） | 核心可独立测试与替换 |
| 类型契约细致 | `types.ts` 中 hook 的「不得抛错」「字段级覆盖」写在 doc comment 里 | 减少错误实现 |
| 测试文件密度高 | 1561 个测试文件 vs 1086 个源码文件 | 至少说明测试不是摆设 |
| 依赖钉死 | 根 `.npmrc` 设 `save-exact=true`、`min-release-age=2`；lockfile 是 ground truth（`README.md:168-180`） | 供应链风险可控 |
| 静态检查门禁 | `npm run check` 含 Biome、pinned deps、runtime deps、TS 相对导入、入口图、tsc（`package.json:20`） | 结构约束自动化 |

## 改造清单

| 级别 | 文件 → 问题（数字） | 影响面 | 建议动作 |
|---|---|---|---|
| **P0** | `coding-agent/src/core/agent-session.ts` → 4616 行 / 近似 CC 671 / 340 次提交 / 13296 行变更 | 所有模式与 SDK 共用 | 按职责拆为 `compaction-policy`、`model-routing`、`boundary-dispatch`、`queue-coordinator`；先抽出无状态纯逻辑，保留类外壳兼容 |
| **P0** | 权限能力缺失 → Pi 无内置权限系统（`README.md:88-96`），策略全靠扩展 | 所有工具调用 | 二开前先决定容器化方案；审计所有已加载扩展的 `tool_call` handler；不要把「扩展已加载」当「策略已生效」 |
| **P1** | `coding-agent/src/core/session-manager.ts` → 2055 行 / 106 次提交 | 会话投影与所有恢复路径 | 把 entry 类型定义、投影计算、JSONL I/O 分三层；投影逻辑优先补单测 |
| **P1** | `ai/src/api/openai-completions.ts` 等适配器 → CC 480 / 436 / 410 | 所有 provider 请求 | 先补覆盖率与分支场景测试再重构；把 compat 探测与事件翻译分开 |
| **P1** | 覆盖率、循环依赖、重复率未采集 | 无法判断回归风险 | 在 CI 中固定 `vitest --coverage`、`madge --circular`、`jscpd` 并设阈值 |
| **P2** | `evals/src/cli.ts` 等评测脚本平均 CC 65 | 仅评测流程 | 随迭代整理，不占用核心重构预算 |
| **P2** | `tool-definition-wrapper.ts` 双向包装层 | 扩展作者认知成本 | 补一张「何时用哪个类型」的决策表，减少误用 |

## 结论

整体分档：**核心好，宿主中等，协议层健康但分支密集**。最值得投入的不是去拆 7462 行的 TUI 文件（不在范围且变更未统计），也不是给 `agent-loop.ts` 做无收益的重构，而是把 `AgentSession` 的六类职责拆开，并给拆分配覆盖率门禁。

## 本课小结

- 数字只对被统计的代码负责；覆盖率与漏洞本次未采集，明确列出采集命令。
- 文件级近似 CC 用于排序，不能当函数级阈值直接判「不合格」。
- 复杂度 × 变更频率交叉后，唯一 P0 重构靶点是 `agent-session.ts`。
- 核心质量好是结构选择的结果，不是偶然。
- 下一章看支撑这些结构的技术栈是否健康。
