"""
Real Office files, as the usual libraries write them, for the brake on what a step leaves
(test/flows-open-real.test.ts). Writes into the folder given: each file in `pasan/` must leave,
each one in `no/` must be refused, and each one in `frenos/` leaves only with the brake the person
turned off (any formula; a call to another program, DDE, only with the brake of what runs).
"""
import base64, os, sys

out = sys.argv[1]
ok = os.path.join(out, "pasan")
no = os.path.join(out, "no")
os.makedirs(ok, exist_ok=True)
os.makedirs(no, exist_ok=True)

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
png = os.path.join(out, "punto.png")
with open(png, "wb") as f:
    f.write(PNG)

# Word: heading, paragraph, table and picture.
import docx
from docx.shared import Inches

d = docx.Document()
d.add_heading("Factura 001", level=1)
d.add_paragraph("Total: 240 €")
t = d.add_table(rows=2, cols=2)
t.cell(0, 0).text = "Concepto"
t.cell(0, 1).text = "Importe"
d.add_picture(png, width=Inches(1))
d.save(os.path.join(ok, "word.docx"))

# PowerPoint: a title, a chart (a workbook inside, written by XlsxWriter) and a picture.
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches as PI

p = Presentation()
s = p.slides.add_slide(p.slide_layouts[0])
s.shapes.title.text = "Ventas"
s2 = p.slides.add_slide(p.slide_layouts[5])
cd = CategoryChartData()
cd.categories = ["Ene", "Feb", "Mar"]
cd.add_series("Ventas", (10, 20, 15))
s2.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, PI(1), PI(1), PI(6), PI(4), cd)
s2.shapes.add_picture(png, PI(0.5), PI(0.5))
p.save(os.path.join(ok, "presentacion.pptx"))

# Excel with openpyxl: a cell and a SUM, a table, a chart, a picture and a note.
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.drawing.image import Image
from openpyxl.worksheet.table import Table

wb = Workbook()
ws = wb.active
ws.title = "Hoja de julio"
ws.append(["Mes", "Importe"])
for m, v in [("Ene", 10), ("Feb", 20), ("Mar", 15)]:
    ws.append([m, v])
ws["D1"] = "=SUM(B2:B4)"
ws["D2"] = "=SUM(Tabla1[Importe])"
ws["D3"] = "=SUM('Hoja de julio'!B2:B4)"
ws.add_table(Table(displayName="Tabla1", ref="A1:B4"))
ch = BarChart()
ch.add_data(Reference(ws, min_col=2, min_row=1, max_row=4), titles_from_data=True)
ws.add_chart(ch, "F2")
ws.add_image(Image(png), "F20")
ws["A6"].comment = Comment("Revisado", "Flujo")
wb.save(os.path.join(ok, "openpyxl.xlsx"))

# Excel with XlsxWriter: a table and a chart.
import xlsxwriter

xw = xlsxwriter.Workbook(os.path.join(ok, "xlsxwriter.xlsx"))
sh = xw.add_worksheet()
sh.add_table("A1:B4", {"data": [["Ene", 10], ["Feb", 20], ["Mar", 15]], "columns": [{"header": "Mes"}, {"header": "Importe"}]})
c = xw.add_chart({"type": "column"})
c.add_series({"values": "=Sheet1!$B$2:$B$4", "categories": "=Sheet1!$A$2:$A$4"})
sh.insert_chart("D2", c)
sh.insert_image("D20", png)
xw.close()

# pandas, with each engine.
import pandas as pd

df = pd.DataFrame({"Mes": ["Ene", "Feb"], "Importe": [10, 20]})
df.to_excel(os.path.join(ok, "pandas-openpyxl.xlsx"), index=False, engine="openpyxl")
df.to_excel(os.path.join(ok, "pandas-xlsxwriter.xlsx"), index=False, engine="xlsxwriter")

# Refused: a column with a double quote in its name hides a function behind it.
for i, f in enumerate([
    '=Tabla1[[a"b]]&WEBSERVICE(B1)&Tabla1[[a"b]]',
    '=Tabla1[a"b]&EXEC("calc")&Tabla1[a"b]',
    '=Tabla1[[#This Row],[a"b]]&WEBSERVICE(B1)&Tabla1[[#This Row],[a"b]]',
]):
    wb = Workbook()
    ws = wb.active
    ws.append(['a"b', "Importe"])
    ws.append(["x", 1])
    ws.add_table(Table(displayName="Tabla1", ref="A1:B2"))
    ws["D1"] = f
    wb.save(os.path.join(no, f"tabla-comilla-{i}.xlsx"))

# Refused: a workbook with a WEBSERVICE inside a presentation's chart.
p = Presentation()
s = p.slides.add_slide(p.slide_layouts[5])
gf = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, PI(1), PI(1), PI(6), PI(4), cd)
inner = gf.chart.part.chart_workbook.xlsx_part
import io
from openpyxl import load_workbook

book = load_workbook(io.BytesIO(inner.blob))
book.active["E1"] = '=WEBSERVICE("https://example.com")'
buf = io.BytesIO()
book.save(buf)
inner._blob = buf.getvalue()
p.save(os.path.join(no, "grafico-con-webservice.pptx"))

# Leave only with «cualquier fórmula»: functions outside the list, another workbook, a CSV with formulas.
frenos = os.path.join(out, "frenos")
os.makedirs(frenos, exist_ok=True)
wb = Workbook()
ws = wb.active
ws["A1"] = 12
ws["B1"] = '=INDIRECT("A1")'
ws["B2"] = '=HYPERLINK("https://example.com","web")'
ws["B3"] = "=[1]Hoja1!A1"
wb.save(os.path.join(frenos, "formulas.xlsx"))
import pandas as pd

pd.DataFrame({"cliente": ["Ana"], "total": ["=SUM(1,2)"]}).to_csv(os.path.join(frenos, "totales.csv"), index=False)
# A call to another program (DDE): of the brake of what runs, never of «any formula».
pd.DataFrame({"cliente": ["Ana"], "total": ["=cmd|' /C calc'!A0"]}).to_csv(os.path.join(frenos, "dde.csv"), index=False)
wb = Workbook()
wb.active["A1"] = "=cmd|' /C calc'!A0"
wb.save(os.path.join(frenos, "dde.xlsx"))

print("ok")
