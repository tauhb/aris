#!/usr/bin/env python3
"""aris-office: đọc cấu trúc, kiểm gói, sửa định điểm tệp Word, Excel, PowerPoint trên máy bot của aris.

Đầu ra là một dòng JSON trên stdout. Mã thoát: 0 xong; 1 việc không thành (check có lỗi,
replace không khớp hoặc nhiều chỗ, tệp ra không qua check); 2 lỗi đối số hoặc tệp.
"""
import argparse
import copy
import json
import os
import posixpath
import re
import sys
import warnings as pywarnings
import zipfile
from xml.etree import ElementTree as ET

KINDS = {'.docx': 'docx', '.docm': 'docx', '.xlsx': 'xlsx', '.xlsm': 'xlsx', '.pptx': 'pptx', '.pptm': 'pptx'}
WRITABLE = {'.docx', '.xlsx', '.pptx'}
R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
EMU_PER_CM = 360000


class UserError(Exception):
    """Lỗi đối số hoặc tệp: mã thoát 2."""


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise UserError(f'đối số sai: {message}')


def emit(obj, code=0):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, default=str) + '\n')
    return code


def cut(text, n=200):
    return text if len(text) <= n else text[:n] + '…'


def cm(v):
    return None if v is None else round(v / EMU_PER_CM, 2)


def kind_of(path, write=False):
    ext = os.path.splitext(path)[1].lower()
    if ext not in KINDS:
        raise UserError(f'không hỗ trợ đuôi {ext or "(trống)"}: chỉ .docx, .xlsx, .pptx')
    if write and ext not in WRITABLE:
        raise UserError(f'không ghi tệp có macro ({ext})')
    return KINDS[ext]


def need_file(path):
    if not os.path.isfile(path):
        raise UserError(f'không thấy tệp {path}')


# ---------- inspect ----------

DOCM_CT = 'application/vnd.ms-word.document.macroEnabled.main+xml'


def open_docx(path):
    """Mở .docx hoặc .docm bằng python-docx (bản 0.8.11 từ chối .docm nên tự mở gói)."""
    import docx
    if os.path.splitext(path)[1].lower() != '.docm':
        return docx.Document(path)
    from docx.opc.part import PartFactory
    from docx.package import Package
    from docx.parts.document import DocumentPart
    PartFactory.part_type_for[DOCM_CT] = DocumentPart
    return Package.open(path).main_document_part.document


def inspect_docx(path, a):
    import docx
    from docx.oxml.ns import qn
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    d = open_docx(path)
    body = d._body
    paras, tables, pi = [], [], 0
    for el in d.element.body.iterchildren():
        if el.tag == qn('w:p'):
            if len(paras) < a.max:
                p = Paragraph(el, body)
                style = p.style.name if p.style is not None else None
                paras.append({'index': pi, 'style': style, 'text': cut(p.text), 'runs': len(p.runs)})
            pi += 1
        elif el.tag == qn('w:tbl'):
            t = Table(el, body)
            rows = t.rows
            tables.append({'index': len(tables), 'after_paragraph': pi - 1, 'rows': len(rows), 'cols': len(t.columns),
                           'first_row': [cut(c.text, 60) for c in rows[0].cells] if len(rows) else []})
    headers, footers, sections = [], [], []
    for s in d.sections:
        w, h = s.page_width, s.page_height
        sections.append({'width_cm': cm(w), 'height_cm': cm(h), 'orientation': 'landscape' if (w or 0) > (h or 0) else 'portrait'})
        for bucket, hf in ((headers, s.header), (footers, s.footer)):
            if not hf.is_linked_to_previous:
                text = '\n'.join(p.text for p in hf.paragraphs).strip()
                if text:
                    bucket.append(cut(text))
    rels = list(d.part.rels.values())
    return {'ok': True, 'kind': 'docx', 'paragraph_count': pi, 'paragraphs': paras, 'truncated': pi > a.max,
            'tables': tables, 'sections': sections, 'headers': headers, 'footers': footers,
            'images': sum(1 for r in rels if r.reltype.endswith('/image')),
            'comments': any(r.reltype.endswith('/comments') for r in rels),
            'tracked_changes': bool(d.element.body.xpath('.//w:ins | .//w:del'))}


def cell_json(v):
    if v is None or isinstance(v, (bool, int, float)):
        return v
    return str(getattr(v, 'text', v))


