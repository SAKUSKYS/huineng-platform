import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

// Run with private databases, a simulated push gateway and an isolated Vite build.
export async function planningStation({project='enterprise-demo', dist=process.env.HUINENG_TEST_DIST || 'dist'}={}) {
  const worker = spawn(process.env.PYTHON || 'python',['-B','-u','-X','utf8','-c',`
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import sys, secrets, json, time
from server import HuinengServer, Handler
from gateway.server import GatewayServer

Handler.log_request = lambda *args: None
with ExitStack() as stack:
    root = Path(stack.enter_context(TemporaryDirectory()))
    spec = json.loads((Path('projects')/sys.argv[2]/'project.json').read_text(encoding='utf-8'))
    bindings = spec.get('inventory',{}).get('bindings',[])
    channels = []
    for key in dict.fromkeys((b['gatewayId'] for b in bindings)) or ['qa-edge']:
        channel = dict(id=key,port=len(channels)+1,push=True,mode='simulation',intervalMs=500,secret=secrets.token_hex(32))
        if bindings:
            owned = [b for b in bindings if b['gatewayId']==key]
            channel.update(bindings=owned,devices=[b['deviceId'] for b in owned])
        channels.append(channel)
    config = dict(channels[0],channels=channels) if bindings else channels[0]
    app = stack.enter_context(HuinengServer(0,root/'site.db',instance_id='qa-site',dist=Path(sys.argv[1]),
        gateway_only=True,gateway=config))
    app.project_release = dict(spec, release=spec['initialRelease'])
    gateways = []
    for index, channel in enumerate(channels):
        gateway = stack.enter_context(GatewayServer(0,instance_id=channel['id'],customer_id='qa-site',
            customer_port=app.server_port,interval_ms=500,secret=channel['secret'],outbox_path=root/f'edge{index}.db',
            point_table_path=None if bindings else root/'table.db',bindings=channel.get('bindings')))
        receiver = app.receiver.channels[channel['id']] if bindings else app.receiver
        receiver.gateway.port = gateway.server_port
        gateways.append(gateway)
    for service in (app,*gateways):
        thread = Thread(target=service.serve_forever,args=(0.05,))
        thread.start()
        stack.callback(thread.join)
        stack.callback(service.shutdown)
    deadline = time.monotonic()+10
    while not all(g.publisher.last_delivered for g in gateways):
        if time.monotonic() >= deadline:
            raise RuntimeError('Gateway did not send the first frame')
        time.sleep(0.05)
    print(app.server_port)
    sys.stdin.readline()
`,dist,project],{cwd:fileURLToPath(new URL('../',import.meta.url)),
    windowsHide:true,stdio:['pipe','pipe','inherit']})
  const stopped = once(worker,'exit')
  const [ready] = await Promise.race([once(worker.stdout,'data'),stopped])
  const port = Number(String(ready).trim())
  if (!port || port < 1024) {
    worker.stdin.end()
    throw Error('Isolated planning fixture failed')
  }
  return { url:'http://127.0.0.1:'+port+'/', async close() { worker.stdin.end(); await stopped } }
}
