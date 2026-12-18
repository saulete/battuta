#!/usr/bin/env python3
"""Generate the 60 example invoices of the facturas flow, byte for byte.

A deterministic cycle of ten scenarios: a correct invoice for each order, a
difference of 10 %, no order, an unknown supplier, an incoherent total, a copy of
the last correct invoice and an unreadable PDF. Standard library only: the PDF is
written by hand, with its title as the only metadata.

Usage:
    python3 generar.py
    python3 generar.py --out /tmp/casos --esperado /tmp/esperado.csv
"""
import argparse
import csv
import os
from datetime import date, timedelta
from pathlib import Path

BASE = Path(__file__).resolve().parent
CASES = BASE / "ejemplos" / "casos"
ORDERS = BASE / "ejemplos" / "datos" / "pedidos.csv"

COLUMNS = [
    "fichero",
    "escenario",
    "estado_esperado",
    "base",
    "esperado",
    "diferencia_esperada",
]
MONTHS = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
    "agosto", "septiembre", "octubre", "noviembre", "diciembre",
]


def pdf(lines, title):
    """The bytes of a one-page PDF with selectable text (WinAnsi)."""
    def escape(text):
        return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    content = ["BT", "/F1 11 Tf", "56 770 Td", "16 TL"]
    for index, line in enumerate(lines):
        content.append(f"({escape(line)}) Tj")
        if index < len(lines) - 1:
            content.append("T*")
    content.append("ET")
    stream = "\n".join(content).encode("cp1252")

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica "
        b"/Encoding /WinAnsiEncoding >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Title (" + escape(title).encode("cp1252") + b") >>",
    ]

    output = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, obj in enumerate(objects, 1):
        offsets.append(len(output))
        output += f"{index} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(output)
    output += f"xref\n0 {len(objects) + 1}\n".encode()
    output += b"0000000000 65535 f \n"
    for offset in offsets:
        output += f"{offset:010d} 00000 n \n".encode()
    output += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R /Info 6 0 R >>\n"
        f"startxref\n{xref}\n%%EOF\n"
    ).encode()
    return bytes(output)


def broken(number):
    # A different marker per file, so the unreadable examples are not copies of
    # each other (two equal files would be one case).
    return (
        b"%PDF-1.4\n"
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n"
        b"4 0 obj\n<< /Length 999 >>\nstream\n"
        + bytes(range(0, 32)) * 8
        + b"\nendstream\nendobj\n"
        + f"% roto {number}\n".encode()
        + b"%%EOF\n"
    )


