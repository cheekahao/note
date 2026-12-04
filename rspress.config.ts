import { defineConfig } from '@rspress/core';
import mermaid from 'rspress-plugin-mermaid';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

export default defineConfig({
    // 基础配置
    root: 'docs',
    title: '前端进阶笔记',
    description: '每天进步一点点',
    logo: '/images/logo.png',
    logoText: '前端进阶笔记',
    outDir: 'dist',
    themeConfig: {
        socialLinks: [
            {
                icon: 'github',
                mode: 'link',
                content: 'https://github.com/cheekahao/learning',
            },
        ],
        footer: {
            message: 'Copyright © 2026 Cheeka Hao',
        },
        // 导航栏和侧边栏将通过 _meta.json 文件自动生成
    },



    // 插件配置
    plugins: [
        mermaid(),
        {
            // 正文占满可用宽度
            name: 'content-width',
            globalStyles: new URL('./styles/content-width.css', import.meta.url).pathname,
        },
        {
            // 首页 Hero 图片尺寸
            name: 'home-hero',
            globalStyles: new URL('./styles/home-hero.css', import.meta.url).pathname,
        },
        {
            // Mermaid 图点击放大
            name: 'mermaid-zoom',
            globalUIComponents: [
                [new URL('./components/MermaidZoom.tsx', import.meta.url).pathname, {}],
            ],
        },
    ],

    // Markdown配置
    markdown: {
        link: {
            checkDeadLinks: true,
        },
        showLineNumbers: true,
        remarkPlugins: [remarkMath],
        rehypePlugins: [[rehypeKatex, { strict: 'ignore' }]],
    },
});

