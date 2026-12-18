# Designing a flow: the steps first, in a few lines

Read this part only while you design. Write **only** `flujo.json` in `.battuta-project/flujos/<name>/`
—with `version: 1`, `casos.nombre`, the steps and `resultado`, but no scripts, instructions or
examples— and answer the user with what the steps do. The drawing beside the chat shows them; the files you have not written yet show as «por escribir». Ask if the
design suits them. On their «sí» or «constrúyelo», read the whole guide, write the code, try it with
try_flow and propose it with propose_routine. A change they ask for in the chat is one edit of
`flujo.json` and one sentence back: never redo the design to change one step.

```json
{
  "version": 1,
  "casos": { "nombre": { "uno": "cliente", "varios": "clientes" } },
  "pasos": [ ... ],
  "resultado": { "horas": "documento_cliente.horas" }
}
```

## The steps

`pasos`, in order, 1 to 20. Each one: `id` (lowercase letters, digits and `_`), `tipo`, `explica`
(one or two sentences in the user's words) and, if it matters, `si` and `si_falla`.

- `"tipo": "python"`: the exact part (`script`: a `.py` file, written when building). `"ambito":
  "reparto"` is the split, first and once per run; `"ambito": "vuelta"` runs once at the end.
- `"tipo": "ia"`: `instrucciones` (a `.md`, written when building). `documento: true` reads the
  case's document; `datos` (up to 12 fields of earlier steps, or `caso`, the case's data); an
  optional `esquema` (a `.json`) for a checked JSON answer; `modelo` (below).
- `"tipo": "visto_bueno"`: the user's yes in «Te toca». At most one per case, with `campos` (what
  they see, first a `Motivo` sentence on why it needs them) and `salidas` (the buttons). Each button is a **branch**: the steps after it run with a
  `si` on the choice, such as `"si": "revisar.salida == enviar"`. A step with no `si` runs after any
  click, «No» included.
- `"tipo": "dejar"`: leaves the case's own file in a folder an earlier step names.
- `"tipo": "conector"`: one of the user's connector tools, without AI.

## `si`: when a step runs

`"si": "comparar.estado != correcta"`: `==`, `!=` or `en [a, b]`. A field missing, or of a step that
did not run, is `null`. It names a field of an earlier `python` step, `.fallo` (Battuta's) or what
the user chose in the yes — never a field an AI step answered.

## `si_falla`: what happens when it fails

- Without it (`"parar"`), the case stops and the next run takes it again. Fine for something that
  usually works and is safe to repeat.
- `"si_falla": "seguir"` (a `python`, `ia`, `conector` or `dejar` step): the case goes on; the step
  leaves `{ "fallo": "…" }` and a later step can deal with it. Put one: a `visto_bueno` with
  `"si": "buscar.fallo != null"` to hand it to the user, or a code step that tries another way.
  A `si` after it tests `.fallo`: `"si": "buscar.fallo != null"` or `"== null"`.
- Not on a `visto_bueno`, the split, or the steps at the end of the run.
- A connector that changes something and gets no answer is never tried again: the case goes to the
  person, to check the connector. The same with an AI step that already used a tool that changes
  something. A tool that needed the user's yes and had none stops the case too.

## `modelo`: one per AI step when it pays

`"modelo"` on an `ia` step takes one of the user's models. A small, cheap one classifies or reads a
short field; a better one writes what the user will read. Without it, the routine's.

## Words the user reads

The user may work in an office and never write code. Use Battuta's words, in their language (in
Spanish, in brackets): a flow (flujo), a run (ejecución, never «vuelta»), a case, and a step that is
AI, automatic (automático, not «código») or their decision (tu decisión, not «visto bueno» or
«clic»). Every `explica` is one plain sentence about the result, without field names, file names or
step ids; the same when you tell them when a step runs: «solo si la factura no cuadra», not
«si comparar.estado no es correcta».

## What not to do while designing

No code, no `try_flow`, no `propose_routine`, no examples. No reading the whole guide: this part is
enough. The whole format, the scripts and the examples are in `flow_guide` part "guide" when you
build it.
