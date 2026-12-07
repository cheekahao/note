# 13 · 技术栈拆解：现代但不激进，供应链比语法更受重视

> **一句话结论**：Pi 的技术栈选择很克制——Node 22.19+、TypeScript 7.0.2、Biome、Vitest、tsc 直出 ESM，没有运行时框架；真正花力气的是依赖固定、安装锁、入口图检查与计划任务式的 `npm audit`，因为维护者把依赖变更当代码变更审。
> **前置**：[12 代码质量](/ai/pi-agent/12-code-quality) ｜ **下一课**：[14 全景导图](/ai/pi-agent/14-mindmap)
> **数据来源**：根与各包 `package.json`、`package-lock.json`、`.github/workflows/`、`README.md`，统计日期 2026-12-05。漏洞数据未联网核验。

## 七维度矩阵

| 维度 | 选型 | 证据 | 评价 |
|---|---|---|---|
| 语言 | TypeScript，仅 erasable 语法 | `AGENTS.md:28-32` 禁参数属性、`enum`、`namespace` 等需 JS emit 的构造 | 贴合 Node strip-only 运行，牺牲部分语法便利换启动简单 |
| 运行时 | Node.js ≥ 22.19.0；独立二进制用 Bun 编译 | `package.json:70-72`；`coding-agent` 的 `build:binary` | 门槛偏高但明确；Bun 只用于产物，不污染开发路径 |
| 框架与核心库 | 无 Web/运行时框架；`jiti` 加载扩展、`undici` HTTP、`chalk` 输出 | 各包依赖表 | 最小依赖面，替换成本低 |
| 数据与存储 | JSONL 会话文件；`proper-lockfile` 文件锁；`chord`/`durable` 提供对象与任务运行时 | `docs/session-format.md`、`package.json` | 无数据库依赖，便于本地审计；跨进程一致性靠 lock 与 chord |
| 基础设施 | stdio / streamable HTTP / pipe 传输；MCP；proxy 模式；Nix 构建 | `packages/mcp/src/transports/`、`proxy.ts`、`flake.nix` | 协议层完整，部署形态多 |
| 构建与交付 | npm workspaces；tsc 构建；esbuild 打包 CLI；Bun 编译独立二进制；自研 pack/publish 脚本 | 根 `build` 脚本、`scripts/pack-packages.mjs` | 构建链可复现，但脚本数量多（70+），学习成本高 |
| 质量与工程化 | Biome 2.3.5、Vitest、tsc `--noEmit`、husky pre-commit、多个 `check:*` 脚本 | `package.json:14-58` | 门禁强，且把结构约束写进检查脚本 |

## 版本与依赖

| 类别 | 关键版本 |
|---|---|
| TypeScript | 7.0.2 |
| Biome | 2.3.5 |
| Node types | 22.19.19 |
| esbuild | 0.28.2 |
| pnpm（仅作为 devDep 工具） | 11.15.1 |
| Provider SDK | `openai` 7.59.0、`@anthropic-ai/sdk` 0.129.0、`@google/genai` 3.6.1、AWS Bedrock 3.1127.0 |
| 沙箱 | `quickjs-wasi` 3.6.2 |
| 扩展加载 | `jiti` 2.7.0 |
| Schema | `pi-schema`（内部）、`typebox` 1.3.27（仅开发/兼容路径） |
| 许可 | MIT（Copyright 2026 Earendil Inc.） |

`package-lock.json` lockfileVersion 3，共 473 个 package 条目；直接外部依赖并集 37 个，其中 13 个是内部 workspace 包。按 [技术栈评估参考阈值](/ai/pi-agent/12-code-quality)，473 个条目属于中等规模，不算依赖膨胀，但也不算轻。

## 供应链：这里才是重点

`README.md:168-180` 列出了一套完整的供应链硬化措施：

