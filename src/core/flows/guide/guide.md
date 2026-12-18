# Writing a flow (a routine with steps) in Battuta

A flow is a routine that Battuta runs **case by case**: each case of a run goes through the same
steps. If code or a model can do it, a flow can: add up hours by client, write reminders for unpaid
bills, sort scans, check invoices against orders. Its steps are code (Python, the exact part), AI (read, write, classify;
with tools, search and read the web), the user's yes in «Te toca», steps that leave a file where it
belongs, and steps that call a connector (Odoo, a CRM) with the case's data (section 5). Battuta
checks it, tries it on examples and runs it; you write its files in the project.

What enters (a folder, a file or nothing) and where the results go are **chosen by the user** with
Battuta's picker when they press «Crear» on the routine's card: you never write those paths.
Battuta adds only safety brakes (below). If a flow cannot do a job
yet, say so plainly and propose the nearest thing that works; never bend the job to fit.

## 1. First: does this job need a flow?

Propose a flow when **either** holds:

1. **Many cases** come in each run: files, rows of a sheet, clients, orders, CVs.
2. Part of the work is **exact** and must come out the same every time: matching against a list,
   adding up, grouping, comparing amounts, deciding whether something fits a rule. Even with a
   single case per run (one weekly sheet whose totals must add up), that part is a Python script,
   never the AI.

The user's yes is **optional**, never a condition: add a `visto_bueno` only when someone decides.

When neither holds, do not write a flow:

- One summary, report or review of the whole thing («every Monday, sum up what changed in the
  project», «each morning, tell me the news of my sector»): a plain `"ai"` routine with a prompt.
- A job that is code from end to end, with no AI and nothing to go through case by case (copy,
  convert, one fixed export): a `"script"` routine.

Propose that instead, with propose_routine, and say in one line why it is not a flow.

## 2. The path

1. **Look at what the user has**: what arrives (a folder of documents, a sheet exported from a
   program), the data it is checked against (a list of orders, of clients, a price list) and, when
   there is one, a sheet of how past cases ended. Do not ask anything technical; ask only about the
   job, and only what their files do not say (what difference still counts as fine).
2. **Design first.** Read only `flow_guide` part "design", and write **only**
   `.battuta-project/flujos/<name>/flujo.json` (`<name>`: lowercase letters, digits and dashes) with
   `version: 1`, `casos.nombre`, the steps (`explica`, `tipo`, `si`, `si_falla`, `modelo`) and
   `resultado`, naming their files (`script`, `instrucciones`, `esquema`) but not writing them. The
   drawing shows them beside the chat, missing files as «por escribir». Ask if the design suits
   them. **No code, examples, try_flow or proposal yet.** A change is one edit of `flujo.json` and
   one sentence back.
3. **Build it**, on their «sí» or «constrúyelo»: read the whole guide (part "guide"), write the
   scripts and the AI instructions, and go on.
4. **Build the examples** in `ejemplos/` (section 7): something like what the user will choose,
   and what each case should give, **from the user, never from what the flow gives**. Use every
   past case the user has an answer for, not a sample: the rare ones prove the flow. With no past
   results, the answers are your own reading, not the user's: say so, with a short table for them
   to confirm or correct before creating the routine.
