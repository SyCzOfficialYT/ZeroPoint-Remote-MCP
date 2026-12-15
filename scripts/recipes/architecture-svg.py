"""Create a deterministic ZeroPoint architecture reference graphic, never overwrite other content."""
from pathlib import Path
import os
DATA=b'''<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="420" viewBox="0 0 1000 420">
<rect width="1000" height="420" fill="#101827"/>
<g font-family="sans-serif" fill="#e2e8f0">
<text x="50" y="58" font-size="30" font-weight="bold">ZeroPoint / EVE</text>
<text x="50" y="88" font-size="15" fill="#94a3b8">Architecture reference - not live telemetry</text>
<g stroke="#38bdf8" stroke-width="2" fill="#1e293b">
<rect x="50" y="145" width="240" height="100" rx="12"/><rect x="380" y="145" width="240" height="100" rx="12"/><rect x="710" y="145" width="240" height="100" rx="12"/>
<path d="M290 195H380 M620 195H710" fill="none"/>
</g>
<g font-size="21" text-anchor="middle"><text x="170" y="185">EVE Planner</text><text x="500" y="185">ZeroPoint Gateway</text><text x="830" y="185">Native Agents</text></g>
<g font-size="14" text-anchor="middle" fill="#94a3b8"><text x="170" y="215">Plan and verify</text><text x="500" y="215">Scoped MCP tools</text><text x="830" y="215">Execute and report</text></g>
<path d="M830 245V320H170V245" stroke="#22c55e" stroke-width="2" fill="none"/>
<text x="500" y="350" font-size="16" text-anchor="middle" fill="#86efac">Job receipts / exit status / artifact SHA-256</text>
</g></svg>
'''
def main():
    out=Path("zeropoint-architecture-v1.svg")
    try:
        with out.open("xb") as f:f.write(DATA);f.flush();os.fsync(f.fileno())
    except FileExistsError:
        if out.is_symlink() or not out.is_file() or out.stat().st_nlink!=1 or out.stat().st_size!=len(DATA) or out.read_bytes()!=DATA:raise
    print("Architecture reference ready")
if __name__=="__main__":main()
