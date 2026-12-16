"""One-shot EVE desktop queue transport; no RDC or arbitrary remote command."""
import json,sqlite3,time
from pathlib import Path
from eve_zeropoint import discover_workflow,execute
ROOT=Path(__file__).parent
TOOL='h3x__run_profile'
ALLOWED={'premiere.show','premiere.project','engine.inspect','engine.work','document.empty_txt'}
def tick():
 if not any(t['name']==TOOL for t in discover_workflow()):return 'offline'
 now=time.time()
 with sqlite3.connect(ROOT/'memory.sqlite',timeout=5) as c:
  c.execute('INSERT OR REPLACE INTO desktop_worker VALUES(1,?)',(now,))
  row=c.execute("SELECT command FROM desktop_jobs WHERE status='queued' ORDER BY created LIMIT 1").fetchone()
  running=c.execute("SELECT max(updated) FROM desktop_jobs WHERE status='running'").fetchone()[0]
 if running is not None and running>now-150:return 'busy'
 if not row and running is None:return 'idle'
 if row and row[0] not in ALLOWED:raise RuntimeError('Unmigrated desktop route; no execution')
 r=execute([{'name':TOOL,'arguments':{'profile':'eve-desktop-dispatch'}}])
 if not r.get('success') or r.get('pending'):raise RuntimeError('ZeroPoint execution not confirmed')
 v=json.loads(r['results'][0]['result']['content'][0]['text'])
 if v.get('code')!=0:raise RuntimeError('Desktop dispatch exited unsuccessfully')
 return 'dispatched'
if __name__=='__main__':print(tick())