| 措施 | 具体做法 |
|---|---|
| 直接依赖钉死 | 精确版本；内部 workspace 包保持版本范围 |
| 安装策略 | `.npmrc` 设 `save-exact=true`、`min-release-age=2` |
| lockfile 是真相 | pre-commit 阻止误提交，除非 `PI_ALLOW_LOCKFILE_CHANGE=1` |
| 统一检查 | `npm run check` 验证 pinned deps、TS 相对导入、入口图、install lock |
| 安装锁 | pi.dev 安装器从 `packages/coding-agent/install-lock/` 取依赖，固定 transitive deps |
| 生命周期脚本白名单 | 新增带 lifecycle script 的依赖需显式 review |
| 安装方式 | 本地发布、文档安装、`pi update --self` 均用 `--ignore-scripts` |
| 持续审计 | `.github/workflows/npm-audit.yml` 定时跑 `npm audit --omit=dev` 与签名校验 |

历史提交也印证这是_active_工作：`b4c2e92ac`（2026-10-31）移除有漏洞的依赖链，`2685de7a1`（2026-10-22）按安全公告更新依赖，`f13c00fb3`（2026-10-13）把内部依赖改成精确版本。

**本次未运行 `npm audit`**，因此不提供当前漏洞数量。

## 选型评价

| 选型 | 是否最佳实践 | 生命周期 | 替换/迁移成本 |
|---|---|---|---|
| TypeScript erasable 语法 | 贴合 Node strip-only 的新方向，但限制写法 | 上升期 | 低：改回常规 TS 只需开启 emit |
| tsc 直出 + esbuild bundle | 简单可审计 | 成熟 | 低 |
| JSONL 会话 | 本地优先 agent 的常见选择 | 成熟 | 高：格式已是产品契约，且有 v1→v3 迁移历史 |
| QuickJS (WASM) 沙箱 | 比 VM2 类方案安全，牺牲 Node 兼容 | 上升期 | 中：脚本 API 需重写 |
| jiti 热加载 | 开发体验好，但进程内执行扩展 | 成熟 | 中：换成子进程会改变扩展 API |
| 多 provider SDK 直连 | 避免聚合服务依赖，代价是 45 个适配器文件 | 成熟 | 高：适配层已经很厚 |
| Nix 离线构建 | 小众但可复现 | 稳定 | 低：只是额外交付路径 |

## 许可证合规

- 仓库 MIT，`packages/*` 均以 `@earendil-works/*` 发布。
- 内部依赖版本统一为 1.8.0（本次分析的版本）。
- `@silvia-odwyer/photon` / `photon-node` 用于图像处理，`lovely-mermaid` 用于导出 HTML，属于需要留意许可证的第三方资产；本次未逐个核验其许可证文本，二开前建议单独检查。

## 二开成本判断

| 场景 | 成本 | 关键约束 |
|---|---|---|
| 加一个 provider | 中 | 写 `providers/<name>.ts` + `.models.ts`，必要时加 `api/*` 适配器；要处理 `Compat` 能力差异 |
| 加一个内置工具 | 中 | 实现 `ToolDefinition`，注意 `wrapToolDefinition` 与提示片段；写操作要接 `withFileMutationQueue` |
| 写一个权限扩展 | 低 | 监听 `tool_call`，返回 `{ block, reason }`；但要自己处理热重载与可信加载 |
| 改会话格式 | 高 | 有 v1/v2/v3 迁移链，且投影、压缩、分支都依赖条目语义 |
| 替换扩展加载机制 | 高 | 扩展 API 暴露 jiti 语义与热重载，换子进程会破坏兼容 |
| 拆 `AgentSession` | 高 | 340 次提交/年的活跃文件，回归面覆盖所有模式 |

## 本课小结

- 技术栈本身不激进，工程门禁与供应链策略才是它的护城河。
- 473 个 lockfile 条目属中等规模；直接依赖中内部包占三分之一，说明「自研协议层」比「堆第三方」更重要。
- 二开最容易的是扩展与 provider，最贵的是会话格式与活跃宿主文件。
- 漏洞数据本次未采集，不能据此声称「无已知漏洞」。
- 下一课用一张全景导图把 13 章收束成可复述的结构。
