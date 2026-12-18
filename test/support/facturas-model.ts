/**
 * The fake model of the invoices flow (piece P5): what a model would read from the text of one of
 * the 60 invoices, and the note it would write from the facts of comparar.py. Shared by the P5
 * demo and try_flow's (P7).
 */

function amount(value: string | null): number | null {
  if (value === null) return null;
  let text = value.replace('€', '').replace(/\s/g, '');
  if (text.includes(',') && text.includes('.')) {
    text = text.lastIndexOf(',') > text.lastIndexOf('.')
      ? text.replace(/\./g, '').replace(',', '.')
      : text.replace(/,/g, '');
  } else if (text.includes(',')) {
    text = text.replace(',', '.');
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/** What a model would answer from the text of a healthy invoice (the fake model of the demo). */
export function readInvoice(text: string): Record<string, unknown> {
  const lines = text.split('\n').map((line) => line.trimEnd());
  const line = (prefix: string) => lines.find((candidate) => candidate.startsWith(prefix)) ?? null;
  const after = (prefix: string) => {
    const found = line(prefix);
    return found === null ? null : found.slice(prefix.length).trim();
  };
  const ivaLine = line('IVA (');
  const iva = /^IVA \(([\d.,]+) %\): (.*)$/.exec(ivaLine ?? '');
  const concept = after('Concepto: ');
  return {
    legible: true,
    numero: /^Factura (\d+)/.exec(lines[0] ?? '')?.[1] ?? null,
    fecha: after('Fecha: '),
    proveedor: lines[1] ?? null,
    conceptos: concept === null ? [] : [{ descripcion: concept }],
    base: amount(after('Base: ')),
    iva_pct: iva ? amount(iva[1] ?? null) : null,
    iva: iva ? amount(iva[2] ?? null) : null,
    total: amount(after('Total: ')),
    citas: {
      numero: lines[0] ?? null,
      fecha: line('Fecha: '),
      proveedor: lines[1] ?? null,
      conceptos: line('Concepto: '),
      base: line('Base: '),
      iva: ivaLine,
      total: line('Total: '),
    },
  };
}

export function noteFromFacts(facts: unknown): string {
  const data = (facts && typeof facts === 'object' ? facts : {}) as Record<string, unknown>;
  const text = (key: string) => (
    data[key] === undefined || data[key] === null || data[key] === '' ? '' : String(data[key])
  );
  switch (text('estado')) {
    case 'diferencia':
      return `La base facturada es ${text('base')} y el pedido ${text('pedido')} suma ${text('esperado')}; `
        + `diferencia ${text('diferencia')} (${text('diferencia_pct')}).`;
    case 'sin_pedido':
      return `No encuentro un pedido de ${text('proveedor')} que case con «${text('concepto')}».`;
    case 'proveedor_desconocido':
      return `El proveedor ${text('proveedor')} no está en pedidos.csv.`;
    case 'duplicada':
      return `Ya se revisó la factura ${text('numero')} de ${text('proveedor')} `
        + `(copia de ${text('copia_de')}, vuelta ${text('vuelta')}).`;
    case 'importe_incoherente':
      return `El IVA o el total no cuadran: total ${text('total')} frente a ${text('total_esperado')}.`;
    case 'ilegible':
      return `No he podido leer la factura ${text('numero')}: ${text('motivo')}`;
    default:
      return 'Hay una factura que revisar.';
  }
}
