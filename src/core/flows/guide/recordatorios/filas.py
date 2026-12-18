"""Un caso por fila de la hoja de cobros (CSV con «;»). La clave es la factura y la semana de la vuelta:
un cliente que sigue debiendo vuelve a pasar la semana siguiente, y no dos veces en la misma."""
import csv
import json
from datetime import date

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

hoja = entrada['entrada']['ficheros'][0]['fichero']
anio, semana, _ = date.fromisoformat(entrada['vuelta']['fecha']).isocalendar()
casos = []
with open(hoja, encoding='utf-8-sig', newline='') as f:
    for fila in csv.DictReader(f, delimiter=';'):
        factura = (fila.get('factura') or '').strip()
        if not factura:
            continue
        casos.append({
            'nombre': f"{factura} · {fila['cliente'].strip()}",
            'clave': f'{factura}·{anio}-S{semana:02d}',
            'datos': {
                'factura': factura, 'cliente': fila['cliente'].strip(),
                'importe': float(fila['importe'].replace('.', '').replace(',', '.')), 'vence': fila['vence'].strip(),
            },
        })

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'casos': casos}, f, ensure_ascii=False)
