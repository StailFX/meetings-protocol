import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  build: {
    modulePreload: false,
    rollupOptions: {
      input: 'src/entry.tsx',
      preserveEntrySignatures: 'strict',
      output: { format: 'system', entryFileNames: 'index.js', chunkFileNames: 'assets/[name]-[hash].js' }
    }
  }
})
