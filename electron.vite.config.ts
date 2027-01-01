import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } } }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      // phone.html is opened by whatever browser the phone has, not by Electron.
      target: 'es2020',
      // As files, not as text inside the scripts: the pages may not load data: addresses.
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          connect: resolve(__dirname, 'src/renderer/connect.html'),
          gallery: resolve(__dirname, 'src/renderer/gallery.html'),
          phone: resolve(__dirname, 'src/renderer/phone.html')
        }
      }
    }
  }
})
