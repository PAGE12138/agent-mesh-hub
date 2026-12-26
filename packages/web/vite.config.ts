import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      // Work around Rollup/Vite tree-shaking bug on @xterm/xterm@6.0.0 ESM build (xterm.mjs),
      // which strips `let r` before `r ||= {}` in `requestMode()` and throws
      // `ReferenceError: i is not defined` on DECRQM (`\x1b[8$p`) used by Codex / modern TUIs.
      { find: /^@xterm\/xterm$/, replacement: '@xterm/xterm/lib/xterm.js' },
    ],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          // Keep shared JSX helpers out of the on-demand Markdown dependency tree.
          'vendor-react': ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'zustand'],
          'vendor-markdown': ['react-markdown', 'remark-gfm', 'remark-math', 'rehype-katex', 'rehype-highlight'],
          'vendor-katex': ['katex'],
          'vendor-motion': ['motion/react'],
          // Only the aliased core goes here. Addons and panel code load alongside it.
          'vendor-xterm': ['@xterm/xterm'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
});
