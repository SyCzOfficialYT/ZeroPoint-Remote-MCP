"""P059 document worker. Fixed operations, isolated mount, no arbitrary commands."""
import io
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import zipfile
import hashlib
from pathlib import Path
from defusedxml import ElementTree as SafeET
from docx import Document
from openpyxl import Workbook, load_workbook
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

MAX_FILE = 4 * 1024 * 1024
MAX_TEXT = 64 * 1024
ROOT = Path('/documents')
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\Z')
FORMATS = {'.pdf', '.docx', '.xlsx'}

def require(condition, message):
    if not condition:
        raise ValueError(message)

def filename(name, suffix=None):
    require(isinstance(name, str) and NAME.fullmatch(name), 'Use a single safe filename')
    require(Path(name).suffix.lower() in FORMATS, 'Unsupported document format')
    if suffix:
        require(Path(name).suffix.lower() == suffix, 'Wrong document extension')
    return ROOT / name

def read_bytes(name, suffix):
    path = filename(name, suffix)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(f.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'Only regular single-link documents')
        require(info.st_size <= MAX_FILE, 'Document too large')
        data = f.read(MAX_FILE + 1)
    require(len(data) <= MAX_FILE, 'Document too large')
    return data

def publish(name, suffix, data):
    path = filename(name, suffix)
    require(len(data) <= MAX_FILE, 'Generated document too large')
    fd, temp = tempfile.mkstemp(prefix='.zp-', dir=ROOT)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.link(temp, path)  # Atomic create-only publication; never overwrite.
    finally:
        os.unlink(temp)
    return {'filename': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}

def preflight(data):
    # No archive extraction. Bound decompression and reject active or external content.
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        entries = z.infolist()
        require(len(entries) <= 512, 'Too many ZIP members')
        require(sum(x.file_size for x in entries) <= 16 * 1024 * 1024, 'Expanded archive too large')
        seen = set()
        for x in entries:
            name = x.filename
            require(name not in seen and not name.startswith('/') and '\\' not in name
                    and '..' not in name.split('/') and ':' not in name, 'Unsafe archive member')
            seen.add(name)
            require(not (x.flag_bits & 1), 'Encrypted archives unsupported')
            require(x.file_size <= MAX_FILE, 'Archive member too large')
            require(x.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED), 'Unsupported compression')
            require(not any(s in name.lower() for s in ('vbaproject', '/embeddings/', '/activex/', '/externallinks/')), 'Active or external document content unsupported')
            if name.endswith(('.xml', '.rels')):
                # Defused XML parser forbids DTD and entities before library processing.
                with z.open(x) as f:
                    xml = f.read(MAX_FILE + 1)
                require(len(xml) <= MAX_FILE, 'XML too large')
                tree = SafeET.fromstring(xml, forbid_dtd=True, forbid_entities=True, forbid_external=True)
                if name.endswith('.rels'):
                    require(not any(e.get('TargetMode', '').lower() == 'external' for e in tree.iter()), 'External relationships unsupported')

def bounded_text(value):
    require(isinstance(value, str) and len(value.encode('utf-8')) <= MAX_TEXT, 'Text exceeds 64 KiB')
    return value

