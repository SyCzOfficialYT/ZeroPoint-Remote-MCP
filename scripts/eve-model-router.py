"""Loopback-only model router; H3X reverse tunnel preferred, local CPU fallback."""
import http.client
from concurrent.futures import ThreadPoolExecutor
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL="qwen3:8b"
GPU_PORT=18770
CPU_PORT=18776
ROUTER_PORT=18777
MAX_BODY=262144

def probe(port):
    c=http.client.HTTPConnection("127.0.0.1",port,timeout=1.5)
    try:
        c.request("GET","/health")
        r=c.getresponse()
        raw=r.read(4097)
        if r.status!=200 or len(raw)>4096:return False
        v=json.loads(raw)
        return isinstance(v,dict) and v.get("status")=="ok" and v.get("model")==MODEL
    except (OSError,ValueError,http.client.HTTPException):return False
    finally:c.close()

class Router:
    def __init__(self,gpu=GPU_PORT,cpu=CPU_PORT):
        self.gpu=gpu;self.cpu=cpu;self.lock=threading.Lock();self.last=None
    def status(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            g=pool.submit(probe,self.gpu);c=pool.submit(probe,self.cpu)
            gpu,cpu=g.result(),c.result()
        provider="h3x" if gpu else "cachyos-cpu" if cpu else None
        with self.lock:
            if provider!=self.last:
                print("EVE model route:",provider or "unavailable",flush=True)
                self.last=provider
        return {"status":"ok" if provider else "unavailable","model":MODEL,"provider":provider,"h3xReady":gpu,"cpuReady":cpu,"gpuVerified":False}
    def candidates(self):
        state=self.status()
        return [p for ready,p in [(state["h3xReady"],self.gpu),(state["cpuReady"],self.cpu)] if ready]

def make_server(router,port=ROUTER_PORT):
    class Handler(BaseHTTPRequestHandler):
        protocol_version="HTTP/1.1"
        def send_json(self,status,value):
            b=json.dumps(value,separators=(",",":")).encode()
            self.send_response(status);self.send_header("Content-Type","application/json")
            self.send_header("Content-Length",str(len(b)));self.send_header("Cache-Control","no-store")
            self.end_headers();self.wfile.write(b)
        def do_GET(self):
            if self.path not in ("/health","/v1/models"):
                return self.send_json(404,{"error":"not found"})
            state=router.status()
            if self.path=="/health":return self.send_json(200 if state["provider"] else 503,state)
            return self.send_json(200 if state["provider"] else 503,{"data":[{"id":MODEL,"object":"model"}] if state["provider"] else []})
        def do_POST(self):
            if self.path!="/v1/chat/completions":return self.send_json(404,{"error":"not found"})
            try:
                n=int(self.headers.get("Content-Length","0"))
                if not 0<n<=MAX_BODY:raise ValueError()
                self.connection.settimeout(10)
                body=self.rfile.read(n)
                value=json.loads(body)
                if value.get("model")!=MODEL or value.get("stream") is not True:raise ValueError()
            except (OSError,ValueError,TypeError,AttributeError):
                self.close_connection=True
                return self.send_json(400,{"error":"invalid model request"})
            self.connection.settimeout(150)
            for port in router.candidates():
                c=http.client.HTTPConnection("127.0.0.1",port,timeout=3)
                committed=False
                try:
                    c.connect()
                    c.sock.settimeout(100)
                    c.request("POST","/v1/chat/completions",body=body,headers={"Content-Type":"application/json","Accept":"text/event-stream","Connection":"close"})
                    r=c.getresponse()
                    if r.status!=200 or "text/event-stream" not in r.getheader("Content-Type",""):continue
                    committed=True
                    self.send_response(200);self.send_header("Content-Type","text/event-stream")
                    self.send_header("Cache-Control","no-store");self.send_header("Connection","close")
                    self.send_header("X-Eve-Provider","h3x" if port==router.gpu else "cachyos-cpu")
                    self.end_headers();self.close_connection=True
                    while True:
                        chunk=r.read1(8192)
                        if not chunk:break
                        self.wfile.write(chunk);self.wfile.flush()
                    return
                except (OSError,http.client.HTTPException):
                    # Never replay a partially delivered completion.
                    if committed:return
                finally:c.close()
            return self.send_json(503,{"error":"no healthy model backend"})
        def log_message(self,fmt,*args):pass
    server=ThreadingHTTPServer(("127.0.0.1",port),Handler)
    server.daemon_threads=True
    return server

def monitor(router):
    while True:
        router.status()
        time.sleep(5)

if __name__=="__main__":
    router=Router()
    server=make_server(router)
    threading.Thread(target=monitor,args=(router,),daemon=True).start()
    print("EVE loopback router on 18777; H3X 18770, CPU 18776",flush=True)
    server.serve_forever()
