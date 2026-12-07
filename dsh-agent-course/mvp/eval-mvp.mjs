import { execFileSync } from 'node:child_process';
const out = execFileSync('node', ['harness-mvp.mjs', '--json'], { encoding: 'utf8' });
const d = JSON.parse(out);
const checks = [
  ['stage 数', d.length === 5],
  ['证据齐全', d.every(s => s.evidence.length >= 2) &&
              d.reduce((n, s) => n + s.evidence.length, 0) === 15],
  ['D8 越权可复现', d[3].evidence.some(e => e.includes('期望 false'))],
  ['D6 压缩删除可复现', d[2].evidence.some(e => e.includes('无任何日志可查'))],
  ['D3 幽灵注册可复现', d[4].evidence.some(e => e.includes('期望回到 1'))],
];
for (const [name, ok] of checks) console.log(ok ? 'PASS' : 'FAIL', name);
process.exit(checks.every(c => c[1]) ? 0 : 1);
