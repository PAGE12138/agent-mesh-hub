import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useAppStore } from '../store';

/**
 * Ultra-refined Three.js spatial particle horizon.
 * Adapts seamlessly between obsidian dark mode and ceramic light mode.
 */
export function AmbientField3D() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const matRef = useRef<THREE.PointsMaterial | null>(null);
  const theme = useAppStore((s) => s.theme);

  useEffect(() => {
    if (!matRef.current) return;
    if (theme === 'light') {
      matRef.current.color.setHex(0x94a3b8);
      matRef.current.opacity = 0.1;
    } else {
      matRef.current.color.setHex(0xd4d4d8);
      matRef.current.opacity = 0.25;
    }
    matRef.current.needsUpdate = true;
  }, [theme]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
    } catch {
      return;
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 100);
    camera.position.set(0, 1.4, 9.5);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);

    // Subtle floating horizon wave of fine dust points
    const cols = 28;
    const rows = 14;
    const count = cols * rows;
    const positions = new Float32Array(count * 3);
    const baseY = new Float32Array(count);

    let idx = 0;
    for (let x = 0; x < cols; x++) {
      for (let z = 0; z < rows; z++) {
        const px = (x - cols / 2) * 0.78;
        const pz = (z - rows / 2) * 0.78 - 2.5;
        const py = -2.2 + Math.sin(x * 0.25) * 0.25;
        positions[idx * 3] = px;
        positions[idx * 3 + 1] = py;
        positions[idx * 3 + 2] = pz;
        baseY[idx] = py;
        idx++;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const isLight = document.documentElement.dataset.theme === 'light';
    const mat = new THREE.PointsMaterial({
      color: isLight ? 0x94a3b8 : 0xd4d4d8,
      size: 0.028,
      transparent: true,
      opacity: isLight ? 0.1 : 0.25,
    });
    matRef.current = mat;
    const field = new THREE.Points(geo, mat);
    scene.add(field);

    let targetX = 0;
    let targetY = 1.4;
    const onMove = (e: MouseEvent) => {
      targetX = (e.clientX / window.innerWidth - 0.5) * 0.35;
      targetY = 1.4 - (e.clientY / window.innerHeight - 0.5) * 0.2;
    };
    window.addEventListener('mousemove', onMove, { passive: true });

    const onResize = () => {
      if (!container) return;
      camera.aspect = container.clientWidth / container.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', onResize);

    let rafId = 0;
    let hidden = document.hidden;
    let t = 0;
    const onVisibility = () => {
      hidden = document.hidden;
    };
    document.addEventListener('visibilitychange', onVisibility);

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (hidden) return;
      t += 0.008;
      const posAttr = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < count; i++) {
        const px = posAttr.getX(i);
        const pz = posAttr.getZ(i);
        posAttr.setY(i, baseY[i] + Math.sin(px * 0.32 + t) * 0.16 + Math.cos(pz * 0.38 + t * 0.7) * 0.14);
      }
      posAttr.needsUpdate = true;

      camera.position.x += (targetX - camera.position.x) * 0.02;
      camera.position.y += (targetY - camera.position.y) * 0.02;
      camera.lookAt(0, -1.2, -3);
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      geo.dispose();
      mat.dispose();
      matRef.current = null;
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={mountRef} className="pointer-events-none fixed inset-0 z-0 opacity-75" aria-hidden="true" />;
}
