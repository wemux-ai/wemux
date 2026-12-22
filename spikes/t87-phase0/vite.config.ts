import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const here = path.dirname(fileURLToPath(import.meta.url))
const protoUrl = process.env.T87_PROTO_URL || 'http://127.0.0.1:18899'

export default defineConfig({
  root: path.resolve(here, 'web'),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.T87_WEB_PORT || 5187),
    strictPort: true,
    fs: {
      allow: [path.resolve(here, '..', '..')],
    },
    proxy: {
      '/api': {
        target: protoUrl,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  optimizeDeps: {
    include: ['@univerjs/presets', '@univerjs/preset-sheets-core', 'xlsx', '@blocknote/core', '@blocknote/react', '@blocknote/mantine', 'yjs', '@hocuspocus/provider'],
  },
})
