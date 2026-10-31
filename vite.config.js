import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // 前端默认直接用绝对地址 http://127.0.0.1:8787 调后端（见 src/api/http.js），
    // 这里的代理只有在把 VITE_API_BASE 置空时才用得上；target 必须与后端端口一致。
    // 两者都可用环境变量覆盖：换后端端口、或让前端走同源（VITE_API_BASE=''）时用得上 ——
    // 走同源就不经过 CORS，也就不必占用固定端口。
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