def inspect_xlsx(path, a):
    import openpyxl
    with pywarnings.catch_warnings():
        pywarnings.simplefilter('ignore')
        wb = openpyxl.load_workbook(path, data_only=False)
    if a.sheet and a.sheet not in wb.sheetnames:
        raise UserError(f'không có sheet {a.sheet!r}; có: {", ".join(wb.sheetnames)}')
    sheets = []
    for ws in wb.worksheets:
        if a.sheet and ws.title != a.sheet:
            continue
        nform, samples = 0, []
        for row in ws.iter_rows():
            for c in row:
                if c.data_type == 'f':
                    nform += 1
                    if len(samples) < 10:
                        samples.append({'cell': c.coordinate, 'formula': cell_json(c.value)})
        rows = [[cell_json(v) for v in r] for r in ws.iter_rows(min_row=1, max_row=min(ws.max_row, a.max),
                                                                max_col=min(ws.max_column, 30), values_only=True)]
        sheets.append({'name': ws.title, 'dimensions': ws.dimensions, 'max_row': ws.max_row, 'max_column': ws.max_column,
                       'merged': [str(m) for m in ws.merged_cells.ranges][:a.max], 'formulas': nform,
                       'formula_samples': samples, 'rows': rows, 'truncated': ws.max_row > a.max or ws.max_column > 30,
                       'charts': len(ws._charts), 'images': len(ws._images)})
    dn = wb.defined_names
    names = dn.definedName if hasattr(dn, 'definedName') else list(dn.values())
    return {'ok': True, 'kind': 'xlsx', 'sheet_names': wb.sheetnames, 'sheets': sheets,
            'defined_names': [{'name': n.name, 'value': n.attr_text} for n in names]}


def shape_info(sh):
    try:
        kind = sh.shape_type.name if sh.shape_type is not None else None
    except NotImplementedError:
        kind = None
    info = {'id': sh.shape_id, 'name': sh.name, 'type': kind, 'left_cm': cm(sh.left), 'top_cm': cm(sh.top),
            'width_cm': cm(sh.width), 'height_cm': cm(sh.height)}
    if sh.has_text_frame:
        info['text'] = cut(sh.text_frame.text)
    if getattr(sh, 'has_table', False):
        info['table'] = [len(sh.table.rows), len(sh.table.columns)]
    if getattr(sh, 'has_chart', False):
        info['chart'] = True
    if kind == 'GROUP':
        info['children'] = len(sh.shapes)
    return info


def inspect_pptx(path, a):
    from pptx import Presentation
    prs = Presentation(path)
    n = len(prs.slides)
    if a.slide is not None and not 1 <= a.slide <= n:
        raise UserError(f'không có slide {a.slide} (có {n} slide)')
    slides = []
    for i, s in enumerate(prs.slides, 1):
        if a.slide is not None and i != a.slide:
            continue
        shapes = list(s.shapes)
        notes = ''
        if s.has_notes_slide and s.notes_slide.notes_text_frame is not None:
            notes = s.notes_slide.notes_text_frame.text
        slides.append({'index': i, 'layout': s.slide_layout.name, 'shapes': [shape_info(sh) for sh in shapes[:a.max]],
                       'truncated': len(shapes) > a.max, 'notes': cut(notes)})
    return {'ok': True, 'kind': 'pptx', 'slide_size_cm': [cm(prs.slide_width), cm(prs.slide_height)],
            'slide_count': n, 'slides': slides}


def cmd_inspect(a):
    need_file(a.file)
    kind = kind_of(a.file)
    if a.slide is not None and kind != 'pptx':
        raise UserError('--slide chỉ dùng cho PowerPoint')
    if a.sheet and kind != 'xlsx':
        raise UserError('--sheet chỉ dùng cho Excel')
    return emit({'docx': inspect_docx, 'xlsx': inspect_xlsx, 'pptx': inspect_pptx}[kind](a.file, a))


# ---------- check ----------

CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
PR_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
S_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'
P14_NS = 'http://schemas.microsoft.com/office/powerpoint/2010/main'
BAD_SHEET_CHARS = re.compile(r'[\[\]:*?/\\]')


def rels_path(part):
    d, b = posixpath.split(part)
    return posixpath.join(d, '_rels', b + '.rels')


def resolve_target(rels_part, target):
    if target.startswith('/'):
        return target.lstrip('/')
    base = posixpath.dirname(posixpath.dirname(rels_part))
    return posixpath.normpath(posixpath.join(base, target))


def rel_map(xml, part):
    root = xml.get(rels_path(part))
    return {} if root is None else {r.get('Id'): r for r in root.iter(f'{{{PR_NS}}}Relationship')}


