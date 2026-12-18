"""Un caso por gestoría de la lista (CSV con nombre y ciudad). La clave es el nombre y la ciudad: una
gestoría que ya pasó por una vuelta no vuelve a entrar."""
import csv
import json

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

lista = entrada['entrada']['ficheros'][0]['fichero']
casos = []
with open(lista, encoding='utf-8-sig', newline='') as f:
    for fila in csv.DictReader(f):
        nombre = (fila.get('nombre') or '').strip()
        if not nombre:
            continue
        ciudad = (fila.get('ciudad') or '').strip()
        casos.append({
            'nombre': f'{nombre} · {ciudad}' if ciudad else nombre,
            'clave': f'{nombre.lower()}|{ciudad.lower()}',
            'datos': {'nombre': nombre, 'ciudad': ciudad},
        })

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'casos': casos}, f, ensure_ascii=False)
