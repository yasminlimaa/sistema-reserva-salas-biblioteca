import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api/usuarios': {
        target: process.env.USUARIOS_API_PROXY_TARGET || 'http://127.0.0.1:3003',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/usuarios/, ''),
      },
      '/api/porta': {
        target: process.env.PORTA_API_PROXY_TARGET || 'http://127.0.0.1:3006',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/porta/, ''),
      },
    },
  },
})
