import { useEffect, useRef } from 'react';
import { useAppStore } from '../store';

/**
 * Lightweight Canvas 2D perspective particle horizon (zero Three.js bundle weight).
 * Respects prefers-reduced-motion and pauses rAF when tab is hidden.
 */
export function AmbientField3D() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const theme = useAppStore((s) => s.theme);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let reducedMotion = Boolean(motionQuery?.matches);

    const cols = 26;
    const rows = 13;
    const fov = 340;
    const camZ = 14;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let t = 0;
    let rafId = 0;
    let disposed = false;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reducedMotion) drawFrame();
    };

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height);
      const isLight = themeRef.current === 'light';
      ctx.fillStyle = isLight ? 'rgba(100, 116, 139, 0.16)' : 'rgba(212, 212, 216, 0.24)';

      curX += (targetX - curX) * 0.035;
      curY += (targetY - curY) * 0.035;

      const horizonY = height * 0.62;
      for (let x = 0; x < cols; x++) {
        for (let z = 0; z < rows; z++) {
          const px = (x - (cols - 1) / 2) * 0.85 - curX * 0.9;
          const pz = (z - rows / 2) * 0.95 + camZ;
          if (pz <= 1) continue;
          const wave = Math.sin(px * 0.34 + t) * 0.22 + Math.cos(pz * 0.38 + t * 0.72) * 0.18;
          const py = 2.6 + wave - curY * 0.45;
          const scale = fov / pz;
          const sx = width / 2 + px * scale * 2.2;
          const sy = horizonY + py * scale;
          if (sx < -4 || sx > width + 4 || sy < -4 || sy > height + 4) continue;
          const r = Math.max(0.7, Math.min(1.65, scale * 0.042));
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const tick = () => {
      rafId = 0;
      if (disposed || document.hidden || reducedMotion) return;
      t += 0.0085;
      drawFrame();
      rafId = requestAnimationFrame(tick);
    };

    const start = () => {
      if (!rafId && !disposed && !document.hidden && !reducedMotion) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onMove = (e: MouseEvent) => {
      targetX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 1.2;
      targetY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 0.8;
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        drawFrame();
        start();
      }
    };

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion && rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
        drawFrame();
      } else {
        start();
      }
    };

    resize();
    drawFrame();
    start();

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    motionQuery?.addEventListener?.('change', onMotionChange);

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('visibilitychange', onVisibility);
      motionQuery?.removeEventListener?.('change', onMotionChange);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 z-0 opacity-75"
      aria-hidden="true"
    />
  );
}
