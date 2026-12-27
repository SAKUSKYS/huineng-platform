<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Copy, Download, Printer, RefreshCw } from 'lucide-vue-next'
import { encode } from 'uqr'
import type { Point } from './model'
import { requestAccess, type MobileAccess } from './mobileAccess'
import { routeHref } from './navigation'
import OpsDialog from './OpsDialog.vue'

type Item = { name: string; code: string }
const props = defineProps<{ devices: Item[]; points: Point[] }>()
defineEmits<{close: []}>()
const access = shallowRef<MobileAccess>()
const busy = ref(false), failure = ref(''), feedback = ref('')
const picked = ref<string[]>([]), preview = ref('')
const address = computed(() => access.value?.origin)
const items = computed(() => {
  const names = new Map<string, Set<string>>(), codes = new Map<string, Set<string>>()
  for (const p of props.points) {
    const code = p.id.split('.')[0]
    if (!names.has(code)) names.set(code, new Set())
    if (!codes.has(p.device)) codes.set(p.device, new Set())
    names.get(code)!.add(p.device)
    codes.get(p.device)!.add(code)
  }
  return props.devices.map(({ name, code }) => ({
    name, code, valid: /^[a-zA-Z0-9_-]{1,64}$/.test(code) && names.get(code)?.size === 1 && codes.get(name)?.size === 1,
  }))
})
const available = computed(() => items.value.filter(d => d.valid))
const selected = computed(() => available.value.filter(d => picked.value.includes(d.code)))
const current = computed(() => available.value.find(d => d.code === preview.value) ?? available.value[0])
const payload = (item: Item) => JSON.stringify({ type:'huineng-device', version:1, origin:address.value, code:item.code })
const image = computed(() => current.value && address.value ? label(current.value) : '')
const controller = new AbortController()
let printer: HTMLIFrameElement | undefined

async function read() {
  if (busy.value) return
  busy.value = true
  failure.value = feedback.value = ''
  access.value = undefined
  try {
    access.value = await requestAccess(AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
    picked.value = available.value.map(d => d.code)
  } catch { failure.value = '未能读取站点绑定地址' }
  finally { busy.value = false }
}
onMounted(read)
onBeforeUnmount(() => { controller.abort(); printer?.remove() })

// A single 2:1 artwork is used for preview, PNG export and the print sheet.
function label(item: Item) {
  const matrix = encode(payload(item), { ecc:'M', border:4 })
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 540
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0,0,1080,540)
  const scale = Math.floor(510 / matrix.size)
  const edge = Math.floor((540 - scale * matrix.size) / 2)
  ctx.fillStyle = '#000'
  matrix.data.forEach((row,y) => row.forEach((dot,x) => {
    if (dot) ctx.fillRect(edge+x*scale, edge+y*scale, scale, scale)
  }))
  ctx.fillRect(546,100,480,4)
  ctx.font = 'bold 32px sans-serif'
  ctx.fillText(access.value!.name, 546, 79, 480)
  ctx.font = 'bold 60px sans-serif'
  ctx.fillText(item.name, 546, 220, 480)
  ctx.font = 'bold 54px monospace'
  ctx.fillText(item.code, 546, 304, 480)
  ctx.font = '32px sans-serif'
  ctx.fillText('设备档案', 546, 415)
  ctx.font = '26px monospace'
  ctx.fillText(new URL(address.value!).host, 546, 466, 480)
  return canvas.toDataURL('image/png')
}
async function copy() {
  if (!current.value || !address.value) return
  const item = current.value
  try {
    await navigator.clipboard.writeText(payload(item))
    feedback.value = item.code + ' · 标签数据已复制'
  } catch { feedback.value = '无法访问剪贴板' }
}
async function print() {
  if (busy.value || !selected.value.length || !address.value) return
  feedback.value = ''
  busy.value = true
  try {
    printer?.remove()
    printer = document.createElement('iframe')
    printer.title = '设备标签打印稿'
    printer.style.cssText = 'position:fixed;left:-200vw;width:210mm;height:297mm;border:0'
    document.body.append(printer)
    const doc = printer.contentDocument!
    const sheet = doc.createElement('style')
    sheet.textContent = '@page{size:A4 portrait;margin:10mm}body{margin:0;font-size:0}section{break-inside:avoid;display:flex}img{width:90mm;height:45mm;box-sizing:border-box;border:.15mm dashed #aaa}'
    doc.head.append(sheet)
    let row: HTMLElement
    const photos = selected.value.map((item,i) => {
      if (i % 2 === 0) row = doc.body.appendChild(doc.createElement('section'))
      const img = doc.createElement('img')
      img.alt = item.name
      img.src = label(item)
      row.appendChild(img)
      return img.decode()
    })
    await Promise.all(photos)
    if (!controller.signal.aborted) printer.contentWindow!.print()
  } catch { feedback.value = '打印稿生成失败' }
  finally { busy.value = false }
}
</script>

