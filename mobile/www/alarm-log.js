'use strict'

// Keep drafts scoped to the open sheet. Station replies are the only source of acknowledgment.
window.alarmLog = (() => {
  function canManage() {
    const user = session.user
    return localOperator() || !!(user && !user.sso && (user.permissions || []).includes('alarms.manage'))
  }
  function mount(root,event) {
    if (sample || !/^simulation-[0-9]{1,15}$/.test(event.id)) return
    if (root.update) return root.update(event)
    const id = event.id
    const version = epoch
    const active = () => root.isConnected && epoch === version && selected && selected.id === id && selected.kind === 'alarm'
    const header = el('div','section-title')
    const reload = button('link','刷新记录',() => load())
    const actions = el('div','log-actions')
    const ack = button('','确认已读',() => load('acknowledge'))
    const note = button('','添加备注',() => {
      editor.hidden = false
      input.focus()
    })
    const editor = el('div','log-editor')
    const input = el('textarea')
    input.maxLength = 1000
    input.rows = 3
    input.placeholder = '填写处理情况'
    input.setAttribute('aria-label','告警备注')
    input.autocomplete = 'off'
    const cancel = button('link','取消',() => { input.value = ''; editor.hidden = true })
    const save = button('link','保存备注',() => load('notes'))
    const footer = el('div','line')
    footer.append(cancel,save)
    editor.hidden = true
    editor.append(input,footer)
    actions.append(ack,note)
    const feedback = el('p','log-feedback')
    feedback.setAttribute('role','status')
    const history = el('div','log-history')
    header.append(el('h3','','处置记录'),reload)
    root.append(header,actions,editor,feedback,history)
    let busy = false, detail, uncertain = false, denied = false
    const draw = () => {
      const offline = !!alarmFeed.error
      reload.disabled = busy
      actions.hidden = denied || !detail || !canManage()
      ack.hidden = !!event.acknowledgedAt || !!(detail && detail.acknowledgedAt)
      input.disabled = cancel.disabled = busy
      ack.disabled = note.disabled = busy || offline || uncertain
      save.disabled = note.disabled || !input.value.trim()
      if (actions.hidden) editor.hidden = true
    }
    input.oninput = draw
    function records(data) {
      history.textContent = ''
      if (data.workOrderId) history.append(el('small','','关联工单 · '+data.workOrderId))
      for (const item of data.records) {
        const row = el('div','log-line')
        const meta = el('small','',date(item.time,true)+' · '+(item.actor || '站点'))
        row.append(el('strong','',item.kind === 'acknowledge' ? '确认已读' : '处理备注'),meta)
        if (item.kind !== 'acknowledge') row.append(el('p','',item.message))
        history.append(row)
      }
      if (!history.childElementCount) history.append(el('small','','暂无处置记录'))
    }
    async function load(action) {
      if (busy || !active()) return
      if (action && (!canManage() || denied || uncertain || alarmFeed.error || !detail)) return
      const message = input.value.trim()
      if (action === 'notes' && !message) return
      busy = true
      feedback.textContent = action ? '提交中…' : '读取中…'
      draw()
      const result = action
        ? await station.request(origin,'alarms/'+action,action === 'notes' ? {id,message} : {id})
        : await station.request(origin,'alarm?id='+id)
      if (version !== epoch) return
      const {status,data} = result
      if (status === 401) {
        clear()
        entry('credentials','会话已过期，请重新登录。')
        return
      }
      if (!active()) {
        if (action) refresh()
        return
      }
      busy = false
      if (status === 200 && data.id === id && Array.isArray(data.records) &&
          data.records.every(item=>item && typeof item === 'object')) {
        denied = false
        detail = data
        feedback.textContent = uncertain ? '请核对最近的处置记录。' : ''
        uncertain = false
        event.acknowledgedAt = data.acknowledgedAt
        records(data)
        if (action === 'notes') {
          input.value = ''
          editor.hidden = true
        }
        render()
      } else {
        if (status === 403 || status === 404) {
          history.textContent = ''
          detail = null
          denied = true
        }
        if (action && (!status || status >= 500 || status === 200)) uncertain = true
        feedback.textContent = uncertain ? '未能确认提交结果，请刷新记录核对。' :
          status === 404 ? '本站未开放处置记录。' : data.error || '无法获取处置记录。'
      }
      draw()
    }
    root.update = next => {
      const changed = event.acknowledgedAt !== next.acknowledgedAt || event.workOrderId !== next.workOrderId
      event = next
      draw()
      if (changed && !busy && !uncertain && !alarmFeed.error) load()
    }
    draw()
    if (!alarmFeed.error) load()
  }
  return { mount }
})()
