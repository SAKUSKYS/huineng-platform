import { cabinets } from './model.js'

const xAt = i => 54 + 234 * i
function conductor(d) { return `<path class="wire" d="${d}"/>` }
function text(x, y, s, cls = '') { return `<text x="${x}" y="${y}" class="${cls}">${s}</text>` }
function tap() { return '<circle r="4" fill="currentColor"/>' }
function breaker(c, state) {
  const value = state.point(c.id + '.s').value
  const cls = value === 1 ? 'closed' : value === 0 ? 'open' : 'unknown'
  return `<g class="${cls}">
    <rect x="-8" y="-11" width="16" height="22" fill="none" stroke="currentColor" stroke-width="2"/>
    ${value === 1 ? '<rect x="-5" y="-8" width="10" height="16" fill="currentColor"/>'
      : value === 0 ? conductor('M0 -11v5m0 12v5m0 -5l-6 -10') : text(-4,5,'?','tag')}
    ${text(24,5,c.tag,'tag')}${text(76,5,value === null ? '未知' : value ? '合闸' : '分闸','switch-label')}
  </g>`
}
function meter(p, label, x, y) {
  return text(x, y, label, 'tag') + text(x+30, y, p.text + (p.value === null ? '' : ' ' + p.unit),
    p.quality === '告警' ? 'reading alarm' : 'reading')
}
function link(c, contents) {
  return `<a href="#/devices?device=${c.id}" aria-label="${c.code} ${c.name}">
    <title>${c.code} · ${c.name}</title>${contents}</a>`
}
function branch(c, i, state) {
  const pt = c.id === 'hv-pt'
  const main = c.id === 'hv-t1'
  const x = xAt(i)
  const y = c.hv ? 44 : 300
  const read = key => state.point(c.id + '.' + key)
  const symbol = pt ? `
    ${conductor('M0 0V79 M-6 37h12v24h-12z M0 117v13 m-12 0h24 m-20 5h16 m-12 5h8')}
    <circle class="wire" cy="91" r="12"/><circle class="wire" cy="105" r="12"/>
    ${text(24,53,'FU12','tag')}${text(-49,103,'TV12','tag')}
    ${meter(read('uab'),'Uab',24,82)}${meter(read('ubc'),'Ubc',24,108)}${meter(read('uca'),'Uca',24,134)}
  ` : `
    ${conductor('M0 0V38 M0 60V' + (main ? 140 : 137))}
    <g transform="translate(0 49)">${breaker(c,state)}</g>
    <circle cy="88" r="9" class="wire"/>${conductor('M-8 78v20m16 -20v20')}
    ${text(-48,93,'TA'+c.tag.slice(2),'tag')}
    ${meter(read('i'),'I',24,86)}${meter(read('p'),'P',24,112)}
    ${main ? '' : `<path d="${i === 0 && c.hv ? 'M0 124l-6 13h12z' : 'M0 142l-6 -13h12z'}" fill="currentColor"/>`}
  `
  return `<g transform="translate(${x} ${y})" class="${c.hv ? 'hv' : 'lv'}">
    ${link(c, `<rect class="hit" x="-49" y="6" width="218" height="142"/>${tap()}
      ${text(24,25,c.code + '  ' + c.name,'title')}${symbol}`)}
  </g>`
}
export function diagram(state) {
  const low = cabinets[4]
  const x = xAt(2)
  return `<svg class="drawing" viewBox="0 0 940 464" role="group" aria-label="高低压一次接线图" xmlns="http://www.w3.org/2000/svg">
    <g class="hv">${text(24,29,'10 kV  母线 Ⅰ段','bus')}<path d="M24 44H916" stroke="currentColor" stroke-width="5"/></g>
    <g class="lv">${text(24,285,'0.4 kV  母线 Ⅰ段','bus')}<path d="M24 300H916" stroke="currentColor" stroke-width="5"/></g>
    ${cabinets.slice(0,4).map((c,i) => branch(c,i,state)).join('')}
    ${cabinets.slice(5).map((c,i) => branch(c,i,state)).join('')}
    <g transform="translate(${x} 0)">
      <circle class="hv wire" cy="201" r="17"/><circle class="lv wire" cy="222" r="17"/>
      ${text(30,205,'T1  主变压器','title')}${text(30,226,'10 / 0.4 kV  ·  630 kVA','tag')}
      <g class="lv">
        ${link(low, `<rect class="hit" x="-254" y="206" width="220" height="86"/>
        <rect class="hit" x="-24" y="241" width="180" height="51"/>
        ${text(-238,227,'AA01  低压进线柜','title')}
        ${meter(state.point('in1.u'),'U',-238,254)}${meter(state.point('in1.i'),'I',-238,279)}
        <path d="M-90 264H-14" stroke="currentColor" stroke-dasharray="3 5" opacity=".7"/>
        ${conductor('M0 239V254M0 276V300')}
        <g transform="translate(0 265)">${breaker(low,state)}</g>
        <g transform="translate(0 300)">${tap()}</g>`)}
      </g>
    </g>
    ${text(37,207,'市电进线','tag')}${text(739,207,'备用出线','tag')}
  </svg>`
}
