# 14 · 全景导图：三分钟讲清 Pi Agent

> **一句话结论**：Pi = 一个只做循环的核心（6 文件 / 2549 行）+ 一层把模型、工具、会话、扩展接起来的协议层 + 一个承担全部宿主策略的应用层；它的全部设计都可以追溯到「模型不可信、副作用不可撤销、上下文有限、外部不可控」四条事实。
> **前置**：[13 技术栈](/ai/pi-agent/13-tech-stack) ｜ **返回**：[专栏导读](/ai/pi-agent/)

## Mermaid 导图

```mermaid
mindmap
  root((Pi Agent))
    定位
      最小可扩展
      Harness 而非框架
      默认无子代理
      默认无计划模式
    技术栈
      TypeScript  erasable
      Node  二十二
      Biome 与 Vitest
      JSONL 会话
      QuickJS 沙箱
      MIT 许可
    分层架构
      schema 与 telemetry
      chord 与 env
      ai 与 mcp 与 codemode
      durable 与 agent
      coding-agent
    核心链路
      CLI 组装
      会话准备
      Agent 循环
      Provider 流式
      工具批次
      事件落盘
    关键设计
      transcript 即事实
      可执行与声明分离
      取消补齐结果
      全票终止
      写队列按真实路径
      事件化失败
      执行时读取 runner
      边界草稿可校验
    提示词与上下文
      分节构建
      差量写回
      重放还原
      双阶段注入
      工具差量声明
      压缩检查点
    质量与风险
      核心轻宿主重
      AgentSession 过大
      无内置权限系统
      覆盖率未采集
      依赖锁定严格
    演化脉络
      八月会话树分化
      九月事实源下沉
      十月解耦精简
      十一月硬化
      v一点八
```

纯文本缩进版（宿主不渲染 Mermaid 时可读）：

```text
Pi Agent
  定位
    最小可扩展
    Harness 而非框架
    默认无子代理
    默认无计划模式
  技术栈
    TypeScript erasable
    Node 22.19+
    Biome 与 Vitest
    JSONL 会话
    QuickJS 沙箱
    MIT 许可
  分层架构
    schema 与 telemetry
    chord 与 env
    ai 与 mcp 与 codemode
    durable 与 agent
    coding-agent
  核心链路
    CLI 组装
    会话准备
    Agent 循环
    Provider 流式
    工具批次
    事件落盘
  关键设计
    transcript 即事实
    可执行与声明分离
    取消补齐结果
    全票终止
    写队列按真实路径
    事件化失败
    执行时读取 runner
    边界草稿可校验
  提示词与上下文
    分节构建
    差量写回
    重放还原
    双阶段注入
    工具差量声明
    压缩检查点
  质量与风险
    核心轻宿主重
    AgentSession 过大
    无内置权限系统
    覆盖率未采集
    依赖锁定严格
  演化脉络
    八月会话树分化
    九月事实源下沉
    十月解耦精简
    十一月硬化
    v1.8
```

## 三分钟讲稿

1. **它是什么**：Pi 是一个最小化的 agent harness，产品上故意不做计划模式和子代理，代码上把核心压到 `packages/agent` 的六个文件，其余能力都放在可替换的外层。
2. **怎么分层**：依赖单向流动——基础层是 schema、telemetry、env；协议层是 ai、mcp、codemode；运行时是 durable 和 agent；最外层 `coding-agent` 组装所有策略。核心只依赖 `pi-ai` 和 `pi-schema`。
3. **核心链路**：用户输入经会话准备进入 agent 循环，循环把 transcript 转成 provider 请求，模型流式返回文本或工具意图，宿主执行工具并把结果写成 `toolResult` 消息，最后在 `message_end` 时写入 JSONL 会话树。
4. **关键设计**：提示和工具集不是内存变量，而是 system 消息差量，重放即可还原；取消后每个工具调用都必须有错误结果，否则协议不成立；工具拒绝采用批次全票终止；文件写按真实路径串行；失败一律编码成事件而不是抛错。
5. **提示词与上下文**：提示词被拆成有名字的节，只把变化的节写进 transcript；重放 system 消息还原当前提示与工具集。上下文则走一条四层管线——会话投影、扩展变换、LLM 转换、provider 适配；压缩是写回会话树的检查点，不是隐式截断。
6. **风险**：宿主层 `AgentSession` 有 4616 行、近似 CC 671、近一年 340 次提交，是首要重构靶点；Pi 没有内置权限系统，二开必须自行处理沙箱或容器边界；覆盖率与漏洞数据本次未采集。
7. **为什么长这样**：2026 年 8 月会话树分化，9 月把提示与工具下沉成 transcript 差量，10 月移除实验 harness 并解耦 MCP/CodeMode，11 月硬化校验与取消语义。每一步都对应一种具体失效。

