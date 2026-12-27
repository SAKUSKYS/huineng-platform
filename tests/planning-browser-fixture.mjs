import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

// Run with private databases, a simulated push gateway and an isolated Vite build.
export async function planningStation() {
  const worker = spawn('python',['-B','-u','-X','utf8','-c',`
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import sys, socket, secrets, json, time
from server import HuinengServer, Handler
from gateway.server import GatewayServer

Handler.log_request = lambda *args: None
with ExitStack() as stack:
    root = Path(stack.enter_context(TemporaryDirectory()))
    secret = secrets.token_hex(32)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port = sock.getsockname()[1]
        app = stack.enter_context(HuinengServer(0,root/'site.db',instance_id='qa-site',dist=Path(sys.argv[1]),
            gateway_only=True,gateway=dict(id='qa-edge',port=port,push=True,mode='simulation',intervalMs=500,secret=secret)))
    spec = json.loads(Path('projects/enterprise-demo/project.json').read_text(encoding='utf-8'))
    app.project_release = dict(spec, release=spec['initialRelease'])
    gateway = stack.enter_context(GatewayServer(port,instance_id='qa-edge',customer_id='qa-site',
        customer_port=app.server_port,interval_ms=500,secret=secret,outbox_path=root/'edge.db',point_table_path=root/'table.db'))
    for service in (app,gateway):
        thread = Thread(target=service.serve_forever,args=(0.05,))
        thread.start()
        stack.callback(thread.join)
        stack.callback(service.shutdown)
    deadline = time.monotonic()+10
    while not app.monitoring.latest_frame():
        if time.monotonic() >= deadline:
            raise RuntimeError('Gateway did not send the first frame')
        time.sleep(0.05)
    print(app.server_port)
    sys.stdin.readline()
`,process.env.HUINENG_TEST_DIST || 'dist'],{cwd:fileURLToPath(new URL('../',import.meta.url)),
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
