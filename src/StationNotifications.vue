<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { project } from './projectProfile'
import { activeScenes, isComposed } from './projectScenes'
import { siteDateTime } from './energyCalendar'
import { editable, enabledChannels, enabledLevels, propose, readSetting, saveStations, settingFields, stationRequest,
  stationStatus, summarizeSettings, stationPolicyEvents, type Change, type Proposal, type StationRow } from './stationNotifications'

const isEnterpriseHome = project.modules.includes('project-hub')
const choices = [{ title: '保留', value: undefined }, { title: '开启', value: true }, { title: '关闭', value: false }]
const controller = new AbortController()
const sites = shallowRef<StationRow[]>([])
const selected = ref<string[]>([])
const patch = ref<Proposal>({})
const preview = shallowRef<Change[]>()
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const result = ref('')
const available = computed(() => sites.value.filter(editable))
const selectedRows = computed(() => available.value.filter(row => !isEnterpriseHome || selected.value.includes(row.id)))
const changes = computed(() => selectedRows.value.flatMap(row => propose(row, patch.value) ?? []))
const all = computed(() => available.value.length > 0 && selectedRows.value.length === available.value.length)
const first = computed(() => available.value[0])
const groups = [{ title: '通知渠道', fields: settingFields.slice(0, 4) }, { title: '告警与恢复', fields: settingFields.slice(4) }]
function reset() {
  patch.value = {}
  preview.value = undefined
  result.value = error.value = ''
}
async function load() {
  if (loading.value || saving.value) return
  loading.value = true
  error.value = result.value = ''
  try {
    const rows = await stationRequest(isEnterpriseHome, controller.signal)
    sites.value = isEnterpriseHome && isComposed ? rows.filter(row => activeScenes.some(id => id === row.profile)) : rows
    selected.value = selected.value.filter(id => sites.value.some(row => row.id === id && editable(row)))
  } catch {
    sites.value = []
    selected.value = []
    error.value = '未能读取站级通知策略，请检查连接和管理权限后重试。'
  } finally { loading.value = false }
}