def check_xlsx(main, xml, err):
    wb = xml.get(main)
    if wb is None:
        return
    ids, seen = rel_map(xml, main), set()
    for s in wb.iter(f'{{{S_NS}}}sheet'):
        name = s.get('name') or ''
        if not 1 <= len(name) <= 31 or BAD_SHEET_CHARS.search(name) or name.startswith("'") or name.endswith("'"):
            err('bad-sheet-name', main, f'tên sheet không hợp lệ: {name!r} (1–31 ký tự, không chứa [ ] : * ? / \\, '
                                        'không bắt đầu hay kết thúc bằng dấu nháy đơn)')
        if name.lower() in seen:
            err('duplicate-sheet-name', main, f'trùng tên sheet (không phân biệt hoa thường): {name!r}')
        seen.add(name.lower())
        rid = s.get(f'{{{R_NS}}}id')
        if rid not in ids:
            err('broken-rel', main, f'sheet {name!r} trỏ tới quan hệ {rid} không có')


def check_pptx(main, xml, err):
    pres = xml.get(main)
    if pres is None:
        return
    ids, slide_ids = rel_map(xml, main), set()
    for s in pres.iter(f'{{{P_NS}}}sldId'):
        try:
            sid = int(s.get('id') or '')
        except ValueError:
            sid = -1
        if not 256 <= sid < 2147483648:
            err('bad-slide-id', main, f'id slide {s.get("id")} phải từ 256 tới 2147483647')
        if sid in slide_ids:
            err('duplicate-slide-id', main, f'trùng id slide {sid}')
        slide_ids.add(sid)
        rid = s.get(f'{{{R_NS}}}id')
        if rid not in ids:
            err('broken-rel', main, f'slide id {sid} trỏ tới quan hệ {rid} không có')
    for s in pres.iter(f'{{{P14_NS}}}sldId'):
        try:
            sid = int(s.get('id') or '')
        except ValueError:
            sid = -1
        if sid not in slide_ids:
            err('bad-section', main, f'phân mục nhắc slide id {s.get("id")} không có')


def open_with_library(path, kind):
    if kind == 'docx':
        open_docx(path)
    elif kind == 'xlsx':
        import openpyxl
        with pywarnings.catch_warnings():
            pywarnings.simplefilter('ignore')
            openpyxl.load_workbook(path)
    else:
        from pptx import Presentation
        Presentation(path)


def check_file(path):
    kind = kind_of(path)
    errors, warnings = [], []

    def err(code, part, message):
        errors.append({'code': code, 'part': part, 'message': message})

    def result():
        return {'ok': not errors, 'kind': kind, 'errors': errors, 'warnings': warnings}

    try:
        z = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as e:
        err('bad-zip', None, f'không mở được dạng ZIP: {e}')
        return result()
    with z:
        names = [i.filename for i in z.infolist()]
        seen = set()
        for n in names:
            if n in seen:
                err('duplicate-entry', n, 'trùng tên mục trong ZIP: Office coi là tệp hỏng')
            seen.add(n)
        parts = {n for n in names if not n.endswith('/')}
        lower = {n.lower(): n for n in parts}
        xml = {}
        for n in sorted(parts):
            if not n.lower().endswith(('.xml', '.rels')):
                continue
            try:
                xml[n] = ET.fromstring(z.read(n))
            except ET.ParseError as e:
                err('bad-xml', n, f'XML sai cú pháp: {e}')
            except Exception as e:
                err('bad-zip', n, f'không đọc được mục: {e}')
        if '[Content_Types].xml' not in parts:
            err('missing-content-types', None, 'thiếu [Content_Types].xml')
        elif '[Content_Types].xml' in xml:
            ct = xml['[Content_Types].xml']
            defaults = {(e.get('Extension') or '').lower() for e in ct.iter(f'{{{CT_NS}}}Default')}
            overrides = {(e.get('PartName') or '').lstrip('/').lower() for e in ct.iter(f'{{{CT_NS}}}Override')}
            for n in sorted(parts):
                if n == '[Content_Types].xml':
                    continue
                base = posixpath.basename(n)
                ext = base.rsplit('.', 1)[-1].lower() if '.' in base else ''
                if n.lower() not in overrides and ext not in defaults:
                    err('missing-content-type', n, 'phần không khai kiểu nội dung trong [Content_Types].xml')
            for o in sorted(overrides - set(lower)):
                warnings.append(f'[Content_Types].xml khai /{o} nhưng gói không có phần này')
        for n, root in xml.items():
            if not n.endswith('.rels'):
                continue
            for r in root.iter(f'{{{PR_NS}}}Relationship'):
                if r.get('TargetMode') == 'External':
                    continue
                target = (r.get('Target') or '').split('#')[0]
                if not target:
                    continue
                if resolve_target(n, target).lower() not in lower:
                    err('broken-rel', n, f'quan hệ {r.get("Id")} trỏ tới {target}, không có trong gói')
        main = None
        root_rels = xml.get('_rels/.rels')
        if root_rels is not None:
            for r in root_rels.iter(f'{{{PR_NS}}}Relationship'):
                if (r.get('Type') or '').endswith('/officeDocument'):
                    main = resolve_target('_rels/.rels', r.get('Target') or '')
        if main is None or main.lower() not in lower:
            err('missing-main-part', '_rels/.rels', 'không có phần chính của tài liệu')
        else:
            main = lower[main.lower()]
            if kind == 'xlsx':
                check_xlsx(main, xml, err)
            elif kind == 'pptx':
                check_pptx(main, xml, err)
    try:
        open_with_library(path, kind)
    except Exception as e:
        err('library-open', None, f'thư viện không mở được: {type(e).__name__}: {e}')
    return result()


