import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    alias: {
      '@referat-ai/document-model': resolve(__dirname, 'packages/document-model/src/index.ts'),
      '@referat-ai/tex-exporter': resolve(__dirname, 'packages/tex-exporter/src/index.ts'),
    },
  },
  css: {
    modules: {
      localsConvention: 'camelCase',
    },
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler',
      },
    },
  },
  build: {
    outDir: 'dist/lib',
    emptyOutDir: false,
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'ReferatTexEditor',
      formats: ['es'],
      fileName: () => 'tex-editor.js',
      cssFileName: 'tex-editor',
    },
  },
});