async function submit() {
  if (saving.value || !preview.value?.length) return
  const batch = preview.value
  saving.value = true
  result.value = error.value = ''
  try {
    const results = await saveStations(isEnterpriseHome, batch, controller.signal)
    if (controller.signal.aborted) return
    sites.value = sites.value.map(row => results.get(row.id) ?? row)
    const rows = [...results.values()]
    const saved = rows.filter(row => row.status === 'saved').length
    const conflicts = rows.filter(row => row.status === 'conflict')
    const failed = batch.length - saved
    selected.value = conflicts.map(r => r.id)
    if (!failed) patch.value = {}
    const summary = '保存并核对成功 ' + saved + ' / ' + batch.length + ' 站。'
    if (!failed) result.value = summary
    else error.value = summary + (conflicts.length ? '已读取冲突站点的最新策略，请核对差异后重新预览。' : '') +
      (failed > conflicts.length ? '其余站点未确认保存，请刷新核对。' : '')
    if (!isEnterpriseHome) stationPolicyEvents.dispatchEvent(new Event('change'))
    preview.value = undefined
  } finally { saving.value = false }
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="business-surface notification-panel station-policy" aria-labelledby="station-policy-title">
    <header class="notification-section-heading policy-heading">
      <div>
        <h2 id="station-policy-title">{{ isEnterpriseHome ? '多站告警策略' : '本站告警策略' }}</h2>
        <p><template v-if="isEnterpriseHome && isComposed">仅列出当前组合中的子站。</template>站级策略限定站外订阅范围，个人偏好保持不变。当前仅保存策略，不实际发送消息。</p>
      </div>
      <button v-if="!preview" type="button" class="button outline" :disabled="loading" @click="load">
        <RefreshCw :size="15" :stroke-width="1.5" />刷新策略
      </button>
    </header>
    <p v-if="error || result" class="policy-message" :class="{ problem: error }" :role="error ? 'alert' : 'status'">{{ error || result }}</p>
    <div v-if="loading" class="notification-empty" role="status">正在读取站点策略…</div>
    <template v-else-if="preview">
      <div class="policy-heading policy-subhead">
        <h3>核对变更 · {{ preview.length }} 站</h3>
        <span>已跳过 {{ selectedRows.length - preview.length }} 个无变化站点</span>
      </div>
      <article v-for="change in preview" :key="change.row.id" class="policy-diff">
        <div><strong>{{ change.row.name }}</strong><small>版本 {{ change.row.revision }}</small></div>
        <div><span v-for="text in change.changes" :key="text">{{ text }}</span></div>
        <div><small>保存后</small>{{ summarizeSettings(change.settings) }}
          <strong v-if="!enabledChannels(change.settings) || !change.settings.levels.length" class="problem">将暂停本站全部站外订阅</strong>
        </div>
      </article>
      <footer class="policy-footer">
        <span>保存时会核对版本，冲突站点需重新确认。</span>
        <button type="button" class="button outline" :disabled="saving" @click="preview = undefined">返回修改</button>
        <button type="button" class="button primary" :disabled="saving" @click="submit">{{ saving ? '正在核对保存结果…' : '确认保存 ' + preview.length + ' 站' }}</button>
      </footer>
    </template>
    <template v-else-if="sites.length">
      <div v-if="isEnterpriseHome" class="policy-heading policy-subhead">
        <label class="notification-check"><input type="checkbox" :checked="all" :indeterminate="selectedRows.length > 0 && !all"
          :disabled="!available.length" @change="selected = all ? [] : available.map(s => s.id)" />全选可配置站点</label>
        <span>已选 {{ selectedRows.length }} / {{ available.length }} 站 · 已认领站点仅限本站管理员修改</span>
      </div>
      <div class="policy-sites" role="group" aria-label="站点当前策略">
        <div v-for="row in sites" :key="row.id" class="policy-site" :data-policy-status="row.status">
          <label><input v-if="isEnterpriseHome" v-model="selected" type="checkbox" :value="row.id" :disabled="!editable(row)" :aria-label="'选择' + row.name" />
            <strong>{{ row.name }}</strong></label>
          <div v-if="row.settings">
            {{ enabledChannels(row.settings) || '未选渠道' }}
            <small>{{ enabledLevels(row.settings) || '未选等级' }} · {{ row.settings.includeRecovery ? '含恢复' : '不含恢复' }}
              {{ !enabledChannels(row.settings) || !row.settings.levels.length ? ' · 订阅暂停' : '' }}</small>
          </div>
          <span v-else>策略不可读</span>
          <div v-if="row.revision !== null">版本 {{ row.revision }}
            <small>{{ row.updatedBy === 'enterprise' ? '综合站' : row.updatedBy === 'station' ? '本站' : '初始策略' }}
              {{ row.updatedAt ? siteDateTime(row.updatedAt) : '' }}</small>
          </div>
          <span v-else>—</span>
          <span :class="{ problem: ['conflict', 'unknown'].includes(row.status), success: row.status === 'saved' }">{{ stationStatus[row.status] }}</span>
        </div>
      </div>
      <template v-if="first">
        <div class="policy-editor">
          <fieldset v-for="group in groups" :key="group.title">
            <legend>{{ group.title }}</legend>
            <div v-for="item in group.fields" :key="item.field" class="policy-field">
              <template v-if="isEnterpriseHome">
                <span>{{ item.label }}</span>
                <div class="business-segments" role="group" :aria-label="item.label">
                  <button v-for="option in choices" :key="option.title" type="button"
                    :aria-pressed="patch[item.field] === option.value" @click="patch[item.field] = option.value">{{ option.title }}</button>
                </div>
              </template>
              <label v-else class="notification-check">
                <input type="checkbox" :checked="patch[item.field] ?? readSetting(first.settings!,item.field)"
                  @change="patch[item.field] = ($event.target as HTMLInputElement).checked === readSetting(first.settings!,item.field)
                    ? undefined : ($event.target as HTMLInputElement).checked" />{{ item.label }}
              </label>
            </div>
          </fieldset>
        </div>
        <footer class="policy-footer">
          <span v-if="isEnterpriseHome">{{ selectedRows.length ? changes.length + ' 站将变更，保留项沿用各站设置。' : '请先勾选要配置的站点。' }}</span>
          <span v-else>{{ changes.length ? '待核对变更 ' + changes[0].changes.length + ' 项' : '当前没有待保存的变更。' }}</span>
          <button type="button" class="button outline" @click="reset">重置修改</button>
          <button type="button" class="button primary" :disabled="!changes.length" @click="preview = changes">预览变更</button>
        </footer>
      </template>
    </template>
    <p v-else-if="!error" class="notification-empty">暂无可管理的站点。</p>
  </section>
</template>

<style scoped src="./notification-settings.css"></style>
<style scoped>
.station-policy { font-size: 14px; line-height: 1.5; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.policy-heading,.policy-footer,.policy-field,.policy-site label { display: flex; align-items: center; gap: 8px; }
.policy-heading,.policy-footer { flex-wrap: wrap; }
.policy-heading,.policy-field { justify-content: space-between; }
.policy-subhead,.policy-message,.policy-footer { padding: 8px 16px; margin: 0; }
.policy-subhead h3 { margin: 0; font-size: 15px; }
.policy-message,.success { color: var(--theme-success); }
.policy-subhead > span,.policy-footer span,.station-policy small { display: block; font-size: 13px; color: var(--theme-text-muted); }
.policy-site,.policy-diff { display: grid; grid-template-columns: 1fr 1.4fr 1fr minmax(105px,.6fr); padding: 8px 16px; align-items: center; gap: 8px 16px; border-top: 1px solid var(--business-rule); }
.policy-sites { max-height: 340px; overflow-y: auto; scrollbar-color: var(--theme-scrollbar) transparent; }
.policy-site[data-policy-status="offline"],.policy-site[data-policy-status="protected"] { color: var(--theme-text-muted); }
.policy-site:has(input:checked) { background: color-mix(in srgb, var(--theme-link) 7%, var(--theme-surface)); }
.policy-editor { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 16px 32px; padding: 16px; border-top: 1px solid var(--business-rule); }
.policy-editor fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
.policy-editor legend { font-size: 14px; font-weight: 650; padding: 0 0 4px; }
.policy-field { min-height: 40px; }
.policy-field .business-segments button { padding-inline: 16px; }
.policy-footer { justify-content: flex-end; border-top: 1px solid var(--business-rule); }
.policy-footer span { margin-inline-end: auto; }
.policy-diff { grid-template-columns: 1fr 1.3fr 1.5fr; }
.policy-diff span,.policy-diff strong { display: block; }
.problem { color: var(--theme-danger); }
@media screen and (min-width:1151px) {
  .station-policy:has(> .policy-sites) { display:flex; flex-direction:column; min-height:100%; }
  .station-policy .policy-sites { flex:1 0 140px; height:0; max-height:none; }
}
@container notification-panel (max-width: 750px) {
  .policy-site { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .policy-editor,.policy-diff { grid-template-columns: minmax(0,1fr); }
  .policy-field .business-segments button { padding-inline: 8px; }
  .policy-footer span { width: 100%; }
}
</style>