def cmd_check(a):
    need_file(a.file)
    res = check_file(a.file)
    return emit(res, 0 if res['ok'] else 1)


# ---------- ghi ----------

RISKY_XLSX = (('xl/pivotTables/', 'pivot'), ('xl/pivotCache/', 'pivot'), ('xl/slicers/', 'slicer'),
              ('xl/timelines/', 'timeline'), ('xl/embeddings/', 'đối tượng nhúng'), ('xl/activeX/', 'ActiveX'),
              ('xl/threadedComments/', 'bình luận dạng chuỗi'), ('xl/ctrlProps/', 'điều khiển biểu mẫu'))


def prepare_write(src, dst):
    need_file(src)
    kind = kind_of(src, write=True)
    if os.path.splitext(dst)[1].lower() != os.path.splitext(src)[1].lower():
        raise UserError('tệp ra phải cùng đuôi với tệp vào')
    if os.path.lexists(dst):
        raise UserError(f'{dst} đã có: chọn tên mới, không ghi đè')
    for full in (os.path.abspath(dst), os.path.realpath(dst)):
        if 'uploads' in full.split(os.sep)[:-1]:
            raise UserError('không ghi vào uploads/: lưu bản mới ở thư mục làm việc')
    parent = os.path.dirname(os.path.abspath(dst))
    if not os.path.isdir(parent):
        raise UserError(f'không có thư mục {parent}')
    return kind


def finish_write(dst, extra):
    c = check_file(dst)
    if not c['ok']:
        os.remove(dst)
        return emit({'ok': False, 'error': 'tệp ra không qua check nên đã xoá', 'check': c, **extra}, 1)
    return emit({'ok': True, 'output': dst, 'check': c, **extra})


WRITING = False  # đặt ngay trước khi ghi tệp ra: lỗi sau điểm này là lỗi ghi, không phải lỗi đọc
RECALC_NOTE = 'công thức chưa được tính: nạp office-recalculate nếu cần giá trị'


def save_out(save, dst):
    global WRITING
    WRITING = True
    save(dst)  # lỗi thì để WRITING = True cho main báo "không ghi được tệp" (mỗi lần chạy CLI là một tiến trình)
    WRITING = False


def lib_warnings(recorded, sink):
    """Đưa cảnh báo của openpyxl vào danh sách warnings của JSON (tiếng Việt, không trùng, không ra stderr)."""
    for w in recorded:
        msg = f'thư viện báo có thể mất phần không hỗ trợ: {w.message}'
        if msg not in sink:
            sink.append(msg)


def has_formula(wb):
    # Chỉ ô đã có (ws._cells), không duyệt cả vùng: iter_rows tạo mọi ô trống, sheet thưa làm hết bộ nhớ.
    return any(c.data_type == 'f' for ws in wb.worksheets for c in ws._cells.values())


def xlsx_warnings(path):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
    found = sorted({label for prefix, label in RISKY_XLSX for n in names if n.startswith(prefix)})
    if not found:
        return []
    return [f'tệp có {", ".join(found)}: openpyxl có thể làm mất khi ghi; kiểm lại và báo người dùng']


# ---------- replace ----------

def find_spans(text, needle, match_case):
    return [(m.start(), m.end()) for m in re.finditer(re.escape(needle), text, 0 if match_case else re.IGNORECASE)]


