import { defineConfig } from 'vite';

// The renderer only: plain modules and React through React.createElement (no JSX, so no plugin).
// It never talks to Mozia or the relay: everything goes through the preload's narrow API.
export default defineConfig({
  root: 'src/renderer',
  base: './',
  build: { outDir: '../../build/renderer', emptyOutDir: true },
});