<template>
  <OpsDialog class="device-labels" title="设备标签" :subtitle="address || '移动端接入'" @close="$emit('close')">
    <p v-if="failure" role="alert">{{ failure }}　<button class="ops-button" @click="read"><RefreshCw :size="14"/>重新读取</button></p>
    <p v-else-if="!access">正在读取站点信息</p>
    <p v-else-if="!access.configured">本站尚未设置移动端地址　<a v-if="access.canManage" :href="routeHref('settings',{tab:'mobile'})">移动端接入</a></p>
    <div v-else class="sheet">
      <div class="roster">
        <label><input type="checkbox" :checked="!!available.length && selected.length === available.length"
          :indeterminate="!!selected.length && selected.length !== available.length"
          @change="picked = selected.length === available.length ? [] : available.map(d=>d.code)" />当前筛选　{{selected.length}} / {{items.length}}</label>
        <div v-for="d in items" :key="d.code" class="entry" :class="{active:current?.code===d.code}">
          <input type="checkbox" v-model="picked" :value="d.code" :disabled="!d.valid" :aria-label="'选择'+d.name"/>
          <button :disabled="!d.valid" @click="preview=d.code;feedback=''">{{d.name}}<small>{{d.valid ? d.code : '编码不唯一'}}</small></button>
        </div>
      </div>
      <section v-if="current">
        <img :src="image" :alt="current.name + '设备标签'"/>
        <div class="tools">
          <a class="ops-button" :href="image" :download="current.code+'-设备标签.png'"><Download :size="14"/>下载单张</a>
          <button class="ops-button" @click="copy"><Copy :size="14"/>复制 NFC 数据</button>
        </div>
        <small role="status">{{feedback}}</small>
        <footer><span>A4　90 × 45 mm</span><button class="ops-button" :disabled="busy||!selected.length" @click="print"><Printer :size="15"/>打印 {{selected.length}} 张</button></footer>
      </section>
      <p v-else>没有可唯一识别的设备</p>
    </div>
  </OpsDialog>
</template>

<style scoped>
dialog.device-labels{width:min(790px,96vw)}
.sheet{display:grid;grid-template-columns:minmax(190px,1fr) minmax(0,1.75fr);gap:18px;align-items:start}
.roster{max-height:min(48vh,440px);overflow:auto;border:1px solid var(--business-rule)}
label,.entry,.tools,footer{display:flex;gap:10px;align-items:center}
label,.entry{padding:0 10px;min-height:38px;border-bottom:1px solid var(--business-rule)}
label{position:sticky;top:0;background:var(--theme-surface-raised);z-index:1}
.entry button{border:none;background:none;color:inherit;text-align:left;font:inherit;flex:1;overflow-wrap:anywhere;padding:6px 0;cursor:pointer}
.entry button:disabled{opacity:.6;cursor:default}
.active{color:var(--theme-link);background:color-mix(in srgb,currentColor 10%,transparent)}
small{display:block;font-size:12px;color:var(--theme-text-muted)}
img{display:block;width:100%;margin-bottom:12px}
.tools,footer{flex-wrap:wrap;justify-content:space-between;font-size:13px;margin:10px 0}
footer{padding-top:12px;border-top:1px solid var(--business-rule)}
a{color:var(--theme-link)}
@media(max-width:680px){.sheet{grid-template-columns:minmax(0,1fr);gap:12px}.roster{max-height:24vh}}
</style>