def replace_span(runs, start, end, new):
    """PowerPoint: thay [start, end) của chữ ghép các run: chữ mới vào run chứa ký tự đầu, phần còn lại bỏ khỏi run sau."""
    pos, first = 0, True
    for r in runs:
        t = r.text
        rs, re_ = pos, pos + len(t)
        pos = re_
        if not t or re_ <= start or rs >= end:
            continue  # run rỗng (ảnh, ngắt trang) không đụng tới: gán .text sẽ xoá nội dung của nó
        a, b = max(start, rs) - rs, min(end, re_) - rs
        r.text = t[:a] + (new if first else '') + t[b:]
        first = False


class PptxPara:
    def __init__(self, p, at):
        from pptx.text.text import _Paragraph
        self.p, self.at = _Paragraph(p, None), at

    def text(self):
        return ''.join(r.text for r in self.p.runs)

    def replace(self, start, end, new):
        replace_span(self.p.runs, start, end, new)


TRANSPARENT = ('w:pPr', 'w:proofErr', 'w:bookmarkStart', 'w:bookmarkEnd', 'w:commentRangeStart', 'w:commentRangeEnd')


class RunGroup:
    """Dãy w:r liền nhau trong một đoạn Word; sửa w:t tại chỗ, không đụng rPr và con khác (ảnh, ngắt trang, gạch nối cứng)."""

    def __init__(self, runs, at):
        self.runs, self.at = runs, at

    def segments(self):
        from docx.oxml.ns import qn
        t, tab, br, cr = qn('w:t'), qn('w:tab'), qn('w:br'), qn('w:cr')
        for r in self.runs:
            for ch in list(r):
                if ch.tag == t:
                    yield ch, 't', ch.text or ''
                elif ch.tag == tab:
                    yield ch, 'x', '\t'
                elif ch.tag in (br, cr):
                    yield ch, 'x', '\n'

    def text(self):
        return ''.join(x for _, _, x in self.segments())

    def replace(self, start, end, new):
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        pos, first = 0, True
        for el, kind, txt in list(self.segments()):
            rs, re_ = pos, pos + len(txt)
            pos = re_
            if not txt or re_ <= start or rs >= end:
                continue
            if kind == 't':
                a, b = max(start, rs) - rs, min(end, re_) - rs
                el.text = txt[:a] + (new if first else '') + txt[b:]
                el.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            else:  # tab/br/cr dài 1 ký tự nên nằm trọn trong chỗ khớp
                if first and new:
                    t = OxmlElement('w:t')
                    t.text = new
                    t.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
                    el.addprevious(t)
                el.getparent().remove(el)
            first = False


def docx_para_groups(p, at):
    from docx.oxml.ns import qn
    skip = {qn(x) for x in TRANSPARENT}
    run, cur = qn('w:r'), []
    for ch in p:
        if ch.tag == run:
            cur.append(ch)
        elif ch.tag not in skip:
            if cur:
                yield RunGroup(cur, at)
            cur = []
    if cur:
        yield RunGroup(cur, at)


def docx_paragraph_groups(d):
    from docx.oxml.ns import qn

    def groups(root):
        return [g for i, p in enumerate(root.iter(qn('w:p'))) for g in docx_para_groups(p, i)]
    yield 'body', groups(d.element.body)
    seen = set()
    for i, s in enumerate(d.sections, 1):
        for label, hf in (('header', s.header), ('footer', s.footer)):
            if not hf.is_linked_to_previous:  # header nối với section trước: đọc .paragraphs sẽ tạo phần mới
                part = hf.part.partname  # nhiều section có thể trỏ chung một phần header/footer
                if part in seen:
                    continue
                seen.add(part)
                yield f'{label}{i}', groups(hf._element)


def pptx_paragraph_groups(prs, only):
    from pptx.oxml.ns import qn
    for i, s in enumerate(prs.slides, 1):
        if only is not None and i != only:
            continue
        yield f'slide{i}', [PptxPara(p, k) for k, p in enumerate(s.shapes._spTree.iter(qn('a:p')))]
        if s.has_notes_slide:
            yield f'notes{i}', [PptxPara(p, k) for k, p in enumerate(s.notes_slide.shapes._spTree.iter(qn('a:p')))]