def operation(name, a):
    if name == 'document_info':
        return {'formats': ['PDF', 'DOCX', 'XLSX'], 'maxFileBytes': MAX_FILE, 'maxTextBytes': MAX_TEXT, 'scope': 'isolated flat document directory', 'overwrite': False}
    if name == 'list_documents':
        items = []
        with os.scandir(ROOT) as entries:
            for index, e in enumerate(entries):
                require(index < 2000, 'Directory entry limit exceeded')
                if NAME.fullmatch(e.name) and Path(e.name).suffix.lower() in FORMATS and e.is_file(follow_symlinks=False):
                    s = e.stat(follow_symlinks=False)
                    if s.st_nlink == 1:
                        items.append({'filename': e.name, 'bytes': s.st_size})
        return {'documents': sorted(items, key=lambda x:x['filename'])[:200], 'truncated': len(items)>200}
    if name == 'document_revision':
        data = read_bytes(a['filename'], Path(a['filename']).suffix.lower())
        return {'filename': a['filename'], 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    if name in ('edit_docx_text', 'edit_xlsx_cell', 'select_pdf_pages'):
        suffix = {'edit_docx_text': '.docx', 'edit_xlsx_cell': '.xlsx', 'select_pdf_pages': '.pdf'}[name]
        filename(a['destination'], suffix)
        require(a['destination'] != a['filename'], 'Use a new destination filename')
        data = read_bytes(a['filename'], suffix)
        require(hashlib.sha256(data).hexdigest() == a['expected_sha256'], 'Document revision changed')
        if suffix != '.pdf':
            preflight(data)
        if name == 'edit_docx_text':
            old, new = bounded_text(a['old_text']), bounded_text(a['new_text'])
            require(bool(old), 'Old text must not be empty')
            doc = Document(io.BytesIO(data))
            paragraphs = list(doc.paragraphs)
            seen = set()
            def visit_table(table):
                for row in table.rows:
                    for cell in row.cells:
                        if cell._tc in seen:
                            continue
                        seen.add(cell._tc)
                        paragraphs.extend(cell.paragraphs)
                        for nested in cell.tables:
                            visit_table(nested)
            for table in doc.tables:
                visit_table(table)
            count = 0
            for paragraph in paragraphs:
                for run in paragraph.runs:
                    n = run.text.count(old)
                    if n:
                        count += n
                        run.text = run.text.replace(old, new)
            require(count == a['expected_replacements'], 'Unexpected replacement count; text split across runs is not supported')
            out = io.BytesIO()
            doc.save(out)
            result = publish(a['destination'], suffix, out.getvalue())
            return dict(result, replacements=count)
        if name == 'edit_xlsx_cell':
            wb = load_workbook(io.BytesIO(data), read_only=False, data_only=False, keep_links=False)
            try:
                require(len(wb.sheetnames) <= 64 and a['sheet'] in wb.sheetnames, 'Unknown sheet or too many sheets')
                ws = wb[a['sheet']]
                require((ws.max_row or 0) <= 10000 and (ws.max_column or 0) <= 256, 'Sheet dimensions exceed limit')
                row, col, value = a['row'], a['column'], a['value']
                require(type(row) is int and type(col) is int and 1 <= row <= 10000 and 1 <= col <= 256, 'Invalid cell coordinates')
                require(value is None or type(value) in (str,int,float,bool), 'Unsupported cell type')
                if isinstance(value, str):
                    require(len(value.encode('utf-8')) <= 1024, 'Cell too large')
                cell = ws.cell(row,col)
                cell.value = value
                if isinstance(value,str):
                    cell.data_type = 's'
                out = io.BytesIO()
                wb.save(out)
                return dict(publish(a['destination'], suffix, out.getvalue()), sheet=ws.title, cell=cell.coordinate)
            finally:
                wb.close()
        first, last = a['first_page'], a['last_page']
        require(type(first) is int and type(last) is int and 1 <= first <= last <= 10000 and last-first < 20, 'Select at most twenty consecutive PDF pages')
        require(data.startswith(b'%PDF-'), 'Invalid PDF header')
        with tempfile.TemporaryDirectory(prefix='zp-pdf-') as d:
            src = Path(d)/'input.pdf'
            src.write_bytes(data)
            env = {'PATH':'/usr/bin:/bin','LANG':'C.UTF-8'}
            split = subprocess.run(['/usr/bin/pdfseparate','-f',str(first),'-l',str(last),str(src),str(Path(d)/'page-%d.pdf')],capture_output=True,timeout=10,env=env)
            pages = [Path(d)/('page-%d.pdf'%i) for i in range(first,last+1)]
            require(split.returncode == 0 and all(p.is_file() for p in pages), 'PDF page extraction failed')
            require(sum(p.stat().st_size for p in pages) <= 4*MAX_FILE, 'Intermediate PDF size limit exceeded')
            target = Path(d)/'output.pdf'
            merge = subprocess.run(['/usr/bin/pdfunite',*map(str,pages),str(target)],capture_output=True,timeout=10,env=env)
            require(merge.returncode == 0 and target.is_file() and target.stat().st_size <= MAX_FILE, 'PDF assembly failed or exceeds limit')
            return dict(publish(a['destination'], suffix, target.read_bytes()), pages=last-first+1)
    if name == 'create_docx':
        text = bounded_text(a['text'])
        doc = Document()
        for line in text.split('\n'):
            doc.add_paragraph(line)
        out = io.BytesIO()
        doc.save(out)
        return publish(a['filename'], '.docx', out.getvalue())
    if name == 'read_docx':
        data = read_bytes(a['filename'], '.docx')
        preflight(data)
        doc = Document(io.BytesIO(data))
        text = '\n'.join(p.text for p in doc.paragraphs)
        tables = [[[c.text for c in row.cells] for row in table.rows] for table in doc.tables]
        require(len(json.dumps(tables, ensure_ascii=False).encode('utf-8')) <= MAX_TEXT, 'Table output too large')
        return {'filename': a['filename'], 'paragraphs': bounded_text(text), 'tables': tables}
    if name == 'create_xlsx':
        rows = a['rows']
        require(isinstance(rows,list) and 1 <= len(rows) <= 200, 'Invalid rows')
        wb = Workbook()
        ws = wb.active
        ws.title = 'Sheet1'
        for i,row in enumerate(rows,1):
            require(isinstance(row,list) and 1 <= len(row) <= 32, 'Invalid row width')
            for j,value in enumerate(row,1):
                require(value is None or type(value) in (str,int,float,bool), 'Unsupported cell type')
                if isinstance(value,str):
                    require(len(value.encode('utf-8')) <= 1024, 'Cell too large')
                c = ws.cell(i,j,value)
                if isinstance(value,str):
                    c.data_type = 's'  # Literal strings, never evaluate formula-like input.
        out = io.BytesIO()
        wb.save(out)
        return publish(a['filename'], '.xlsx', out.getvalue())
    if name == 'read_xlsx':
        data = read_bytes(a['filename'], '.xlsx')
        preflight(data)
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
        try:
            require(len(wb.sheetnames) <= 64, 'Too many sheets')
            sheet = a.get('sheet', wb.sheetnames[0])
            require(sheet in wb.sheetnames, 'Unknown sheet')
            ws = wb[sheet]
            require((ws.max_row or 0) <= 10000 and (ws.max_column or 0) <= 256, 'Sheet dimensions exceed limit')
            rows = []
            offset = a.get('offset',0)
            limit = a.get('limit',30)
            for row in ws.iter_rows(min_row=offset+1,max_row=offset+limit,max_col=min(ws.max_column or 1,32),values_only=True):
                rows.append([v if v is None or type(v) in (str,int,float,bool) else str(v) for v in row])
            require(len(json.dumps(rows,ensure_ascii=False).encode('utf-8')) <= MAX_TEXT, 'Spreadsheet output too large')
            return {'filename':a['filename'],'sheet':sheet,'sheets':wb.sheetnames,'offset':offset,'rows':rows,'columnsLimited':(ws.max_column or 0)>32}
        finally:
            wb.close()
    if name == 'create_pdf':
        text = bounded_text(a['text'])
        font = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
        pdfmetrics.registerFont(TTFont('ZP',font))
        out = io.BytesIO()
        pdf = canvas.Canvas(out, pagesize=(595,842))
        y=790
        pdf.setFont('ZP',11)
        for line in text.split('\n'):
            # Wrap by measured text width, preserving Unicode text and line breaks.
            parts=['']
            for c in line:
                if pdfmetrics.stringWidth(parts[-1]+c,'ZP',11)>495:
                    parts.append(c)
                else:
                    parts[-1]+=c
            for part in parts:
                if y<50:
                    pdf.showPage()
                    pdf.setFont('ZP',11)
                    y=790
                pdf.drawString(50,y,part)
                y-=16
        pdf.save()
        return publish(a['filename'], '.pdf',out.getvalue())
    if name == 'read_pdf':
        data = read_bytes(a['filename'], '.pdf')
        require(data.startswith(b'%PDF-'), 'Invalid PDF header')
        first, last = a.get('first_page',1), a.get('last_page',5)
        require(first <= last and last-first < 10, 'Read at most ten pages')
        r = subprocess.run(['/usr/bin/pdftotext','-f',str(first),'-l',str(last),'-enc','UTF-8','-','-'],
                           input=data, capture_output=True, timeout=10,
                           env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8'})
        require(r.returncode==0, 'PDF text extraction failed')
        return {'filename':a['filename'],'first_page':first,'last_page':last,'text':bounded_text(r.stdout.decode('utf-8'))}
    raise ValueError('Unknown document operation')

if __name__ == '__main__':
    try:
        require(len(sys.argv)==2,'Expected fixed operation')
        raw=sys.stdin.buffer.read(512*1024+1)
        require(len(raw)<=512*1024,'Request too large')
        a=json.loads(raw)
        print(json.dumps({'ok':True,'result':operation(sys.argv[1],a)},ensure_ascii=False,allow_nan=False))
    except (ValueError, KeyError) as e:
        print(json.dumps({'ok':False,'error':str(e)[:200]},ensure_ascii=False))
    except FileExistsError:
        print(json.dumps({'ok':False,'error':'Document already exists'}))
    except Exception:
        print(json.dumps({'ok':False,'error':'Document processing failed or unsupported document'}))
