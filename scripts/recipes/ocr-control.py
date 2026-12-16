"""Reusable OCR locator and isolated real X11 dialog acceptance.
No production DISPLAY, clipboard or user windows are accessed.
"""
import csv,io,hashlib,math,os,secrets,select,subprocess,tempfile,time,sys
from pathlib import Path
from contextlib import contextmanager
WIDTH,HEIGHT=640,480
SCALE=3
OUTPUT="zeropoint-ocr-control-v1.json"
DATA=b'{"backend":"isolated-x11","english_label":"START","german_postcondition":"FERTIG","ocr_click_verified":true,"process_exit_code":0}\n'
def run(argv,env,timeout=8):
    return subprocess.run(argv,env=env,check=True,capture_output=True,timeout=timeout).stdout

def stop(p):
    if p is None:return
    if p.poll() is None:
        p.terminate()
        try:p.wait(timeout=3)
        except subprocess.TimeoutExpired:p.kill();p.wait(timeout=3)


def locate_text(tsv,label,scale=SCALE,min_confidence=65,width=WIDTH,height=HEIGHT):
    """Match complete words within one OCR line, reject duplicates or weak matches."""
    if not isinstance(tsv,str) or len(tsv)>262144 or not isinstance(label,str) or not 1<=len(label)<=100:
        raise ValueError("Invalid OCR input")
    words=label.casefold().split();lines={}
    for row in csv.DictReader(io.StringIO(tsv),delimiter="\t"):
        if row.get("level")!="5" or not row.get("text","").strip():continue
        key=tuple(row[k] for k in ("page_num","block_num","par_num","line_num"))
        left,top,w,h=(int(row[k]) for k in ("left","top","width","height"))
        conf=float(row["conf"])
        if not math.isfinite(conf) or not (0<=left<left+w<=width*scale and 0<=top<top+h<=height*scale):raise ValueError("Invalid OCR box")
        lines.setdefault(key,[]).append((row["text"].strip().casefold(),conf,left,top,w,h))
    matches=[]
    for line in lines.values():
        for i in range(len(line)-len(words)+1):
            items=line[i:i+len(words)]
            if [x[0] for x in items]!=words:continue
            x1=min(x[2] for x in items)//scale;y1=min(x[3] for x in items)//scale
            x2=math.ceil(max(x[2]+x[4] for x in items)/scale)-1
            y2=math.ceil(max(x[3]+x[5] for x in items)/scale)-1
            matches.append(((x1,y1,x2,y2),min(x[1] for x in items)))
    if not matches:return None
    if len(matches)!=1 or matches[0][1]<min_confidence:raise ValueError("Ambiguous or low-confidence OCR target")
    return matches[0][0]

def find_window(env):
    ids=run(["/usr/bin/xdotool","search","--onlyvisible","--name","^ZeroPoint OCR Fixture$"],env).decode().split()
    if len(ids)!=1 or not ids[0].isdigit():raise ValueError("Unique test window required")
    return ids[0]

