import importlib.util,json,threading,urllib.request
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
spec=importlib.util.spec_from_file_location("router",Path(__file__).resolve().parents[1]/"scripts/eve-model-router.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Backend(BaseHTTPRequestHandler):
 def do_GET(self):
  raw=json.dumps({"status":"ok","model":"qwen3:8b" if self.server.ready else "other"}).encode()
  self.send_response(200);self.end_headers();self.wfile.write(raw)
 def do_POST(self):
  self.rfile.read(int(self.headers["Content-Length"]))
  if self.server.fail:
   self.send_response(503);self.end_headers();return
  self.send_response(200);self.send_header("Content-Type","text/event-stream");self.end_headers()
  self.wfile.write(b"data: [DONE]\n\n")
 def log_message(self,*a):pass
def start():
 s=ThreadingHTTPServer(("127.0.0.1",0),Backend);s.ready=True;s.fail=False
 threading.Thread(target=s.serve_forever,daemon=True).start();return s
gpu,cpu=start(),start()
router=m.Router(gpu.server_port,cpu.server_port);server=m.make_server(router,0)
threading.Thread(target=server.serve_forever,daemon=True).start()
url="http://127.0.0.1:"+str(server.server_port)
def call():
 req=urllib.request.Request(url+"/v1/chat/completions",data=json.dumps({"model":"qwen3:8b","stream":True}).encode(),headers={"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=10) as r:
  assert r.read()==b"data: [DONE]\n\n";return r.headers["X-Eve-Provider"]
try:
 assert call()=="h3x"
 gpu.ready=False;assert call()=="cachyos-cpu"
 gpu.ready=True;assert call()=="h3x"
 gpu.fail=True;assert call()=="cachyos-cpu"
 gpu.fail=False
 assert json.load(urllib.request.urlopen(url+"/health"))["h3xReady"]
 print("[PASS] H3X priority, CPU fallback, automatic recovery and failed GPU response fallback")
finally:
 for s in (server,gpu,cpu):s.shutdown();s.server_close()
