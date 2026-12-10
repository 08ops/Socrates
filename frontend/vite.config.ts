import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the UI runs on :5173 and forwards API calls to the Python server on :8000.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // pdf.js 6 uses very new JS APIs (Map.getOrInsertComputed, Uint8Array.toHex). Its legacy
    // build ships polyfills, so books open in any reasonably recent browser.
    alias: [{ find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' }],
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
  build: { chunkSizeWarningLimit: 2500 },
})
