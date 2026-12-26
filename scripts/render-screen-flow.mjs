// Offline only. Render the existing digital twin equipment once for low-power display clients.
// Run from the project root with node scripts/render-screen-flow.mjs.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const out = 'public/screen-flow'
await mkdir(out, {recursive:true})
const cacheDir = await mkdtemp(join(tmpdir(), 'hn-flow-render-'))
const server = await createServer({
  configFile:false, appType:'custom', cacheDir, logLevel:'error',
  server:{host:'127.0.0.1', port:0, hmr:false, open:false, watch:null},
  optimizeDeps:{noDiscovery:true, include:['three', 'three/addons/geometries/RoundedBoxGeometry.js']},
  plugins:[{name:'flow-render',
    resolveId(id){ if(id==='/flow-three.js') return id },
    load(id){ if(id==='/flow-three.js') return 'export * from "three"' },
    configureServer(dev){
    dev.middlewares.use('/render', (_,res) => {
      res.setHeader('Content-Type','text/html')
      res.end('<!doctype html><canvas></canvas>')
    })
  }}],
})
let browser
try {
  await server.listen()
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  const page = await browser.newPage()
  page.on('console', msg => { if (msg.type() === 'log') console.log(msg.text()) })
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/render')
  await page.exposeFunction('saveFlowAsset', (id, data) =>
    writeFile(join(out, id + '.webp'), Buffer.from(data.split(',')[1],'base64')))
  await page.evaluate(async () => {
    const T = await import('/flow-three.js')
    const { Parts, steel, alloy, graphite, ink } = await import('/src/twin/geometryParts.ts')
    const { createEquipment } = await import('/src/twin/equipment.ts')
    const { createAsset, devices } = await import('/src/twin/library/build.ts')
    const { rotorDrives } = await import('/src/twin/rotorMotion.ts')
    const { rendererFor } = await import('/src/twin/scene.ts')
    const canvas = document.querySelector('canvas')
    const renderer = rendererFor(canvas)
    const bitmap = document.createElement('canvas')
    const ctx = bitmap.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    // Each group shares a datum at the surface of its mounting plinth.
    for (const key of ['station','pumps','lighting','cooler','standby']) {
      const source = key === 'station'
      const w = source ? 12 : 6.8, d = source ? 4.35 : 3.95
      const scene = new T.Scene(), assembly = new T.Group()
      scene.add(assembly)
      assembly.rotation.y = source ? -.215 : -.405
      const deck = new Parts()
      deck.box(ink, 0,-.37,0, w-.27,.16,d-.27,.07)
      deck.box(0x336580, 0,-.275,0, w-.12,.07,d-.12,.03)
      deck.box(graphite, 0,-.19,0, w,.19,d,.056)
      deck.box(alloy, 0,-.071,0, w,.075,d,.028)
      deck.box(0x54768a, 0,-.021,0, w-.11,.043,d-.11,.02)
      for (const s of [-1,1]) {
        for(let i=0;i<4;i++) {
          deck.box(ink,s*(w/2-.39-i*.25),-.18,d/2,.12,.075,.02)
          deck.box(steel,w/2,-.19,s*(d/2-.39-i*.25),.019,.085,.13)
        }
        deck.box(0xadcad7,s*(w/2-.22),.003,0,.031,.007,d-.36)
        deck.box(0xadcad7,0,.003,s*(d/2-.18),w-.44,.007,.031)
      }
      function mount(id,x,z,limit,height,angle=0) {
        const definition = devices.find(row=>row.id===id)
        const model = definition ? createAsset(definition).subject : createEquipment(id)
        const size = new T.Box3().setFromObject(model).getSize(new T.Vector3())
        model.scale.setScalar(Math.min(limit/size.x,height/size.y,(d-.26)/size.z))
        model.rotation.y = angle
        model.position.set(x,0,z)
        assembly.add(model)
        return model
      }
      if (source) {
        const tower = mount('pylon',-4.15,-.18,3.35,6.95)
        tower.traverse(node=>{
          if(node.isMesh && node.material.color) node.material.color.multiplyScalar(2.35)
        })
        mount('transformer',-.73,.08,4.05,3.78,-.23)
        mount('in1',2.42,0,1.84,3.6)
        mount('ats-panel',4.28,0,1.92,3.56)
        for (const [i,span] of [5.49,6.175,4.911].entries()) {
          const x = -.73 + (i-1)*.86
          const a = tower.scale.x
          deck.hose(0x779eae,.032,[-4.15+span*a,(11.79+3.6*i)*a,-.18],
            [-2.22,2.7+i*.49,-1.4],[x,3.3+i*.27,-1.4],[x,2.7,-.65])
          deck.pipe(0x829fb5,.073,[x,2.64,-.67],[x,3.22,-1.26],[1.91+i*.39,3.22,-1.26],[1.91+i*.39,2.3,-.41])
        }
      }
      if (key==='pumps') mount('out1',0,0,6.55,4.5)
      if (key==='lighting') mount('out2',0,0,5.9,4.22)
      if (key==='cooler') mount('out3',0,0,6.36,3.5)
      if (key==='standby') {
        mount('mcc-panel',-1.33,-.32,2.43,3.55)
        mount('out4',1.27,.12,2.36,3.83)
      }
      assembly.add(deck.finish())
      const sun = new T.DirectionalLight(0xfff9ee, 2.65)
      sun.position.set(-5,10,6)
      sun.castShadow = true
      sun.shadow.mapSize.set(2048,2048)
      Object.assign(sun.shadow.camera,{near:.1, far:30, left:-8, right:8, top:8, bottom:-8})
      sun.shadow.bias = -.00015
      sun.shadow.normalBias = .008
      const edge = new T.DirectionalLight(0x94dfff, 2.1)
      edge.position.set(4,5,-6)
      scene.add(sun, edge, new T.HemisphereLight(0xe1f6ff,0x91acd1,2.03))
      const tilt = source ? .373 : .484
      const camera = new T.OrthographicCamera(-1,1,1,-1,.1,50)
      camera.position.set(0,24*Math.sin(tilt),24*Math.cos(tilt))
      camera.lookAt(0,0,0)
      camera.updateMatrixWorld()
      assembly.updateMatrixWorld(true)
      // Fit to the visible vertices, avoiding padding from the empty corners of a rotated box.
      const bounds = new T.Box3()
      assembly.traverse(node => {
        if (!node.isMesh) return
        const matrix = camera.matrixWorldInverse.clone().multiply(node.matrixWorld)
        const p = node.geometry.attributes.position, v = new T.Vector3()
        for (let i=0; i<p.count; i++) bounds.expandByPoint(v.fromBufferAttribute(p,i).applyMatrix4(matrix))
      })
      const height = bounds.max.y-bounds.min.y, width = bounds.max.x-bounds.min.x
      bitmap.width = source ? 1000 : 540
      bitmap.height = Math.round(bitmap.width*height/width)
      Object.assign(camera,{left:bounds.min.x,right:bounds.max.x,top:bounds.max.y,bottom:bounds.min.y})
      camera.updateProjectionMatrix()
      // Report the projected blade centers and radii for ScreenPowerFlow's inexpensive SVG overlay.
      assembly.traverse(node => {
        if (!rotorDrives.get(node)?.cooling) return
        node.visible = false
        const pos = node.localToWorld(new T.Vector3(0,.17,0)).project(camera)
        console.log('Fan x, y, radius:', Math.round((1+pos.x)*bitmap.width/2),Math.round((1-pos.y)*bitmap.height/2),
          Math.round(node.getWorldScale(new T.Vector3()).x*bitmap.width/width*.91))
      })
      renderer.setSize(bitmap.width*2,bitmap.height*2)
      renderer.shadowMap.needsUpdate = true
      renderer.render(scene,camera)
      ctx.drawImage(canvas,0,0,bitmap.width,bitmap.height)
      console.log(key, bitmap.width, bitmap.height)
      await window.saveFlowAsset(key,bitmap.toDataURL('image/webp',.94))
      sun.shadow.dispose()
      scene.traverse(node=>{
        node.geometry?.dispose()
        node.material?.dispose()
      })
    }
    renderer.dispose()
  })
} finally {
  await browser?.close()
  await server.close()
  await rm(cacheDir,{recursive:true,force:true})
}
