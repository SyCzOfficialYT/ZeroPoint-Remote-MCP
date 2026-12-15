"""Run inside the isolated document image with the candidate worker mounted."""
import importlib.util
import tempfile
from pathlib import Path
from docx import Document
from openpyxl import load_workbook
from reportlab.pdfgen import canvas
spec=importlib.util.spec_from_file_location("worker","/app/src/document-worker.py")
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
with tempfile.TemporaryDirectory(prefix="zp-document-test-") as tmp:
    worker.ROOT=Path(tmp)
    op=worker.operation
    def rev(name): return op("document_revision",{"filename":name})["sha256"]
    def rejects(name,args):
        try: op(name,args)
        except (ValueError,FileExistsError): return
        raise AssertionError("Expected rejection")
    doc=Document()
    doc.add_paragraph().add_run("old text").bold=True
    doc.save(worker.ROOT/"source.docx")
    h=rev("source.docx")
    args={"filename":"source.docx","destination":"edited.docx","expected_sha256":h,"old_text":"old","new_text":"new","expected_replacements":1}
    rejects("edit_docx_text",dict(args,expected_sha256="0"*64))
    rejects("edit_docx_text",dict(args,expected_replacements=2))
    assert op("edit_docx_text",args)["replacements"]==1
    assert rev("source.docx")==h
    edited=Document(worker.ROOT/"edited.docx")
    assert edited.paragraphs[0].runs[0].text=="new text"
    assert edited.paragraphs[0].runs[0].bold
    rejects("edit_docx_text",args)
    op("create_xlsx",{"filename":"source.xlsx","rows":[["item",1]]})
    h=rev("source.xlsx")
    op("edit_xlsx_cell",{"filename":"source.xlsx","destination":"edited.xlsx","expected_sha256":h,"sheet":"Sheet1","row":1,"column":2,"value":"=1+1"})
    wb=load_workbook(worker.ROOT/"edited.xlsx")
    assert wb.active["B1"].value=="=1+1" and wb.active["B1"].data_type=="s"
    wb.close()
    assert rev("source.xlsx")==h
    pdf=canvas.Canvas(str(worker.ROOT/"source.pdf"))
    for word in ["FIRST","SECOND","THIRD"]:
        pdf.drawString(50,700,word)
        pdf.showPage()
    pdf.save()
    h=rev("source.pdf")
    args={"filename":"source.pdf","destination":"edited.pdf","expected_sha256":h,"first_page":2,"last_page":2}
    assert op("select_pdf_pages",args)["pages"]==1
    out=op("read_pdf",{"filename":"edited.pdf","first_page":1,"last_page":1})["text"]
    assert "SECOND" in out and "FIRST" not in out and "THIRD" not in out
    assert rev("source.pdf")==h
    rejects("select_pdf_pages",dict(args,destination="invalid.pdf",first_page=3,last_page=2))
print("[PASS] DOCX formatted-run edit, XLSX literal cell edit, PDF page selection, revision checks and originals preserved")
