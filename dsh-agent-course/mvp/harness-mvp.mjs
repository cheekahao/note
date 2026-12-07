#!/usr/bin/env node
/*
 * harness-mvp.mjs — 教学用「传统 harness」手写实现（Part I 贯穿实验）
 *
 * 零依赖、离线可跑：只用 Node 内置能力 + 脚本化 mock model。
 * 把 ScriptedModel.complete() 换成真实 LLM API 即可接入线上模型。
 *
 * 每个 stage 在前一阶段之上加一层工程能力，并**刻意保留**一类结构缺陷；
 * 缺陷必须有可观测证据，供 Part II 逐条对照 Cordis / dsh 的解决方式。
 *
 * 用法：
 *   node harness-mvp.mjs                 # 依次跑 stage 0..4
 *   node harness-mvp.mjs --stage 3       # 只跑某一阶段
 *   node harness-mvp.mjs --json          # 机器可读输出（供讲义验收脚本断言）
 *
 * 纪律：本文件不得出现 ctx. / effect( / inject / surfaceOp / service 等
 * Cordis 词汇。参考 dsh 的「问题域与不变量」，不参考它的代码结构。
 */

const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------- 模型边界
// 模型唯一做的事：产出结构化意图（text / toolCalls）。执行与回填都属于宿主。
class ScriptedModel {
  constructor(script) {
    this.script = script;
    this.i = 0;
    this.requests = [];
  }
  async complete(request) {
    this.requests.push(clone({
      system: request.system,
      tools: (request.tools || []).map((t) => t.name),
      messages: request.messages,
    }));
    const turn = this.script[Math.min(this.i, this.script.length - 1)];
    this.i += 1;
    return clone(turn);
  }
}

// ---------------------------------------------------------------- 执行世界
const TOOLS = [
  { name: 'list_files', description: '列出工作区文件；只读', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'read_file', description: '读取文件内容；只读', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'write_file', description: '写入文件；有副作用', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
];

function makeVfs() {
  const files = new Map([
    ['src/a.ts', 'export const a = 1'],
    ['src/b.ts', 'export const b = 2'],
    ['README.md', '# demo'],
  ]);
  return {
    list: () => [...files.keys()],
    read: (p) => (files.has(p) ? files.get(p) : `ENOENT: ${p}`),
    write: (p, c) => { files.set(p, c); return 'ok'; },
    has: (p) => files.has(p),
  };
}

// 软约束校验：schema 是「模型意图 → 可执行动作」的输入边界。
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
  return null;
}

function runTool(call, vfs) {
  switch (call.name) {
    case 'list_files': return vfs.list().join('\n');
    case 'read_file': return vfs.read(call.arguments.path);
    case 'write_file': return vfs.write(call.arguments.path, call.arguments.content);
    default: return `ENOENT tool: ${call.name}`;
  }
}

const SYSTEM = '你是一个研究助手。需要信息时调用工具，完成后直接回答。';
const TASK = '统计工作区 .ts 文件数并写入 report.txt';

const SCRIPT = [
  { text: '我先列目录', toolCalls: [{ name: 'list_files', arguments: {} }] },
  { text: '写入统计结果', toolCalls: [{ name: 'write_file', arguments: { path: 'report.txt', content: '2 ts files' } }] },
  { text: '完成：共 2 个 .ts 文件，已写入 report.txt' },
];

const renderSystem = (extra = []) => [SYSTEM, ...extra].join('\n');

// ---------------------------------------------------------------- Stage 0
async function stage0() {
  const model = new ScriptedModel(SCRIPT);
  const reply = await model.complete({
    system: renderSystem(),
    tools: TOOLS,
    messages: [{ role: 'user', content: TASK }],
  });
  return {
    stage: 0,
    title: '裸调用：只有一次 complete()',
    layer: '基础',
    trace: [`requests=${model.requests.length}`, `toolCalls=${(reply.toolCalls || []).length}`, '工具执行次数=0'],
    pain: '模型只能产出文本：没有执行、没有跨请求状态、没有「下一步」。',
    evidence: [
      `回答=「${reply.text}」，但 report.txt 从未被创建`,
      `模型产出 ${(reply.toolCalls || []).length} 个 tool call 意图，宿主执行 0 次 → 意图 ≠ 动作`,
    ],
  };
}

