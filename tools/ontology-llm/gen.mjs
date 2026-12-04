// 由 toc.json 生成 15 个章节骨架页与 _meta.json。
// 小节标题只改 toc.json 后重跑本脚本，禁止手改生成页标题。
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '../..');
const DOCS = path.join(ROOT, 'docs/ai/ontology-llm');
const toc = JSON.parse(fs.readFileSync(path.join(HERE, 'toc.json'), 'utf8'));

const PART_LABEL = { 1: '第一部分', 2: '第二部分', 3: '第三部分', 4: '第四部分', 5: '第五部分' };
const partNo = ch => (ch <= 3 ? 1 : ch <= 7 ? 2 : ch <= 10 ? 3 : ch <= 12 ? 4 : 5);
const base = file => file.replace(/\.md$/, '');
const pageUrl = file => `/ai/ontology-llm/${base(file)}`;

function blocks(page) {
  return [
    '**一句话结论**：【待补】',
    '**核心内容**：【待补】',
    '**作者精华认知**：【待补】',
    '**其他人笔记（划线 / 想法）**：【待补】',
    `**来源与页码**：p.${page} ｜ 【待补】`
  ].join('\n\n');
}

function leafAnchor(ch, no) {
  return `<!-- id:ch${String(ch).padStart(2, '0')}/${no} status:todo -->`;
}

function chapterPage(chapter, index) {
  const p = partNo(chapter.ch);
  const prev = index > 0 ? toc.chapters[index - 1] : null;
  const next = index < toc.chapters.length - 1 ? toc.chapters[index + 1] : null;
  const nav = [
    `> **定位**：第${p}部分 · ${chapter.part} ｜ **前置**：${prev ? `[上一章](/ai/ontology-llm/${base(prev.file)})` : '[导读](/ai/ontology-llm/)'} ｜ **下一章**：${next ? `[下一章](/ai/ontology-llm/${base(next.file)})` : '[返回导读](/ai/ontology-llm/)'}`,
    '> **一句话结论**：【待补】'
  ].join('\n');

  const lines = [
    `# 第 ${chapter.ch} 章 ${chapter.title}`,
    '',
    nav,
    '',
    '## 本章要回答的问题',
    '',
    '【待补】',
    ''
  ];

  for (const section of chapter.sections) {
    lines.push(`## ${section.no} ${section.title} · p.${section.page}`, '');
    if (section.children.length) {
      for (const child of section.children) {
        lines.push(`### ${child.no} ${child.title} · p.${child.page}`, '');
        lines.push(blocks(child.page), '');
        lines.push(leafAnchor(chapter.ch, child.no), '');
      }
    } else {
      lines.push(blocks(section.page), '');
      lines.push(leafAnchor(chapter.ch, section.no), '');
    }
  }

  lines.push('## 本章小结', '', '【待补】', '');
  lines.push('## 引文与来源说明', '');
  lines.push('> 引文版权归原作者与机械工业出版社所有；本页仅作个人学习摘录，标签含义见[导读](/ai/ontology-llm/)。', '');
  lines.push('<!-- generated-from:tools/ontology-llm/toc.json; 请勿手改小节标题 -->', '');
  return lines.join('\n');
}

fs.mkdirSync(DOCS, { recursive: true });
for (const [i, chapter] of toc.chapters.entries()) {
  fs.writeFileSync(path.join(DOCS, chapter.file), chapterPage(chapter, i));
}

const meta = [
  { type: 'file', name: 'index', label: '专栏导读' },
  ...toc.chapters.map(c => ({ type: 'file', name: base(c.file), label: `第 ${c.ch} 章 ${c.title}` }))
];
fs.writeFileSync(path.join(DOCS, '_meta.json'), `${JSON.stringify(meta, null, 2)}\n`);

const leaves = toc.chapters.flatMap(c => c.sections.flatMap(s => (s.children.length ? s.children : [s])));
console.log(`生成 ${toc.chapters.length} 个章节页 + _meta.json（${meta.length} 条），叶子 ${leaves.length} 个`);
console.log(`目录：${DOCS}`);
