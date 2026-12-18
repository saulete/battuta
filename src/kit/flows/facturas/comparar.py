#!/usr/bin/env python3
"""Compare one invoice with pedidos.csv and say what it is.

A case step of the facturas flow: reads entrada.json and pedidos.csv from its work
folder and leaves the classification in salida.json. Money, the threshold and the
classification are decided here, never by the model. Standard library only.
"""
import csv
import json
import re
import unicodedata
from pathlib import Path

BASE = Path(__file__).resolve().parent
ENTRADA = BASE / "entrada.json"
ANTERIORES = BASE / "anteriores.jsonl"
SALIDA = BASE / "salida.json"

AMOUNT_LIMIT = 5.00
PERCENT_LIMIT = 2.0
MATCH_FLOOR = 0.25

STOPWORDS = {
    "para", "del", "los", "las", "con", "por", "una", "unos", "unas",
    "que", "este", "esta", "estos", "estas", "sobre", "entre", "desde",
    "hasta", "segun", "factura", "facturas", "concepto", "importe",
}


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return default


def write_json(path, data):
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def number(value):
    """A number or a Spanish text with comma decimals; empty is None."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace("€", "").replace(" ", "").replace("\u00a0", "")
    if not text:
        return None
    if "," in text and "." in text:
        if text.rfind(",") > text.rfind("."):
            text = text.replace(".", "").replace(",", ".")
        else:
            text = text.replace(",", "")
    elif "," in text:
        text = text.replace(",", ".")
    try:
        return float(text)
    except ValueError:
        return None


def normalize(value):
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return text.lower().strip()


def normalize_number(value):
    digits = re.findall(r"\d+", str(value or ""))
    return str(int("".join(digits))) if digits else ""


def words(value):
    return {
        word for word in re.findall(r"[a-z0-9]+", normalize(value))
        if len(word) >= 4 and word not in STOPWORDS
    }


def money(value):
    if value is None:
        return "—"
    text = f"{value:,.2f}"
    return text.replace(",", "X").replace(".", ",").replace("X", ".") + " €"


def signed_money(value):
    if value is None:
        return "—"
    return ("+" if value > 0.004 else "") + money(value)


def percentage(value):
    if value is None:
        return "—"
    text = f"{value:,.1f}"
    return text.replace(",", "X").replace(".", ",").replace("X", ".") + " %"


def orders_file():
    """The file of the entry called «pedidos» in entrada.json, as the run copied it to the work folder."""
    entry = read_json(ENTRADA)
    if not isinstance(entry, dict):
        raise SystemExit("falta entrada.json")
    for chosen in entry.get("entradas") or []:
        if isinstance(chosen, dict) and chosen.get("id") == "pedidos":
            for f in chosen.get("ficheros") or []:
                if isinstance(f, dict) and f.get("fichero"):
                    path = BASE / f["fichero"]
                    if path.exists():
                        return path
    raise SystemExit("no encuentro el fichero de pedidos")


def read_orders(path):
    """{pedido: {pedido, proveedor, lineas, base_esperada}} from the orders file."""
    if not path.exists():
        raise SystemExit(f"no encuentro {path.name}")
    with open(path, encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    orders = {}
    for row in rows:
        name = (row.get("pedido") or "").strip()
        if not name:
            continue
        order = orders.setdefault(name, {
            "pedido": name,
            "proveedor": (row.get("proveedor") or "").strip(),
            "lineas": [],
            "base_esperada": 0.0,
        })
        quantity = number(row.get("cantidad"))
        price = number(row.get("precio_unitario"))
        base = number(row.get("base_esperada"))
        if base is None:
            base = (quantity or 0) * (price or 0)
        order["lineas"].append({
            "concepto": (row.get("concepto") or "").strip(),
            "cantidad": quantity,
            "precio_unitario": price,
            "importe": base,
        })
        order["base_esperada"] += base
    return orders


def concept_text(concepts):
    parts = []
    if isinstance(concepts, list):
        for concept in concepts:
            if isinstance(concept, dict) and concept.get("descripcion"):
                parts.append(str(concept["descripcion"]).strip())
            elif isinstance(concept, str) and concept.strip():
                parts.append(concept.strip())
    return " · ".join(parts) or "(sin concepto)"


def choose_order(concepts, candidates):
    """The order whose concepts share the most words with the invoice's."""
    text = " ".join(
        str(concept.get("descripcion") or "")
        for concept in concepts if isinstance(concept, dict)
    ) if isinstance(concepts, list) else ""
    invoice = words(text)
    if not invoice:
        return None, 0.0
    best = None
    best_score = 0.0
    for order in candidates.values():
        order_words = words(" ".join(line["concepto"] for line in order["lineas"]))
        if not order_words:
            continue
        score = len(invoice & order_words) / len(order_words)
        if score > best_score:
            best, best_score = order, score
    return (best, best_score) if best_score >= MATCH_FLOOR else (None, best_score)


def previous_cases():
    if not ANTERIORES.exists():
        return []
    rows = []
    for line in ANTERIORES.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def illegible(case_name, reason, read=None):
    read = read if isinstance(read, dict) else {}
    number_text = normalize_number(read.get("numero")) or normalize_number(case_name)
    provider = str(read.get("proveedor") or "").strip() or None
    return {
        "numero": number_text or None,
        "proveedor": provider,
        "base": None,
        "esperado": None,
        "diferencia": None,
        "diferencia_pct": None,
        "estado": "ilegible",
        "hechos_nota": {
            "estado": "ilegible",
            "numero": number_text or None,
            "fichero": case_name,
            "motivo": reason,
        },
    }


