"""Los días que faltan para el vencimiento, contados desde la fecha de la vuelta."""
import json
from datetime import date

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)

datos = entrada['caso']['datos']
hoy = date.fromisoformat(entrada['vuelta']['fecha'])
dias = (date.fromisoformat(datos['vence']) - hoy).days
estado = 'vencido' if dias < 0 else 'pronto' if dias <= 7 else 'lejos'
importe = f"{datos['importe']:,.2f}".replace(',', ' ').replace('.', ',').replace(' ', '.')
motivo = f'Venció hace {-dias} días y faltan {importe} € por cobrar.' if dias < 0 else None

with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'factura': datos['factura'], 'cliente': datos['cliente'], 'importe': datos['importe'], 'dias': dias, 'estado': estado, 'motivo': motivo}, f, ensure_ascii=False)
