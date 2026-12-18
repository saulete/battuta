"""Qué pasa con la gestoría: sin correo válido no se da de alta (incompleta); si Odoo ya tiene un
contacto con ese correo, tampoco (ya_esta); si no, es nueva y pasa a tu decisión."""
import json

with open('entrada.json', encoding='utf-8') as f:
    pasos = json.load(f)['pasos']

if not pasos['preparar']['completa']:
    estado = 'incompleta'
else:
    encontrados = (pasos['existe'] or {}).get('datos')
    estado = 'ya_esta' if isinstance(encontrados, list) and encontrados else 'nueva'
motivo = 'Odoo no tiene ningún contacto con este correo: es nueva.' if estado == 'nueva' else None

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'estado': estado, 'motivo': motivo}, f, ensure_ascii=False)