## 章节索引

| 层 | 章节 | 关键证据 |
|---|---|---|
| L1 | [01 仓库地图](/ai/pi-agent/01-architecture-map) | 根 `package.json:15` 构建顺序 |
| L1 | [02 一次 prompt 的旅程](/ai/pi-agent/02-one-prompt-journey) | `agent-session.ts:1980-2025`、`agent-loop.ts:390-479` |
| L2 | [03 Agent 循环](/ai/pi-agent/03-agent-loop) | `agent-loop.ts:172-330`、`agent.ts:575-622` |
| L2 | [04 消息与 transcript](/ai/pi-agent/04-message-and-transcript) | `transcript.ts:57-120`、`agent-loop.ts:342-372` |
| L2 | [05 Provider 抽象](/ai/pi-agent/05-ai-provider) | `models.ts:158-255`、`api/lazy.ts:60-93` |
| L2 | [06 工具管线](/ai/pi-agent/06-tool-pipeline) | `agent-loop.ts:518-947` |
| L3 | [07 扩展与 Skill](/ai/pi-agent/07-extensions-and-skills) | `extensions/types.ts:905-925`、`skills.ts:344` |
| L3 | [08 会话树与压缩](/ai/pi-agent/08-session-tree-and-compaction) | `session-manager.ts:183-218`、`compaction.md` |
| L3 | [09 MCP 与 CodeMode](/ai/pi-agent/09-mcp-and-codemode) | `mcp/tools.ts:121-164`、`codemode/execution.ts:460-573` |
| L4 | [10 第一性原理与设计巧思](/ai/pi-agent/10-first-principles) | 四条基本事实 + 12 项巧思 |
| L4 | [11 Git 演化](/ai/pi-agent/11-evolution) | `9e05370b2`、`466db0fec`、`24382bedd` |
| L4 | [12 代码质量](/ai/pi-agent/12-code-quality) | 1086 文件 / 254362 行 / 场景化热点 |
| L4 | [13 技术栈](/ai/pi-agent/13-tech-stack) | 473 lockfile 条目 / 37 直接依赖 |
| L4 | [14 全景导图](/ai/pi-agent/14-mindmap) | 本页 Mermaid 导图 |
| L5 | [15 提示词工程](/ai/pi-agent/15-prompt-engineering) | `system-prompt.ts:128-228` |
| L5 | [16 上下文工程](/ai/pi-agent/16-context-engineering) | `transcript.ts:108-263`、`runner.ts:1318-1370` |

## 本课小结

- 导图的价值在于把 16 章压缩成一张可复述的结构，而不是替代章节里的代码证据。
- 每条主干节点都能在对应章节找到出处；没有出现未在报告中出现的结论。
- 导图主体覆盖 L1–L4；L5 两章围绕提示词与上下文展开，可在 [15 提示词工程](/ai/pi-agent/15-prompt-engineering) 与 [16 上下文工程](/ai/pi-agent/16-context-engineering) 找到完整证据链。
- 若需要补出 SVG 或 HTML 形态，可基于本导图的 Mermaid 源码单独生成。