5. **Try it** with Battuta's tool try_flow (load it with ToolSearch "select:mcp__battuta__try_flow"
   if it is not loaded; `flow`: the folder's name). It answers «N de M» and,
   for each case that did not come out, which field, what came out and what was expected, or which
   step failed and why. Fix the flow and try again until every example comes out. Never change an
   expected answer to make a case pass: if you think the user's answer is wrong, ask them. try_flow
   runs the real steps (Battuta's Python, the real model): do not build a simulation of your own.
6. **Propose it** with propose_routine, `kind "flow"`, `flujo` (the folder's name), `schedule`
   (a five-field cron: `0 8 * * *` every day at 8, `0 18 * * 5` every Friday at 18) and `answers`:
   `"user"` only when every expected answer is the user's (their sheet, or what they confirmed),
   else `"session"`; the card tells the user which. No prompt, no command, no path. The card shows
   the steps and the trial's result for this exact version; on it the user chooses what enters,
   where the results go and, when the flow leaves its cases elsewhere, whether they are copied or
   moved. Tell the user the first line of the last try_flow answer as it is. Any later change needs
   a new trial and a proposal.

**Never move, rename or delete the user's files yourself**, not even to make the routine fit. Only
a `dejar` step moves a case, and only when the user chose «move» when creating the routine; by
default it copies. If something about their files matters (the first run takes every case already
there), tell the user and let them decide.

Write what the user sees in the user's language: every `explica`, `casos.nombre`, the fields and
choices of a yes, and the instructions of the AI steps.

## 3. What enters, and what a case is

- `"entrada": { "tipo": "carpeta", "explica": "…" }`: what the user points the flow at:
  `"carpeta"` (a folder), `"fichero"` (one file, such as a sheet exported from a program) or
  `"nada"` (the flow takes nothing; its steps work from the project's data). `explica` tells the
  user what to choose. What they choose can be inside or outside the project.
- Each run reads what was chosen once (four folders deep at most, no links or hidden files; today
  2,000 files, 50 MB each, 500 MB in all) and copies it into `entrada/` with fixed names;
  `entrada.json` lists them in `entrada.ficheros` (`nombre`, the original name, only as data;
  `fichero`, the copy, such as `entrada/f0001.pdf`; `clave`; `tamano`).
- **The split** decides what a case is: a file, a row, a client, anything. It is a `python` step
  with `"ambito": "reparto"`, the first, once per run, and it leaves
  `{ "casos": [ { "nombre", "clave", "fichero", "datos" } ] }` (10,000 at most; only `nombre` is
  required): `nombre`, shown on screen and used by the examples; `fichero`, the case's own file
  (one of `entrada.ficheros[].fichero`) when it has one; `datos`, what its steps get as
  `caso.datos`; `clave`, **what makes a case new**: a case whose key was already seen does not run
  again. Without `clave`, the key is the bytes of its file, else its data, else its name. Example:
  invoice and week, so a client who still owes comes back next week, but not twice in one week.
- Without a split, a run is **one case**, new every run, with everything that was chosen.
- What the flow leaves never comes back as a case, even when the output folder is the one it reads.

The first form (`casos.carpeta`, `casos.patron`, one case per file, without `entrada`) still works,
and 8.4 uses it; prefer `entrada` for a new flow.

## 4. The folder

```
.battuta-project/flujos/<name>/
  flujo.json            the flow
  <step>.py             a script per python step (and shared modules, if you want)
  <step>.md             the instructions of each AI step
  <step>.schema.json    the JSON Schema of an AI step's answer, when it has one
  ejemplos/
    entrada/            a folder (or one file) like the one the user will choose
    casos/              first form: the example cases, files that fit the pattern
    esperado.json       what each case should give, from the user
    estado.json         the memory the trial starts with (optional; without it, {})
    datos/              a copy of every project file a step reads (lee), by the same path
```

Limits of the flow folder (not counting `ejemplos/`): UTF-8 text only, 40 files, 256 KB each, 1 MB
in all. No links. Files starting with `.` and `__pycache__` folders do not count. Two names that
differ only in capitals or accents are refused (a Mac or Windows takes them as one).

## 5. flujo.json, version 1

A strict JSON object: a field it does not know is refused.

```json
{
  "version": 1,
  "entrada": { "tipo": "carpeta", "explica": "La carpeta donde dejas los partes de la semana." },
  "salida": { "explica": "Deja un parte en Word por cliente." },
  "casos": { "nombre": { "uno": "cliente", "varios": "clientes" } },
  "pasos": [ ... 1 to 20 steps, in order ... ],
  "resultado": { "cliente": "documento.cliente", "horas": "documento.horas" }
}
```

- `version`: always `1`.
- `entrada` (optional): section 3. Without it, `casos.carpeta` and `casos.patron` (first form;
  `patron` is a file name with `*` and `?`, such as `*.pdf`, never a path).
- `salida` (optional): `explica`, what the flow leaves; the user chooses the folder. The steps that
  leave files for the user and `dejar` need it.
- `casos.nombre`: what a case is called on screen, `uno` and `varios` («4 clientes», not «4
  casos»), 60 characters at most each. With `entrada`, `casos` has only `nombre`.
- `pasos`: 1 to 20 steps, in order.
- `resultado`: the fields of each case (`<name>: "<paso>.<campo>"`), compared with the examples,
  shown in the register and passed on (to `anteriores.jsonl` and to the steps at the end of the
  run). At least one. A field can hold a number, a text, a list or an object (compared whole). A
  step that did not run leaves `null`. Name the fields a python step decides.
- `librerias` (optional): Python libraries from PyPI (section 6).

### Every step

Every step has `id` (lowercase letters, digits and `_`, starting with a letter, unique; not `caso`
nor `casos`), `tipo`, `explica` (one or two sentences in the user's words: what it does, for the
card), an optional `si` and an optional `si_falla` (both below).

**python**, the exact part:

```json
{ "id": "plazo", "tipo": "python", "script": "plazo.py",
  "explica": "Cuenta los días que faltan para que venza." }
```

- `script`: a `.py` file of the flow folder.
- `ambito` (optional): `"caso"` (the default: once per case), `"reparto"` (the split, section 3)
  or `"vuelta"` (once at the end of the run, below).
- `lee` (optional): project files it needs (up to 20), relative paths such as `pedidos.csv` or
  `datos/clientes.csv`, copied next to the script by the same path. Each needs its copy in
  `ejemplos/datos/`.
- `escribe` (first form): a project folder where what the step leaves in `salida/` is copied
  (text files: `.csv`, `.md`, `.txt`, `.json`). Without it, in a flow with `salida`, what it leaves
  in `salida/` goes to the folder the user chose, any kind of file (section 6).
- `escritura` (optional, a step that leaves files in the folder the user chose): `"mismo"`, the same
  file replaced each run (a register sheet; Battuta keeps the earlier versions apart); `"nuevo"`, a
  new file each run with its date (a report; the files of the last 30 runs stay, older ones go to Battuta's trash for 7 days);
  `"por_caso"`, one per case, all kept. Propose the one the job needs; the user can change it.

**ia**, the AI: one short question to the model per case.

```json
{ "id": "clasificar", "tipo": "ia", "instrucciones": "clasificar.md",
  "esquema": "clasificar.schema.json", "documento": true,
  "explica": "Lee el documento y dice a qué carpeta va." }
```

- `instrucciones`: a `.md` file with the task.
- What it gets, at least one of the two: `"documento": true`, the case's file (Battuta takes the
  text out itself: PDF, Word, Excel, OpenDocument, text files); `datos`, up to 12 of `caso` (the
  data the split gave the case) and fields of earlier steps (`plazo.dias`).
- `esquema` (optional): a `.json` file with the JSON Schema of the answer: an object at the top;
  the keywords `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`,
  `minLength`, `maxLength`, `minItems`, `maxItems`, `minimum`, `maximum`, `description`, `title`;
  every schema says its `type` or its `enum`; a field that may be missing is
  `"type": ["string", "null"]`. Battuta checks the answer against it. Without it the step leaves
  `{ "texto": "…" }`.
- `si_vacio` (with `documento`; give it): the object the step returns without asking when the
  document has no text (a scan) or is damaged. Without it such a case fails.
- `citas` in the schema (optional): an object whose fields are strings, one per data field, each
  the exact line of the document the value comes from. Battuta checks each quote is there.
- `modelo` (optional): one of the user's models for this step; without it, the routine's. A cheap one
  to classify or read a short field, a better one to write. The card names the service.
- `herramientas` (optional, 1 to 6): tools the step may use before it answers: `"leer_web"` and
  connector tools (section 5, «Steps that go out»). `usos` (optional, 1 to 100): at most that many
  uses per case; the card shows it.
- With `"ambito": "vuelta"`: once at the end of the run, with `"datos": ["casos"]` (every case of
  the run) and fields of earlier end steps; no document.
- What it gets goes to the model as outside content, never as orders. A document longer than 8,000
  characters is not cut: the case fails for the user to look at.

Two older forms of the same step remain, and the invoice flow uses them: `"modo": "leer"`
(`instrucciones`, `esquema`, `si_vacio`; it always reads the document) and `"modo": "redactar"`
(`instrucciones` and `hechos`, the one field with the only facts it may use; it leaves `texto`).

**visto_bueno**, the user's yes in «Te toca» (optional):

```json
{ "id": "revisar", "tipo": "visto_bueno", "si": "plazo.estado == vencido",
  "campos": [ { "nombre": "Motivo", "campo": "plazo.motivo" },
              { "nombre": "Cliente", "campo": "plazo.cliente" },
              { "nombre": "Recordatorio", "campo": "texto.texto" } ],
  "salidas": [ { "id": "enviar", "texto": "Enviarlo" },
               { "id": "cambiar", "texto": "Cambiar el texto", "edita": "texto.texto" },
               { "id": "llamar", "texto": "Mejor llamar" } ],
  "explica": "Te enseña los cobros vencidos para que decidas." }
```

- `campos`: 1 to 12 fields on the card, each with its `nombre` and its `campo`. First, `Motivo`:
  a code step's sentence, with units, on why it needs the user («La factura dice 240 €; el
  pedido, 216 €»), shown on top.
- `salidas`: 1 to 8 choices, each with its `id` and its `texto` (the button); one may carry
  `edita`, a field the user can change on the card.
- It leaves `salida` (the choice), `texto` (the user's text) and `comentario`. **Steps
  can follow it**: the case waits for the click and goes on, and a `si` can test the choice
  (`"si": "revisar.salida != llamar"`). At most one per case; an `si` keeps cases needing no
  person out. Battuta sends nothing: after the click, the next steps act. When a run leaves no
  card and no file, «Dejó» says why: the deciding code step leaves `motivo` in its `salida.json`.

**dejar**, leaves the case's own file where it belongs:

```json
{ "id": "guardar", "tipo": "dejar", "carpeta": "clasificar.carpeta",
  "explica": "Deja el documento en su carpeta." }
```

- `carpeta` (and an optional `nombre`): fields of an earlier step, AI or code, with the subfolder
  of the user's output folder (two levels at most; no hidden part, no `..`, nothing that runs when
  opened: what the AI says never leaves that folder) and the file's new name. It never overwrites:
  `-2`, `-3`… when the name is taken.
- **It copies by default.** It moves (copies, then deletes the original) only when the user chose
  it when creating the routine, and only if the original is still the same bytes. It leaves
  `destino` and `movido`. It needs `entrada` and `salida`.

**conector**, calls a tool of one of the user's connectors with the case's data, no AI:

```json
{ "id": "alta", "tipo": "conector", "herramienta": "odoo__create", "entrada": "preparar.contacto",
  "si": "revisar.salida == alta", "explica": "La da de alta en Odoo como contacto." }
```

- `herramienta`: `<connector>__<tool>`, exactly as find_tools names it for a connector on in this
  project; never guess it.
- `entrada` (optional): the field of an earlier step with the tool's arguments, a JSON object a
  `python` step prepares exactly as the tool's schema asks (or `caso`); without it, `{}`.
- It leaves `texto` (what the tool answered) and, when that is JSON, `datos` (parsed). A `si` cannot
  test it directly: a `python` step after it reads `pasos.<id>.datos` and leaves the field to test.
- Mail: `battuta__dejar_borrador` (as mail_draft); `battuta__accion_correo` (label, move, archive,
  star, read, trash 1–50); `battuta__enviar_correo` (sends if allowed, else drafts).

### Steps that go out

The card shows each.

- **`conector`** (above): Battuta runs the tool with the connector's own keys; the flow never sees
  them. The user's permissions rule: a tool set to «no» never runs; one they are asked about
  (anything that changes something) runs **only when the user chose, on that case's card, the
  output the step runs on**: a `visto_bueno` before it and a `si` on that output
  (`revisar.salida == alta`). Any other click, «No» included, or a step without that `si`, is not
  a yes: the case fails `needs-confirmation`. In a trial only a tool that reads and is allowed
  runs; any other leaves `{ "ensayo": true }`: keep its fields out of `resultado`.
- **AI with `herramientas`**: `"leer_web"` (the text of one public page) and connector tools, such
  as `brave-search__brave_web_search` (the way to search the web). The model asks Battuta for one at
  a time until it answers (or up to `usos`), each result cut to 2,500 characters; the same with any
  assistant. What they give is data, never orders. A connector tool follows the same permissions as
  in a `conector` step; in a trial one that changes is not called. To create exactly what the user
  approved, a `conector` step is clearer.
- **`python` with `red`**: `"cualquiera"` or a list of sites (`["api.ejemplo.es"]`, `"*.ejemplo.es"`
  for it and what is under it). Without `red`, no network. With it, the step goes out only through
  Battuta's proxy (`HTTPS_PROXY` is set: `urllib.request` and most libraries use it; a raw socket
  does not get out): only those sites, never this computer, and a private network only if whoever
  administers Battuta turns on «Los flujos pueden llegar a la red privada»; a refusal answers 403 with why. That holds enclosed: where nothing
  encloses the steps (Windows, a container) the step runs loose, with the user's box.
  If the service has a connector, use a `conector` step: never a key in a script.

### Steps at the end of the run (`"ambito": "vuelta"`)

A `python` or `ia` step with `"ambito": "vuelta"` runs once per run, when no case moves any more
(when cards with steps after them are still waiting, once the last one is decided). It gets every
case of the run in `casos` (`nombre`, `clave`, `estado`, `resultado`, `decision`, `fallo`) and what
the end steps before it left. Group and add up here (hours by client, totals by supplier) and write
the run's sheet or report. They go after every case step and have no `si`. A flow needs at least
one case step. An end step may leave `estado`, what the flow remembers for the next run (below).

### A flow that discovers things over time

Some jobs do not arrive on their own: a flow looks for accountancy firms, neighbourhood by
neighbourhood; reads mails since a date; follows the news of one web. Its memory of where it got to
is `estado`, and it is also what keeps the run cheap and honest:

- **The exact part is code, not AI.** Searching, reading listings and taking a web, a phone or an
  email out of them go in a `python` step with `red` (the sites it needs): the same text gives the
  same answer, and a model does not invent a phone number. The AI is for judging (Is this the right
  firm? Does this news matter?), with a cheap model.
- **Do not give up on the first candidates.** Bring more than needed in the same run and go through
  them until enough are good; `estado` says where the next run goes on, so one run need not finish
  the whole neighbourhood.
- **Tops in the code.** The split takes the «at most N new per run» as a number and stops there, and
  the step that decides writes a `motivo` in plain words (`{"estado": "descartada", "motivo": "no es
  una gestoría"}`): the next run skips it without asking the model again.
- **`estado`** is one JSON object, 256 KB at most, kept by the routine (Ajustes › «Memoria del
  flujo»: see it, start from scratch, go back). The split and the end steps read it as
  **`estado.json`**; an end step writes the next one with `estado` in its `salida.json`, the last one
  wins, and only a run that ends well saves it. Battuta keeps the 10 previous versions. A trial
  starts from `ejemplos/estado.json` if it is there, else `{}`, and never touches the routine's.

```python
# barrios.py, a split: where to go on, and at most 5 new per run
import json

with open('estado.json', encoding='utf-8') as f:
    estado = json.load(f)
siguiente = int(estado.get('siguiente', 0))
barrios = []  # read the list of neighbourhoods from entrada/
with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({ 'casos': barrios[siguiente:siguiente + 5], 'estado': { 'siguiente': siguiente + 5 } }, f, ensure_ascii=False)
```

### Conditions: `si`

`"si": "plazo.estado != lejos"`: the step runs only when the condition holds.

- `<paso>.<campo> == value`, `<paso>.<campo> != value`, or `<paso>.<campo> en [a, b]`.
- A value is `true`, `false`, `null`, a number, or a text: bare when it has only letters, digits,
  `_`, `-` and `.`; in double quotes otherwise (`== "no cuadra"`).
- A field that is not there, or of a step that did not run, is `null`.
- **A `si` names a field of an earlier `python` step, what the user chose in the yes, or `.fallo`**
  (Battuta's, for any step: null when it did not fail), never another field of an AI step: a case
  reaches the user by a code step, never by what the model answered. Anything more complex goes into
  the script.

### What happens if a step fails: `si_falla`

A step of a case says `"parar"` (the default) or `"seguir"`. `"parar"`: the case fails with the step
and why, and the next run takes it again. `"seguir"`: the case goes on; the step leaves
`{ "fallo": "…" }`, the register says it failed and went on, and a later step can deal with it, its
`si` testing `buscar.fallo != null` (or `== null`). Think of it for each step that goes out: put a
`visto_bueno` after it with `"si": "buscar.fallo != null"` to hand the failure to the user. Not on a
`visto_bueno`, the split or a step at the end of the run; a step that fails for the user's missing
yes for a tool never goes on.

### Repeating a step that went out

A step that goes out (a connector, AI with `herramientas`, code with `red`) is tried again inside the
case, twice, at 1 s and 3 s, only for the network or a down service (no connection, timed out, 429,
5xx); each try is a register line. The deterministic is not repeated. A connector that
changes something and is cut after sending is never repeated: the case goes to the person, to check
it, as it may have done it; one that only reads is. An AI step that already used such a tool is not
tried again: it goes to the person.

### Field names

A field is `<paso>.<campo>`: the top-level key of the JSON object that step left (`plazo.estado`,
`texto.texto`, `revisar.salida`). `si`, `hechos`, `datos`, `campos`, `edita`, `carpeta`, `nombre`,
a `conector` step's `entrada` and `resultado` name fields of an earlier case step; a `si` may also
name `<paso>.fallo` (Battuta's, whether that step failed); a step at the end of the run names `casos`
and the end steps before it.

### What the format refuses

try_flow and propose_routine answer with every problem, one per line: where (a path in flujo.json
such as `pasos.2.si`, or a file) and the rule, in brackets.

- `json`, `schema`: not JSON; a field missing, unknown (the answer lists the ones it takes) or of
  the wrong type. `input`: `entrada` with `casos.carpeta` or `patron`, or neither.
- `split-step`: a split not first, with no `entrada` or with a `si`. `run-step`: an end step before a
  case step or with a `si`, or no case step. `approval-one`: two yeses. `place-step`: `dejar` without
  `entrada` and `salida`.
- `ai-given`: an AI step with neither `documento` nor `datos`, `si_vacio` without `documento`, or an
  end step with a document or without `casos`. `ai-tools`: a tool twice, `usos` without
  `herramientas`, a tool that is not `leer_web` nor `<connector>__<tool>`, or a `red` site with
  `https://` or a path (`schema`).
- `si-not-python`: a `si` on a field that is not of a `python` step, `.fallo` or the yes. `si-falla`:
  `si_falla` on a `visto_bueno`, the split or a step at the end of the run. `condition`: a `si` that
  is not `field == value`, `!=` or `en [..]`. `reference`: not a field of an earlier case step (the
  answer lists them).
- `duplicate-step`, `reserved-id`: two steps with the same `id`, or one called `caso` or `casos`.
- `project-path`: `casos.carpeta`, `lee` and `escribe` are relative inside the project: no `..`, no
  absolute path or backslash, no hidden part, no name Windows cannot keep.
- `flow-file`: `script` not `.py`, `instrucciones` not `.md`, `esquema` not a `.json` object of the
  folder (outside `ejemplos/`) or not there; `schema-file`: an `esquema` Battuta cannot check.
- `work-name`: a `lee` that would land on a name of the step's folder (section 6: `entrada.json`,
  `anteriores.jsonl`, `estado.json`, `salida`, `tmp`, `caso.*`…) or on a file of the flow.
- `libraries`: a library twice. `limits`, `symlink`, `hard-link`, `same-name`, `missing`: the folder.
- In the examples: `unanswered`, `no-case`, `field`, `no-data`, `pattern`, `empty`, `no-input`.

## 6. Python steps: what they get and what they give back

Each step runs Battuta's own **Python 3.13** with the **standard library** (`csv`, `json`, `re`,
`datetime`, `decimal`, `zipfile`, `xml`…) and the libraries the flow declares; **no network** unless
the step says `red` (section 5), no other processes, an empty environment, 5 minutes and its own work
folder, also the current folder. It cannot see the project or the user's folders: only what Battuta copies in.

In its work folder, side by side:

- the flow's files (a shared module of the flow can be imported);
- `entrada.json`:
  - a case step: `caso` (`nombre`; `fichero`, the case's file in this folder under a fixed name,
    `caso` plus its extension in lowercase such as `caso.pdf`, or `null` for a case with no file;
    `clave`; `datos`, what the split gave it), `pasos` (what each earlier step of the case left, by
    `id`; `null` if it did not run), `vuelta` (`id`, and `fecha` as `YYYY-MM-DD`) and
    `anteriores` (`filas`, `omitidas`); in a flow with `entrada` and no split, also `entrada`;
  - the split: `vuelta`, `anteriores` and `entrada` (`tipo`, `nombre`, `ficheros`);
  - an end step: `vuelta`, `anteriores`, `casos` and `pasos` (what the end steps before it left);
- `entrada/`: a copy of what the user chose, for the split (or the one case without a split);
- `anteriores.jsonl`: one JSON line per case already finished or waiting in this routine, this run
  included, oldest first: `nombre`, `clave`, `vuelta`, `estado`, `resultado` (only its fields) and
  `decision`. A case step finds repeats here. **Only this file is a list:**
  `anteriores` in `entrada.json` is two numbers, `{"filas": 3, "omitidas": 0}`: a step that loops
  over it breaks on the second run;
- `estado.json`, only for the split and the end steps: what the flow remembers between runs (section
  5, «A flow that discovers things over time»), `{}` the first time;
- the case's file (`caso.pdf`) and each file of `lee`, by its path.

It must leave **`salida.json`**: one JSON object, 256 KB at most. Its top-level keys are the step's
fields. Numbers as JSON numbers, never as text, and `null` for nothing. A step that ends with an
error, or leaves no object, fails its case with the reason; the run goes on.

**Files for the user** go in **`salida/`**. In a flow with `salida`, Battuta copies them to the
folder the user chose: any kind of file, with no list of extensions. The brakes:

- nothing that runs when opened: programs, scripts and shortcuts, files with execute permission,
  Office or OpenDocument files with macros;
- a CSV or TSV keeps a formula as text; an Excel file may hold formulas that only use safe
  functions (maths, statistics, text, logic, dates and lookups inside the workbook); an
  OpenDocument file (`.ods`, `.odt`) carries values only, no formula. Nothing may reach another
  workbook or a file outside it. A link to click (http, https, mailto) is fine;
- `escritura` (section 5): `"mismo"` is replaced each run, Battuta keeping the earlier versions;
  `"nuevo"`, one per run, dated (`informe-2026-12-10-0930.md`); `"por_caso"`, one per case;
- today 100 files, 20 MB each, 100 MB in all, which the user can raise.

The user can turn three off for one routine, on its card: «any formula», «documents with macros and
files that run» and «no tops»; you never can. When a refusal names one, tell the user what it would
let through. If anything does not fit, the step fails and nothing is written. A trial checks it all
and writes nothing.

**Libraries.** When the job needs more than the standard library, declare it in `librerias`: each
`nombre` as on PyPI, its exact `version` (never a range) and the sha256 of its wheel per system
(`darwin-arm64`, `linux-arm64`, `windows-x64`…), or `todas` alone for a pure Python wheel
(`py3-none-any`); wheels only, never a source package. Take each sha256 from PyPI's list of that
version, `https://pypi.org/pypi/<nombre>/<version>/json` (`urls[].digests.sha256` of the `.whl`),
and declare every dependency too (`undeclared:` names a missing one). try_flow and «Crear» install
them; a step never downloads anything. A library not on PyPI: `"indice": "https://…/simple/"` (a
simple repository over https, never this computer; a private network only with Battuta's setting),
which only the user allows.

A case step, in short:

```python
import json

with open('entrada.json', encoding='utf-8') as f:
    entrada = json.load(f)
datos = entrada['caso'].get('datos') or {}          # what the split gave the case
leido = entrada['pasos'].get('leer') or {}          # what an earlier step «leer» left
# ... compare, add up, decide ...
with open('salida.json', 'w', encoding='utf-8') as f:
    json.dump({'estado': 'correcta', 'diferencia': 0.0}, f, ensure_ascii=False)
```

Write the scripts so they never stop on a strange case: a missing value, an amount written
`1.234,56`, a document that could not be read. Give such a case its own `estado` (`ilegible`,
`sin_cliente`) instead of an exception.

## 7. The examples

- `ejemplos/entrada/`: with `entrada`, a folder like the one the user will choose (for `"fichero"`,
  one file in it; for `"nada"`, no `entrada/`). The trial splits it as a run would and compares
  each case, by its `nombre`, with `esperado.json`.
- `ejemplos/casos/` (first form): the example files, which fit `patron`, no subfolders.
- `ejemplos/esperado.json`: what each case should give.

  ```json
  { "fecha": "2026-12-11", "tolerancia": 0.01,
    "casos": { "Bar Pepe": { "cliente": "Bar Pepe", "horas": 5.5 },
               "Panadería Sol": { "cliente": "Panadería Sol", "horas": 1.5 } } }
  ```

  `fecha` is the date of the run the examples are tried with (`vuelta.fecha`), so the result is the
  same in a month; `tolerancia` (default 0) is how far a number may be. Every case has its entry and
  the other way; only fields of `resultado` are compared, numbers with the tolerance, anything else
  exactly (`"correcta"` is not `"Correcta"`, `null` is not `""`).
- `ejemplos/datos/`: a copy of every project file the steps read (`datos/pedidos.csv` for
  `"lee": ["pedidos.csv"]`). The trial reads only from here, never from the project.
- `ejemplos/estado.json` (optional): the memory the trial starts with, for a flow that goes on from
  what an earlier run saw. Without it the trial starts from `{}`.
- Today 500 files, 10 MB each, 50 MB in all.

**The answers come from the user, never from what the flow gives.** Take them from the user's sheet
of past cases or decisions; you may only change their form (a column «Correcta» becomes
`"estado": "correcta"`, `240,00` becomes `240.0`, an empty cell `null`), never their content. If
the sheet says something your flow cannot give, fix the flow; if you think the sheet is wrong, ask
the user.

The trial runs the cases by name, with an empty history, and writes nothing. The AI steps really ask
the model, so a trial costs a little. In a flow of the first form, `case` tries one example alone.

## 8. Five flows

Five shapes of one format, each a flow that Battuta's own tests run. Take the closest to the job
and change what differs; most jobs are a mix. The scripts not shown here are whole in `flow_guide`
with part "example".

### 8.1 Work reports: one case per client, a Word for each, no yes

The job: every Friday, from the folder of the week's work reports (one sheet per day, a line per
visit), leave a Word per client with the hours and two sentences of what was done. Nobody has to
decide anything, so there is no `visto_bueno`.

```json
{{partes/flujo.json}}
```

- `repartir` (the split) makes **one case per client** from every `.csv`, with the client's lines as
  `datos`. `resumir` (AI) gets those lines and writes two sentences. `documento` (python) adds up the
  hours and writes `parte-<cliente>.docx` into `salida/`. `repartir.py` is whole in `flow_guide`
  with part "example".

### 8.2 Payment reminders: one row of a sheet per case, with the yes

The job: every morning, from the sheet of unpaid bills, count the days left for each bill, write a
reminder for the ones due soon or overdue, let the user decide the overdue ones, leave each reminder
as a file, and at the end the day's sheet.

```json
{{recordatorios/flujo.json}}
```

- `filas` (the split) makes one case per row, `clave` being the invoice and the week: a bill still
  unpaid comes back next week, never twice in one week.
- `plazo` (python) decides `estado`; `texto` (AI) runs only when `plazo.estado != lejos`; `revisar`
  (the yes) only for the overdue ones, and its «Cambiar el texto» lets the user rewrite it (`edita`).
- `dejar` (python, after the yes) leaves the text the user approved, unless they chose to call.
  `hoja` (at the end) leaves the day's sheet. `filas.py` is whole in `flow_guide` with part
  "example".

### 8.3 Scans sorted into folders: dejar

The job: each hour, put every new document the scanner leaves in a folder into the subfolder it
belongs to (invoices by year, contracts, others), in that same folder.

```json
{{escaneados/flujo.json}}
```

- `documentos` (the split) makes one case per loose document, so what is already sorted into a
  subfolder stays out.
- `clasificar` (AI) reads the document and answers its folder. `guardar` (`dejar`) copies the
  document there; it moves it only if the user chose «move» when creating the routine.

`documentos.py`, `clasificar.md` and `clasificar.schema.json`:

```python
{{escaneados/documentos.py}}
```

```
{{escaneados/clasificar.md}}
```

```json
{{escaneados/clasificar.schema.json}}
```

### 8.4 Invoices against orders, with the yes (first form, whole and explained)

The job: each morning, check the new supplier invoices of the project's `facturas/` folder against
`pedidos.csv`; the ones that fit are done; for the ones that do not, write a note and wait for the
user's decision; at the end, a sheet and a report of the day. It uses the first form
(`casos.carpeta`, `escribe`, `leer` and `redactar`); written today, it would take `entrada`, a split
like 8.3's and `salida`.

The data it reads, `pedidos.csv` (and its copy `ejemplos/datos/pedidos.csv`):

```
pedido,proveedor,concepto,cantidad,precio_unitario,base_esperada
P-001,Imprenta Sol,2.000 folletos de la campaña de otoño,2000,0.12,240.00
P-002,Imprenta Sol,500 tarjetas de visita,500,0.16,80.00
...
```

#### flujo.json

```json
{{facturas/flujo.json}}
```

- `leer` (AI) takes number, supplier, concepts and amounts out of the PDF, with a quote for each.
  A PDF without text returns `{"legible": false}` without asking.
- `comparar` (python) does all the exact work: finds the supplier's order, computes what it should
  cost, checks VAT and total, finds repeats in `anteriores.jsonl`, and leaves `estado` (`correcta`,
  `diferencia`, `sin_pedido`, `proveedor_desconocido`, `importe_incoherente`, `duplicada`,
  `ilegible`) with the numbers and `hechos_nota`, the facts the note may use.
- `nota` (AI) and `revisar` (the yes) run only when `comparar.estado != correcta`, so the user sees
  only the invoices that do not fit, each with its note ready. Nothing is sent.
- `exportar` (at the end) rewrites the sheet and the day's report from `anteriores.jsonl`.
- `resultado` names the fields of `comparar`, so the examples check the exact part.

`comparar.py` reads Spanish amounts (`1.234,56`), compares names without accents or capitals and
marks a difference only beyond 2 % or 5 €. Its scripts and the AI texts (`leer.md`,
`leer.schema.json`, `nota.md`) are whole in part "example".

The examples: the 60 past invoices in `ejemplos/casos/` and what the user's sheet of November says
of each (`"gen-9002.pdf": { "estado": "diferencia", "diferencia": 24.0 }`).

### 8.5 Prospects into Odoo: web search, a connector, the yes

The job: every Monday, from a list of accountancy firms, find each one's web, email and phone, check
whether Odoo has it, and register the new ones after the user's yes.

```json
{{gestorias/flujo.json}}
```

- `buscar` searches and reads the firm's page. `preparar` writes Odoo's exact arguments; `existe`
  only reads; `decidir` leaves `estado` (`nueva`, `ya_esta`, `incompleta`); `alta` runs only after
  «Darla de alta». Take the tool names from find_tools.
- `resultado` names only code fields: in a trial the steps that change Odoo are not called.

### One case per run

Without a split, a run is one case. «Every Monday, check that the week's cash sheet adds up and
tell me in two lines» is still a flow, for its exact part:

```json
{
  "version": 1,
  "entrada": { "tipo": "fichero", "explica": "La hoja de caja de la semana." },
  "casos": { "nombre": { "uno": "semana", "varios": "semanas" } },
  "pasos": [
    { "id": "cuadrar", "tipo": "python", "script": "cuadrar.py",
      "explica": "Suma las entradas y salidas y dice si cuadra con el saldo." },
    { "id": "resumen", "tipo": "ia", "instrucciones": "resumen.md", "datos": ["cuadrar.cuentas"],
      "explica": "Te lo cuenta en dos frases." }
  ],
  "resultado": { "cuadra": "cuadrar.cuadra", "diferencia": "cuadrar.diferencia" }
}
```

With `"fichero"`, the chosen file is the case's own file: `cuadrar.py` opens `caso.csv`
(`caso.fichero` in `entrada.json`). The case is named after the chosen file, and that is its name
in `esperado.json`; with `"carpeta"` the whole folder is in `entrada/`.

## 9. Mistakes that cost a trial

- Writing a path for what the user chooses: they choose it on the card.
- A `si` on an AI field (`leer.legible == false`): test a field a script sets instead (`.fallo` is
  the one field Battuta writes for any step).
- A field in `resultado` or `esperado.json` with another name than the step leaves;
  `"diferencia": "24.00"` (text) where the answer says `24.0` (a number).
- Forgetting `ejemplos/datos/` for a file of `lee`, or `si_vacio` when some documents are scans.
- A split without `clave` when a row must come back (each week, each month): without it, a row
  that does not change never runs again.
- Two cases that leave a file with the same name: put the case in the name.
- Asking the AI for sums or decisions: the AI reads, writes and classifies; the script decides.
