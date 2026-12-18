"""Deja el recordatorio del cobro: el texto que cambió la persona, si lo cambió; si no, el de la IA."""
import json
import re

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

pasos = entrada['pasos']
texto = (pasos.get('revisar') or {}).get('texto') or (pasos.get('texto') or {}).get('texto')
factura = pasos['plazo']['factura']
fichero = None
if texto:
    fichero = 'recordatorio-' + re.sub(r'\W+', '-', factura) + '.txt'
    with open('salida/' + fichero, 'w', encoding='utf-8') as f:
        f.write(texto + '\n')

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'fichero': fichero}, f, ensure_ascii=False)
