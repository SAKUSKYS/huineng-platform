import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const provider = new URL('../../provider/site/', import.meta.url)
const control = new URL('../../control/site/', import.meta.url)

// Explicit entry points and dependencies. Do not copy bridges, archives, the
// manufacturer's catalogue or any other files added to site/ in the future.
const modules = [
  'api-console', 'app', 'architecture', 'architecture-flow', 'authorization-page', 'authorization-state',
  'customer', 'customer-provisioning', 'desk', 'fixtures', 'gateway-points', 'help', 'inventory-defaults',
  'inventory-page', 'inventory-state', 'mobile', 'notification-templates', 'reference-articles',
  'reference-library', 'select-enhancer', 'service-sla', 'service-workorders', 'site-controls', 'state',
  'status', 'ticket-sla', 'tickets', 'topology',
]
const pages = [
  [provider, 'index', 'manage', 'provider'],
  [provider, 'customer', 'manage/customer', 'customer'],
  [provider, 'tickets', 'manage/tickets', 'tickets'],
  [provider, 'help', 'manage/help', 'help'],
  [control, 'index', 'control', 'control'],
  [provider, 'status', 'status', 'monitor'],
]

function required(source, pattern, replacement) {
  if (source.search(pattern) < 0) throw new Error('管理台源码结构已变化，请复核体验版适配项 ' + pattern)
  return source.replace(pattern, replacement)
}

function htmlPage(source, directory, id, styles) {
  const base = directory.split('/')[0]
  const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'"
  const header = [
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">',
    '<meta name="demo-ops" content="' + id + '">',
    '<script src="/guard.js"></script>',
    '<link rel="stylesheet" href="/manage/experience.css">',
  ].join('\n  ')
  if (id === 'provider') source = required(source, /<!-- service-status -->/,
    '<meta name="service-status" content="enabled" data-architecture="enabled" data-topology="enabled" data-control-port="6" data-port="7">')
  const note = id === 'control' ? '只读预览，授权与账号仅为示例' :
    id === 'monitor' ? '检测演示页面与网关样本的可读性' : '网关快照 · 编辑仅在当前标签页有效'
  const strip = '<div class="ops-demo"><b>在线体验</b><span>' + note + '</span>' +
    (id === 'provider' ? '' : '<a href="/manage/">服务方主平台</a>') +
    '<div data-demo-nav></div></div>'
  source = source.replace(/\b(src|href)="\/?([\w-]+\.(css|js))(?:\?[^"]*)?"/g, (_, attr, name, type) => {
    if (type === 'css') styles.add(name)
    return attr + '="/' + base + '/' + name + '"'
  })
  source = required(source, /<meta charset="utf-8">/, '$&\n  ' + header)
  return required(source, /<body[^>]*>/, '$&\n  ' + strip)
}