def classify(entry, previous, orders):
    case = entry.get("caso") or {}
    case_name = str(case.get("nombre") or case.get("fichero") or "factura.pdf")
    read = (entry.get("pasos") or {}).get("leer")
    if not isinstance(read, dict):
        return illegible(case_name, "no hay lectura de la factura")
    if read.get("legible") is False:
        return illegible(
            case_name, str(read.get("motivo") or "la factura no se ha podido leer"), read,
        )

    number_text = normalize_number(read.get("numero")) or normalize_number(case_name)
    provider = str(read.get("proveedor") or "").strip()
    base = number(read.get("base"))
    iva = number(read.get("iva"))
    iva_pct = number(read.get("iva_pct"))
    total = number(read.get("total"))
    concepts = read.get("conceptos") or []

    missing = [
        name for name, value in (
            ("numero", number_text),
            ("proveedor", provider),
            ("base", base),
            ("total", total),
        )
        if value is None or value == ""
    ]
    if missing:
        return illegible(case_name, "faltan campos: " + ", ".join(missing), read)

    # A duplicate: the same number and supplier as a case already looked at.
    for row in previous:
        result = row.get("resultado") or {}
        if row.get("nombre") == case_name:
            continue
        if result.get("estado") in ("duplicada", "ilegible"):
            continue
        key = (normalize_number(result.get("numero")), normalize(result.get("proveedor")))
        if key == (normalize_number(number_text), normalize(provider)):
            return {
                "numero": number_text,
                "proveedor": provider,
                "base": base,
                "esperado": None,
                "diferencia": None,
                "diferencia_pct": None,
                "estado": "duplicada",
                "hechos_nota": {
                    "estado": "duplicada",
                    "numero": number_text,
                    "proveedor": provider,
                    "copia_de": row.get("nombre"),
                    "vuelta": row.get("vuelta"),
                },
            }

    supplier_orders = {
        name: order for name, order in orders.items()
        if normalize(order["proveedor"]) == normalize(provider)
    }
    order = None
    score = 0.0
    if supplier_orders:
        order, score = choose_order(concepts, supplier_orders)

    iva_ok = None
    if base is not None and iva is not None and iva_pct is not None:
        iva_ok = abs(iva - base * iva_pct / 100.0) <= 0.02
    iva_expected = (
        round(base * iva_pct / 100.0, 2)
        if base is not None and iva_pct is not None else None
    )
    total_ok = None
    if base is not None and iva is not None and total is not None:
        total_ok = abs(total - (base + iva)) <= 0.01
    total_expected = round(base + iva, 2) if base is not None and iva is not None else None

    expected = order["base_esperada"] if order else None
    difference = None
    difference_pct = None
    outside = None
    if order and base is not None:
        difference = round(base - expected, 2)
        difference_pct = round(difference / expected * 100.0, 2) if expected else None
        outside = abs(difference) > AMOUNT_LIMIT or (
            difference_pct is not None and abs(difference_pct) > PERCENT_LIMIT
        )

    if not supplier_orders:
        state = "proveedor_desconocido"
    elif order is None:
        state = "sin_pedido"
    elif iva_ok is False or total_ok is False:
        state = "importe_incoherente"
    elif outside:
        state = "diferencia"
    else:
        state = "correcta"

    facts = {
        "estado": state,
        "numero": number_text,
        "proveedor": provider,
        "concepto": concept_text(concepts),
        "base": money(base),
        "iva": money(iva),
        "total": money(total),
    }
    if state == "proveedor_desconocido":
        facts["cif"] = read.get("cif") or "no consta"
        facts["proveedores_conocidos"] = sorted(
            {order["proveedor"] for order in orders.values()}
        )
    elif state == "sin_pedido":
        facts["pedidos_del_proveedor"] = sorted(supplier_orders)
        facts["coincidencia"] = percentage(score * 100.0)
    elif state == "importe_incoherente":
        facts["iva_pct"] = percentage(iva_pct)
        facts["iva_esperado"] = money(iva_expected)
        facts["total_esperado"] = money(total_expected)
    elif state == "diferencia":
        facts["pedido"] = order["pedido"]
        facts["esperado"] = money(expected)
        facts["diferencia"] = signed_money(difference)
        facts["diferencia_pct"] = percentage(difference_pct)
        facts["umbral"] = f"{percentage(PERCENT_LIMIT)} o {money(AMOUNT_LIMIT)}"
        facts["lineas_pedido"] = [
            {
                "concepto": line["concepto"],
                "cantidad": line["cantidad"],
                "precio_unitario": money(line["precio_unitario"]),
                "importe": money(line["importe"]),
            }
            for line in order["lineas"]
        ]

    return {
        "numero": number_text,
        "proveedor": provider,
        "base": base,
        "esperado": expected,
        "diferencia": difference,
        "diferencia_pct": difference_pct,
        "estado": state,
        "hechos_nota": facts,
    }


def main():
    entry = read_json(ENTRADA)
    if not isinstance(entry, dict):
        raise SystemExit("falta entrada.json")
    result = classify(entry, previous_cases(), read_orders(orders_file()))
    write_json(SALIDA, result)
    print(f"{result['numero'] or '—'} · {result['estado']} · {SALIDA.name}")


if __name__ == "__main__":
    main()
