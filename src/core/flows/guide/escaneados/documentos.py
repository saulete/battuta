"""Un caso por documento que está suelto en la carpeta (lo que ya está en una subcarpeta, ordenado, no)."""
import json

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

casos = [{'nombre': f['nombre'], 'fichero': f['fichero']} for f in entrada['entrada']['ficheros'] if '/' not in f['nombre']]
with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'casos': casos}, f, ensure_ascii=False)
