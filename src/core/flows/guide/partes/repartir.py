"""Junta las líneas de todos los partes (CSV con «;») y deja un caso por cliente."""
import csv
import json

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

clientes = {}
for fichero in entrada['entrada']['ficheros']:
    if not fichero['nombre'].lower().endswith('.csv'):
        continue
    with open(fichero['fichero'], encoding='utf-8', newline='') as f:
        for fila in csv.DictReader(f, delimiter=';'):
            cliente = (fila.get('cliente') or '').strip()
            if not cliente:
                continue
            clientes.setdefault(cliente, []).append({
                'dia': fila['dia'].strip(), 'tecnico': fila['tecnico'].strip(),
                'horas': float(fila['horas'].replace(',', '.')), 'tarea': fila['tarea'].strip(),
            })

casos = [{'nombre': c, 'datos': {'cliente': c, 'lineas': sorted(l, key=lambda x: x['dia'])}} for c, l in sorted(clientes.items())]
with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'casos': casos}, f, ensure_ascii=False)
