import importlib.util
from pathlib import Path
p=Path(__file__).resolve().parents[1]/"scripts/recipes/ocr-control.py"
spec=importlib.util.spec_from_file_location("ocr",p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
header="level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
def row(text,left=30,top=60,conf=95,line=1,word=1):
 return f"5\t1\t1\t1\t{line}\t{word}\t{left}\t{top}\t30\t24\t{conf}\t{text}\n"
assert m.locate_text(header+row("START"),"START")==(10,20,19,27)
assert m.locate_text(header+row("RESTART"),"START") is None
assert m.locate_text(header+row("Save")+row("as",left=66,word=2),"Save as")==(10,20,31,27)
for raw in [row("START",conf=30),row("START")+row("START",left=90,word=2),row("START",left=-1)]:
 try:m.locate_text(header+raw,"START")
 except ValueError:pass
 else:raise AssertionError("Unsafe OCR target accepted")
print("[PASS] Whole-word/phrase matching, confidence, ambiguity and coordinate mapping")