def count_problem(found, a):
    """found: [(where, at, obj, start, end, text)]; trả mã thoát khi không khớp hoặc nhiều chỗ mà thiếu --all."""
    if not found:
        return emit({'ok': False, 'error': f'không thấy {a.find!r}', 'replaced': 0}, 1)
    if len(found) > 1 and not a.all:
        return emit({'ok': False, 'error': f'thấy {len(found)} chỗ khớp: thêm --all để thay hết, hoặc thu hẹp --find/--slide/--sheet',
                     'matches': [{'where': w, 'at': at, 'context': cut(t[max(0, s - 30):e + 30], 120)}
                                 for w, at, _, s, e, t in found[:20]]}, 1)
    return None


def replace_xlsx(a):
    import openpyxl
    warnings = xlsx_warnings(a.src)
    with pywarnings.catch_warnings(record=True) as rec:
        pywarnings.simplefilter('always')
        wb = openpyxl.load_workbook(a.src)
    lib_warnings(rec, warnings)
    if a.sheet and a.sheet not in wb.sheetnames:
        raise UserError(f'không có sheet {a.sheet!r}; có: {", ".join(wb.sheetnames)}')
    pat = re.compile(re.escape(a.find), 0 if a.match_case else re.IGNORECASE)
    found = []
    for ws in wb.worksheets:
        if a.sheet and ws.title != a.sheet:
            continue
        for row in ws.iter_rows():
            for c in row:
                if c.data_type == 's' and isinstance(c.value, str):
                    for m in pat.finditer(c.value):
                        found.append((ws.title, c.coordinate, c, m.start(), m.end(), c.value))
    problem = count_problem(found, a)
    if problem is not None:
        return problem
    for c in {id(x[2]): x[2] for x in found}.values():
        c.value = pat.sub(lambda _m: a.with_, c.value)
        c.data_type = 's'  # chữ mới bắt đầu bằng '=' vẫn là chữ, không thành công thức
    with pywarnings.catch_warnings(record=True) as rec:
        pywarnings.simplefilter('always')
        save_out(wb.save, a.dst)
    lib_warnings(rec, warnings)
    if has_formula(wb):
        warnings.append(RECALC_NOTE)
    return finish_write(a.dst, {'replaced': len(found), 'warnings': warnings})


def cmd_replace(a):
    kind = prepare_write(a.src, a.dst)
    if not a.find:
        raise UserError('--find không được rỗng')
    if a.slide is not None and kind != 'pptx':
        raise UserError('--slide chỉ dùng cho PowerPoint')
    if a.sheet and kind != 'xlsx':
        raise UserError('--sheet chỉ dùng cho Excel')
    if kind == 'xlsx':
        return replace_xlsx(a)
    if kind == 'docx':
        doc = open_docx(a.src)
        groups = list(docx_paragraph_groups(doc))
    else:
        from pptx import Presentation
        doc = Presentation(a.src)
        if a.slide is not None and not 1 <= a.slide <= len(doc.slides):
            raise UserError(f'không có slide {a.slide} (có {len(doc.slides)} slide)')
        groups = list(pptx_paragraph_groups(doc, a.slide))
    found = []
    for where, paras in groups:
        for p in paras:
            text = p.text()
            for s, e in find_spans(text, a.find, a.match_case):
                found.append((where, p.at, p, s, e, text))
    problem = count_problem(found, a)
    if problem is not None:
        return problem
    for _, _, p, s, e, _ in reversed(found):  # chỗ sau trước: vị trí các chỗ trước trong cùng đoạn không đổi
        p.replace(s, e, a.with_)
    save_out(doc.save, a.dst)
    return finish_write(a.dst, {'replaced': len(found)})


# ---------- set ----------

ASSIGN = re.compile(r"^(?:(?P<sheet>'(?:[^']|'')+'|[^!=]+)!)?(?P<cell>\$?[A-Za-z]{1,3}\$?[0-9]+)=(?P<value>.*)$", re.S)


def parse_value(v):
    """Trả (giá trị, ép_chữ)."""
    if v.startswith("'"):
        return v[1:], True
    if v.startswith('='):
        return v, False
    if v.lower() in ('true', 'false'):
        return v.lower() == 'true', False
    if re.fullmatch(r'[-+]?\d+', v):
        return int(v), False
    if re.fullmatch(r'[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?', v):
        return float(v), False
    return v, False