def observe(env,label,lang,window):
    import struct
    frame=run(["/usr/bin/import","-window",window,"-colorspace","Gray","-resize","400%","png:-"],env)
    if len(frame)>4*1024*1024 or frame[:8]!=b"\x89PNG\r\n\x1a\n":raise ValueError("Invalid frame")
    w,h=struct.unpack(">II",frame[16:24])
    if not (0<w<=WIDTH*4 and 0<h<=HEIGHT*4 and w%4==0 and h%4==0):raise ValueError("Unexpected frame dimensions")
    r=subprocess.run(["/usr/bin/tesseract","stdin","stdout","-l",lang,"--psm","11","tsv"],input=frame,env=env,capture_output=True,check=True,timeout=12)
    return locate_text(r.stdout.decode("utf-8"),label,scale=4,width=w//4,height=h//4)

def wait_text(env,label,lang):
    deadline=time.monotonic()+15
    while time.monotonic()<deadline:
        try:window=find_window(env)
        except subprocess.CalledProcessError:
            time.sleep(.2);continue
        region=observe(env,label,lang,window)
        if region:return window,region
        time.sleep(.2)
    raise TimeoutError("OCR target unavailable")

@contextmanager
def isolated_display():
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
        rd,wr=os.pipe();server=None
        try:
            server=subprocess.Popen(["/usr/bin/Xvfb","-displayfd",str(wr),"-screen","0",f"{WIDTH}x{HEIGHT}x24","-nolisten","tcp","-auth",str(auth)],pass_fds=(wr,),env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            os.close(wr);wr=None
            if not select.select([rd],[],[],8)[0]:raise TimeoutError("Xvfb start")
            display=os.read(rd,32).decode().strip()
            if not display.isdigit():raise RuntimeError("Invalid isolated display")
            env["DISPLAY"]=":"+display;env["XAUTHORITY"]=str(auth)
            add_cookie(env["DISPLAY"])
            yield env
        finally:
            os.close(rd)
            if wr is not None:os.close(wr)
            stop(server)

def fixture():
    from PyQt6.QtWidgets import QApplication,QWidget,QLabel,QPushButton,QVBoxLayout,QHBoxLayout
    from PyQt6.QtGui import QFont
    app=QApplication([])
    app.setFont(QFont("Noto Sans",18))
    window=QWidget()
    window.setWindowTitle("ZeroPoint OCR Fixture")
    window.resize(400,200)
    window.move(20+secrets.randbelow(180),20+secrets.randbelow(220))
    layout=QVBoxLayout(window)
    label=QLabel("ZeroPoint OCR Test");layout.addWidget(label)
    buttons=QHBoxLayout();layout.addLayout(buttons)
    start=QPushButton("START");cancel=QPushButton("CANCEL")
    buttons.addWidget(start);buttons.addWidget(cancel)
    def advance():
        label.setText("FERTIG")
        start.hide();cancel.hide()
        finish=QPushButton("BEENDEN")
        buttons.addWidget(finish)
        finish.clicked.connect(lambda:app.exit(0))
    start.clicked.connect(advance);cancel.clicked.connect(lambda:app.exit(1))
    window.show()
    return app.exec()

def click_label(env,label,lang,expected_window=None):
    window,region=wait_text(env,label,lang)
    if expected_window is not None and window!=expected_window:raise ValueError("Unexpected window")
    if find_window(env)!=window or observe(env,label,lang,window)!=region:raise ValueError("OCR target moved")
    x1,y1,x2,y2=region
    run(["/usr/bin/xdotool","mousemove","--window",window,str((x1+x2)//2),str((y1+y2)//2),"click","1"],env)
    return window,region

def execute():
    with isolated_display() as env:
        app=None
        try:
            env["QT_QPA_PLATFORM"]="xcb"
            app=subprocess.Popen([sys.executable,str(Path(__file__).resolve()),"--fixture"],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            window,region=click_label(env,"START","eng")
            post_window,confirmed=wait_text(env,"FERTIG","deu")
            if post_window!=window or observe(env,"START","eng",window) is not None:raise ValueError("Wrong postcondition")
            click_label(env,"BEENDEN","deu",window)
            if app.wait(timeout=5)!=0:raise ValueError("Wrong button selected")
            print("OCR START",region,"-> FERTIG",confirmed,"-> BEENDEN",flush=True)
        finally:
            stop(app)
    out=Path(OUTPUT)
    try:
        with out.open("xb") as f:f.write(DATA);f.flush();os.fsync(f.fileno())
    except FileExistsError:
        if out.is_symlink() or not out.is_file() or out.stat().st_nlink!=1 or out.stat().st_size!=len(DATA) or out.read_bytes()!=DATA:raise
if __name__=="__main__":
    if sys.argv[1:]==["--fixture"]:raise SystemExit(fixture())
    elif not sys.argv[1:]:execute()
    else:raise SystemExit("Unexpected argument")
