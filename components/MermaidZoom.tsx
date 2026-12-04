import { useEffect, useState } from 'react';
import { useLocation } from '@rspress/core/runtime';

import './mermaid-zoom.css';

/**
 * Mermaid 图点击放大。
 * Rspress 内置的 medium-zoom 只处理 .rspress-doc img，图是内联 svg 点不动，
 * 这里用事件委托监听 .mermaid svg 的点击，把 svg 克隆到全屏遮罩里。
 */
export default function MermaidZoom() {
    const { pathname } = useLocation();
    const [zoomed, setZoomed] = useState<string | null>(null);

    // 切页时关闭遮罩
    useEffect(() => {
        setZoomed(null);
    }, [pathname]);

    useEffect(() => {
        const onClick = (event: MouseEvent) => {
            const target = event.target as Element | null;
            const svg = target?.closest(
                '.rspress-doc svg[aria-roledescription], .rspress-doc svg.flowchart',
            );
            if (svg) {
                setZoomed(svg.outerHTML);
            }
        };
        document.addEventListener('click', onClick);
        return () => document.removeEventListener('click', onClick);
    }, []);

    // 遮罩打开时锁滚动、支持 Esc 关闭
    useEffect(() => {
        if (!zoomed) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setZoomed(null);
            }
        };
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.body.style.overflow = previousOverflow;
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [zoomed]);

    if (!zoomed) {
        return null;
    }

    return (
        <div className="mermaid-zoom-mask" onClick={() => setZoomed(null)}>
            <div
                className="mermaid-zoom-stage"
                dangerouslySetInnerHTML={{ __html: zoomed }}
            />
        </div>
    );
}
