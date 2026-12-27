// Tiny independent fixture. Three 50 Hz phases, 1 kHz sampling and a status edge.
export function fixture(type='ASCII',count=100) {
  const width = type==='BINARY' ? 2 : 4
  const stride = 10+3*width
  const config = [
    '隔离站,Recorder A,2013','4,3A,1D',
    ...['A','B','C'].map((p,i) => [i+1,'U'+p,p,'BUS','V',0.5,1,0,-32767,32767,1000,100,'S'].join(',')),
    '1,保护动作,,BUS,0','50','1','1000,'+count,
    '07/02/2025,01:02:03.000000','07/02/2025,01:02:03.020000',type,'1','+8,+8','0,0',
  ].join('\r\n')
  const rows = []
  const binary = Buffer.alloc(count*stride)
  for (let i=0; i<count; i++) {
    const values = [0,1,2].map(j => Math.round(200*Math.sin(i*Math.PI/10-j*2*Math.PI/3))-2)
    const state = +(i>=25 && i<65)
    rows.push([i+1,i*1000,...values,state].join(','))
    binary.writeUInt32LE(i+1,i*stride)
    binary.writeUInt32LE(i*1000,i*stride+4)
    for (const [j,v] of values.entries()) {
      const offset = i*stride+8+j*width
      if (type==='FLOAT32') binary.writeFloatLE(v,offset)
      else binary.writeIntLE(v,offset,width)
    }
    binary.writeUInt16LE(state,i*stride+stride-2)
  }
  const text = rows.join('\r\n')+'\r\n'
  return {config,text,dat:type==='ASCII' ? Buffer.from(text) : binary}
}
