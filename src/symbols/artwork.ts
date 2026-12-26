// SPDX-License-Identifier: MPL-2.0
// The switching, winding, feeder and ground artwork is from PowSyBl ConvergenceLibrary.
import breakerClosed from './powsybl/breaker-closed.svg?raw'
import breakerOpen from './powsybl/breaker-open.svg?raw'
import switchClosed from './powsybl/load-break-switch-closed.svg?raw'
import switchOpen from './powsybl/load-break-switch-open.svg?raw'
import winding1 from './powsybl/2-windings-transformer-winding1.svg?raw'
import winding2 from './powsybl/2-windings-transformer-winding2.svg?raw'
import ground from './powsybl/ground.svg?raw'
import arrowDown from './powsybl/arrow-down.svg?raw'
import voltageTransformer from './qelectrotech/vt.svg?raw'

// These inputs are local, reviewed SVG files bundled at build time.
function svgBody(svg: string) {
  return svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>')).trim()
}

const breaker = svgBody(breakerClosed)
const loadSwitch = svgBody(switchClosed)

// Remove the position indicator while retaining the original equipment outline.
const unknownBreaker = breaker.replace(' M10,5 V15', '')
const unknownSwitch = loadSwitch.replace(' M10,5 V15', '')

export function switchingBody(kind: 'breaker' | 'switch', closed: boolean, unknown: boolean) {
  if (kind === 'breaker') return unknown ? unknownBreaker : closed ? breaker : svgBody(breakerOpen)
  return unknown ? unknownSwitch : closed ? loadSwitch : svgBody(switchOpen)
}

export const transformer = svgBody(winding1) + svgBody(winding2)
export const earth = svgBody(ground)
export const feederArrow = svgBody(arrowDown)
export const vt = svgBody(voltageTransformer)
