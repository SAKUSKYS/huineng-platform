export function qweatherAttributions(rows: unknown[]) {
  const values = rows.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map(value => value.trim())
  return [...new Set(values)].map(value => {
    try {
      const url = new URL(value)
      if (url.protocol === 'https:' && !url.username && !url.password) {
        const qweather = url.hostname === 'qweather.com' || url.hostname.endsWith('.qweather.com')
        return { value, href: url.href, label: qweather ? '数据归因' : url.hostname }
      }
    } catch { /* Provider attribution can be plain text. */ }
    return { value, label: value }
  })
}
