# Native document agent (P059 candidate)

Separate image: Dockerfile.documents. Debian-packaged python-docx, openpyxl, ReportLab, defusedxml and Poppler are used instead of the legacy Desktop Commander dependency tree. The npm audit of the relay does not audit these Debian packages. Image and package security review is required before accepting untrusted documents or production use.

Eight tools: document_info, list_documents, create_pdf, read_pdf, create_docx, read_docx, create_xlsx, read_xlsx. Write mode creates new files only; read-only mode advertises five tools. Flat dedicated /documents mount; no host root, Docker socket or home directory. Input cap 4 MiB, output text cap 64 KiB, one worker at a time, 20-second subprocess deadline and process group termination on Linux. OOXML archive expansion, member count, XML size and external relationships are checked; files are not extracted to the filesystem. These checks are defense in depth, not a proof of parser security.

PDF generation is plain Unicode text with wrapping; PDF extraction is bounded to ten pages per call and does not perform OCR. DOCX creation supports paragraphs, extraction supports paragraphs and tables (not full layout, headers or footnotes). XLSX supports single-sheet literal creation, bounded row reading and formula strings without evaluating formulas. No overwrite, existing document edit, styling parity, macros or external links. Some otherwise valid documents containing external hyperlinks are rejected intentionally.

The worker uses a fixed Python subprocess with a reduced environment, but shares its agent container's network namespace and OS user. It is not a standalone security sandbox against malicious parsers. Initial acceptance is restricted to self-generated disposable fixtures. Do not mount real documents or treat the image as approved for untrusted inputs. Future hardening: separate network-disabled parser worker, image digest/package inventory, vulnerability review and resource limits.

CI uses a network-disabled, read-only container with temporary mounts. See .github/workflows/documents.yml.