def cmd_set(a):
    kind = prepare_write(a.src, a.dst)
    if kind != 'xlsx':
        raise UserError('set chỉ dùng cho Excel (.xlsx)')
    import openpyxl
    from openpyxl.cell.cell import MergedCell
    warnings = xlsx_warnings(a.src)
    with pywarnings.catch_warnings(record=True) as rec:
        pywarnings.simplefilter('always')
        wb = openpyxl.load_workbook(a.src)
    lib_warnings(rec, warnings)
    done = []
    for item in a.assignments:
        m = ASSIGN.match(item)
        if not m:
            raise UserError(f'không hiểu {item!r}: viết dạng Sheet!B3=giá trị')
        sheet = m['sheet']
        if sheet and sheet.startswith("'"):
            sheet = sheet[1:-1].replace("''", "'")
        if sheet and sheet not in wb.sheetnames:
            raise UserError(f'không có sheet {sheet!r}; có: {", ".join(wb.sheetnames)}')
        ws = wb[sheet] if sheet else wb.active
        ref = m['cell'].replace('$', '').upper()
        col, row = re.fullmatch(r'([A-Z]+)([0-9]+)', ref).groups()
        if len(col) > 3 or (len(col) == 3 and col > 'XFD') or not 1 <= int(row) <= 1048576:
            raise UserError(f'ô {ref} ngoài phạm vi Excel (A1 tới XFD1048576)')
        c = ws[ref]
        if isinstance(c, MergedCell):
            raise UserError(f'{ws.title}!{ref} nằm trong vùng gộp: ghi vào ô đầu vùng')
        value, force_text = parse_value(m['value'])
        c.value = value
        if force_text:
            c.data_type = 's'
        done.append({'cell': f'{ws.title}!{ref}', 'value': value, 'type': c.data_type})
    with pywarnings.catch_warnings(record=True) as rec:
        pywarnings.simplefilter('always')
        save_out(wb.save, a.dst)
    lib_warnings(rec, warnings)
    extra = {'set': done, 'warnings': warnings}
    if any(x['type'] == 'f' for x in done):
        extra['note'] = RECALC_NOTE
    elif has_formula(wb):
        warnings.append(RECALC_NOTE)
    return finish_write(a.dst, extra)


# ---------- slides ----------

BLOCKED_SLIDE_RELS = ('/chart', '/oleObject', '/package', '/control', '/diagramData', '/diagramLayout',
                      '/diagramQuickStyle', '/diagramColors', '/diagramDrawing')


def parse_numbers(s, n, flag):
    try:
        nums = [int(x) for x in s.split(',') if x.strip()]
    except ValueError:
        raise UserError(f'{flag} cần danh sách số slide cách nhau bằng dấu phẩy, ví dụ 3,1,2')
    if not nums:
        raise UserError(f'{flag} cần ít nhất một số slide')
    bad = [x for x in nums if not 1 <= x <= n]
    if bad:
        raise UserError(f'{flag}: không có slide {bad[0]} (có {n} slide)')
    return nums


def section_lists(prs):
    return prs.part._element.findall(f'.//{{{P14_NS}}}sectionLst')


def duplicate_slide(prs, i):
    """Thêm bản sao slide i ngay sau nó; trả id slide mới."""
    from pptx.oxml.ns import qn
    src = prs.slides[i - 1]
    for rel in src.part.rels.values():
        if rel.reltype.endswith(BLOCKED_SLIDE_RELS):
            raise UserError(f'slide {i} có biểu đồ, SmartArt hoặc đối tượng nhúng: không nhân bản được')
    new = prs.slides.add_slide(src.slide_layout)
    keep = (qn('p:nvGrpSpPr'), qn('p:grpSpPr'))
    tree = new.shapes._spTree
    for el in list(tree):
        if el.tag not in keep:
            tree.remove(el)  # bỏ placeholder layout tự sinh
    rid_map = {}
    for rid, rel in src.part.rels.items():
        if rel.reltype.endswith(('/slideLayout', '/notesSlide')):
            continue
        if rel.is_external:
            rid_map[rid] = new.part.relate_to(rel.target_ref, rel.reltype, is_external=True)
        else:
            rid_map[rid] = new.part.relate_to(rel.target_part, rel.reltype)
    for el in src.shapes._spTree:
        if el.tag not in keep:
            tree.append(copy.deepcopy(el))
    bg = src._element.cSld.bg
    if bg is not None:
        new._element.cSld.insert(0, copy.deepcopy(bg))
    r_prefix = f'{{{R_NS}}}'
    for el in new._element.iter():
        for k, v in list(el.attrib.items()):
            if k.startswith(r_prefix) and v in rid_map:
                el.set(k, rid_map[v])
    lst = prs.slides._sldIdLst
    new_el = lst[-1]
    lst.remove(new_el)
    lst.insert(i, new_el)
    return new_el.id