// Retain control centre tables, filters and tabs. No login, ticket exchange,
// password fields, tenant editing or policy publishing in this build.
function adaptControl(source) {
  source = required(source, /function notify\([\s\S]*?(?=function tenantFilter\()/, [
    'function showSites(id) { page = "站点授权"; filter = id; render() }',
    'function refresh() { render() }',
    'const alertBox = () => el("div", { role: "alert" })',
    '',
  ].join('\n'))
  source = required(source, /    if \(!admin\) \{[\s\S]*?(?=\n  \}\))/, [
    "    return [...cells, label('体验版', '仅供预览'),",
    "      el('a', { href: demoBase(site.port) + '/' }, '进入站点')]",
  ].join('\n'))
  source = required(source, /async function logout\([\s\S]*?(?=  const tools = actions\(\))/, [
    'function render() {',
    '  logView("查看", page + (filter ? " · " + tenantName(filter) : ""))',
    '  state = control()',
    '  profile.replaceChildren(el("span", null, state.user.displayName))',
    '  main.replaceChildren()',
    '  const admin = true',
    '',
  ].join('\n'))
  source = required(source, /window.addEventListener\('pagehide'[\s\S]*$/, '')
  return source
    .replace(/button\('编辑租户'.*?'link'\)/, "button('查看站点', () => showSites(t.id), 'link')")
    .replace(/user.administrator \? '—' : button\('编辑账号'.*?'link'\)/, "'只读'")
    .replace(/^\s*tools.append\(button\('新增租户'.*$/m, '')
    .replace(/tools.append\(tenantFilter\(\), button\('新增账号'.*$/m, 'tools.append(tenantFilter())')
    .replace(/site\.instanceId \+ \(admin .*?: ''\)/, 'site.instanceId')
    .replace(/const pending = state.instances[^\n]*\n\s*subtitle = [^\n]*/, "subtitle = state.instances.length + ' 个示例站点 · 授权信息仅供查看'")
    .replace('版本与回执', '版本')
    .replace('最近 100 条操作', '当前会话最近 100 条查看记录')
}

function adaptProvider(name, source) {
  switch (name) {
    case 'app':
      source = required(source, /const controlPort = [\s\S]*?(?=const groups = )/,
        "const externalPages = [{ name: '控制中心', path: '/control/', context: '客户服务', image: 'arrowUp' }]\n")
      source = required(source, /const localSites = .*/,
        'const localSites = demoSites.map(({ port, id: instance, tenantId: id }) => ({ port, instance, id }))')
      source = required(source, /' · 127\.0\.0\.1:' \+ port/, "' · ' + demoBase(port) + '/'")
      source = required(source, /'本机 · ' \+ escape\(id\) \+ ' · ' \+ port/, "'演示 · ' + escape(id)")
      source = required(source, /const customerTypes = .*/,
        "const customerTypes = { 1: '综合站', 2: '配电房', 3: '光伏站', 4: '储能站' }")
      break
    case 'state':
      source = required(source, /export function localCustomerForOrigin\([\s\S]*?\n\}/,
        'export function localCustomerForOrigin(id) { return demoSites.find(s => s.port === id)?.tenantId }')
      source = source.replaceAll('huineng.provider.demo', 'hn.demo.ops.provider')
        .replace('memory = normalize(eligible(old) ? old : seed())', 'write(normalize(eligible(old) ? old : seed()))')
      break
    case 'authorization-page':
      source = required(source, /const scopeNote = .*/, "const scopeNote = '仅修改本次体验的授权记录，客户站的实际功能不受影响。'")
        .replace('平台授权已保存。', '已保存演示授权记录。')
      break
    case 'tickets':
      source = required(source, /function getHostOrigin\([\s\S]*?(?=function reportHeight)/, 'function postToHost() {}\n')
      source = required(source, /if \(frame && window\.parent !== window\) \{[\s\S]*?\n\}/, '')
      source = source.replace(/const frame = .*/, 'const frame = false').replace(/const hostOrigins = .*/, '')
      break
    case 'fixtures':
      source = required(source, /    requests: \[/, [
        "    tickets: [{ id: 'SV-0001', customerId: 'HN-PV', siteId: 'PV-01', type: 'configuration',",
        "      subject: '核对东西区逆变器的网关归属', description: '请在网关与点表中核对两个分区的设备绑定。',",
        "      priority: 2, status: 'submitted', createdAt: now, updatedAt: now, assignee: null,",
        "      history: [{ id: 'request-1', role: 'customer', actor: '光伏值班人员', action: 'submitted',",
        "        message: '请在网关与点表中核对两个分区的设备绑定。', time: now }] }],",
        '    requests: [',
      ].join('\n'))
      break
    case 'gateway-points':
      source = source.replace("'http://127.0.0.1:' + station.port", 'station.port')
        .replace('hn.gateway-points.v1.', 'hn.demo.ops.gateway-points.v1.')
        .replace("delivery.delivered + ' / ' + delivery.attempts", 'delivery.delivered')
        .replace('已确认 / 尝试', '样本帧数')
      break
    case 'inventory-state':
      source = source.replace('yq-catalog.json', 'demo-catalog.json')
      break
    case 'inventory-page':
      source = source.replace('基于 YQ 产品资料核对型号、接口、测点与事件。', '查看演示型号的接口与测点。')
        .replace('仅保存在本机', '仅保存在当前标签页')
      break
    case 'architecture':
      source = source.replace("'http://127.0.0.1:' + service.port", 'demoBase(service.port)')
        .replace('本次运行确认 ', '已读取样本 ').replace(' / ${escape(info.attempts)} 帧', ' 帧')
        .replace('<span>失败 ${escape(info.failures)} 次</span>', '')
        .replace('独立 SQLite 业务库', '独立演示样本')
      break
    case 'topology':
      source = source.replace('http://127.0.0.1:${number}/', '${demoBase(number)}/')
      break
    case 'status':
      source = source.replace('http://127.0.0.1:${Number(port)}/', '/status/')
        .replaceAll('24h 可用率', '读取成功率').replaceAll('24h 平均响应', '平均读取耗时')
        .replaceAll('24h 采样', '近期读取').replace('近 24 小时正常采样占比', '本标签页最近 60 次读取成功占比')
        .replace('每 ${snapshot.intervalSeconds} 秒检测', '每 ${snapshot.intervalSeconds} 秒读取演示资源')
        .replace("notice = manual ? '检测完成'", "notice = manual ? '静态资源检测完成'")
      break
    case 'notification-templates':
      source = required(source, /query\('\[data-nt-publish\]'\)\.disabled = .*/, "query('[data-nt-publish]').disabled = true")
      source = source.replace('disabled>发布版本', 'disabled>体验版不可发布')
        .replace('保存并发布后生效', '仅可保存在当前标签页').replace('草稿待发布', '会话草稿')
      break
    case 'api-console':
      source = source.replace('window.fetch.bind(window)', 'fetch')
        .replace("copyButton('复制 URL', url)", "copyButton('复制演示路径', () => target)")
      break
  }
  return source
    .replace(/href="http:\/\/127\.0\.0\.1:' \+\s+port \+ '/g, 'href="\' + demoBase(port) + \'')
    .replaceAll(/(customer|tickets|help)\.html/g, '/manage/$1/')
    .replaceAll(/ target="_blank" rel="noopener(?: noreferrer)?"/g, '').replaceAll('（新标签页）', '')
    .replaceAll('localStorage', 'sessionStorage')
    .replaceAll('YQK-9200B', 'demo-feeder').replaceAll('YQK-9200', 'demo-meter')
    .replaceAll('本机部署', '网关快照').replaceAll('本机服务监测', '静态体验监测')
    .replaceAll('本机档案', '演示档案').replaceAll('本机站点', '演示站点')
    .replaceAll('本机端口', '体验编号').replaceAll('端口', '体验编号')
    .replaceAll('编号或体验编号', '编号').replaceAll("'本机'", "'演示'").replaceAll('>本机<', '>演示<')
    .replaceAll('本机已生效', '演示记录已更新').replaceAll('本机存储', '会话存储')
    .replaceAll('本机草稿', '会话草稿').replaceAll('已保存在本机', '已保存在当前标签页')
    .replaceAll('本机记录', '演示记录').replaceAll('本机已', '会话中已')
    .replaceAll('网关生成', '网关快照')
}

const imports = "import { requestOps as fetch, demoBase, demoSites, control, logView } from '/manage/experience.js'\n"

export async function buildOps(out) {
  if (!isAbsolute(out)) throw new TypeError('管理台构建需要绝对输出路径')
  async function emit(path, text) {
    if (/127\.0\.0\.1|localhost|https?:\/\/|localStorage|archives\.html|:187\d\d|\/sso\b|\.postMessage\(/i.test(text)) {
      throw new Error('未隔离的地址或接口 ' + path)
    }
    await writeFile(join(out, path), text)
  }
  for (const [base, input, directory, id] of pages) {
    await mkdir(join(out, directory), { recursive: true })
    const styles = new Set()
    const source = await readFile(new URL(input + '.html', base), 'utf8')
    await emit(directory + '/index.html', htmlPage(source, directory, id, styles))
    for (const file of styles) {
      await emit(directory.split('/')[0] + '/' + file, await readFile(new URL(file, base), 'utf8'))
    }
  }
  for (const file of ['experience.js', 'experience.css']) {
    await emit('manage/' + file, await readFile(new URL(file, import.meta.url), 'utf8'))
  }
  for (const name of modules) {
    const source = await readFile(new URL(name + '.js', provider), 'utf8')
    await emit('manage/' + name + '.js', imports + adaptProvider(name, source))
  }
  await emit('status/status.js', "import '/manage/status.js'\n")
  await emit('control/app.js', imports + adaptControl(await readFile(new URL('app.js', control), 'utf8')))
}
