import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: { index: 'apps/desktop/src/index.ts', cutter: 'apps/desktop/src/cutter.ts' },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: 'apps/desktop/src/preload.ts',
        // sandbox 안의 preload 는 CommonJS 만 읽는다
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'apps/ui',
    build: { rollupOptions: { input: 'apps/ui/index.html' } },
    plugins: [react()],
  },
})
