import { frameAt } from './replay.mjs'
const byId = id => document.getElementById(id)
const access = window.HNExperience
const data = async name => {
  const response = await fetch('/data/'+name+'.json',{credentials:'omit',redirect:'error'})
  if (!response.ok) throw Error('读取资源失败')
  return response.json()
}
const password = byId('password')
function reveal(visible) {
  password.type=visible?'text':'password'
  byId('show').setAttribute('aria-pressed',String(visible))
  byId('show').setAttribute('aria-label',visible?'隐藏密码':'显示密码')
}
byId('show').onclick=()=>reveal(password.type==='password')
byId('login').onsubmit=async event=>{
  event.preventDefault()
  const submit = event.currentTarget.querySelector('[type=submit]')
  const status = byId('error')
  const input = password.value
  submit.disabled=true
  status.textContent=''
  try {
    if (!window.isSecureContext) {
      status.textContent='请通过 HTTPS 访问体验站。'
      return
    }
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input))
    const digest = Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')
    const config = await data('access')
    if (byId('username').value.trim()===config.user && digest===config.digest) {
      access.start()
      return
    }
    status.textContent='演示账号或密码不正确。'
    password.focus()
  } catch {
    status.textContent='无法载入登录配置，请刷新重试。'
  } finally {
    submit.disabled=false
    password.value=''
    reveal(false)
  }
}

byId('logout').onclick=()=>access.logout()
byId('reset-button').onclick=()=>byId('confirm').showModal()
byId('cancel').onclick=()=>byId('confirm').close()
byId('restore').onclick=()=>access.start()
const stations = [
  ['power','1号配电房','room-power','进线负荷','loadKw'],
  ['solar','东区屋顶光伏电站','pv-field','发电功率','solarKw'],
  ['storage','园区储能电站','battery-park','充放电功率','batteryKw'],
]
function reading(id,number,unit) {
  const text=document.createElement('small')
  text.textContent=unit
  byId(id).replaceChildren(String(number),text)
}
async function openCenter() {
  document.title='项目中心 · 汇能智能'
  document.body.classList.add('signed')
  byId('center').hidden=false
  byId('actions').hidden=false
  for (const [id,title,art,label] of stations) {
    const link=document.createElement('a')
    link.className='project'
    link.href='/'+id+'/'
    link.innerHTML='<img src="/twin-preview/'+art+'.webp" alt=""><h3>'+title+'</h3><p>'+label+'</p><strong id="'+id+'">—</strong><svg><use href="#arrow"/></svg>'
    byId('projects').append(link)
  }
  const [totals,enterprise,...profiles] = await Promise.all([data('counts'),data('enterprise'),...stations.map(([id])=>data(id))])
  for (const [id,unit] of Object.entries({reports:'份',alarms:'条',workorders:'单',visits:'条'})) {
    byId(id).textContent=totals[id]+' '+unit
  }
  const fmt = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
  reading('count',profiles.length,'座')
  function refresh() {
    if (document.hidden) return
    const elapsed=Date.now()-access.started
    const snapshot=frameAt(enterprise,elapsed)
    byId('clock').textContent='网关回放　'+fmt.format(snapshot.timestamp)
    reading('load',snapshot.energy.loadKw.toFixed(1),'kW')
    reading('soc',snapshot.energy.soc.toFixed(1),'%')
    stations.forEach(([id,,,label,key],i)=>{
      const val=frameAt(profiles[i],elapsed).energy[key]
      if (id==='storage') byId(id).previousElementSibling.textContent=val<0?'充电功率':val>0?'放电功率':label
      reading(id,Math.abs(val).toFixed(1),'kW')
    })
  }
  refresh()
  setInterval(refresh,2000)
  document.addEventListener('visibilitychange',refresh)
}
if (access.loggedIn()) openCenter().catch(()=>{byId('failure').textContent='回放数据加载失败，请刷新后重试。'})
else byId('access').hidden=false
