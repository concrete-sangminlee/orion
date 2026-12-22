import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import tailwindcss from '@tailwindcss/vite'
import fs from 'fs'
import path from 'path'
import { buildContentSecurityPolicy } from './shared/csp'

const isTest = process.env.VITEST === 'true'

export default defineConfig({
  test: {
    // Keep build outputs and agent worktrees (.claude/worktrees) out of discovery.
    exclude: [...configDefaults.exclude, '.claude/**', 'dist/**', 'dist-cli/**', 'dist-electron/**', 'release/**'],
  },
  base: './',
  // pdf.js CMaps (src/documents/pdf.ts) are bundled inline as binary assets.
  assetsInclude: ['**/*.bcmap'],
  build: {
    // Production source maps for debugging
    sourcemap: true,

    // Oxc (Vite's default). Vite minifies worker bundles only with 'oxc', so
    // 'esbuild' here left the Monaco workers unminified.
    minify: 'oxc',

    // Target modern browsers for smaller output
    target: 'esnext',

    // Inline assets smaller than 4KB as base64
    assetsInlineLimit: 4096,

    // Raise warning limit for large vendor chunks
    chunkSizeWarningLimit: 1000,

    // Report compressed sizes after build
    reportCompressedSize: true,

    rollupOptions: {
      output: {
        format: 'es',

        // Cache-busting hashed filenames
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',

        // Long-lived vendor chunks that stay cached across app updates.
        // (Rolldown takes the function form only.)
        manualChunks(id: string) {
          const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1]
          if (!pkg) return undefined
          if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') return 'react-vendor'
          if (pkg === 'zustand') return 'zustand'
          if (pkg === 'lucide-react') return 'lucide'
          // Editor shell: keep the React bindings cacheable without forcing an empty Monaco chunk.
          if (pkg === '@monaco-editor/react' || pkg === '@monaco-editor/loader') return 'monaco-react'
          if (pkg.startsWith('@xterm/')) return 'xterm'
          return undefined
        },
      },
    },
  },
  dev: {
    sourcemap: { js: true, css: true },
  },
  optimizeDeps: {
    // Pre-bundle heavy deps for faster dev startup and HMR
    include: [
      'react',
      'react-dom',
      'zustand',
      'lucide-react',
      'monaco-editor',
      '@xterm/xterm',
      '@xterm/addon-fit',
      '@xterm/addon-web-links',
      '@xterm/addon-search',
      'react-syntax-highlighter',
    ],
  },
  server: {
    // HMR optimization
    hmr: {
      overlay: true,
    },
    // Faster file watching
    watch: {
      usePolling: false,
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    // Remove crossorigin attribute from built HTML (breaks file:// protocol)
    {
      name: 'remove-crossorigin',
      transformIndexHtml(html: string) {
        return html.replace(/ crossorigin/g, '')
      },
    },
    // Production-only CSP (see shared/csp.ts); the dev server needs inline
    // scripts for HMR.
    {
      name: 'orion-content-security-policy',
      apply: 'build',
      transformIndexHtml(html: string) {
        const meta = `<meta http-equiv="Content-Security-Policy" content="${buildContentSecurityPolicy()}" />`
        return html.replace(/<meta charset="UTF-8" \/>/i, (charset) => `${charset}\n    ${meta}`)
      },
    },
    // vite-plugin-electron never empties dist-electron (its entries share it),
    // so chunks of earlier builds piled up there and were packaged too.
    {
      name: 'clean-dist-electron',
      apply: 'build',
      buildStart() {
        fs.rmSync(path.resolve(import.meta.dirname, 'dist-electron'), { recursive: true, force: true })
      },
    },
    // Exclude electron plugins during vitest runs - their Node built-in shims
    // use require() which is not available in vitest's ESM environment
    ...(!isTest ? [
      electron([
        {
          entry: 'electron/main.ts',
          vite: {
            build: {
              outDir: 'dist-electron',
              rollupOptions: {
                external: ['node-pty', 'electron-store', 'chokidar', '@anthropic-ai/sdk'],
              },
            },
          },
        },
        {
          entry: 'electron/preload.ts',
          onstart(args: { reload: () => void }) {
            args.reload()
          },
          // Sandboxed preloads must be CommonJS. The plugin's lib mode would
          // emit an ES module (package.json "type": "module") and its array
          // options merge rather than replace, so build this entry directly.
          vite: {
            build: {
              lib: false,
              rollupOptions: {
                input: 'electron/preload.ts',
                output: { format: 'cjs', entryFileNames: 'preload.cjs', codeSplitting: false },
              },
            },
          },
        },
      ]),
      // No vite-plugin-electron-renderer: the renderer runs with
      // nodeIntegration disabled, and that plugin rewrote Node built-in
      // imports into require() calls that crash it at startup.
    ] : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@shared': path.resolve(import.meta.dirname, 'shared'),
    },
  },
})
