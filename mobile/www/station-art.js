'use strict'

// All geometry is local to the client. Only the choice of scene and the LED/flow
// state come from the dashboard. Dimensioned for a 148 x 90 dp slot.
window.stationArt = (() => {
  const repeat = (n, fn) => Array.from({length:n}, (_,i) => fn(i)).join('')
  const lamp = (x,y) => `<circle class="sa-halo" cx="${x}" cy="${y}" r="5"/>
    <circle class="sa-lamp" cx="${x}" cy="${y}" r="2.4"/>`
  function flow(path) {
    return `<g fill="none" stroke-linecap="round">
      <path d="${path}" stroke="#011934" stroke-width="6"/>
      <path d="${path}" class="sa-flow" stroke-width="3"/>
      <path d="${path}" class="sa-pulse" stroke-width="2.5"/>
    </g>`
  }
  const defs = `
    <defs>
      <linearGradient id="sa-front" x2=".3" y2="1">
        <stop stop-color="#f4fcff"/><stop offset=".46" stop-color="#bad7ef"/><stop offset="1" stop-color="#79a4ce"/>
      </linearGradient>
      <linearGradient id="sa-side" x2="1" y2=".35">
        <stop stop-color="#3d658e"/><stop offset="1" stop-color="#234164"/>
      </linearGradient>
      <linearGradient id="sa-metal" x2="0" y2="1">
        <stop stop-color="#669bc5"/><stop offset=".18" stop-color="#ebfaff"/>
        <stop offset=".52" stop-color="#9fc8e6"/><stop offset="1" stop-color="#386086"/>
      </linearGradient>
      <linearGradient id="sa-panel" x2=".96" y2=".75">
        <stop stop-color="#164f9f"/><stop offset=".32" stop-color="#399be4"/>
        <stop offset=".67" stop-color="#2457a8"/><stop offset="1" stop-color="#102e64"/>
      </linearGradient>
      <radialGradient id="sa-sky">
        <stop stop-color="#387ed8" stop-opacity=".44"/><stop offset="1" stop-color="#357fcb" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="sa-dawn">
        <stop stop-color="#fff2a0"/><stop offset=".29" stop-color="#fda730" stop-opacity=".5"/>
        <stop offset="1" stop-color="#f68c3b" stop-opacity="0"/>
      </radialGradient>
    </defs>`
  const deck = `
    <ellipse cx="147" cy="82" rx="149" ry="84" fill="url(#sa-sky)"/>
    <g stroke-linejoin="round">
      <path d="M10 119L101 75 285 113V121L196 169 10 127Z" fill="#0d2947" stroke="#3d6f99"/>
      <path d="M10 119L196 160V169L10 127Z" fill="url(#sa-side)"/>
      <path d="M10 119L101 75 285 113 196 160Z" fill="#33597e" stroke="#749dc3" stroke-width="1.5"/>
      <path d="M20 118L102 79 276 114 195 155Z" fill="#264765" stroke="#6390b8"/>
      <path d="M18 125L195 164 280 119" stroke="#44c6ff" stroke-width="1.6" fill="none"/>
      <path d="M21 126l22 5m130 28 22 5 15-8" stroke="#acfcff" stroke-width="1.9" fill="none"/>
    </g>`

  // Local x axis follows the deck. The right face recedes towards the back.
  function enclosure(width,height,depth) {
    const far = width+depth, rise = -depth*.7
    return `<path fill="url(#sa-side)" d="M${width} 0l${depth} ${rise}v${height}l-${depth} ${-rise}Z"/>
      <path fill="#132b4a" d="M0 ${height-5}h${width}l${depth} ${rise}v6l-${depth} ${-rise}H0Z"/>
      <path fill="url(#sa-front)" d="M0 0H${width}V${height-5}H0Z"/>
      <path fill="#cfe8f6" d="M0 0L${depth} ${rise}H${far}L${width} 0Z"/>
      <path fill="none" stroke="#f2fdff" stroke-width="1.5" d="M1 ${height-6}V0H${width}L${far} ${rise}"/>
      <path fill="none" stroke="#93bbd7" d="M1 1H${width}"/>`
  }
  function cabinet(x,y) {
    return `<g transform="translate(${x} ${y}) skewY(12)">
      ${enclosure(25,65,14)}
      <path stroke="#152e49" stroke-width="1.6" d="M0 2v58M25 1v59M0 24h25M0 43h25"/>
      <path fill="#194578" d="M1 2h23v5H1z"/>
      <path fill="#0f2e49" d="M4 10h11v10H4zM5 30h14v8H5z"/>
      <path fill="#5bdaff" d="M6 12h7v4H6z"/>
      ${lamp(20,14)}
      <path stroke="#316088" stroke-width="2" d="M19 30v10M4 49h16M4 52h16M4 55h16"/>
      <path stroke="#102d4c" stroke-width="1.6" d="M28 10l8-6m-8 10l8-6m-8 10l8-6m-8 37l8-6m-8 10l8-6"/>
      <path fill="#fdb253" d="M10 33h5v3h-5z"/>
    </g>`
  }
  function tower() {
    return `<g stroke-linejoin="round">
      <path d="M28 119L60 102 97 107 62 126Z" fill="#152f50"/>
      <path d="M39 116l19-48 3-43 7-17 5 19 2 39 20 40M62 126L75 66M39 116l23 10 33-20"
        fill="none" stroke="#345e87" stroke-width="4"/>
      <g stroke="#8cb9db" stroke-width="1.7" fill="none">
        <path d="M59 66l-4 15 40 25-17-17-16 37m8-99L61 48l11 12-17 21 23 8-32 11 16 26M54 82l8 44"/>
        <path d="M69 20l-8 14 11 11-12 10 15 11-17 2 20 21M46 100l17-12"/>
        <path d="M39 116l29-33-9-15m3 58 24-36-8-1M75 66l-6 17 17 7-19 18 28-2"/>
      </g>
      <g fill="none" stroke="#d4efff" stroke-width="2.4">
        <path d="M39 116l19-48 3-43 7-17 5 19 2 39 20 40M62 126L75 66M61 27l5 41-4 21-23 27M39 116l23 10"/>
        ${repeat(3,i => `<path d="M${33-i*5} ${30+i*17}l29-8 10 2 31 9-3 2-35-2Z"
           transform="translate(${i*2} 0)" fill="#497b9f" stroke-width="1.7"/>`)}
      </g>
      ${repeat(3,i => `<g transform="translate(${-i*3} ${i*17})" stroke="#56d6eb" stroke-width="2.7" stroke-dasharray="2 1.5">
        <path d="M35 32v10M${100+i*5} 35v10"/></g>`)}
      <path fill="#b6d7ee" d="M34 114l10 2v6l-10-2zM57 123l10 2v6l-10-2z"/>
    </g>`
  }
  function transformer() {
    return `<g transform="translate(103 91) skewY(12)">
      ${enclosure(62,37,24)}
      <path fill="#30567b" d="M1 2h60v30H1z"/>
      <path fill="#112f4f" d="M4 7h54v22H4z"/>
      ${repeat(13,i=>`<path stroke="#89bbd9" stroke-width="2.6" d="M${5+i*4.3} 4v26"/>`)}
      <path d="M2 5h58M2 28h58" stroke="#a9cee9" stroke-width="1.5"/>
      <path d="M65 5l18-13v27L65 31Z" fill="#294567"/>
      ${repeat(5,i=>`<path stroke="#678db7" stroke-width="1.8" d="M${66+i*4} ${5-i*2.8}v24"/>`)}
      <path d="M-1-1h63l25-17" stroke="#9fc4df" fill="none" stroke-width="3"/>
      <path fill="#557c98" d="M25 10h13v14H25z"/>
      <path fill="#ffc056" d="M31.5 10l-6 12h12z"/><path d="M32 14l-2 4h3l-2 3" fill="none" stroke="#3a2b20" stroke-width="1.2"/>
      <path d="M26-10v-13M66-10v-13" fill="none" stroke="#507291" stroke-width="3"/>
      <rect x="20" y="-34" width="53" height="15" rx="5" fill="url(#sa-metal)"/>
      <ellipse cx="71" cy="-26.5" rx="5" ry="7" fill="url(#sa-side)"/>
      <path d="M6-4v-24q0-5 7-5h15" fill="none" stroke="#afd4ed" stroke-width="3"/>
      ${repeat(3,i=>`<g transform="translate(${15+18*i} -5)">
        <path stroke="#7c4126" stroke-width="6" d="M0 0v-19"/>
        <path stroke="#e79654" stroke-linecap="round" stroke-width="2.7" d="M-4-2h8M-4-6h8M-4-10h8M-3-14h6"/>
        <path stroke="#d4f1ff" stroke-width="3.5" d="M0-17v-5"/></g>`)}
    </g>`
  }
  function power() {
    return `${tower()}
      <path fill="none" stroke="#80bada" stroke-width="1.3" d="M1 33Q20 44 35 42M2 49Q19 61 32 59M0 66Q16 77 29 76"/>
      ${cabinet(228,66)}${cabinet(192,58)}
      ${transformer()}
      <path fill="none" stroke="#d2efff" stroke-width="1.6" d="M100 45Q134 63 154 75M102 62Q122 73 136 71M104 79Q111 79 118 67"/>
      ${flow('M83 126L100 130 126 140 201 156 243 135')}`
  }

  function array(x,y) {
    return `<g transform="translate(${x} ${y})">
      <path fill="#142e4b" d="M-2 3l32-22 113 23-36 21Z"/>
      <path fill="none" stroke="#bed6ec" stroke-width="4" d="M24 5v-26M98 20V-5M45-8v-27m72 42v-25"/>
      <path fill="none" stroke="#778fae" stroke-width="2.5" d="M24 5l20-34M98 20l19-32"/>
      <path fill="#4a658c" d="M0-7l111 23 26-36v5l-26 36L0-2Z"/>
      <g transform="matrix(1 .207 -.65 .9 26 -43)" stroke="#bfebff">
        <path fill="url(#sa-panel)" stroke-width="2.3" d="M0 0h111v40H0z"/>
        <path stroke-width=".8" fill="none" opacity=".7" d="M0 10h111M0 20h111M0 30h111
          ${repeat(11,i=>`M${(i+1)*9.25} 0v40`)}"/>
        <path stroke-width="2" d="M37 0v40M74 0v40"/>
        <path fill="#adf2ff" stroke="none" opacity=".24" d="M29 0H52L38 40H15zM58 0h7L51 40h-7Z"/>
      </g>
    </g>`
  }
  function solar() {
    return `<circle cx="65" cy="43" r="53" fill="url(#sa-dawn)"/>
      <circle cx="65" cy="43" r="17" fill="#ffce6a"/>
      <circle cx="65" cy="43" r="22" fill="none" stroke="#ffda82" opacity=".6" stroke-width="4" stroke-dasharray="1.6 5.3"/>
      <path d="M6 87L28 69 40 73 63 56 89 65 117 47 129 54 170 28 199 42 218 33 277 68V90Z" fill="#3f76a9" opacity=".52"/>
      <path d="M1 94l42-20 30 11 35-12 35-16 30 15 36-12 28-2 45 27-4 19-138-16-47-9-79 33Z" fill="#1a466d"/>
      ${array(97,79)}
      ${cabinet(222,60)}
      ${array(46,116)}
      ${flow('M80 136L185 158 234 133')}`
  }
  function storage() {
    return `
      <g transform="translate(99 46) skewY(12)">
        ${enclosure(132,64,41)}
        <path d="M11-3l31-22h80L91-3Z" fill="#b4d4e9"/>
        ${repeat(10,i=>`<path d="M${15+i*7.8}-3l31-22" stroke="#e7f6ff" stroke-width="2.5"/>`)}
        <path d="M99-3l31-22h34L133-3Z" fill="#7599b8"/>
        ${repeat(4,i=>`<path d="M${109+i*7}-5l25-18" stroke="#406687" stroke-width="3"/>`)}
        <path fill="#346898" d="M0 4h132v8H0z"/>
        ${repeat(4,i=>`<g transform="translate(${5+i*23} 15)">
          <rect width="21" height="40" rx="1" fill="#d3eaf9" stroke="#578ab4" stroke-width="1.5"/>
          <path fill="url(#sa-side)" d="M3 3h15v9H3zM3 26h15v11H3z"/>
          <path d="M3 7h15m-15 22h15m-15 4h15" stroke="#89abcc"/>
          <path d="M17 16v7" stroke="#154469" stroke-width="2.4"/>
        </g>`)}
        <path fill="#346089" d="M99 15h28v40H99z"/>
        <path stroke="#cae6ff" stroke-width="2.4" d="M103 19h20v30h-20Z" fill="#214868"/>
        ${repeat(5,i=>`<path d="M107 ${23+i*5}h12v3h-12Z" fill="#4fe1c5"/>`)}
        ${repeat(7,i=>`<path stroke="#51729a" stroke-width="2.5" d="M${136+i*5} ${2-i*3.5}v50"/>`)}
        <path stroke="#cff3fa" stroke-width="2" d="M132 0v58"/>
        ${lamp(121,8)}
      </g>
      <g transform="translate(38 67) skewY(12)">
        ${enclosure(62,51,19)}
        <path fill="#214567" d="M3 3h56v40H3z"/>
        ${repeat(2,j=>`<g transform="translate(${5+28*j} 5)">
          ${repeat(5,i=>`<path fill="#668eb0" d="M0 ${i*7.5}h24v6H0z"/>
            <path stroke="#b7d6ee" d="M0 ${i*7.5}h24"/>
            <path stroke="#2b4863" stroke-width="2" d="M3 ${i*7.5+3}h10"/>
            <circle class="sa-lamp" cx="20" cy="${i*7.5+3}" r="1.5"/>`)}
        </g>`)}
      </g>
      ${flow('M76 133L164 151 186 139 215 145 238 132')}`
  }

  const scenes = {power,solar,storage}
  function mount(host,{kind,active,online,reverse}) {
    const type = kind === 'solar' || kind === 'storage' ? kind : 'power'
    let svg = host.firstElementChild
    if (!svg || svg.getAttribute('data-kind') !== type) {
      // Only fixed paths and local numeric geometry are interpolated.
      host.innerHTML = `<svg class="station-scene" data-kind="${type}" viewBox="0 0 296 180"
        aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
        ${defs}${deck}${scenes[type]()}
      </svg>`
      svg = host.firstElementChild
    }
    svg.classList.toggle('sa-online',!!online)
    svg.classList.toggle('sa-live',!!online && !!active)
    svg.classList.toggle('sa-back',!!reverse)
  }
  return {mount}
})()
