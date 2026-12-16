"""Opt-in live KDE acceptance. Opens only a disposable full-screen fixture.
Run from the interactive KDE session: python3 test/desktop-kwin-live.py --live
No existing window contents are changed. The fixture is always terminated.
"""
import os,subprocess,time,tempfile,sys,secrets
from pathlib import Path
if sys.argv[1:]!=["--live"]:raise SystemExit("Explicit --live required")
if "wayland" not in os.environ.get("WAYLAND_DISPLAY","") or "KDE" not in os.environ.get("XDG_CURRENT_DESKTOP","").upper():raise SystemExit("KDE Wayland session required")
repo=Path(__file__).resolve().parents[1]
env={**os.environ,"QT_QPA_PLATFORM":"wayland"}
fixture="""import sys
from PyQt6.QtWidgets import QApplication,QWidget,QPushButton,QVBoxLayout
from PyQt6.QtCore import Qt
a=QApplication([])
w=QWidget();w.setWindowTitle(sys.argv[1]);w.setStyleSheet('background:#ffffff; color:#111111')
l=QVBoxLayout(w);b=QPushButton('START');b.setFixedSize(300,100);b.setFocusPolicy(Qt.FocusPolicy.NoFocus)
b.setStyleSheet('QPushButton,QPushButton:hover,QPushButton:focus{background:#e5e5e5;color:#111111;border:2px solid #222;font-size:42px;font-weight:bold;}')
l.addWidget(b,alignment=Qt.AlignmentFlag.AlignCenter)
b.clicked.connect(lambda:b.setText('FERTIG'))
w.showFullScreen();a.exec()
"""
js=r"""
import {createAdminBackend} from './src/admin-engine.mjs';
const b=await createAdminBackend(process.argv[1],{role:'operator',desktop:true});
const tag=process.argv[2],pid=Number(process.argv[3]);
const call=async(n,a={})=>{const r=await b.execute(n,a);if(r.isError)throw Error(JSON.stringify(r));return JSON.parse(r.content[0].text)};
try{
 const before=await call('desktop_windows');if(!before.windows.some(w=>w.title===tag&&w.pid===pid&&w.active))throw Error('Test window not foreground');
 const hit=await call('desktop_ocr_find',{label:'START',language:'eng'});console.log('OCR',JSON.stringify(hit));if(hit.state!=='unique')throw Error('Test button not unique');
 const r=await call('desktop_ocr_click',{label:'START',language:'eng',expected_frame_sha256:hit.frameSha256});console.log('Click',JSON.stringify(r));
 const after=await call('desktop_ocr_find',{label:'FERTIG',language:'deu'});console.log('Postcondition',JSON.stringify(after));if(after.state!=='unique'||!r.pointerVerified||hit.frameSha256===after.frameSha256)throw Error('Postcondition not confirmed');
 console.log('[PASS] Native KDE guarded OCR click and postcondition');
}finally{await b.close()}
"""
with tempfile.TemporaryDirectory() as d:
 tag='ZeroPoint OCR Test '+secrets.token_hex(4)
 app=subprocess.Popen([sys.executable,'-c',fixture,tag],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
 try:
  time.sleep(2)
  if app.poll() is not None:raise RuntimeError(app.stderr.read().decode()[:300])
  subprocess.run(['node','--input-type=module','-e',js,d,tag,str(app.pid)],cwd=repo,env=env,check=True,timeout=140)
 finally:
  if app.poll() is None:
   app.terminate()
   try:app.wait(timeout=3)
   except subprocess.TimeoutExpired:app.kill();app.wait(timeout=3)
