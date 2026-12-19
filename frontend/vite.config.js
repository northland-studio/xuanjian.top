import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/uploads': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  },
  // SSR/SSG 构建：把前端依赖（react / react-router / tiptap…）全部打进单一 Node bundle，
  // 这样生产只需要 frontend/dist-ssr/entry-server.js 一个文件，不用在服务器上装前端 node_modules。
  ssr: {
    noExternal: true,
    target: 'node'
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        // 把第三方库切成长期稳定的 vendor chunk：业务改动时只有 index-*.js 变哈希，
        // react / 编辑器 / hls 等大块保持原文件名，可被浏览器和 CDN 长期缓存。
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          const p = id.replace(/\\/g, '/');
          if (/node_modules\/(react|react-dom|scheduler)\//.test(p)) return 'vendor-react';
          if (/node_modules\/(react-router|react-router-dom)\//.test(p)) return 'vendor-router';
          return undefined;
        }
      }
    }
  }
})
