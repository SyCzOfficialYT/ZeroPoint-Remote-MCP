import importlib.util
from pathlib import Path
p=Path(__file__).resolve().parents[1]/"scripts/recipes/visual-control.py"
spec=importlib.util.spec_from_file_location("visual",p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
w,h=20,16;buf=bytearray(w*h*3)
def paint(x,y):
 for yy in range(y,y+3):
  for xx in range(x,x+4):
   i=(yy*w+xx)*3;buf[i:i+3]=bytes(m.BEFORE)
assert m.find_region(buf,m.BEFORE,w,h,(4,3)) is None
paint(6,7)
assert m.find_region(buf,m.BEFORE,w,h,(4,3))==(6,7,9,9)
paint(1,1)
try:m.find_region(buf,m.BEFORE,w,h,(4,3))
except ValueError:pass
else:raise AssertionError("Ambiguous target accepted")
print("[PASS] Visual locator: absent, unique and ambiguous target cases")
