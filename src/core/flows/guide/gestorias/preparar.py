"""Comprueba el correo que encontró la IA y prepara lo que se manda a Odoo, siempre igual: la búsqueda
por correo y el contacto nuevo. Sin un correo válido la gestoría no está completa."""
import json
import re

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

datos = entrada['caso']['datos']
web = entrada['pasos']['buscar'] or {}
correo = (web.get('correo') or '').strip().lower()
valido = re.fullmatch(r'[^@\s]+@[^@\s]+\.[a-z]{2,}', correo) is not None
telefono = re.sub(r'[^\d+]', '', web.get('telefono') or '') or None

salida = {
    'nombre': datos['nombre'],
    'correo': correo if valido else None,
    'telefono': telefono,
    'web': web.get('web'),
    'completa': valido,
    'busqueda': {'model': 'res.partner', 'domain': [['email', '=', correo]], 'fields': ['id', 'name']},
    'contacto': {
        'model': 'res.partner',
        'values': {'name': datos['nombre'], 'is_company': True, 'email': correo, 'phone': telefono, 'website': web.get('web'), 'city': datos.get('ciudad') or False},
    },
}
with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump(salida, f, ensure_ascii=False)
