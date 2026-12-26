'use strict'

window.stationHome = (() => {
  function kindOf(p) {
    return /^pv\d+\./.test(p.id) ? 'solar' : /^ess\d+\./.test(p.id) ? 'storage' : 'power'
  }
  function equipment(p, key) {
    return pointById(p.id.slice(0,p.id.lastIndexOf('.')+1)+key)
  }
  function stateLabel(p) {
    if (reason(p)) return [reading(p).time ? '上次读数' : '缺测','warn']
    const sw = equipment(p,'s')
    if (sw && !reason(sw) && sw.value === 0) return ['分闸','idle']
    const kind = kindOf(p)
    if (kind === 'storage') return [p.value === 0 ? '待机' : p.value > 0 ? '放电' : '充电',p.value === 0 ? 'idle' : 'ok']
    if (kind === 'solar') return [p.value > 0 ? '发电中' : '待机',p.value > 0 ? 'ok' : 'idle']
    if (sw && !reason(sw) && sw.value === 1) return ['合闸','ok']
    return ['','']
  }
  function illustrate(point, label) {
    const kind = kindOf(point)
    const [state,cls] = stateLabel(point)
    const healthy = !reason(point)
    const flow = healthy && point.value !== 0 && state !== '分闸'
    if (state) label.append(el('small','reading-mode '+cls,state))
    window.stationArt.mount($('stationArt'),{kind,active:!sample && flow,online:healthy,reverse:point.value < 0})
  }

  function health(points,devices,active) {
    const root = $('shortcuts')
    const good = points.filter(p=>!reason(p)).length
    const online = Array.from(devices.values()).filter(rows=>rows.some(p=>!reason(p))).length
    const cards = [
      ['showDevices','cabinet','设备在线',online,devices.size,()=>switchTab('devices',true)],
      ['showPoints','pulse','有效测点',good,points.length,()=>switchTab('points',true)],
      ['showActive','alarm','未恢复',active.length,null,()=>{
        resetAlarmFilters()
        $('status').value = 'active'
        switchTab('alarms')
      }],
    ]
    for (const [id,symbol,title,n,max,open] of cards) {
      let cell = $(id)
      if (!cell) {
        cell = button('shortcut','',open)
        cell.id = id
        const name = el('span')
        name.append(icon(symbol),title)
        cell.append(name,el('b'),el('small'))
        root.append(cell)
      }
      const valid = max == null ? alarmFeed.data && !alarmFeed.error : feed.data && !feed.error
      const count = cell.querySelector('b')
      count.textContent = valid ? n : '—'
      cell.querySelector('small').textContent = max == null ? '条' : ' / '+(feed.data ? max : '—')
      cell.classList.toggle('alerted',valid && max == null && n>0)
      cell.classList.toggle('partial',valid && max != null && n<max)
    }
  }

  function labelForNode(p) {
    const name = p.device || p.name
    return name.replace(/回路$/,'').replace(/^低压备用出线$/,'备用').replace(/出线柜$/,'')
  }
  function setPanel(root,title,tool,callback) {
    const head = el('div','section-title')
    const action = button('link','',callback)
    action.append(tool,icon('next'))
    head.append(el('h3','',title),action)
    const card = el('div','flow-card group')
    root.append(head,card)
    return card
  }
  function distribution(root,rows,solar) {
    const signature = JSON.stringify(rows.map(p=>[p.id,p.device]))
    if (root.dataset.layout !== signature) {
      root.textContent = ''
      root.dataset.layout = signature
      const card = setPanel(root,solar ? '逆变器出力' : '支路功率',solar ? '出力分析' : '负荷分析',()=>changeAnalysis('power'))
      const toggle = button('flow-toggle','查看排行',()=>{
        card.hidden = !card.hidden
        toggle.setAttribute('aria-pressed',String(card.hidden))
        toggle.textContent = card.hidden ? '查看分布' : '查看排行'
        $('ranking').hidden = !card.hidden
      })
      toggle.setAttribute('aria-pressed','false')
      toggle.id = 'flowToggle'
      root.firstChild.firstChild.append(toggle)
      const legend = el('div','flow-legend')
      legend.append(el('span'),el('strong'))
      const track = el('div','flow-track')
      track.setAttribute('aria-hidden','true')
      const grid = el('div','flow-grid')
      for (const p of rows) {
        const node = pointAction(p,'flow-node')
        node.append(el('span','flow-name',labelForNode(p)),el('strong'),el('small'))
        track.append(el('i'))
        grid.append(node)
      }
      card.append(legend,track,grid)
    }
    const total = rows.reduce((n,p)=>n+(reason(p) ? 0 : Math.abs(p.value)),0)
    const valid = rows.filter(p=>!reason(p))
    const sum = valid.reduce((n,p)=>n+p.value,0)
    const legend = root.querySelector('.flow-legend')
    legend.firstChild.textContent = (valid.length === rows.length ? '合计' : '有效 '+valid.length+'/'+rows.length)+' · kW'
    legend.lastChild.textContent = valid.length ? String(+sum.toFixed(2)) : '—'
    const track = root.querySelector('.flow-track')
    const grid = root.querySelector('.flow-grid')
    rows.forEach((p,i)=>{
      const share = reason(p) || !total ? 0 : Math.abs(p.value)/total
      const node = grid.children[i]
      track.children[i].style.flexGrow = String(share)
      node.children[1].textContent = reason(p) ? '—' : valueOf(p)
      const [state] = stateLabel(p)
      node.lastChild.textContent = reason(p) ? '缺测' : (state === '分闸' || !total) ? state || '—' : (share*100).toFixed(1)+'%'
      node.classList.toggle('inactive',!share)
    })
  }

  function storage(root,p) {
    if (root.dataset.layout !== 'storage') {
      root.textContent = ''
      root.dataset.layout = 'storage'
      const card = setPanel(root,'电池状态','充放电分析',()=>changeAnalysis('power'))
      card.append(el('div','battery-cells'),el('div','storage-ranges'))
      for (let i=0;i<20;i++) card.firstChild.append(el('i'))
    }
    const soc = equipment(p,'soc')
    const level = soc && !reason(soc) ? soc.value : 0
    const track = root.querySelector('.battery-cells')
    track.hidden = !soc || !!reason(soc)
    Array.from(track.children).forEach((cell,i)=>cell.classList.toggle('charged',i*5<level))
    const ranges = root.querySelector('.storage-ranges')
    ranges.textContent = ''
    for (const [key,title,unit,factor] of [['v','单体压差','mV',1000],['t','单体温差','℃',1]]) {
      const min = equipment(p,key+'min'), max = equipment(p,key+'max')
      if (!min || !max) continue
      const valid = !reason(min) && !reason(max) && min.time === max.time && min.gatewayId === max.gatewayId &&
        max.value >= min.value && min.unit === max.unit && (key === 'v' ? min.unit === 'V' : min.unit === '℃')
      const row = pointAction(max,'battery-range')
      row.append(el('span','',title),el('strong','',valid ? (+((max.value-min.value)*factor).toFixed(2))+' '+unit : '—'),
        el('small','',valid ? min.value+' – '+max.value+' '+max.unit : '无同步读数'))
      ranges.append(row)
    }
  }

  function update(points,main) {
    const root = $('flowPanel')
    const kind = main && kindOf(main)
    const solar = kind === 'solar'
    const feeders = points.filter(p=>p.device && p.unit === 'kW' && (solar ? /^pv\d+\.p$/ : /^out\d+\.p$/).test(p.id))
      .sort((a,b)=>a.id.localeCompare(b.id,'en',{numeric:true}))
    const useStorage = kind === 'storage' && equipment(main,'soc')
    root.hidden = !useStorage && !feeders.length
    if (root.hidden) {
      root.textContent = ''
      delete root.dataset.layout
    } else if (useStorage) storage(root,main)
    else distribution(root,feeders,solar)
    const toggle = $('flowToggle')
    $('ranking').hidden = !!toggle && toggle.getAttribute('aria-pressed') !== 'true'
  }
  function gatewayHealth() {
    const host = $('gatewayHealth')
    const link = gateway()
    const rows = link.channels && link.channels.length ? link.channels : link.gatewayId ? [link] : []
    host.textContent = ''
    host.hidden = !rows.length
    if (!rows.length) return
    const head = title(sample ? '采样时网关' : '采集链路','profile')
    const group = el('div','group')
    for (const c of rows) {
      const row = button('row gateway-entry','',()=>switchTab('profile'))
      const name = el('div','grow')
      const status = connectionStatus(c)
      name.append(el('strong','',c.gatewayId || '网关'),el('small','','最后接收 '+date(c.lastReceivedAt,true)))
      row.append(icon('network'),name,el('span',status === '已连接' ? 'ok' : 'warn',status),icon('next'))
      group.append(row)
    }
    host.append(head,group)
  }
  return {health,illustrate,update,gatewayHealth}
})()
