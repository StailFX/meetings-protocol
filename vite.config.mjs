import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  build: {
    modulePreload: false,
    rollupOptions: {
      input: 'src/entry.tsx',
      preserveEntrySignatures: 'strict',
      output: { format: 'system', entryFileNames: 'index.js', chunkFileNames: 'assets/[name]-[hash].js' }
    }
  }
})
