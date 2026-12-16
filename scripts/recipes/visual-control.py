"""Isolated graphical state machine using real X11 captures and pointer events.
Never uses the user's DISPLAY. The recipe is an acceptance fixture, not a desktop sandbox.
"""
import ctypes as C
import hashlib,json,os,secrets,select,subprocess,sys,tempfile,time
from pathlib import Path

WIDTH,HEIGHT=640,480
BEFORE=(32,192,112)
AFTER=(48,112,224)
SIZE=(132,56)
OUTPUT="zeropoint-visual-control-v1.json"
DATA=b'{"backend":"isolated-x11","click_verified":true,"postcondition":"matched","precondition":"unique","visual_state_transition":"passed"}\n'

def find_region(raw,color,width=WIDTH,height=HEIGHT,size=SIZE):
    if len(raw)!=width*height*3:raise ValueError("Invalid frame")
    target=bytes(color);xmin=width;ymin=height;xmax=ymax=-1;count=0
    for i in range(0,len(raw),3):
        if raw[i:i+3]==target:
            x=(i//3)%width;y=(i//3)//width
            xmin=min(xmin,x);xmax=max(xmax,x);ymin=min(ymin,y);ymax=max(ymax,y);count+=1
    if not count:return None
    if (xmax-xmin+1,ymax-ymin+1)!=size or count!=size[0]*size[1]:
        raise ValueError("Ambiguous or incomplete visual target")
    return (xmin,ymin,xmax,ymax)

def run(argv,env,timeout=8):
    return subprocess.run(argv,env=env,check=True,capture_output=True,timeout=timeout).stdout

def stop(p):
    if p is None:return
    if p.poll() is None:
        p.terminate()
        try:p.wait(timeout=3)
        except subprocess.TimeoutExpired:p.kill();p.wait(timeout=3)

def fixture():
    # Own graphical fixture. X11 ButtonPress is delivered to the actual child window.
    x=C.CDLL("libX11.so.6")
    def fn(name,result,args):
        f=getattr(x,name);f.restype=result;f.argtypes=args;return f
    P=C.c_void_p;U=C.c_ulong;I=C.c_int
    display=fn("XOpenDisplay",P,[C.c_char_p])(None)
    if not display:raise RuntimeError("Display unavailable")
    root=fn("XDefaultRootWindow",U,[P])(display)
    create=fn("XCreateSimpleWindow",U,[P,U,I,I,C.c_uint,C.c_uint,C.c_uint,U,U])
    map_window=fn("XMapWindow",I,[P,U])
    background=fn("XSetWindowBackground",I,[P,U,U])
    clear=fn("XClearWindow",I,[P,U])
    sync=fn("XSync",I,[P,I])
    select_input=fn("XSelectInput",I,[P,U,C.c_long])
    next_event=fn("XNextEvent",I,[P,P])
    close=fn("XCloseDisplay",I,[P])
    # Deliberately vary target position to rule out hard-coded click coordinates.
    px=35+secrets.randbelow(350);py=40+secrets.randbelow(280)
    parent=create(display,root,0,0,WIDTH,HEIGHT,0,0,0x101827)
    button=create(display,parent,px,py,*SIZE,0,0,0x20c070)
    select_input(display,button,1<<2)
    map_window(display,parent);map_window(display,button);sync(display,0)
    print("READY",flush=True)
    event=(C.c_long*24)()
    try:
        while True:
            next_event(display,C.byref(event))
            if C.cast(C.byref(event),C.POINTER(I))[0]==4:
                background(display,button,0x3070e0);clear(display,button);sync(display,0)
    finally:close(display)

def capture(env):
    return run(["/usr/bin/import","-window","root","-depth","8","rgb:-"],env)

def wait_region(env,color,expected=None):
    until=time.monotonic()+8
    while time.monotonic()<until:
        raw=capture(env);region=find_region(raw,color)
        if region is not None:
            if expected is not None and region!=expected:raise ValueError("Target moved")
            return raw,region
        time.sleep(.15)
    raise TimeoutError("Visual state unavailable")

def execute():
    # Clean child environment, private cookie and a server-assigned unused display.
    env={k:os.environ[k] for k in ("PATH","LANG","LC_ALL") if k in os.environ}
    env["PATH"]="/usr/bin:/bin"
    with tempfile.TemporaryDirectory(prefix="zp-visual-") as d:
        env["HOME"]=d;auth=Path(d)/"authority";auth.touch(mode=0o600)
        cookie=secrets.token_hex(16)
        # Cookie via stdin, not an argument visible in process listings.
        def add_cookie(display):
            subprocess.run(["/usr/bin/xauth","-f",str(auth)],input=("add "+display+" MIT-MAGIC-COOKIE-1 "+cookie+"\n").encode(),env=env,capture_output=True,check=True,timeout=5)
        add_cookie(":0")
        rd,wr=os.pipe();server=app=None
        try:
            server=subprocess.Popen(["/usr/bin/Xvfb","-displayfd",str(wr),"-screen","0",f"{WIDTH}x{HEIGHT}x24","-nolisten","tcp","-auth",str(auth)],pass_fds=(wr,),env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            os.close(wr);wr=None
            if not select.select([rd],[],[],8)[0]:raise TimeoutError("Xvfb start")
            display=os.read(rd,32).decode().strip()
            if not display.isdigit():raise RuntimeError("Invalid isolated display")
            env["DISPLAY"]=":"+display;env["XAUTHORITY"]=str(auth)
            add_cookie(env["DISPLAY"])
            app=subprocess.Popen([sys.executable,str(Path(__file__).resolve()),"--fixture"],env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
            if not select.select([app.stdout],[],[],8)[0] or app.stdout.readline()!=b"READY\n":raise RuntimeError("Fixture not ready")
            before,region=wait_region(env,BEFORE)
            if find_region(before,AFTER) is not None:raise ValueError("Unexpected initial state")
            x1,y1,x2,y2=region
            # Re-observe the target immediately before action; never click an ambiguous region.
            if find_region(capture(env),BEFORE)!=region:raise ValueError("Stale target")
            run(["/usr/bin/xdotool","mousemove",str((x1+x2)//2),str((y1+y2)//2),"click","1"],env)
            after,_=wait_region(env,AFTER,region)
            if find_region(after,BEFORE) is not None or hashlib.sha256(before).digest()==hashlib.sha256(after).digest():raise ValueError("Postcondition not met")
            print("Isolated visual target",region,"-> verified postcondition",flush=True)
        finally:
            os.close(rd)
            if wr is not None:os.close(wr)
            stop(app);stop(server)
    out=Path(OUTPUT)
    try:
        with out.open("xb") as f:f.write(DATA);f.flush();os.fsync(f.fileno())
    except FileExistsError:
        if out.is_symlink() or not out.is_file() or out.stat().st_nlink!=1 or out.stat().st_size!=len(DATA) or out.read_bytes()!=DATA:raise
if __name__=="__main__":
    if sys.argv[1:]==["--fixture"]:fixture()
    elif not sys.argv[1:]:execute()
    else:raise SystemExit("Unexpected argument")
