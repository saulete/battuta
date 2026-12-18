"""El parte de un cliente en Word (.docx), escrito con la biblioteca estándar: un .docx es un zip de XML."""
import json
import re
import zipfile
from xml.sax.saxutils import escape

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

caso = entrada['caso']['datos']
cliente = caso['cliente']
horas = round(sum(l['horas'] for l in caso['lineas']), 2)
resumen = (entrada['pasos'].get('resumir') or {}).get('texto', '')
nombre = 'parte-' + (re.sub(r'\W+', '-', cliente.lower()).strip('-') or 'cliente') + '.docx'

def parrafo(texto, negrita=False):
    estilo = '<w:rPr><w:b/></w:rPr>' if negrita else ''
    return f'<w:p><w:r>{estilo}<w:t xml:space="preserve">{escape(texto)}</w:t></w:r></w:p>'

cuerpo = [parrafo(f'Parte de trabajo · {cliente}', True), parrafo(resumen)]
for l in caso['lineas']:
    cuerpo.append(parrafo(f"{l['dia']} · {l['tecnico']} · {l['horas']:g} h · {l['tarea']}"))
cuerpo.append(parrafo(f'Total: {horas:g} horas', True))

documento = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
             + ''.join(cuerpo) + '</w:body></w:document>')
tipos = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
         '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         '<Default Extension="xml" ContentType="application/xml"/>'
         '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
         '</Types>')
relaciones = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
              '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
              '</Relationships>')

with zipfile.ZipFile('salida/' + nombre, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', tipos)
    z.writestr('_rels/.rels', relaciones)
    z.writestr('word/document.xml', documento)

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'cliente': cliente, 'horas': horas, 'fichero': nombre}, f, ensure_ascii=False)