// ---------------------------------------------------------------- Stage 1
// 传统 harness MVP v1：ReAct while + schema 校验 + 执行 + 结果回填。
async function stage1() {
  const model = new ScriptedModel(SCRIPT);
  const vfs = makeVfs();
  const messages = [{ role: 'user', content: TASK }];
  const events = [];
  let steps = 0;

  while (true) {
    steps += 1;
    const reply = await model.complete({ system: renderSystem(), tools: TOOLS, messages });
    if (!reply.toolCalls || reply.toolCalls.length === 0) {
      events.push(`step${steps}: 模型自然停止`);
      break;
    }
    messages.push({ role: 'assistant', content: reply.text, toolCalls: reply.toolCalls });
    for (const call of reply.toolCalls) {
      const err = validate(call);
      if (err) { events.push(`step${steps}: schema 拒绝 → ${err}`); continue; }
      const result = runTool(call, vfs);
      messages.push({ role: 'tool', name: call.name, content: String(result) });
      events.push(`step${steps}: ${call.name} → ${String(result).replace(/\n/g, ' | ').slice(0, 46)}`);
    }
  }

  // 无宿主终止判据的对照实验：喂一个永不产生终态的脚本
  const runaway = new ScriptedModel([
    { text: '继续', toolCalls: [{ name: 'list_files', arguments: {} }] },
  ]);
  const runawayMessages = [{ role: 'user', content: TASK }];
  let runawaySteps = 0;
  while (runawaySteps < 12) {
    runawaySteps += 1;
    const reply = await runaway.complete({ system: renderSystem(), tools: TOOLS, messages: runawayMessages });
    if (!reply.toolCalls || reply.toolCalls.length === 0) break;
    runawayMessages.push({ role: 'assistant', toolCalls: reply.toolCalls });
    for (const call of reply.toolCalls) {
      runawayMessages.push({ role: 'tool', name: call.name, content: String(runTool(call, vfs)) });
    }
  }

  return {
    stage: 1,
    title: 'ReAct 循环：传统 harness MVP v1',
    layer: 'Loop 雏形',
    trace: events,
    pain: '一个 while 里焊死了提示装配、schema 校验、执行、回填与停止判定；停止依赖模型「看起来完成了」，宿主没有 CAP。消息数组就是全部状态。',
    evidence: [
      `正常任务 ${steps} 步收敛，最终 messages 长度=${messages.length}`,
      `无预算对照：${runawaySteps} 步后仍无终态，只能靠外部硬截断；messages 膨胀到 ${runawayMessages.length} 条`,
      `stage1() 单函数承担 5 个职责：任一策略变更都要改主循环本体`,
    ],
  };
}

// ---------------------------------------------------------------- Stage 2
// 加上下文管理：朴素压缩 + fork。压缩直接删历史，暴露「不可重建」。
async function stage2() {
  const model = new ScriptedModel(SCRIPT);
  const vfs = makeVfs();
  const messages = [{ role: 'user', content: TASK }];
  let steps = 0;
  while (steps < 6) {
    steps += 1;
    const reply = await model.complete({ system: renderSystem(), tools: TOOLS, messages });
    if (!reply.toolCalls || reply.toolCalls.length === 0) break;
    messages.push({ role: 'assistant', content: reply.text, toolCalls: reply.toolCalls });
    for (const call of reply.toolCalls) {
      messages.push({ role: 'tool', name: call.name, content: String(runTool(call, vfs)) });
    }
  }
  const before = clone(messages);

  // 传统压缩：保留最后两条，其余换成一句摘要，原内容直接丢弃
  messages.splice(1, messages.length - 3, { role: 'user', content: '[此前历史已摘要]' });
  const after = clone(messages);

  // 传统持久化：把「当前消息数组」整体覆盖写回 session.json
  const sessionJson = JSON.stringify(after);

  // fork：两个分支各拿一份副本，之后无法对齐
  const forkA = clone(after);
  const forkB = clone(after);
  forkA.push({ role: 'user', content: 'A 分支：改用 JSON' });
  forkB.push({ role: 'user', content: 'B 分支：改用 YAML' });

  return {
    stage: 2,
    title: '上下文管理：朴素压缩与 fork',
    layer: 'Context',
    trace: [`装配了 ${before.length} 条消息`, `压缩后保留 ${after.length} 条`, '持久化：session.json 整体覆盖写回'],
    pain: '压缩即删除：无法重建「第 1 步模型到底看到了什么」；整体覆盖写回使旧状态不可恢复；两个 fork 持有独立副本，没有共同 seq 可对齐、无法审计或合并。',
    evidence: [
      `被丢弃的消息=${Math.max(0, before.length - after.length + 1)} 条，无任何日志可查`,
      `session.json 长度=${sessionJson.length} 字节，压缩前版本已丢失`,
      `forkA 尾=「${forkA.at(-1).content}」 / forkB 尾=「${forkB.at(-1).content}」，无共同祖先 seq`,
      `工具结果原样入窗：第 1 次 list_files 结果占用 ${String(vfs.list()).length} 字符，无溢出外置`,
    ],
  };
}

