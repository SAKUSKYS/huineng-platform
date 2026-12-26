import type { Site } from './site'

// Project labels into separate upper and lower rails, ordered by the current
// camera. Keep touch targets in CSS pixels independent of the WebGL buffer.
export function labelLayer(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unavailable')
  const boxes: { x: number; y: number; width: number; id: string }[] = []

  function draw(site: Site | undefined, width: number, height: number, alpha: number) {
    boxes.length = 0
    if (!ctx || !width || !height) return
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
    ctx.clearRect(0, 0, width, height)
    if (!site || height < 176 || alpha < .045) return
    ctx.globalAlpha = alpha
    const camera = site.stage.camera
    const anchors = site.devices.map(device => {
      const pos = device.anchor.clone().project(camera)
      return { device, x: (1 + pos.x) * width / 2, y: (1 - pos.y) * height / 2 }
    }).filter(p => p.x >= 0 && p.x <= width && p.y > 0 && p.y < height)
    for (const upper of [true, false]) {
      const row = anchors.filter(p => p.device.upper === upper).sort((a, b) => a.x - b.x)
      if (!row.length) continue
      const pitch = Math.min(108, Math.floor((width - 12) / row.length))
      if (pitch < 48) continue
      const w = pitch - 5
      const y = upper ? 8 : height - 48
      let previous = 6 - pitch
      for (const [i, { device, x: px, y: py }] of row.entries()) {
        const x = Math.round(Math.max(previous + pitch, Math.min(px - w / 2, width - 6 - (row.length - i) * pitch)))
        previous = x
        const via = upper ? y + 40 : y
        const mid = x + w / 2
        ctx.beginPath()
        ctx.moveTo(mid, via)
        ctx.lineTo(mid, via + (py - via) * .26)
        ctx.lineTo(px, py)
        ctx.strokeStyle = 'rgba(172,224,255,.62)'
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(px, py, 3.1, 0, Math.PI * 2)
        ctx.fillStyle = device.color
        ctx.fill()
        ctx.strokeStyle = '#0e293b'
        ctx.stroke()
        if (alpha > .82) boxes.push({ x, y, width: w, id: device.id })
        ctx.fillStyle = 'rgba(9,32,53,.94)'
        ctx.fillRect(x, y, w, 40)
        ctx.strokeStyle = 'rgba(140,199,237,.37)'
        ctx.strokeRect(x + .5, y + .5, w - 1, 39)
        ctx.textAlign = 'left'
        ctx.font = '600 11px sans-serif'
        ctx.fillStyle = '#c4d8ef'
        ctx.fillText(device.label, x + 7, y + 15, w - 23)
        ctx.beginPath()
        ctx.arc(x + w - 10, y + 11, 3, 0, Math.PI * 2)
        ctx.fillStyle = device.color
        ctx.fill()
        ctx.fillStyle = '#f0f9ff'
        ctx.font = 'bold 14px sans-serif'
        ctx.fillText(device.value, x + 7, y + 32, w - 14)
      }
    }
  }
  const hit = (x: number, y: number) => boxes.find(rect =>
    x >= rect.x && x <= rect.x + rect.width && y >= rect.y - 2 && y <= rect.y + 42)?.id
  return { draw, hit }
}
