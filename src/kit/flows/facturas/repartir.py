#!/usr/bin/env python3
"""One case per invoice of the folder the person chose.

The split of the facturas flow: reads entrada.json, takes the invoices' entry (the one
called «facturas») and says one case per file, named as the file was. The orders' entry
(«pedidos») is read by the comparison step, in every case. Standard library only.
"""
import json
from pathlib import Path

BASE = Path(__file__).resolve().parent
ENTRADA = BASE / "entrada.json"
SALIDA = BASE / "salida.json"


def main():
    try:
        entry = json.loads(ENTRADA.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SystemExit("falta entrada.json") from None
    chosen = {e.get("id"): e for e in entry.get("entradas") or [] if isinstance(e, dict)}
    invoices = chosen.get("facturas")
    if not invoices:
        raise SystemExit("falta la entrada «facturas» en entrada.json")
    cases = [
        {"nombre": f.get("nombre"), "fichero": f.get("fichero")}
        for f in invoices.get("ficheros") or []
        if isinstance(f, dict) and f.get("nombre") and f.get("fichero")
    ]
    SALIDA.write_text(
        json.dumps({"casos": cases}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"{len(cases)} facturas · {SALIDA.name}")


if __name__ == "__main__":
    main()
