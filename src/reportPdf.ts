import { PDFDocument, PageSizes, rgb, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

type Cell = string | number | null | undefined
export type PdfReport = {
  title: string
  subtitle?: string
  columns: readonly string[]
  rows: readonly (readonly Cell[])[]
  metrics?: readonly { label: string; value: string }[]
  note?: string
  filename?: string
}

const [height, width] = PageSizes.A4
const margin = 34
const content = width - margin * 2
const ink = rgb(.07, .17, .26)
const muted = rgb(.31, .4, .48)
const teal = rgb(.01, .43, .44)
const line = rgb(.82, .87, .89)
const stripe = rgb(.96, .975, .98)
const white = rgb(1, 1, 1)

/** Local Noto Sans SC. The PDF includes only the glyphs used by this snapshot. */
export async function createReportPdf(report: PdfReport, bytes: ArrayBuffer, brand = '汇能智能') {
  if (!report.columns.length || !report.rows.length) throw new Error('暂无报表数据')
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const font = await document.embedFont(bytes, { subset: true })
  document.setTitle(report.title)
  document.setAuthor(brand)
  document.setCreator('汇能智能')
  const glyphs = new Set(font.getCharacterSet())
  const normalize = (value: Cell) => {
    if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return '—'
    const text = String(value).replace(/[\r\t]/g, ' ').trim() || '—'
    // Avoid a silent .notdef box when a user-supplied name exceeds the SC font.
    return Array.from(text, c => c === '\n' || glyphs.has(c.codePointAt(0)!) ? c :
      c === '→' ? '->' : c === '℃' ? '°C' : '[U+' + c.codePointAt(0)!.toString(16).toUpperCase() + ']').join('')
  }
  const advances = new Map<string, number>()
  function measure(text: string) {
    let sum = 0
    for (const char of text) {
      if (!advances.has(char)) advances.set(char, font.widthOfTextAtSize(char, 1))
      sum += advances.get(char)!
    }
    return sum
  }
  function wrap(text: string, max: number, size: number) {
    const lines: string[] = []
    for (const paragraph of text.split('\n')) {
      let current = ''
      for (const token of paragraph.match(/[a-zA-Z0-9.,%:+/-]+|./gu) ?? []) {
        if (current && measure(current + token) * size > max) {
          lines.push(current.trimEnd())
          current = ''
        }
        for (const char of token) {
          if (current && measure(current + char) * size > max) {
            lines.push(current.trimEnd())
            current = ''
          }
          if (current || char !== ' ') current += char
        }
      }
      lines.push(current)
    }
    return lines
  }
  const columns = report.columns.map(normalize)
  const data = report.rows.map(row => columns.map((_, i) => normalize(row[i])))
  const size = columns.length > 10 ? 8.5 : columns.length > 7 ? 9 : 10
  const leading = size + 3.5
  const numeric = columns.map((_, i) => data.every(row => /^(?:—|[+<>-]?[\d,.]+%?)$/.test(row[i])))
  const weights = columns.map((column, i) => {
    const longest = data.reduce((n, row) => Math.max(n, ...row[i].split('\n').map(measure)), 0)
    return Math.max(5, Math.min(17, longest), Math.min(10, measure(column)))
  })
  const weight = weights.reduce((sum, value) => sum + value, 0)
  const widths = weights.map(w => 12 + (content - columns.length * 12) * w / weight)
  const layout = (row: string[]) => row.map((value, i) => wrap(value, widths[i] - 12, size))
  const heading = layout(columns)
  const subtitle = report.subtitle ? wrap(normalize(report.subtitle), content, 10) : []
  const note = report.note ? wrap(normalize(report.note), content, 9) : []
  const limit = height - 59 - note.length * 13
  const generated = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium',
    timeZone: 'Asia/Shanghai', hourCycle: 'h23' }).format(new Date())
  let page: PDFPage
  let y = 0
  function draw(text: string, x: number, top: number, pt: number, color = ink, right = false) {
    if (!text) return
    page.drawText(text, { x: right ? x - measure(text) * pt : x, y: height - top - pt, size: pt, font, color })
  }
  function band(top: number, h: number, color: typeof ink) {
    page.drawRectangle({ x: margin, y: height - top - h, width: content, height: h, color })
  }
  const regularPadding = 11
  function tableRow(row: string[][], count: number, background: typeof ink, padding = regularPadding) {
    const h = leading * count + padding
    band(y, h, background)
    let x = margin
    row.forEach((lines, i) => {
      const offset = y + (h - lines.length * leading) / 2
      lines.forEach((text, j) => draw(text, x + (numeric[i] ? widths[i] - 6 : 6),
        offset + j * leading, size, background === ink ? white : text === '—' ? muted : ink, numeric[i]))
      x += widths[i]
    })
    y += h
    band(y, .5, line)
  }
  function newPage(first = false) {
    page = document.addPage([width, height])
    band(22, 2.5, teal)
    draw(normalize(brand), margin, 31, 10, teal)
    draw('生成时间（北京）  ' + generated, width - margin, 31, 9, muted, true)
    const title = wrap(normalize(report.title), content, 19)
    y = 51
    for (const text of title) { draw(text, margin, y, 19); y += 26 }
    for (const text of subtitle) { draw(text, margin, y, 10, muted); y += 15 }
    y += 11
    if (first && report.metrics?.length) {
      const metrics = report.metrics.slice(0, 4)
      const cell = content / metrics.length
      band(y, 50, stripe)
      metrics.forEach((metric, i) => {
        const value = normalize(metric.value)
        const label = normalize(metric.label)
        draw(label, margin + i * cell + 11, y + 6, Math.min(9, (cell - 20) / measure(label)), muted)
        draw(value, margin + i * cell + 11, y + 20, Math.min(15, (cell - 20) / measure(value)), teal)
      })
      y += 61
    }
    tableRow(heading, Math.max(...heading.map(lines => lines.length)), ink)
    if (limit - y < leading + regularPadding) throw new Error('报表标题或备注过长')
  }
  newPage(true)
  for (const [index, row] of data.entries()) {
    let lines = layout(row)
    let count = Math.max(...lines.map(cell => cell.length))
    // Keep the original spacing for wrapped records, including their final page fragment.
    const padding = count === 1 ? 7 : regularPadding
    if (y + count * leading + padding > limit) newPage()
    while (count > 0) {
      const take = Math.min(count, Math.floor((limit - y - padding) / leading))
      tableRow(lines.map(cell => cell.slice(0, take)), take, index % 2 ? stripe : white, padding)
      lines = lines.map(cell => cell.slice(take))
      count -= take
      if (count) newPage()
    }
  }
  const pages = document.getPages()
  pages.forEach((current, index) => {
    page = current
    note.forEach((text, i) => draw(text, margin, limit + 7 + i * 13, 9, muted))
    band(height - 39, .75, line)
    draw('汇能智能    /    共 ' + data.length + ' 条记录', margin, height - 32, 9, muted)
    draw((index + 1) + '   /   ' + pages.length, width - margin, height - 32, 9, teal, true)
  })
  return document.save()
}
