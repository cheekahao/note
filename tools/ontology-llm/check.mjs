// 覆盖率与规范校验：叶子数 = 笔记小节数，无缺失/多余/重复，5 区块齐全，导航与链接一致。
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '../..');
const DOCS = path.join(ROOT, 'docs/ai/ontology-llm');
const toc = JSON.parse(fs.readFileSync(path.join(HERE, 'toc.json'), 'utf8'));
const BLOCKS = ['一句话结论', '核心内容', '作者精华认知', '其他人笔记（划线 / 想法）', '来源与页码'];
const problems = [];

const leaves = toc.chapters.flatMap(c => c.sections.flatMap(s => (s.children.length ? s.children : [s])));
const expected = new Set(leaves.map(x => `ch${String(toc.chapters.find(c => c.sections.some(s => s === x || s.children.includes(x))).ch).padStart(2, '0')}/${x.no}`));

const actual = new Set();
let todo = 0;
let done = 0;

for (const chapter of toc.chapters) {
  const file = path.join(DOCS, chapter.file);
  if (!fs.existsSync(file)) { problems.push(`缺文件: ${chapter.file}`); continue; }
  const text = fs.readFileSync(file, 'utf8');

  if ((text.match(/^# /gm) || []).length !== 1) problems.push(`${chapter.file}: H1 数量 ≠ 1`);
  if (/^---\s*$/m.test(text)) problems.push(`${chapter.file}: 出现 --- 分隔线`);
  if (/\]\([^)]*\.md\)/.test(text)) problems.push(`${chapter.file}: 站内链接带 .md`);

  const leafNos = new Set(chapter.sections.flatMap(s => (s.children.length ? s.children.map(x => x.no) : [s.no])));
  const headings = [...text.matchAll(/^(#{2,3})\s+(\d+(?:\.\d+)+)\s/gm)].map(m => m[2]).filter(no => leafNos.has(no));
  for (const no of headings) {
    const id = `ch${String(chapter.ch).padStart(2, '0')}/${no}`;
    if (actual.has(id)) problems.push(`重复小节: ${id}`);
    actual.add(id);
  }

  const parts = text.split(/<!-- id:(.+?) status:(todo|done) -->/g);
  for (let i = 1, k = 0; i < parts.length; i += 3, k++) {
    const id = parts[i];
    const status = parts[i + 1];
    const body = parts[3 * k];
    if (status === 'todo') todo++; else done++;
    for (const b of BLOCKS) {
      if (!body.includes(`**${b}**`)) problems.push(`${id}: 缺区块「${b}」`);
    }
  }
}

const missing = [...expected].filter(id => !actual.has(id));
const extra = [...actual].filter(id => !expected.has(id));
for (const id of missing) problems.push(`缺小节: ${id}`);
for (const id of extra) problems.push(`多小节: ${id}`);

const meta = JSON.parse(fs.readFileSync(path.join(DOCS, '_meta.json'), 'utf8'));
const metaNames = new Set(meta.map(e => e.name));
for (const c of toc.chapters) if (!metaNames.has(c.file.replace(/\.md$/, ''))) problems.push(`_meta 缺: ${c.file}`);
if (meta.length !== toc.chapters.length + 1) problems.push(`_meta 条目数 ${meta.length} ≠ 章节数+1`);
if (meta[0]?.name !== 'index') problems.push('_meta 首项应为 index');

const aiMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/ai/_meta.json'), 'utf8'));
if (!aiMeta.some(e => e.type === 'dir' && e.name === 'ontology-llm')) problems.push('docs/ai/_meta.json 未接入 ontology-llm');

const index = fs.readFileSync(path.join(DOCS, 'index.md'), 'utf8');
for (const c of toc.chapters) {
  const link = `/ai/ontology-llm/${c.file.replace(/\.md$/, '')}`;
  if (!index.includes(link)) problems.push(`index 章节地图缺链接: ${link}`);
}

console.log(`TOC 叶子 ${expected.size} / 笔记小节 ${actual.size} / 已填 ${done} / 待补 ${todo}`);
console.log(`缺失: ${missing.length ? missing.join(', ') : '无'}`);
console.log(`多余: ${extra.length ? extra.join(', ') : '无'}`);
if (problems.length) {
  console.log(`问题 ${problems.length} 条:`);
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log('校验通过：叶子与小节一一对应，5 区块齐全，导航与链接一致。');
