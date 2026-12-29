// The gateway records every observation at build time. Never infer a live value or accept commands.
const paths = new Set(['fire-monitoring','equipment-monitoring','vision-monitoring','station-control'])
const sites = new Map([
  ['enterprise-demo','enterprise'], ['power-room','power'], ['solar-station','solar'], ['storage-station','storage'],
])

function eventsAt(history, time) {
  return history.findLast(row=>row.timestamp<=time).events
}

export async function monitoring(path,query,frame,readAsset,reply) {
  if (!paths.has(path)) return
  const site = sites.get(frame.site.projectId)
  if (!site || frame.source!=='simulation' || frame.delivery.mode!=='simulation')
    return reply({error:'本站未提供仿真监测回放。'},404)
  const data = await readAsset('monitoring-'+site)
  const time = frame.timestamp
  const snapshot = data.frames.find(row=>row.timestamp===time)
  if (!snapshot) return reply({error:'监测回放与站点采样时间不一致，请刷新。'},503)
  if (path==='station-control') {
    const points = frame.points.filter(p=>data.switches.includes(p.id)).map(p=>({
      pointId:p.id, device:p.device, sampleTime:p.time, value:p.value, blocked:'演示回放仅供查看。',
    }))
    return reply({canControl:false,points,records:[]})
  }
  const channels = (frame.delivery.channels || [frame.delivery]).map(c=>({
    gatewayId:c.gatewayId, lastAt:c.sentAt, connected:c.connected,
  }))
  const feed = {mode:'simulation', generatedAt:time, channels}
  if (path==='fire-monitoring') {
    const sensors = data.sensors.map((sensor,i)=>({
      ...sensor,time,value:snapshot.values[i][0],state:snapshot.values[i][1],
    }))
    let trend = null
    if (query.has('point')) {
      const id = query.get('point')
      const i = sensors.findIndex(row=>row.id===id)
      if (i<0) return reply({error:'本站没有该消防测点。'},404)
      const minutes = Number(query.get('minutes') ?? 30)
      if (![30,360,1440].includes(minutes)) return reply({error:'请选择有效的回放时段。'},400)
      const samples = data.trends[id][minutes].filter(([t])=>t>=time-minutes*60000)
      for (const row of data.frames.slice(1)) {
        if (row.timestamp>time) break
        samples.push([row.timestamp,...row.values[i]])
      }
      trend = {id,minutes,samples}
    }
    return reply({...feed,sensors,events:eventsAt(data.fireEvents,time),trend})
  }
  const vision = path==='vision-monitoring'
  const focus = query.get('camera')
  if (focus!==null && !data.cameras.some(c=>c.id===focus)) return reply({error:'本站没有该监控通道。'},404)
  if (query.has('at')) {
    const at = Number(query.get('at'))
    if (!focus || !Number.isSafeInteger(at) || at<time-86400000 || at>time)
      return reply({error:'该帧已超出回看范围。'},410)
  }
  const cameras = data.cameras.map(({detector,classes,...camera})=>vision
    ? {...camera,time,detector,classes} : {...camera,time,classes:[]})
  const events = eventsAt(data.visionEvents,time)
  return reply({...feed,cameras,events:vision?events:events.map(({score,...row})=>row),
    track:vision && focus ? data.tracks[focus] : null,frame:null,frameTimes:[]})
}
