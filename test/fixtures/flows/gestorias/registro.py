"""El registro de la vuelta: cada gestoría con su correo, lo que pasó y lo que decidiste."""
import csv
import json

with open('entrada.json', encoding='utf-8') as f:
    casos = json.load(f)['casos']

with open('salida/registro-gestorias.csv', 'w', encoding='utf-8', newline='') as f:
    w = csv.writer(f, delimiter=';')
    w.writerow(['gestoria', 'correo', 'estado', 'decision'])
    for c in casos:
        r = c['resultado'] or {}
        w.writerow([r.get('nombre') or c['nombre'], r.get('correo') or '', r.get('estado') or c['estado'], (c.get('decision') or {}).get('salida', '')])

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'gestorias': len(casos)}, f)