def cmd_slides(a):
    kind = prepare_write(a.src, a.dst)
    if kind != 'pptx':
        raise UserError('slides chỉ dùng cho PowerPoint (.pptx)')
    from pptx import Presentation
    prs = Presentation(a.src)
    lst = prs.slides._sldIdLst
    ids = list(lst)
    n = len(ids)
    warnings = []
    if a.order is not None:
        order = parse_numbers(a.order, n, '--order')
        if sorted(order) != list(range(1, n + 1)):
            raise UserError(f'--order phải liệt kê mỗi slide 1..{n} đúng một lần')
        for el in ids:
            lst.remove(el)
        for x in order:
            lst.append(ids[x - 1])
        if order != list(range(1, n + 1)):
            for sl in section_lists(prs):
                ext = sl.getparent()
                ext.getparent().remove(ext)
                warnings.append('đã bỏ phân mục (section) vì đổi thứ tự slide')
        extra = {'order': order}
    elif a.delete is not None:
        dels = sorted(set(parse_numbers(a.delete, n, '--delete')))
        if len(dels) >= n:
            raise UserError('không xoá hết mọi slide')
        gone = set()
        for x in reversed(dels):
            el = ids[x - 1]
            gone.add(str(el.id))
            prs.part.rels.pop(el.rId)  # python-pptx 1.0.2 không có drop_rel
            lst.remove(el)
        for sl in section_lists(prs):
            for s in list(sl.iter(f'{{{P14_NS}}}sldId')):
                if s.get('id') in gone:
                    s.getparent().remove(s)
        extra = {'deleted': dels}
    else:
        x = a.duplicate
        if not 1 <= x <= n:
            raise UserError(f'--duplicate: không có slide {x} (có {n} slide)')
        src_id = str(ids[x - 1].id)
        new_id = duplicate_slide(prs, x)
        for sl in section_lists(prs):
            for s in list(sl.iter(f'{{{P14_NS}}}sldId')):
                if s.get('id') == src_id:
                    clone = copy.deepcopy(s)
                    clone.set('id', str(new_id))
                    s.addnext(clone)
        extra = {'duplicated': x, 'new_index': x + 1}
    save_out(prs.save, a.dst)
    return finish_write(a.dst, {**extra, 'slide_count': len(prs.slides), 'warnings': warnings})


# ---------- CLI ----------

COMMANDS = {'inspect': cmd_inspect, 'check': cmd_check, 'replace': cmd_replace, 'set': cmd_set, 'slides': cmd_slides}


def build_parser():
    ap = Parser(prog='aris-office', description='Đọc, kiểm, sửa định điểm tệp Word, Excel, PowerPoint.')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('inspect', help='đọc cấu trúc tệp')
    p.add_argument('file')
    p.add_argument('--slide', type=int)
    p.add_argument('--sheet')
    p.add_argument('--max', type=int, default=50)
    p = sub.add_parser('check', help='kiểm lỗi làm Office từ chối mở')
    p.add_argument('file')
    p = sub.add_parser('replace', help='thay chữ, giữ định dạng run')
    p.add_argument('src')
    p.add_argument('dst')
    p.add_argument('--find', required=True)
    p.add_argument('--with', dest='with_', required=True)
    p.add_argument('--all', action='store_true')
    p.add_argument('--slide', type=int)
    p.add_argument('--sheet')
    p.add_argument('--match-case', action='store_true')
    p = sub.add_parser('set', help='ghi giá trị hoặc công thức vào ô Excel, giữ style')
    p.add_argument('src')
    p.add_argument('dst')
    p.add_argument('assignments', nargs='+')
    p = sub.add_parser('slides', help='đổi thứ tự, xoá, nhân bản slide')
    p.add_argument('src')
    p.add_argument('dst')
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument('--order')
    g.add_argument('--delete')
    g.add_argument('--duplicate', type=int)
    return ap


def main(argv=None):
    a = None
    try:
        a = build_parser().parse_args(argv)
        return COMMANDS[a.cmd](a)
    except UserError as e:
        return emit({'ok': False, 'error': str(e)}, 2)
    except Exception as e:  # tệp hỏng, thư viện ném lỗi: vẫn trả JSON
        dst = getattr(a, 'dst', None)
        if WRITING and dst:
            if os.path.lexists(dst):
                try:
                    os.remove(dst)
                except OSError:
                    pass
            return emit({'ok': False, 'error': f'không ghi được tệp: {type(e).__name__}: {e}'}, 2)
        return emit({'ok': False, 'error': f'không đọc được tệp: {type(e).__name__}: {e}'}, 2)


if __name__ == '__main__':
    sys.exit(main())
