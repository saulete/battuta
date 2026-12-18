"""La hoja del día: cada cobro con su estado, la decisión si la hay, y su recordatorio."""
import csv
import json

filas = []
with open('anteriores.jsonl', encoding='utf-8') as f:
    for linea in f:
        if linea.strip():
            filas.append(json.loads(linea))

with open('salida/recordatorios.csv', 'w', encoding='utf-8', newline='') as f:
    w = csv.writer(f, delimiter=';')
    w.writerow(['factura', 'cliente', 'estado', 'dias', 'decision', 'recordatorio'])
    for r in filas:
        res = r['resultado']
        w.writerow([res.get('factura'), res.get('cliente'), res.get('estado'), res.get('dias'), (r.get('decision') or {}).get('salida', ''), res.get('texto') or ''])

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'filas': len(filas)}, f)
