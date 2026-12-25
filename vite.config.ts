import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // Build output and app data are huge and change constantly; watching them froze the dev server.
  server: { port: 1430, strictPort: true, watch: { ignored: ['**/target/**', '**/.cache/**', '**/src-tauri/**', '**/data/**'] } },
  optimizeDeps: { entries: ['index.html'] },
  build: { target: 'chrome120', chunkSizeWarningLimit: 1500 },
})
