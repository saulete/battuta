# The flows of the guide: their other files, whole

The scripts and AI instructions of section 8 of the guide (`flow_guide` with no part) that the
guide does not show. Each script uses only the standard library, reads what Battuta put in its work folder and never stops on
a strange case.

## 8.1 Work reports

`repartir.py` (the split): one case per client, its lines as `datos`, and a key that changes with the
week, so a client comes back next week and not twice in one.

```python
{{partes/repartir.py}}
```

`resumir.md`, the instructions of the AI step, which gets only the client's lines:

```
{{partes/resumir.md}}
```

`documento.py` (case step). What to notice: it reads the client's lines from `caso.datos` (the split gave them) and the AI's
two sentences from `pasos`; it adds up the hours itself; it writes a `.docx` (a zip of XML) into
`salida/` with the client in the name, and leaves the client, the hours and the file's name in
`salida.json`.

```python
{{partes/documento.py}}
```

## 8.2 Payment reminders

`filas.py` (the split): one case per row of the sheet, `clave` being the invoice and the week.

```python
{{recordatorios/filas.py}}
```

`texto.md`, the instructions of the AI step:

```
{{recordatorios/texto.md}}
```

`plazo.py` (case step): the days left counted from `vuelta.fecha`, never from today's clock, so a
trial gives the same a month later; `estado` decided with fixed limits.

```python
{{recordatorios/plazo.py}}
```

`dejar.py` (case step after the yes): the text the user rewrote (`revisar.texto`) if there is one,
else the AI's (`texto.texto`).

```python
{{recordatorios/dejar.py}}
```

`hoja.py` (at the end, `"ambito": "vuelta"`): the day's sheet into `salida/`.

```python
{{recordatorios/hoja.py}}
```

## 8.4 Invoices: the texts of its AI steps

`leer.md`, the instructions of `leer`:

```
{{facturas/leer.md}}
```

`leer.schema.json`, its answer, with a quote (`citas`) for each value:

```json
{{facturas/leer.schema.json}}
```

`nota.md`, the instructions of `nota`, which writes only from `hechos_nota`:

```
{{facturas/nota.md}}
```

## 8.4 Invoices: comparar.py (case step)

What to notice: `read_orders` reads the data copied by `lee`; `number` reads amounts written the
Spanish way; `illegible` gives a case the AI could not read its own `estado` instead of an error;
the repeat is found in `anteriores.jsonl` by number and supplier; every decision (`estado`) is made
here, with fixed limits, and `hechos_nota` carries the facts the note may use, already formatted.

```python
{{facturas/comparar.py}}
```

## 8.4 Invoices: exportar.py (`"ambito": "vuelta"`, `"escribe": "salida"`)

What to notice: it gets no case, only `vuelta` and `anteriores.jsonl`; it writes the sheet and the
day's report into `salida/` (Battuta copies them to `escribe`), with the date in the report's name,
and leaves a short count in `salida.json`.

```python
{{facturas/exportar.py}}
```

## 8.5 Prospects into Odoo

`buscar.md`, the instructions of the AI step with tools:

```
{{gestorias/buscar.md}}
```

`preparar.py`: the exact arguments Odoo gets, the same every time.

```python
{{gestorias/preparar.py}}
```

`repartir.py`, the split: one case per row of the list, keyed by name and city, so a firm that
already went through a run does not come back.

```python
{{gestorias/repartir.py}}
```

`buscar.schema.json`, what the AI step with tools answers: what is missing is `null`, never made up.

```json
{{gestorias/buscar.schema.json}}
```

`decidir.py`: what happens to the firm, from what `preparar` checked and what Odoo's search gave
(`pasos.existe` is `null` when the search did not run).

```python
{{gestorias/decidir.py}}
```

`registro.py` (`"ambito": "vuelta"`): the run's register, every firm with what happened to it and
what the user decided, into `salida/`.

```python
{{gestorias/registro.py}}
```