def read_orders(path):
    with open(path, encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    orders = {}
    for row in rows:
        name = (row.get("pedido") or "").strip()
        if not name:
            continue
        order = orders.setdefault(name, {
            "provider": (row.get("proveedor") or "").strip(),
            "concepts": [],
            "base": 0.0,
        })
        base = float(row.get("base_esperada") or 0)
        order["concepts"].append((row.get("concepto") or "").strip())
        order["base"] += base
    return orders


def date_text(n):
    day = date(2026, 11, 1) + timedelta(days=n % 28)
    return f"{day.day} de {MONTHS[day.month - 1]} de {day.year}"


def euro(value):
    text = f"{value:,.2f}"
    return text.replace(",", "X").replace(".", ",").replace("X", ".") + " €"


def invoice(number, provider, concept, base, state, expected=None, difference=None):
    iva = round(base * 0.21, 2)
    total = round(base + iva, 2)
    return {
        "numero": number,
        "proveedor": provider,
        "concepto": concept,
        "base": base,
        "iva": iva,
        "total": total,
        "escenario": state,
        "estado": state,
        "esperado": expected,
        "diferencia": difference,
    }


def correct(number, orders, order_name):
    order = orders[order_name]
    base = round(order["base"], 2)
    record = invoice(
        number,
        order["provider"],
        " y ".join(order["concepts"]),
        base,
        "correcta",
        base,
        0.0,
    )
    record["escenario"] = f"correcta_{order_name.lower()}"
    return record


def case_for(n, number, orders, last_correct):
    case = n % 10
    if case == 0:
        return correct(number, orders, "P-001")
    if case == 1:
        expected = round(orders["P-001"]["base"], 2)
        base = round(expected * 1.10, 2)
        return invoice(
            number,
            "Imprenta Sol",
            " y ".join(orders["P-001"]["concepts"]),
            base,
            "diferencia",
            expected,
            round(base - expected, 2),
        )
    if case == 2:
        return invoice(
            number, "Papelera Surcalma", "100 cajas de archivo", 70.0, "sin_pedido",
        )
    if case == 3:
        return invoice(
            number,
            "Talleres Bermejal",
            "reparación de la guillotina",
            150.0,
            "proveedor_desconocido",
        )
    if case == 4:
        return correct(number, orders, "P-003")
    if case == 5:
        record = correct(number, orders, "P-003")
        record["total"] = 120.0
        record["escenario"] = "importe_incoherente"
        record["estado"] = "importe_incoherente"
        return record
    if case == 6:
        return correct(number, orders, "P-002")
    if case == 7:
        if not last_correct:
            return correct(number, orders, "P-002")
        return {
            "numero": last_correct["numero"],
            "proveedor": last_correct["proveedor"],
            "concepto": last_correct["concepto"],
            "base": last_correct["base"],
            "iva": last_correct["iva"],
            "total": last_correct["total"],
            "escenario": "duplicada",
            "estado": "duplicada",
            "esperado": None,
            "diferencia": None,
            "duplicada": True,
        }
    if case == 8:
        return {
            "numero": number,
            "escenario": "ilegible",
            "estado": "ilegible",
            "ilegible": True,
        }
    return correct(number, orders, "P-004")


def pdf_lines(number, provider, concept, base, iva, total, day):
    return [
        f"Factura {number}",
        provider,
        "Para: Papelería Alba",
        f"Fecha: {day}",
        "",
        f"Concepto: {concept}",
        f"Base: {euro(base)}",
        f"IVA (21 %): {euro(iva)}",
        f"Total: {euro(total)}",
        "",
        "Pago: a 30 días de la fecha de la factura.",
    ]


def expected_row(name, record):
    return [
        f"casos/{name}",
        record["escenario"],
        record["estado"],
        "" if record.get("base") is None else f"{record['base']:.2f}",
        "" if record.get("esperado") is None else f"{record['esperado']:.2f}",
        "" if record.get("diferencia") is None else f"{record['diferencia']:.2f}",
    ]


def write_cases(out, orders, total, first):
    state = {"n": 0, "siguiente": first, "ultima_correcta": None}
    rows = []
    # The names this run has written: a copy's suffix depends on them, never on what the folder
    # already holds, so running it again over the committed examples gives the same 60 files.
    written = set()
    while state["n"] < total:
        n = state["n"]
        number = state["siguiente"]
        record = case_for(n, number, orders, state.get("ultima_correcta"))
        day = date_text(n)
        if record.get("duplicada"):
            suffix = "b"
            while f"gen-{record['numero']}{suffix}.pdf" in written:
                suffix = chr(ord(suffix) + 1)
            name = f"gen-{record['numero']}{suffix}.pdf"
        else:
            name = f"gen-{number}.pdf"
        target = out / name
        temporary = out / (name + ".tmp")
        if record.get("ilegible"):
            temporary.write_bytes(broken(record["numero"]))
        else:
            temporary.write_bytes(pdf(
                pdf_lines(
                    record["numero"],
                    record["proveedor"],
                    record["concepto"],
                    record["base"],
                    record["iva"],
                    record["total"],
                    day,
                ),
                f"Factura {record['numero']}",
            ))
        os.replace(temporary, target)
        written.add(name)
        rows.append(expected_row(name, record))

        state["n"] = n + 1
        if not record.get("duplicada"):
            state["siguiente"] = number + 1
        if record["estado"] == "correcta":
            state["ultima_correcta"] = {
                "numero": record["numero"],
                "proveedor": record["proveedor"],
                "concepto": record["concepto"],
                "base": record["base"],
                "iva": record["iva"],
                "total": record["total"],
            }
    return rows


def write_expected(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(COLUMNS)
        writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description="Genera las facturas de ejemplo")
    parser.add_argument("--out", type=Path, default=CASES, help="carpeta de los PDF")
    parser.add_argument(
        "--esperado", type=Path, default=None,
        help="dónde escribir esperado.csv (por defecto, junto a la carpeta de los PDF)",
    )
    parser.add_argument("--pedidos", type=Path, default=ORDERS, help="pedidos.csv")
    parser.add_argument("--total", type=int, default=60, help="facturas en total")
    parser.add_argument("--desde", type=int, default=9001, help="primer número")
    arguments = parser.parse_args()

    out = arguments.out
    out.mkdir(parents=True, exist_ok=True)
    expected = arguments.esperado or (out.parent / "esperado.csv")
    orders = read_orders(arguments.pedidos)
    rows = write_cases(out, orders, max(0, arguments.total), arguments.desde)
    write_expected(expected, rows)
    print(f"Generadas {len(rows)} facturas en {out}")
    print(f"Esperado: {expected}")


if __name__ == "__main__":
    main()
