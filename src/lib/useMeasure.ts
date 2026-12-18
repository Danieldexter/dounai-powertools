import { useCallback, useRef, useState } from 'react';

export interface Measure {
  w: number;
  h: number;
}

/**
 * 基于 ResizeObserver 的真实像素尺寸测量（回调 ref 写法，组件挂载/卸载自动重连）。
 * 图表用它取容器的真实 CSS 像素宽高，再直接以像素绘制 SVG，而不是依赖 viewBox 等比硬缩。
 */
export function useMeasure<T extends HTMLElement = HTMLDivElement>() {
  const [size, setSize] = useState<Measure>({ w: 0, h: 0 });
  const roRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    if (roRef.current) {
      roRef.current.disconnect();
      roRef.current = null;
    }
    if (!el) return;
    const apply = () => {
      const r = el.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      setSize((prev) => (Math.abs(prev.w - w) <= 1 && Math.abs(prev.h - h) <= 1 ? prev : { w, h }));
    };
    apply();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(apply);
      ro.observe(el);
      roRef.current = ro;
    }
  }, []);
  return [ref, size] as const;
}