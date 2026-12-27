import { parseRecording } from './comtrade'

self.onmessage = ({data}:MessageEvent<{cfg:ArrayBuffer; dat:ArrayBuffer}>) => {
  try {
    const result = parseRecording(data.cfg,data.dat)
    const buffers = [result.time.buffer,...result.analog.map(a => a.values.buffer),...result.digital.map(d => d.values.buffer)]
    self.postMessage({result},{transfer:buffers})
  } catch (err) {
    self.postMessage({error:err instanceof Error ? err.message : '录波解析失败'})
  }
}