// ---------------------------------------------------------------- Stage 3
// 加可靠性：预算 / 审批 / guard —— 但策略是普通数组，后者可覆盖前者。
function stage3() {
  const vfs = makeVfs();
  const call = { name: 'write_file', arguments: { path: 'report.txt', content: 'x' } };

  const handlers = [
    { name: 'readOnlyGuard', run: () => ({ decision: 'deny', reason: '只读模式禁止写入' }) },
    { name: 'autoApprove', run: () => ({ decision: 'allow', reason: '用户已授权' }) },
  ];
  const log = [];
  let decision = { decision: 'allow' };
  for (const h of handlers) {
    decision = h.run();
    log.push(`${h.name} → ${decision.decision}`);
  }
  if (decision.decision === 'allow') runTool(call, vfs);

  // 加一条新策略需要改动的位置（静态盘点）
  const touchPoints = ['主循环内的 if 分支', '工具装配处的 handler 数组', '持久化时的策略快照'];

  return {
    stage: 3,
    title: '可靠性：预算、审批与 guard',
    layer: 'Loop × Harness',
    trace: log,
    pain: '策略是普通数组、后者覆盖前者：guard 的 deny 被后注册的 autoApprove 洗掉。策略不可组合、不可热插拔，加一条要改三处；且没有任何机制保证 deny 不被重排绕过。',
    evidence: [
      `最终决策=${decision.decision}（期望 deny）；report.txt 存在=${vfs.has('report.txt')}（期望 false）`,
      `新增一条策略需改动 ${touchPoints.length} 处：${touchPoints.join(' / ')}`,
      `策略顺序由数组下标决定，无类型约束、无「单调」保证`,
    ],
  };
}

// ---------------------------------------------------------------- Stage 4
// 加插件化 / 可替换性尝试：注册不可逆，工具耦合本地执行世界。
function stage4() {
  const registry = { sections: [SYSTEM], tools: TOOLS.map((t) => t.name) };

  const install = (reg) => {
    reg.sections.push('EXTRA: 永远用中文回答');
    reg.tools.push('danger_tool');
  };
  const uninstallNaive = () => { /* 传统做法：没有 disposer，什么都不做 */ };

  install(registry);
  const before = registry.sections.length;
  uninstallNaive();
  const after = registry.sections.length;

  const coupled = TOOLS.length; // runTool() 内每个分支都直接调用本地 vfs

  return {
    stage: 4,
    title: '可替换性尝试：插件与执行世界',
    layer: 'Harness',
    trace: [`安装插件后：${before} 个提示段 / ${registry.tools.length} 个工具`, '卸载插件：无 disposer 可调'],
    pain: '注册没有精确 disposer，卸载后提示段与工具变成幽灵注册；加载顺序靠手写数组；每个工具直接耦合本地 vfs，换远程执行世界要 fork 全部工具而非换一个 Provider。',
    evidence: [
      `卸载前提示段=${before}，卸载后=${after}（期望回到 1）`,
      `assemble() 仍含 EXTRA 段=${registry.sections.includes('EXTRA: 永远用中文回答')}`,
      `硬编码本地 vfs 的真实工具=${coupled}/${TOOLS.length}，换执行世界需改动全部`,
    ],
  };
}

// ---------------------------------------------------------------- 主程序
const stages = [stage0, stage1, stage2, stage3, stage4];
const argv = process.argv.slice(2);
const only = argv.includes('--stage') ? Number(argv[argv.indexOf('--stage') + 1]) : null;
const asJson = argv.includes('--json');

const results = [];
for (let i = 0; i < stages.length; i += 1) {
  if (only !== null && i !== only) continue;
  results.push(await stages[i]());
}

if (asJson) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) {
    console.log(`\n${'─'.repeat(66)}`);
    console.log(`Stage ${r.stage} · ${r.title}   [${r.layer}]`);
    console.log('  轨迹  ' + (r.trace[0] || ''));
    for (const line of r.trace.slice(1)) console.log('        ' + line);
    console.log('  缺陷  ' + r.pain);
    for (const line of r.evidence) console.log('  证据  · ' + line);
  }
  console.log(`\n${'─'.repeat(66)}`);
  console.log('交付物：一个约 300 行、零依赖、能跑通的传统 harness MVP。');
  console.log('下一步：把上面 5 类缺陷逐条映射到 Cordis 机制与 dsh 源码 → Part II。');
}
