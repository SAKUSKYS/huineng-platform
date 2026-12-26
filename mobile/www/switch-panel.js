'use strict'

// This sheet is only for the local model. Station and native checks remain mandatory.
window.switchPanel = (() => {
  const states = { sending:'正在下发', awaiting:'等待网关回读', verified:'回读一致',
    mismatch:'回读不一致', timeout:'回读超时', rejected:'操作被拒绝' }
  const pending = r => r.status === 'sending' || r.status === 'awaiting'
  const position = value => value === 0 ? '分闸' : value === 1 ? '合闸' : '未知'
  const bit = value => value === 0 || value === 1
  // Keep unresolved IDs across sheet closes, never retain passwords or codes.
  const outstanding = new Map()
  let current, retryAt = 0

  function allowed(permission) {
    const user = session && session.user
    return session && (session.mode === 'demo' || (session.mode === 'authenticated' &&
      user && !user.mustChangePassword && Array.isArray(user.permissions) &&
      user.permissions.includes(permission) && (permission === 'devices.view' || !user.sso)))
  }
  function localModel() {
    const link = gateway()
    return !sample && station.debug && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) &&
      frame().source === 'simulation' && link.mode === 'simulation' && !link.channels?.length &&
      !!link.gatewayId && allowed('devices.view')
  }
  function link(panel, rows) {
    if (!localModel()) return
    const point = rows.find(p => /^out[123]\.s$/.test(p.id))
    if (!point) return
    const entry = relation('switchOpen', allowed('devices.control') ? '开关操作' : '开关记录',
      () => openSheet('switch',point.id,entry))
    entry.firstChild.prepend(icon('circuit'))
    panel.append(entry)
  }
  function detach() {
    if (current) current.destroy()
    current = null
  }
  function reset() {
    detach()
    outstanding.clear()
    retryAt = 0
  }
  function mount(root,id) {
    if (current && current.id === id) return current.update()
    detach()
    if (!localModel() || !/^out[123]\.s$/.test(id)) return detailBack()
    $('detailBack').hidden = false
    $('favorite').hidden = true
    showText('favoriteError','')
    $('detailTitle').textContent = '开关操作'
    current = panel(root,id)
    current.load()
  }
  function validRecord(r) {
    if (!r || !Object.prototype.hasOwnProperty.call(states,r.status)) return false
    if (r.status !== 'verified' && r.status !== 'mismatch') return true
    return Number.isSafeInteger(r.acceptedAt) && Number.isSafeInteger(r.readAt) &&
      r.acceptedAt >= r.sampleTime && r.readAt > r.acceptedAt && r.readAt <= r.deadline &&
      bit(r.readValue) && (r.readValue === r.target) === (r.status === 'verified')
  }

  function panel(root,id) {
    const version = epoch, gatewayId = gateway().gatewayId, siteId = frame().site?.id
    const point = () => allPoints().find(p => p.id === id)
    const device = point()?.device
    const active = () => current === view && version === epoch
    const available = () => active() && localModel() && gatewayId === gateway().gatewayId &&
      siteId === frame().site?.id && point()?.device === device
    let snapshot, remote, records = [], intent, policy, challenge, receipt
    let busy = false, posting = false, paused = false, message = '', lookupAt = 0
    const name = el('div','sw-heading')
    const info = el('div')
    info.append(el('strong','',device),el('small','',id+' · '+gatewayId))
    const reload = button('link','刷新',() => load(true))
    reload.prepend(icon('refresh'))
    name.append(info,reload)
    const values = el('div','sw-values')
    function cell(label) {
      const col = el('div')
      const value = el('strong')
      col.append(el('small','',label),value)
      values.append(col)
      return value
    }
    const actual = cell('当前开关位置')
    values.append(icon('next'))
    const target = cell('目标位置')
    const stamp = el('small','sw-stamp')
    const issue = el('p','sw-issue')
    issue.id = 'switchIssue'
    issue.setAttribute('role','alert')
    const result = el('div','sw-result')
    result.id = 'switchResult'
    result.setAttribute('role','status')
    const editor = el('div','sw-editor')
    const why = el('input')
    why.id = 'switchReason'
    why.maxLength = 120
    why.autocomplete = 'off'
    why.placeholder = '填写本次操作原因'
    why.oninput = () => { message = ''; update() }
    const label = el('label','','操作原因')
    label.htmlFor = why.id
    const review = button('primary','核对操作',prepare)
    review.id = 'switchReview'
    editor.append(label,why,review)
    const verify = el('div','sw-verify')
    const summary = el('div')
    const proofLabel = el('label')
    const proof = el('input')
    proof.autocomplete = 'off'
    proof.oninput = () => { message = ''; update() }
    const send = button('link','获取验证码',issueCode)
    send.id = 'switchSendCode'
    const proofLine = el('div','sw-proof')
    proofLine.append(proof,send)
    const cancel = button('plain','返回修改',() => { message = ''; discard(); update() })
    const submit = button('primary','',submitOnce)
    submit.id = 'switchSubmit'
    const actions = el('div','sw-actions')
    actions.append(cancel,submit)
    verify.append(summary,proofLabel,proofLine,actions)
    const history = el('div','sw-history')
    root.append(name,values,stamp,issue,editor,verify,result,history)

    function discard() {
      intent = policy = challenge = null
      proof.value = ''
      summary.textContent = ''
    }
    function live() {
      const p = point()
      return p && p.quality === 'good' && bit(p.value) && !reason(p) &&
        gateway().connected === true && frame().scenario === 'normal' && Number.isSafeInteger(p.time) &&
        p.time > 0 && p.time <= gateway().sentAt && frame().timestamp + Date.now() - feed.at - p.time < 8000
    }
    function policyKey() {
      const s = snapshot.security
      return [s.method,s.phone,s.smsReady,s.passwordSet].join('|')
    }
    function blocked() {
      if (!snapshot) return message || '正在读取开关状态…'
      if (!remote || remote.device !== device) return '本站未开放该开关。'
      if (!allowed('devices.control') || snapshot.canControl !== true) return '当前账号仅可查看。'
      if (remote.blocked !== null || records.some(pending)) return remote.blocked || '上一条操作等待回读。'
      if (!live()) return '暂无有效开关位置，请刷新。'
      if (remote.value !== point().value) return '位置已变化，请刷新核对。'
      const security = snapshot.security
      if (!security || !['password','sms'].includes(security.method)) return '无法读取操作验证方式。'
      if (security.passwordSet !== true) return '请联系站点管理员，在 Web 端设置操作密码。'
      if (security.method === 'sms' && (!security.phone || security.smsReady !== true)) return '短信验证暂不可用。'
      if (intent && (remote.value !== intent.expected || policy !== policyKey())) return '位置或验证方式已变化，请重新核对。'
      return ''
    }
    function validProof() {
      return send.hidden ? proof.value.trim() && proof.value.length >= 8 :
        challenge && challenge.until > Date.now() && /^\d{6}$/.test(proof.value)
    }
    function update() {
      if (!active() || paused) return
      if (!available()) return detailBack()
      const ticket = outstanding.get(id)
      const lock = blocked()
      if (intent && lock) { message = lock; discard() }
      const p = point()
      const value = live() ? p.value : null
      actual.textContent = position(value)
      const readOnly = !allowed('devices.control') || snapshot?.canControl !== true
      target.textContent = position((ticket?.command || receipt || intent)?.target ??
        (bit(value) && !readOnly && remote?.value === value ? 1 - value : null))
      stamp.textContent = '采样 '+date(p.time)+' · '+(session.user?.username || '本站运维')
      issue.textContent = ticket || receipt ? '' : lock || message
      issue.hidden = !issue.textContent
      reload.disabled = busy
      editor.hidden = !!(intent || ticket || receipt || lock)
      why.disabled = busy
      review.disabled = busy || !why.value.trim() || !!lock
      verify.hidden = !intent
      if (intent) {
        const remaining = Math.ceil((retryAt - Date.now())/1000)
        send.textContent = remaining > 0 ? remaining+' 秒' : '获取验证码'
        send.disabled = busy || remaining > 0
        if (challenge && challenge.until <= Date.now()) {
          challenge = null
          proof.value = ''
          message = '验证码已过期，请重新获取。'
        }
        proof.disabled = cancel.disabled = busy
        submit.disabled = busy || !validProof()
        submit.textContent = busy ? '核对中…' : '确认'+position(intent.target)
      }
      result.hidden = !(ticket || receipt)
      if (!result.hidden) {
        const record = receipt || (Date.now() < ticket.until && ticket.record)
        const text = record ? states[record.status] : posting ? '正在下发' : '结果未确认'
        const detail = record ? record.detail : posting ? '等待站点应答' : '请刷新核对，勿重复下发。'
        const ref = (receipt || ticket.command).requestId
        if (result.dataset.state !== text) {
          result.dataset.state = text
          result.textContent = ''
          result.append(el('strong',receipt?.status === 'verified' ? 'ok' : 'warn',text),
            el('p','',detail),el('small','','操作编号 '+ref))
        }
      }
    }
    function renderHistory() {
      history.textContent = ''
      history.append(el('h3','','最近操作'))
      if (!records.length) history.append(el('small','','暂无操作记录'))
      for (const r of records.slice(0,5)) {
        const row = el('div')
        const title = el('div','line')
        title.append(el('strong','',position(r.expected)+' → '+position(r.target)),el('span','',states[r.status]))
        row.append(title,el('small','',date(r.requestedAt,true)+' · '+r.actor),el('p','',r.reason))
        history.append(row)
      }
    }
    function settle(ticket,record) {
      if (!validRecord(record) || !Object.keys(ticket.command).every(k => ticket.command[k] === record[k])) return
      ticket.record = record
      if (!pending(record)) {
        outstanding.delete(id)
        receipt = record
        refresh()
      }
    }
    async function request(path,body) {
      const response = await station.request(origin,path,body)
      if (!active()) return null
      if (response.status === 401) {
        clear()
        entry('credentials','会话已过期，请重新登录。')
        return null
      }
      return response
    }
    async function snapshotGet(withFeed) {
      if (!available() || document.hidden) return false
      const [response] = await Promise.all([request('station-control'),withFeed && refresh()])
      if (!response || !available() || document.hidden) return false
      const { status,data } = response
      if (status !== 200 || !Array.isArray(data.points) || !Array.isArray(data.records)) {
        snapshot = remote = null
        history.textContent = ''
        message = data.error || '未能读取开关状态，请刷新。'
        return false
      }
      snapshot = data
      remote = data.points.find(p => p?.pointId === id)
      records = data.records.filter(r => r?.pointId === id && validRecord(r))
      renderHistory()
      const ticket = outstanding.get(id)
      if (ticket) settle(ticket,records.find(r => r.requestId === ticket.command.requestId))
      return true
    }
    async function load(withFeed = false) {
      if (busy || !active()) return
      busy = true
      message = ''
      update()
      await snapshotGet(withFeed)
      busy = false
      update()
    }
    async function prepare() {
      if (busy || blocked() || !why.value.trim() || outstanding.has(id) || receipt) return
      const expected = remote.value
      await load(true)
      if (!available() || document.hidden || blocked() || expected !== remote.value) return
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')
      intent = { pointId:id, expected, target:1-expected, reason:why.value.trim(), requestId:key }
      policy = policyKey()
      const sms = snapshot.security.method === 'sms'
      send.hidden = !sms
      summary.append(fields([['操作原因',intent.reason]]))
      proof.type = 'password'
      proof.inputMode = sms ? 'numeric' : 'text'
      proof.maxLength = sms ? 6 : 128
      proofLabel.htmlFor = proof.id = sms ? 'switchCode' : 'switchPassword'
      proofLabel.textContent = sms ? '短信验证 · '+snapshot.security.phone : '操作密码'
      proof.placeholder = sms ? '6 位验证码' : '请输入操作密码'
      update()
      $('sheet').scrollTop = 0
    }
    async function issueCode() {
      if (busy || !available() || !intent || send.hidden || blocked() || document.hidden || retryAt > Date.now()) return
      busy = true
      challenge = null
      proof.value = message = ''
      update()
      const command = intent
      const response = await request('operation-security',{ action:'controlSend', ...command })
      busy = false
      if (!response || !available() || intent !== command) return update()
      const { status,data } = response
      if (status === 200 && typeof data.challengeId === 'string' && data.challengeId && data.expiresIn > 0) {
        challenge = { id:data.challengeId, until:Date.now()+data.expiresIn*1000 }
        retryAt = Date.now()+60000
      } else message = data.error || '短信发送未确认。'
      update()
    }
    async function submitOnce() {
      if (busy || !available() || !intent || !validProof() || blocked() || outstanding.has(id) || receipt) return
      const command = intent
      busy = true
      update()
      const ok = await snapshotGet(true)
      if (!available()) return
      if (!ok || intent !== command || blocked() || !validProof() || document.hidden ||
          !Number.isSafeInteger(remote.sampleTime) || remote.sampleTime <= 0 ||
          Math.abs(remote.sampleTime - point().time) >= 8000) {
        busy = false
        message = blocked() || '请刷新后重新核对。'
        discard()
        return update()
      }
      const verification = send.hidden ? { method:'password', password:proof.value } :
        { method:'sms', challengeId:challenge.id, code:proof.value }
      const ticket = { command:{ ...intent,sampleTime:remote.sampleTime }, until:Date.now()+20000 }
      outstanding.set(id,ticket)
      posting = true
      discard()
      update()
      // This is the only command POST. Lost replies only trigger read-only lookups.
      const response = await request('station-control',{ ...ticket.command, verification })
      busy = posting = false
      if (!response || !available()) return
      if (response.status >= 400 && response.status < 500) {
        outstanding.delete(id)
        message = response.data.error || '站点未接受操作，请重新核对。'
      } else if (response.status === 200) settle(ticket,response.data.record)
      update()
    }
    async function visibility() {
      if (document.hidden) {
        paused = true
        proof.value = ''
        // Reading the SMS may briefly take the user away from the app.
        if (send.hidden || !intent) discard()
      } else {
        if (!busy) await load(true)
        paused = false
        update()
      }
    }
    const interval = setInterval(() => {
      if (document.hidden || !active()) return
      const ticket = outstanding.get(id)
      if (ticket && !busy && Date.now() < ticket.until && Date.now() >= lookupAt) {
        lookupAt = Date.now()+1000
        load()
      } else update()
    },500)
    document.addEventListener('visibilitychange',visibility)
    function destroy() {
      clearInterval(interval)
      document.removeEventListener('visibilitychange',visibility)
      discard()
    }
    const view = { id, update, load, destroy }
    return view
  }
  return { link, mount, detach, reset }
})()
