"""Test hộp đen cho aris-office. Chạy trong image máy bot (có python-docx, openpyxl, python-pptx, soffice).

ARIS_OFFICE_BIN=aris-office thì gọi lệnh đã cài; không thì gọi aris_office.py cạnh tệp này.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile
import zlib

import docx
import openpyxl
from docx.shared import RGBColor
from openpyxl.styles import Font
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.util import Inches

HERE = os.path.dirname(os.path.abspath(__file__))
BIN = os.environ.get('ARIS_OFFICE_BIN')
CMD = [BIN] if BIN else [sys.executable, '-I', os.path.join(HERE, 'aris_office.py')]


def make_png(path):
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(b'\x00\xff\x00\x00')) + chunk(b'IEND', b''))


def make_docx(path):
    d = docx.Document()
    d.sections[0].header.paragraphs[0].text = 'Đầu trang ACME'
    d.add_heading('Báo cáo quý', level=1)
    p = d.add_paragraph()
    p.add_run('Doanh thu ')
    r = p.add_run('quý ')
    r.bold = True
    r.font.color.rgb = RGBColor(0xC0, 0x00, 0x00)
    r = p.add_run('ba')
    r.italic = True
    p.add_run(' tăng mạnh.')
    d.add_paragraph('Khách hàng ACME gia hạn.')
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text = 'Hạng mục'
    t.cell(0, 1).text = 'ACME'
    t.cell(1, 0).text = 'Tiền'
    t.cell(1, 1).text = '120'
    d.save(path)


def make_xlsx(path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = 'Doanh thu'
    ws['A1'] = 'Quý'
    ws['B1'] = 'Tiền'
    ws['B1'].font = Font(bold=True)
    ws['A2'] = 'Q1'
    ws['B2'] = 12
    ws['B2'].number_format = '#,##0'
    ws['A3'] = 'Q2'
    ws['B3'] = 18
    ws['A4'] = 'Tổng'
    ws['B4'] = '=SUM(B2:B3)'
    ws['A5'] = 'ACME ltd'
    ws.merge_cells('D1:E1')
    ws['D1'] = 'Gộp'
    wb.create_sheet('Hai')['A1'] = 'acme khác'
    wb.save(path)


def make_pptx(path, chart=False):
    png = os.path.join(os.path.dirname(path), 'anh.png')
    make_png(png)
    prs = Presentation()
    for i in (1, 2, 3):
        s = prs.slides.add_slide(prs.slide_layouts[5])
        s.shapes.title.text = f'Trang {i}'
    tb = prs.slides[0].shapes.add_textbox(Inches(1), Inches(2), Inches(6), Inches(1))
    para = tb.text_frame.paragraphs[0]
    for text, bold, italic in (('Doanh thu ', None, None), ('quý ', True, None), ('ba', None, True)):
        r = para.add_run()
        r.text = text
        r.font.bold = bold
        r.font.italic = italic
    prs.slides[1].shapes.add_picture(png, Inches(1), Inches(2), Inches(1), Inches(1))
    prs.slides[2].notes_slide.notes_text_frame.text = 'Ghi chú ACME'
    if chart:
        data = CategoryChartData()
        data.categories = ['Q1', 'Q2']
        data.add_series('Doanh thu', (12, 18))
        prs.slides[1].shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(3), Inches(2), Inches(5), Inches(3), data)
    prs.save(path)


def rezip(src, dst, replace=None, add=None, dup=None):
    """Chép gói ZIP, sửa mục theo `replace` (tên → hàm bytes→bytes), thêm mục `add`, nhân đôi mục `dup`."""
    replace = replace or {}
    with zipfile.ZipFile(src) as zi, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zo:
        for info in zi.infolist():
            data = zi.read(info.filename)
            if info.filename in replace:
                data = replace[info.filename](data)
            zo.writestr(info.filename, data)
        for name, data in (add or {}).items():
            zo.writestr(name, data)
        if dup:
            with warnings.catch_warnings():
                warnings.simplefilter('ignore')
                zo.writestr(dup, zi.read(dup))


SECTION_EXT = (
    '<p:ext uri="{{521415D9-36F7-43E2-AB2F-B90AF26B5E84}}">'
    '<p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">'
    '<p14:section name="Mở đầu" id="{{11111111-1111-1111-1111-111111111111}}"><p14:sldIdLst>{a}</p14:sldIdLst></p14:section>'
    '<p14:section name="Thân" id="{{22222222-2222-2222-2222-222222222222}}"><p14:sldIdLst>{b}</p14:sldIdLst></p14:section>'
    '</p14:sectionLst></p:ext>'
)


def add_sections(src, dst, first=(256, 257), second=(258,)):
    """Thêm phân mục PowerPoint (p14:sectionLst) vào presentation.xml."""
    ids = lambda xs: ''.join(f'<p14:sldId id="{x}"/>' for x in xs)
    ext = SECTION_EXT.format(a=ids(first), b=ids(second)).encode()

    def edit(data):
        if b'<p:extLst>' in data:
            return data.replace(b'<p:extLst>', b'<p:extLst>' + ext, 1)
        return data.replace(b'</p:presentation>', b'<p:extLst>' + ext + b'</p:extLst></p:presentation>', 1)
    rezip(src, dst, replace={'ppt/presentation.xml': edit})


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix='aris-office-')

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def p(self, *parts):
        return os.path.join(self.d, *parts)

    def run_cli(self, *args):
        r = subprocess.run(CMD + [str(a) for a in args], cwd=self.d, capture_output=True, text=True, timeout=300)
        lines = r.stdout.strip().splitlines()
        self.assertTrue(lines, f'không có stdout; stderr={r.stderr}')
        self.assertEqual(len(lines), 1, r.stdout)
        return r.returncode, json.loads(lines[0])

    def ok(self, *args):
        code, out = self.run_cli(*args)
        self.assertEqual(code, 0, out)
        self.assertTrue(out['ok'], out)
        return out

    def fail_code(self, code, *args):
        c, out = self.run_cli(*args)
        self.assertEqual(c, code, out)
        self.assertFalse(out['ok'], out)
        return out

    def lo_opens(self, path):
        """LibreOffice mở được tệp: chuyển sang PDF không rỗng."""
        outdir = tempfile.mkdtemp(dir=self.d)
        subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', outdir, path], capture_output=True, timeout=240)
        pdf = os.path.join(outdir, os.path.splitext(os.path.basename(path))[0] + '.pdf')
        self.assertTrue(os.path.isfile(pdf) and os.path.getsize(pdf) > 0, f'LibreOffice không mở được {path}')


class InspectTest(Base):
    def test_docx(self):
        f = self.p('a.docx')
        make_docx(f)
        o = self.ok('inspect', f)
        self.assertEqual(o['kind'], 'docx')
        texts = [p['text'] for p in o['paragraphs']]
        self.assertIn('Doanh thu quý ba tăng mạnh.', texts)
        para = next(p for p in o['paragraphs'] if p['text'].startswith('Doanh thu'))
        self.assertEqual(para['runs'], 4)
        self.assertEqual(o['tables'][0]['rows'], 2)
        self.assertEqual(o['tables'][0]['first_row'], ['Hạng mục', 'ACME'])
        self.assertEqual(o['headers'], ['Đầu trang ACME'])
        self.assertFalse(o['tracked_changes'])
        self.assertFalse(o['comments'])
        o = self.ok('inspect', f, '--max', '1')
        self.assertEqual(len(o['paragraphs']), 1)
        self.assertTrue(o['truncated'])

    def test_docm(self):
        f = self.p('a.docx')
        make_docx(f)
        m = self.p('a.docm')
        rezip(f, m, replace={'[Content_Types].xml': lambda b: b.replace(
            b'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
            b'application/vnd.ms-word.document.macroEnabled.main+xml')})
        o = self.ok('inspect', m)
        self.assertEqual(o['kind'], 'docx')
        self.assertIn('Khách hàng ACME gia hạn.', [p['text'] for p in o['paragraphs']])

    def test_xlsx(self):
        f = self.p('a.xlsx')
        make_xlsx(f)
        o = self.ok('inspect', f)
        s = o['sheets'][0]
        self.assertEqual(s['name'], 'Doanh thu')
        self.assertEqual(s['formulas'], 1)
        self.assertEqual(s['formula_samples'], [{'cell': 'B4', 'formula': '=SUM(B2:B3)'}])
        self.assertEqual(s['rows'][1][:2], ['Q1', 12])
        self.assertIn('D1:E1', s['merged'])
        o = self.ok('inspect', f, '--sheet', 'Hai')
        self.assertEqual([x['name'] for x in o['sheets']], ['Hai'])
        self.fail_code(2, 'inspect', f, '--sheet', 'Không có')

    def test_pptx(self):
        f = self.p('a.pptx')
        make_pptx(f)
        o = self.ok('inspect', f)
        self.assertEqual(o['slide_count'], 3)
        self.assertEqual([s['index'] for s in o['slides']], [1, 2, 3])
        o = self.ok('inspect', f, '--slide', '2')
        self.assertEqual([s['index'] for s in o['slides']], [2])
        self.assertIn('PICTURE', [sh['type'] for sh in o['slides'][0]['shapes']])
        o = self.ok('inspect', f, '--slide', '3')
        self.assertEqual(o['slides'][0]['notes'], 'Ghi chú ACME')
        self.fail_code(2, 'inspect', f, '--slide', '9')

    def test_bad_input(self):
        txt = self.p('a.txt')
        with open(txt, 'w') as fh:
            fh.write('x')
        self.fail_code(2, 'inspect', txt)
        self.fail_code(2, 'inspect', self.p('khong-co.docx'))
        self.fail_code(2, 'khong-co-lenh')


class CheckTest(Base):
    def codes(self, path):
        code, out = self.run_cli('check', path)
        self.assertEqual(code, 1, out)
        self.assertFalse(out['ok'])
        return [e['code'] for e in out['errors']]

    def test_clean_files(self):
        for name, make in (('a.docx', make_docx), ('a.xlsx', make_xlsx), ('a.pptx', make_pptx)):
            f = self.p(name)
            make(f)
            o = self.ok('check', f)
            self.assertEqual(o['errors'], [], name)

    def test_docm_clean(self):
        f = self.p('a.docx')
        make_docx(f)
        m = self.p('a.docm')
        rezip(f, m, replace={'[Content_Types].xml': lambda b: b.replace(
            b'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
            b'application/vnd.ms-word.document.macroEnabled.main+xml')})
        o = self.ok('check', m)
        self.assertEqual(o['errors'], [])

    def test_bad_zip(self):
        f = self.p('a.docx')
        with open(f, 'wb') as fh:
            fh.write(b'khong phai zip')
        self.assertIn('bad-zip', self.codes(f))

    def test_duplicate_entry(self):
        f, g = self.p('a.docx'), self.p('b.docx')
        make_docx(f)
        rezip(f, g, dup='word/document.xml')
        self.assertIn('duplicate-entry', self.codes(g))

    def test_missing_content_type(self):
        f, g = self.p('a.docx'), self.p('b.docx')
        make_docx(f)
        rezip(f, g, add={'word/extra.zzz': b'x'})
        self.assertIn('missing-content-type', self.codes(g))

    def test_bad_xml(self):
        f, g = self.p('a.docx'), self.p('b.docx')
        make_docx(f)
        rezip(f, g, replace={'word/document.xml': lambda d: d[:-20]})
        self.assertIn('bad-xml', self.codes(g))

    def test_broken_rel(self):
        f, g = self.p('a.docx'), self.p('b.docx')
        make_docx(f)
        rel = (b'<Relationship Id="rId999" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"'
               b' Target="media/khong-co.png"/></Relationships>')
        rezip(f, g, replace={'word/_rels/document.xml.rels': lambda d: d.replace(b'</Relationships>', rel)})
        self.assertIn('broken-rel', self.codes(g))

    def test_sheet_names(self):
        f = self.p('a.xlsx')
        make_xlsx(f)
        with zipfile.ZipFile(f) as z:
            self.assertIn(b'name="Hai"', z.read('xl/workbook.xml'))
        rezip(f, self.p('b.xlsx'), replace={'xl/workbook.xml': lambda d: d.replace(b'name="Hai"', b'name="A/B"')})
        self.assertIn('bad-sheet-name', self.codes(self.p('b.xlsx')))
        rezip(f, self.p('c.xlsx'), replace={'xl/workbook.xml': lambda d: d.replace(b'name="Hai"', b'name="DOANH THU"')})
        self.assertIn('duplicate-sheet-name', self.codes(self.p('c.xlsx')))

    def test_slide_ids_and_sections(self):
        f = self.p('a.pptx')
        make_pptx(f)
        rezip(f, self.p('b.pptx'), replace={'ppt/presentation.xml': lambda d: re.sub(rb'(<p:sldId id=")\d+', rb'\g<1>256', d)})
        self.assertIn('duplicate-slide-id', self.codes(self.p('b.pptx')))
        add_sections(f, self.p('c.pptx'))
        self.ok('check', self.p('c.pptx'))
        add_sections(f, self.p('d.pptx'), second=(258, 999))
        self.assertIn('bad-section', self.codes(self.p('d.pptx')))


class WriteRulesTest(Base):
    def test_rules(self):
        f = self.p('a.docx')
        make_docx(f)
        args = ('--find', 'ACME', '--with', 'X', '--all')
        self.fail_code(2, 'replace', f, f, *args)
        g = self.p('co-roi.docx')
        shutil.copy(f, g)
        self.fail_code(2, 'replace', f, g, *args)
        os.mkdir(self.p('uploads'))
        self.fail_code(2, 'replace', f, self.p('uploads', 'moi.docx'), *args)
        self.fail_code(2, 'replace', f, 'uploads/moi2.docx', *args)
        self.assertEqual(os.listdir(self.p('uploads')), [])
        self.fail_code(2, 'replace', f, self.p('moi.pptx'), *args)
        m = self.p('a.docm')
        shutil.copy(f, m)
        self.fail_code(2, 'replace', m, self.p('b.docm'), *args)
        self.fail_code(2, 'replace', f, self.p('b.docx'), '--find', '', '--with', 'x')
        self.fail_code(2, 'replace', f, self.p('khong', 'co', 'thu-muc.docx'), *args)
        self.fail_code(2, 'replace', f, self.p('c.docx'), '--find', 'ACME', '--with', 'X', '--slide', '1')
        self.assertFalse(os.path.exists(self.p('b.docx')))


class ReplaceTest(Base):
    def test_docx_cross_run_keeps_format(self):
        f, g = self.p('a.docx'), self.p('b.docx')
        make_docx(f)
        o = self.ok('replace', f, g, '--find', 'quý ba', '--with', 'quý bốn')
        self.assertEqual(o['replaced'], 1)
        self.assertTrue(o['check']['ok'])
        self.assertEqual(o['output'], g)
        p = next(p for p in docx.Document(g).paragraphs if p.text.startswith('Doanh thu'))
        self.assertEqual(p.text, 'Doanh thu quý bốn tăng mạnh.')
        runs = p.runs
        self.assertEqual([r.text for r in runs], ['Doanh thu ', 'quý bốn', '', ' tăng mạnh.'])
        self.assertTrue(runs[1].bold)
        self.assertEqual(str(runs[1].font.color.rgb), 'C00000')
        self.assertIsNone(runs[0].bold)
        self.assertTrue(runs[2].italic)
        self.lo_opens(g)

    def test_docx_shared_header_replaced_once(self):
        f, g, h = self.p('a.docx'), self.p('s.docx'), self.p('b.docx')
        d = docx.Document()
        d.add_paragraph('thân')
        d.add_section()
        d.sections[0].header.paragraphs[0].text = 'ABC'
        d.save(f)
        d = docx.Document(f)
        s0, s1 = d.sections[0], d.sections[1]
        s1.header.is_linked_to_previous = False
        d.save(g)
        # trỏ section 2 vào cùng phần header với section 1
        import re as _re
        with zipfile.ZipFile(g) as z:
            doc_xml = z.read('word/document.xml').decode()
            refs = _re.findall(r'<w:headerReference [^>]*/>', doc_xml)
        self.assertEqual(len(refs), 2, refs)
        rid0 = _re.search(r'r:id="([^"]+)"', refs[0]).group(1)
        rid1 = _re.search(r'r:id="([^"]+)"', refs[1]).group(1)
        rezip(g, f, replace={'word/document.xml': lambda b: b.decode().replace(f'r:id="{rid1}"', f'r:id="{rid0}"').encode()})
        self.assertEqual(len(docx.Document(f).sections), 2)
        self.ok('replace', f, h, '--find', 'ABC', '--with', 'XYZW', '--all')
        with zipfile.ZipFile(h) as z:
            hdr = ''.join(z.read(n).decode() for n in z.namelist() if n.startswith('word/header'))
        self.assertEqual(_re.findall(r'<w:t[^>]*>([^<]*)</w:t>', hdr), ['XYZW'])

    def test_docx_many_and_none(self):
        f, g = self.p('a.docx'), self.p('b.docx')
        make_docx(f)
        o = self.fail_code(1, 'replace', f, g, '--find', 'acme', '--with', 'An Phát')
        self.assertEqual(len(o['matches']), 3)
        self.assertFalse(os.path.exists(g))
        o = self.ok('replace', f, g, '--find', 'acme', '--with', 'An Phát', '--all')
        self.assertEqual(o['replaced'], 3)
        d = docx.Document(g)
        self.assertEqual(d.sections[0].header.paragraphs[0].text, 'Đầu trang An Phát')
        self.assertEqual(d.tables[0].cell(0, 1).text, 'An Phát')
        self.assertIn('Khách hàng An Phát gia hạn.', [p.text for p in d.paragraphs])
        self.fail_code(1, 'replace', f, self.p('c.docx'), '--find', 'acme', '--with', 'x', '--match-case')
        self.fail_code(1, 'replace', f, self.p('d.docx'), '--find', 'không có đâu', '--with', 'x')
        self.assertFalse(os.path.exists(self.p('c.docx')))

    def test_pptx(self):
        f, g = self.p('a.pptx'), self.p('b.pptx')
        make_pptx(f)
        self.ok('replace', f, g, '--find', 'quý ba', '--with', 'quý bốn')
        tb = next(sh for sh in Presentation(g).slides[0].shapes if sh.has_text_frame and sh.text_frame.text.startswith('Doanh thu'))
        runs = tb.text_frame.paragraphs[0].runs
        self.assertEqual([r.text for r in runs], ['Doanh thu ', 'quý bốn', ''])
        self.assertTrue(runs[1].font.bold)
        self.lo_opens(g)
        self.ok('replace', f, self.p('c.pptx'), '--find', 'ACME', '--with', 'An Phát', '--slide', '3')
        self.assertEqual(Presentation(self.p('c.pptx')).slides[2].notes_slide.notes_text_frame.text, 'Ghi chú An Phát')
        self.fail_code(1, 'replace', f, self.p('d.pptx'), '--find', 'ACME', '--with', 'x', '--slide', '1')
        self.fail_code(2, 'replace', f, self.p('e.pptx'), '--find', 'x', '--with', 'y', '--slide', '7')

    def test_xlsx(self):
        f, g = self.p('a.xlsx'), self.p('b.xlsx')
        make_xlsx(f)
        self.fail_code(1, 'replace', f, g, '--find', 'acme', '--with', 'An Phát')
        o = self.ok('replace', f, g, '--find', 'acme', '--with', 'An Phát', '--sheet', 'Doanh thu')
        self.assertEqual(o['replaced'], 1)
        wb = openpyxl.load_workbook(g)
        ws = wb['Doanh thu']
        self.assertEqual(ws['A5'].value, 'An Phát ltd')
        self.assertEqual(ws['B4'].value, '=SUM(B2:B3)')
        self.assertTrue(ws['B1'].font.bold)
        self.assertEqual(wb['Hai']['A1'].value, 'acme khác')
        self.fail_code(1, 'replace', f, self.p('c.xlsx'), '--find', 'SUM', '--with', 'MAX', '--all')
        self.lo_opens(g)

    def test_docx_keeps_non_text_children(self):
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        f, g = self.p('a.docx'), self.p('b.docx')
        png = self.p('anh.png')
        make_png(png)
        d = docx.Document()
        p = d.add_paragraph()
        r = p.add_run('Gặp ACME')
        br = OxmlElement('w:br')
        br.set(qn('w:type'), 'page')
        r._r.append(br)
        r._r.append(OxmlElement('w:noBreakHyphen'))
        r2 = p.add_run('xong ')
        r2.add_picture(png)
        r2._r.append(OxmlElement('w:t'))
        r2._r[-1].text = ' ACME nữa'
        d.save(f)
        self.assertEqual(len(docx.Document(f).inline_shapes), 1)
        self.ok('replace', f, g, '--find', 'ACME', '--with', 'An Phát', '--all')
        d2 = docx.Document(g)
        xml = d2.element.body.xml
        self.assertIn('w:type="page"', xml)
        self.assertIn('noBreakHyphen', xml)
        self.assertEqual(len(d2.inline_shapes), 1)
        self.assertIn('Gặp An Phát', xml)
        self.assertIn(' An Phát nữa', xml)

    def test_docx_match_across_tab_and_not_across_hyperlink(self):
        from docx.oxml import OxmlElement
        f, g = self.p('a.docx'), self.p('b.docx')
        d = docx.Document()
        p = d.add_paragraph()
        p.add_run('AC')
        h = OxmlElement('w:hyperlink')
        r = OxmlElement('w:r')
        t = OxmlElement('w:t')
        t.text = 'LINK'
        r.append(t)
        h.append(r)
        p._p.append(h)
        p.add_run('ME2')
        q = d.add_paragraph()
        q.add_run('a\tb')
        d.save(f)
        self.fail_code(1, 'replace', f, g, '--find', 'acme', '--with', 'Z')
        self.assertFalse(os.path.exists(g))
        self.ok('replace', f, g, '--find', 'a\tb', '--with', 'X')
        self.assertIn('X', [x.text for x in docx.Document(g).paragraphs])


class SetTest(Base):
    def test_set_keeps_style(self):
        f, g = self.p('a.xlsx'), self.p('b.xlsx')
        make_xlsx(f)
        o = self.ok('set', f, g, 'Doanh thu!B2=20', 'B3=18.5', 'Doanh thu!B5==B4*2', "Doanh thu!C1='=chữ",
                    'Doanh thu!C2=true', 'Doanh thu!B1=Tiền (đồng)', "'Hai'!B1=7")
        self.assertIn('note', o)
        wb = openpyxl.load_workbook(g)
        ws = wb['Doanh thu']
        self.assertEqual(ws['B2'].value, 20)
        self.assertEqual(ws['B2'].number_format, '#,##0')
        self.assertEqual(ws['B3'].value, 18.5)
        self.assertEqual(ws['B5'].value, '=B4*2')
        self.assertEqual(ws['C1'].value, '=chữ')
        self.assertEqual(ws['C1'].data_type, 's')
        self.assertIs(ws['C2'].value, True)
        self.assertEqual(ws['B1'].value, 'Tiền (đồng)')
        self.assertTrue(ws['B1'].font.bold)
        self.assertEqual(wb['Hai']['B1'].value, 7)
        self.lo_opens(g)

    def test_set_errors(self):
        f = self.p('a.xlsx')
        make_xlsx(f)
        self.fail_code(2, 'set', f, self.p('b.xlsx'), 'Không có!A1=1')
        self.fail_code(2, 'set', f, self.p('b.xlsx'), 'Doanh thu!E1=5')
        self.fail_code(2, 'set', f, self.p('b.xlsx'), 'bậy')
        self.fail_code(2, 'set', f, self.p('b.xlsx'), 'ZZZ1=1')
        self.fail_code(2, 'set', f, self.p('b.xlsx'), 'A1048577=1')
        d = self.p('a.docx')
        make_docx(d)
        self.fail_code(2, 'set', d, self.p('b.docx'), 'A1=1')
        self.assertFalse(os.path.exists(self.p('b.xlsx')))

    def test_risky_parts_warn(self):
        f, g = self.p('a.xlsx'), self.p('pivot.xlsx')
        make_xlsx(f)
        rezip(f, g, add={'xl/pivotTables/pivotTable1.xml': b'<x/>'})
        o = self.ok('set', g, self.p('b.xlsx'), 'A1=1')
        self.assertTrue(any('pivot' in w for w in o['warnings']), o)

    def test_lib_warning_goes_to_json(self):
        f, g, h = self.p('a.xlsx'), self.p('x14.xlsx'), self.p('b.xlsx')
        make_xlsx(f)
        ext = ('<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAAB30}" '
               'xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">'
               '<x14:dataValidations count="0"/></ext></extLst>').encode()
        rezip(f, g, replace={'xl/worksheets/sheet1.xml': lambda d: d.replace(b'</worksheet>', ext + b'</worksheet>')})
        r = subprocess.run(CMD + ['set', g, h, 'A1=1'], cwd=self.d, capture_output=True, text=True)
        self.assertEqual(r.stderr, '')
        out = json.loads(r.stdout)
        self.assertTrue(any('thư viện báo có thể mất phần không hỗ trợ' in w for w in out['warnings']), out)

    def test_existing_formula_warns_after_set(self):
        f, g, h = self.p('a.xlsx'), self.p('f.xlsx'), self.p('b.xlsx')
        make_xlsx(f)
        wb = openpyxl.load_workbook(f)
        wb['Doanh thu']['D9'] = '=SUM(B2:B4)'
        wb.save(g)
        o = self.ok('set', g, h, 'B2=5')
        self.assertTrue(any('office-recalculate' in w for w in o['warnings']), o)

    def test_sparse_sheet_set_is_fast(self):
        # Sheet thưa (A1 và ô rất xa): set không được duyệt cả vùng trống.
        f, g, h = self.p('a.xlsx'), self.p('thua.xlsx'), self.p('b.xlsx')
        make_xlsx(f)
        wb = openpyxl.load_workbook(f)
        wb['Doanh thu']['ZZ200000'] = 1
        wb.save(g)
        r = subprocess.run(CMD + ['set', g, h, 'B2=5'], cwd=self.d, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_write_failure_message(self):
        f = self.p('a.xlsx')
        make_xlsx(f)
        ro = self.p('ro')
        os.mkdir(ro)
        os.chmod(ro, 0o555)
        try:
            if os.access(ro, os.W_OK):
                self.skipTest('chạy bằng root: thư mục chỉ-đọc vẫn ghi được')
            o = self.fail_code(2, 'set', f, os.path.join(ro, 'b.xlsx'), 'A1=1')
            self.assertTrue(o['error'].startswith('không ghi được tệp'), o)
            self.assertFalse(os.path.exists(os.path.join(ro, 'b.xlsx')))
        finally:
            os.chmod(ro, 0o755)


def titles(path):
    return [s.shapes.title.text for s in Presentation(path).slides]


class SlidesTest(Base):
    def setUp(self):
        super().setUp()
        self.f = self.p('a.pptx')
        make_pptx(self.f)

    def test_order(self):
        g = self.p('b.pptx')
        o = self.ok('slides', self.f, g, '--order', '3,1,2')
        self.assertEqual(o['slide_count'], 3)
        self.assertEqual(titles(g), ['Trang 3', 'Trang 1', 'Trang 2'])
        self.lo_opens(g)
        self.fail_code(2, 'slides', self.f, self.p('c.pptx'), '--order', '1,1,2')
        self.fail_code(2, 'slides', self.f, self.p('c.pptx'), '--order', '1,2')
        self.fail_code(2, 'slides', self.f, self.p('c.pptx'), '--order', 'a,b')

    def test_delete(self):
        g = self.p('b.pptx')
        self.ok('slides', self.f, g, '--delete', '2')
        self.assertEqual(titles(g), ['Trang 1', 'Trang 3'])
        with zipfile.ZipFile(g) as z:
            self.assertEqual([n for n in z.namelist() if n.startswith('ppt/media/')], [])
        self.lo_opens(g)
        self.fail_code(2, 'slides', self.f, self.p('c.pptx'), '--delete', '1,2,3')
        self.fail_code(2, 'slides', self.f, self.p('c.pptx'), '--delete', '5')

    def test_duplicate_with_picture(self):
        g = self.p('b.pptx')
        o = self.ok('slides', self.f, g, '--duplicate', '2')
        self.assertEqual(o['new_index'], 3)
        self.assertEqual(titles(g), ['Trang 1', 'Trang 2', 'Trang 2', 'Trang 3'])
        prs = Presentation(g)
        pics = lambda i: [sh for sh in prs.slides[i].shapes if sh.shape_type == MSO_SHAPE_TYPE.PICTURE]
        self.assertEqual(len(pics(2)), 1)
        self.assertEqual(pics(2)[0].image.blob, pics(1)[0].image.blob)
        self.lo_opens(g)

    def test_duplicate_chart_refused(self):
        f = self.p('chart.pptx')
        make_pptx(f, chart=True)
        self.fail_code(2, 'slides', f, self.p('b.pptx'), '--duplicate', '2')
        self.assertFalse(os.path.exists(self.p('b.pptx')))

    def test_sections(self):
        s = self.p('sec.pptx')
        add_sections(self.f, s)
        g = self.p('del.pptx')
        self.ok('slides', s, g, '--delete', '2')
        with zipfile.ZipFile(g) as z:
            xml = z.read('ppt/presentation.xml')
        self.assertIn(b'sectionLst', xml)
        self.assertNotIn(b'<p14:sldId id="257"/>', xml)
        g = self.p('dup.pptx')
        self.ok('slides', s, g, '--duplicate', '1')
        with zipfile.ZipFile(g) as z:
            self.assertEqual(z.read('ppt/presentation.xml').count(b'<p14:sldId '), 4)
        g = self.p('ord.pptx')
        o = self.ok('slides', s, g, '--order', '3,1,2')
        self.assertTrue(o['warnings'])
        with zipfile.ZipFile(g) as z:
            self.assertNotIn(b'sectionLst', z.read('ppt/presentation.xml'))

    def test_needs_pptx(self):
        d = self.p('a.docx')
        make_docx(d)
        self.fail_code(2, 'slides', d, self.p('b.docx'), '--delete', '1')
        self.fail_code(2, 'slides', self.f, self.p('b.pptx'))


if __name__ == '__main__':
    unittest.main()
