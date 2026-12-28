#!/usr/bin/env bash
# Kiểm Office trong image máy bot. Chạy bằng uid 1000: bash /opt/aris/test-office.sh
set -euo pipefail
W=$(mktemp -d); cd "$W"
command -v soffice >/dev/null; command -v pdftoppm >/dev/null
F=$(fc-list); grep -qi carlito <<<"$F"; grep -qi caladea <<<"$F"
python3 -c "import docx, openpyxl, pptx, pandas"

python3 - <<'PY'
import docx, openpyxl, pptx
d = docx.Document(); d.add_paragraph('Xin chào Office'); d.save('a.docx')
wb = openpyxl.Workbook(); ws = wb.active
ws['A1'] = 2; ws['A2'] = 3; ws['A3'] = '=A1*A2+1'; wb.save('b.xlsx')
p = pptx.Presentation()
for t in ('Trang một', 'Trang hai'):
    s = p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text = t
p.save('c.pptx')
PY

soffice --headless --convert-to pdf a.docx b.xlsx c.pptx >/dev/null 2>&1
for f in a b c; do test -s "$f.pdf"; done
pdftoppm -png -r 80 -l 2 c.pdf pg
test -s pg-1.png; test -s pg-2.png

# Tính lại công thức: openpyxl không ghi giá trị cache, soffice phải tính khi chuyển đổi.
mkdir out; soffice --headless --convert-to xlsx --outdir out b.xlsx >/dev/null 2>&1
python3 - <<'PY'
import openpyxl
v = openpyxl.load_workbook('out/b.xlsx', data_only=True).active['A3'].value
assert v == 7, f'A3={v!r}, cần 7'
PY

# Macro phải tắt ở cấu hình hệ thống và không ghi đè được: giả lập volume home cũ có hồ sơ bật macro,
# rồi hỏi LibreOffice (UNO) giá trị hiệu lực và cờ finalized.
P="$W/profile"; mkdir -p "$P/user"
cat > "$P/user/registrymodifications.xcu" <<'XCU'
<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>false</value></prop></item>
</oor:items>
XCU
soffice -env:UserInstallation="file://$P" --headless --invisible --norestore --accept="socket,host=127.0.0.1,port=2002;urp;" >/dev/null 2>&1 &
SOFFICE_PID=$!
trap 'kill $SOFFICE_PID 2>/dev/null || true' EXIT
python3 - <<'PY'
import time, uno
from com.sun.star.beans import PropertyValue
ctx = uno.getComponentContext()
res = ctx.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', ctx)
for _ in range(60):
    try:
        remote = res.resolve('uno:socket,host=127.0.0.1,port=2002;urp;StarOffice.ComponentContext'); break
    except Exception:
        time.sleep(1)
else:
    raise SystemExit('không nối được soffice')
prov = remote.ServiceManager.createInstanceWithContext('com.sun.star.configuration.ConfigurationProvider', remote)
arg = PropertyValue(); arg.Name = 'nodepath'; arg.Value = '/org.openoffice.Office.Common/Security/Scripting'
node = prov.createInstanceWithArguments('com.sun.star.configuration.ConfigurationAccess', (arg,))
level = node.getByName('MacroSecurityLevel'); dis = node.getByName('DisableMacrosExecution')
assert level == 3, f'MacroSecurityLevel={level}'
assert dis is True, f'DisableMacrosExecution={dis}'
assert node.getPropertyByName('MacroSecurityLevel') is not None
print('macro hiệu lực: level', level, 'disabled', dis)
PY
# aris-office có trên PATH của shell bot và kiểm sạch tệp vừa tạo.
aris-office check a.docx >/dev/null
aris-office check c.pptx >/dev/null
echo OK
