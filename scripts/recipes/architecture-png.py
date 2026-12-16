"""Convert the pinned architecture SVG using the installed ImageMagick runtime."""
import hashlib,os,subprocess
from pathlib import Path
SOURCE="zeropoint-architecture-v1.svg"
OUTPUT="zeropoint-architecture-v1.png"
SOURCE_SHA="53fa90091e6454e5401f9c759303838173a6feb1fb97cf2f541c8b8951751602"
OUTPUT_SHA="92793bb85200f843931d1109ef9e1f1f85729d8493a6bdffba70d5cb01d29464"
def main():
    p=Path(SOURCE)
    if p.is_symlink() or not p.is_file() or p.stat().st_nlink!=1 or p.stat().st_size!=1220:raise ValueError("Invalid source")
    data=p.read_bytes()
    if hashlib.sha256(data).hexdigest()!=SOURCE_SHA:raise ValueError("Source revision changed")
    result=subprocess.run(["/usr/bin/magick","-background","none","svg:-","-strip","-define","png:exclude-chunks=date,time","png32:-"],input=data,capture_output=True,timeout=20,check=True)
    b=result.stdout
    if len(b)!=38565 or hashlib.sha256(b).hexdigest()!=OUTPUT_SHA:raise ValueError("Unexpected rendering output; renderer revision may differ")
    out=Path(OUTPUT)
    try:
        with out.open("xb") as f:f.write(b);f.flush();os.fsync(f.fileno())
    except FileExistsError:
        if out.is_symlink() or not out.is_file() or out.stat().st_nlink!=1 or out.stat().st_size!=len(b) or out.read_bytes()!=b:raise
    print("PNG reference export verified")
if __name__=="__main__":main()
