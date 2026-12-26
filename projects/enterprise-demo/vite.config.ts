import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import project from './project.json'
import catalog from '../../provider/site/customer-page-catalog.json'

const root = fileURLToPath(new URL('.', import.meta.url))
const workspace = resolve(root, '../..')
const available = new Set(catalog.pages.filter(item => !item.legacy).map(item => item.id))
const { modules, home } = project
if (!modules.includes(home) || modules.some(id => !available.has(id)) || new Set(modules).size !== modules.length) {
  throw new Error('综合站首页或模块清单无效，请检查 projects/enterprise-demo/project.json')
}
export default defineConfig({
  root,
  publicDir: resolve(workspace, 'public'),
  plugins: [vue(), {
    name: 'enterprise-modules',
    config(config) {
      // Keep CLI --outDir relative to the caller, even with a project-local HTML entry.
      return { build: { outDir: resolve(process.cwd(), config.build?.outDir || resolve(workspace, 'dist')) } }
    },
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { id: 'project-modules', type: 'application/json' },
        children: JSON.stringify({ modules, home }).replaceAll('<', '\\u003c'), injectTo: 'head-prepend' }]
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'project-modules.json', source: JSON.stringify({ modules, home }) })
    },
  }],
  server: {
    proxy: { '/api': 'http://127.0.0.1:18731' },
    fs: { allow: [root, resolve(workspace, 'src'), resolve(workspace, 'node_modules'),
      resolve(workspace, 'provider/site/customer-page-catalog.json')] },
  },
})
