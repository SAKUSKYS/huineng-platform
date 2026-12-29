import { preview } from 'vite'
import { fileURLToPath } from 'node:url'

const port=Number(process.env.HN_EXPERIENCE_PORT || 18768)
if (!Number.isInteger(port) || port<1 || port>65535) throw Error('无效的本机端口')
const server=await preview({
  root:fileURLToPath(new URL('.',import.meta.url)),
  configFile:false,envFile:false,publicDir:false,appType:'mpa',
  preview:{host:'127.0.0.1',port,strictPort:true,cors:false},
})
server.printUrls()
