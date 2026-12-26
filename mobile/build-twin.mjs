// Package only the tablet renderer. A platform-only checkout can use the sibling models repository.
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'

const root = fileURLToPath(new URL('../', import.meta.url))
const models = [root,resolve(root,'../huineng-models')].find(base=>existsSync(join(base,'src/twin/scene.ts')))
if (!models) throw new Error('请组装 src/twin 或将 huineng-models 放在平台仓库同级。')
const output = resolve(root,'.qa/android-tools/tablet-twin.js')
const runtime = resolve(root,'mobile/twin')
const result = await build({
  root, configFile:false, publicDir:false, logLevel:'warn',
  resolve:{dedupe:['three'],alias:[
    {find:/^\.\.\/(pointDisplay|readingEvidence|energyCalendar|distributionRoom)$/,replacement:resolve(root,'src').replaceAll('\\','/')+'/$1'},
    {find:/^\.\.?\/projectProfile(?:\.ts)?$/, replacement:join(runtime,'profile.ts')},
    {find:/^\.\.\/\.\.\/src\/twin\//,replacement:resolve(models,'src/twin').replaceAll('\\','/')+'/'},
  ]},
  build:{
    write:false, target:'chrome96', minify:'esbuild', sourcemap:false,
    lib:{entry:join(runtime,'renderer.ts'), name:'HuinengTablet', formats:['iife']},
  },
})
const files = (Array.isArray(result) ? result[0] : result).output
if (files.length !== 1 || files[0].type !== 'chunk') throw new Error('Unexpected tablet assets')
await mkdir(resolve(output,'..'), {recursive:true})
await writeFile(output,files[0].code)
console.log('Packaged tablet 3D module ('+Buffer.byteLength(files[0].code)+' bytes)')
