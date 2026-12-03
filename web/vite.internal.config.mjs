import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const local = { host: '127.0.0.1', port: 4181, strictPort: true }

export default defineConfig({
  root: fileURLToPath(new URL('./internal/', import.meta.url)),
  envDir: fileURLToPath(new URL('./', import.meta.url)),
  server: local,
  preview: local,
  build: { outDir: 'dist' },
})
