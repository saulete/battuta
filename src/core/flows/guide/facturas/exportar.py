#!/usr/bin/env python3
"""Rebuild the sheet and write the report of one run.

A run step of the facturas flow: reads entrada.json and anteriores.jsonl from its
work folder, leaves salida.json and writes salida/facturas-revisadas.csv and
salida/informes/informe-<date>.md. It never sends anything. Standard library only.
"""
import csv
import json
from datetime import date
from pathlib import Path

BASE = Path(__file__).resolve().parent
ENTRADA = BASE / "entrada.json"
ANTERIORES = BASE / "anteriores.jsonl"
SALIDA = BASE / "salida"
SHEET = SALIDA / "facturas-revisadas.csv"
REPORTS = SALIDA / "informes"
RESULT = BASE / "salida.json"

COLUMNS = [
    "vuelta", "nombre", "clave", "numero", "proveedor", "base",
    "esperado", "diferencia", "estado", "decision",
]
EXCEPTIONS = {
    "diferencia", "sin_pedido", "proveedor_desconocido",
    "importe_incoherente", "duplicada", "ilegible",
}
MONTHS = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
    "agosto", "septiembre", "octubre", "noviembre", "diciembre",
]
AMOUNT_LIMIT = 5.00
PERCENT_LIMIT = 2.0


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


def read_rows(path):
    if not path.exists():
        return []
    rows = []
    for index, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as error:
            raise SystemExit(f"anteriores.jsonl, línea {index}: {error.msg}") from error
    return rows


def decimal(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return ""
    return f"{float(value):.2f}"


def money(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return "—"
    text = f"{float(value):,.2f}"
    return text.replace(",", "X").replace(".", ",").replace("X", ".") + " €"


def percentage(value):
    text = f"{float(value):,.1f}"
    return text.replace(",", "X").replace(".", ",").replace("X", ".") + " %"


def decision_text(value):
    if isinstance(value, dict):
        return str(value.get("salida") or "")
    return str(value or "")


def long_date(value):
    try:
        day = date.fromisoformat(str(value))
    except ValueError:
        return str(value or "sin fecha")
    return f"{day.day} de {MONTHS[day.month - 1]} de {day.year}"


def result_of(row):
    result = row.get("resultado")
    return result if isinstance(result, dict) else {}


def write_sheet(rows):
    SALIDA.mkdir(parents=True, exist_ok=True)
    with open(SHEET, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(COLUMNS)
        for row in rows:
            result = result_of(row)
            writer.writerow([
                row.get("vuelta") or "",
                row.get("nombre") or "",
                row.get("clave") or "",
                result.get("numero") or "",
                result.get("proveedor") or "",
                decimal(result.get("base")),
                decimal(result.get("esperado")),
                decimal(result.get("diferencia")),
                result.get("estado") or "",
                decision_text(row.get("decision")),
            ])
    return SHEET


def write_report(rows, run):
    REPORTS.mkdir(parents=True, exist_ok=True)
    run_id = str(run.get("id") or "")
    day = str(run.get("fecha") or "sin fecha")
    own = [row for row in rows if str(row.get("vuelta") or "") == run_id]
    counts = {}
    risk = 0.0
    waiting = 0
    decided = 0
    for row in own:
        result = result_of(row)
        state = str(result.get("estado") or "")
        counts[state] = counts.get(state, 0) + 1
        if state == "diferencia" and isinstance(result.get("diferencia"), (int, float)):
            risk += abs(float(result["diferencia"]))
        if row.get("estado") == "esperando":
            waiting += 1
        if row.get("decision"):
            decided += 1
    exceptions = sum(counts.get(state, 0) for state in EXCEPTIONS)

    lines = [
        f"# Auditoría de facturas · {long_date(day)}",
        "",
        f"**Vuelta** `{run_id}` · {len(own)} facturas · "
        f"{counts.get('correcta', 0)} correctas · {exceptions} excepciones.",
        f"**Riesgo detectado** {money(risk)} (solo diferencias fuera del umbral) · "
        f"**Umbral** {percentage(PERCENT_LIMIT)} o {money(AMOUNT_LIMIT)}.",
        f"**Esperando tu decisión** {waiting} · **Decididas** {decided}.",
        "",
        "## Facturas",
        "",
        "| Factura | Proveedor | Base | Esperado | Diferencia | Estado | Decisión |",
        "|---|---|---|---|---|---|---|",
    ]
    for row in own:
        result = result_of(row)
        lines.append(
            "| {numero} | {proveedor} | {base} | {esperado} | {diferencia} | "
            "{estado} | {decision} |".format(
                numero=result.get("numero") or "—",
                proveedor=result.get("proveedor") or "—",
                base=money(result.get("base")),
                esperado=money(result.get("esperado")),
                diferencia=money(result.get("diferencia")),
                estado=result.get("estado") or "—",
                decision=decision_text(row.get("decision")) or "—",
            )
        )
    lines += [
        "",
        "## Qué no hace",
        "",
        "Battuta no envía nada: apunta lo que decides; la nota la mandas tú.",
        "",
    ]
    path = REPORTS / f"informe-{day}.md"
    path.write_text("\n".join(lines), encoding="utf-8")
    return path, len(own), decided


def main():
    entry = read_json(ENTRADA)
    if not isinstance(entry, dict):
        raise SystemExit("falta entrada.json")
    run = entry.get("vuelta") or {}
    rows = read_rows(ANTERIORES)
    sheet = write_sheet(rows)
    report, own, decided = write_report(rows, run)
    write_json(RESULT, {
        "filas": len(rows),
        "de_la_vuelta": own,
        "decididas": decided,
        "hoja": sheet.name,
        "informe": report.relative_to(SALIDA).as_posix(),
    })
    print(f"Hoja: {sheet.name} · {len(rows)} filas · informe: {report.name}")


if __name__ == "__main__":
    main()
