# Especificación de las piezas

Qué es cada pieza del esquema, cuándo se usa, cómo se llama y cómo se ve, con la precisión necesaria
para construirla sin preguntar. Las piezas viven en `web/src/design/`, un fichero por pieza detrás
de la fachada `web/src/design/primitives.tsx`; su CSS, en `web/src/design/tokens.css`, solo con
variables de la escala; y cada una se enseña en `#/design` en los tres estilos, en claro y en
oscuro. Los principios que deben cumplir están en [principles.md](principles.md).

Reglas comunes a todas las piezas:

- **Su ficha en `#/design`.** Cada pieza nueva se enseña en una ficha propia, en un fichero de la
  galería: `web/src/design/Design<Pieza>.tsx` (como `DesignScale.tsx`), que `DesignScreen.tsx`
  monta en una línea. `DesignScreen.tsx` no pasa de 600 líneas; una muestra grande se saca a su
  fichero de galería antes de crecer. El freno reconoce como galería cualquier `Design*.tsx` de la
  carpeta, y exige que cada componente que exporta la fachada salga en ella.
- **Sus clases viejas en el freno.** El cambio que trae una pieza pasa sus clases viejas de
  `PENDING` a `OLD_CLASSES` con un tipo propio (y lo añade a `KINDS` y a su pista, `HINTS`), todas
  las de la familia a la vez, y escribe su base con `npm run check:design -- --adopt <tipo>`: un
  tipo se adopta una sola vez y `--adopt` nunca sube un número (CONTRIBUTING, «Esquema de diseño»).
- **Nombres.** Componente en `PascalCase`; clases `ds-<pieza>`, `ds-<pieza>-<parte>`,
  `ds-<pieza>--<variante>`; estado con `is-<estado>` o con el atributo ARIA que ya lo dice
  (`aria-pressed`, `aria-selected`, `aria-disabled`, `aria-busy`), que es lo que lee el CSS.
- **Prop `class`.** Todas aceptan `class?: string`, añadida al final, para que una pantalla la
  encuentre (pruebas) o le dé un hueco (margen, `flex`). Nunca para cambiar tamaño, color o radio:
  eso es otra variante de la pieza, o una propuesta (CONTRIBUTING, «Esquema de diseño»).
- **Foco.** `outline: 2px solid var(--brand-accent); outline-offset: 2px` con `:focus-visible`;
  nunca `outline: none` sin esa marca.
- **Deshabilitado.** Lo que se puede explicar va con `aria-disabled="true"` y su motivo en el
  tooltip (`offReason` en los botones): conserva el foco. `disabled` solo para lo que no tiene nada
  que decir. Aspecto: texto `--s-muted`, fondo `--s-soft`, cursor `not-allowed`; sin opacidad.
- **Hover.** Fondo `--s-hover` sobre lo transparente; en lo de color, el color mezclado con un 12 %
  de `--brand-ink` (`color-mix`), como hoy `ds-btn--primary`. Con `prefers-reduced-motion`, sin
  transición.
- **Móvil.** Por debajo de 900 px (`NARROW_QUERY` de `web/src/design/layout.ts`) y con
  `pointer: coarse`, los controles principales miden `--s-control-touch` (44 px) de alto.

## 1. La escala

Todo valor de tamaño, radio y ancho sale de aquí (`web/src/design/tokens.css`, capa 2, y la ficha
«Escala» de `#/design`). Lo que no está aquí no se usa; si falta algo, se propone (CONTRIBUTING).

### Letra

| Variable | Tamaño | Para |
|---|---|---|
| `--s-text-label` | 11 px | Nombre de un grupo en versalitas (peso 600, `letter-spacing: .04em`, mayúsculas), texto de `StatusBadge` y `TypeLabel`, teclas (`kbd`), contadores dentro de una pestaña. |
| `--s-text-meta` | 12 px | Datos grises en `--s-muted`: hora, ruta, proyecto («tienda · …»), ayuda bajo un campo, pie de una tarjeta, tooltip. |
| `--s-text-ui` | 13 px | Toda la interfaz: nombres de fila, botones (también los pequeños), menús, campos, pestañas, avisos, texto de una hoja de interfaz. |
| `--s-text-heading` | 15 px | Título dentro de una pantalla: de una hoja (`Sheet`), de un diálogo, de un detalle (`DetailHeader`) y de una barra de una línea (el lector, la cabecera de una sesión). |
| `--s-text-col-title` | 16 px | Título de una columna de lista (su `h1`) y de un panel vacío (`EmptyPane`). |
| `--s-text-page-title` | 22 px | Título de una página (su `h1`) y una cifra grande (las de Uso). |
| `--s-text-doc` | 14,5 px | Texto largo con la letra de la interfaz: las respuestas del chat (y sus burbujas y los mensajes entre sesiones), cuerpo de un correo, el brief y los criterios de una tarea. Con la clase `.ds-prose` (letra de la interfaz, `--s-text-doc`, `--s-lh-doc`, medida `--s-measure-doc`), nunca con `ReadingBody`, que es la letra de lectura de un documento. |
| `--s-text-reading` | 16,5 px | Un documento en hoja de lectura, con la letra de lectura del estilo (`PaperSheet`). |
| `--s-text-touch-field` | 16 px | Solo el texto de un campo en pantalla táctil (`@media (pointer: coarse)`): por debajo de 16 px, Safari en iOS amplía la página al escribir. |

**El texto del chat (decidido).** Las respuestas del chat, las burbujas de lo que escribe la persona
y los mensajes entre sesiones van a `--s-text-doc` (14,5 px) con `--s-lh-doc`: es texto de leer.
Hoy van a 13,5 (la letra base del `body`). Lo de alrededor sigue en la interfaz: los datos de cada
turno (modelo, coste, «Copiar») a `--s-text-meta`, los bloques de código en su letra de máquina a
`--s-text-meta`, y la caja de escribir a `--s-text-ui`.

**Los títulos dentro de `.ds-prose` (decidido).** Un título dentro de una respuesta del chat, del
cuerpo de un correo o del brief de una tarea es parte del texto, no de la pantalla: nunca pasa del
título de una columna, y queda siempre por debajo del de la página (22). Sin regla, el navegador
pinta un `h1` al doble de la letra (29 px).

| Título | Tamaño | Peso |
|---|---|---|
| `h1` | `--s-text-col-title` (16 px) | 600 |
| `h2` | `--s-text-heading` (15 px) | 600 |
| `h3` a `h6` | `--s-text-doc` (14,5 px), el del texto | 600 |

Todos con `--s-lh-title`, `letter-spacing` normal, 1,2 em de margen arriba y 0,4 em abajo, y sin
margen arriba si es lo primero del texto. La regla va una vez en `tokens.css`, bajo `.ds-prose`, y
la siguen las tres: las reglas propias de títulos del brief (`.bt-task-md`) salen. Un título
plegado en un mensaje entre sesiones sigue a la letra del texto, como hoy.

Pesos: 400 el texto, 500 los controles y los nombres de fila, 600 los títulos. Ningún otro.
Interlineado: `--s-lh-ui` (1,55) en la interfaz, `--s-lh-title` (1,25) en los títulos de 15 px o
más.

Salen de la escala, y desaparecen en el último PR: `--s-text-group` (11,5; pasa a
`--s-text-label`), `--s-text-title` (20; pasa a `--s-text-page-title` en una página o a
`--s-text-col-title` en una columna), `--s-text-title-lg` (es `--s-text-page-title`) y
`--s-text-bar-title` (es `--s-text-heading`).

### Radios

| Variable | Valor | Warm · Corp · Terra | Para |
|---|---|---|---|
| `--s-radius-sm` | `--brand-radius` × 0,6 | 6 · 4,8 · 7,2 px | Lo que va dentro de otra cosa: fila de lista, opción de menú, botón dentro de `SegmentedControl`, pestaña de trabajo, tooltip, código en línea, tecla. |
| `--s-radius-md` | `--brand-radius` × 0,8 | 8 · 6,4 · 9,6 px | Un control suelto: botón, botón de icono, campo, desplegable, `SegmentedControl` (fuera), menú y panel flotante, `Banner`. |
| `--s-radius-lg` | `--brand-radius` + 4 px | 14 · 12 · 16 px | Una superficie: hoja (con sombra o plana), tarjeta (también las del chat), tabla en su hoja, diálogo, el marco de la pantalla, la hoja de lectura. |
| `--s-radius-round` | 999 px | — | Píldoras (`StatusBadge`, `FilterChip`), avatares, puntos. |
| `0` | — | — | Lo que va pegado a una barra o al borde de la pantalla: las pestañas que se cierran (`ClosableTabs`) y el borde del panel lateral (`OverlayDrawer`). |

**El radio de las superficies (decidido).** Todo lo que es papel va a `--s-radius-lg`, el radio
base más 4: el marco y la hoja de lectura, que ya van así, y las hojas (con sombra o planas,
`.ds-sheet--flat`, como los paneles de Proyecto), las tarjetas (también las del chat:
`InlineAskCard` y `DeliverableCard`), las tablas en su hoja y los diálogos, que hoy van a
`--brand-radius` (10 en Warm) y pasan a 14 (12 en Corp, 16 en Terra). Una tarjeta dentro de una hoja
lleva el mismo radio que la hoja: es papel sobre papel, no un control. Lo que va pegado a una barra o
al borde de la pantalla no lleva radio.

`--s-sheet-radius` pasa a ser `--s-radius-lg` y `--s-indicator-radius`, `--s-radius-md`; los dos
nombres desaparecen en el último PR.

### Anchos y márgenes

| Variable | Valor | Para |
|---|---|---|
| `--s-page-wide` | 1120 px | Página ancha: tablas y tarjetas (Tareas, Proyectos, Uso, Proyecto) y Ajustes y Estado, con su menú de grupos dentro (2.1). |
| `--s-page-narrow` | 760 px | Página estrecha: lo que se lee de arriba abajo (Buscar, Nueva sesión, la página de una tarea). |
| `--s-page-aside` | 260 px | Columna lateral de una página (`Page` con `aside`, 2.1.1): la de una tarea, y la de Proyecto si sus tarjetas caben. La trae el PR de la página de una tarea. |
| `--s-inbox-w` | 320 px | Columna de lista (Bandeja, Sesiones, Correo, Entregables, Automatizar). |
| `--s-nav-col-w` | 216 px | Columna de navegación de una lista con detalle (`MasterDetail`, variante «nav»): las carpetas y las etiquetas de Correo. El mismo número que `--s-rail-expanded`, con nombre propio por su papel. |
| `--s-chat-measure` | 720 px | Columna del chat. |
| `--s-measure` | 72 caracteres | Columna de un documento en hoja de lectura. |
| `--s-measure-doc` | 740 px | Texto largo de interfaz (`.ds-prose`). |
| `--s-dialog-w` | 480 px | Diálogo. |
| `--s-dialog-wide` | 640 px | Diálogo con una lista o un árbol dentro (elegir carpeta, la paleta). |
| `--s-field-label-w` | 150 px | Columna de la etiqueta de un `Field layout="row"` (3.2). La trae el PR que monta esa variante. |
| `--s-page-pad-top` | 28 px | Margen de arriba de una página. |
| `--s-page-pad-bottom` | 48 px | Margen de abajo de una página. |
| `--s-desk-pad` | 16 a 40 px (`clamp`) | Margen a los lados de una página y alrededor de una hoja sobre la mesa. |
| `--s-page-gap` | 18 px | Separación entre los bloques de una página. |

### Colores nuevos

| Variable | Valor | Para |
|---|---|---|
| `--s-field-border` | `--brand-ink` al 48 % sobre `--brand-surface` | Borde de un campo: 3:1 sobre la hoja en los tres estilos, en claro y en oscuro. `--s-border-strong` (1,6:1) no llega. |
| `--s-control-touch` | 44 px | Alto de un control principal en pantalla táctil. |
| `--s-scrim` | En claro `rgba(18, 22, 30, .38)`; en oscuro `rgba(0, 0, 0, .6)` | El velo detrás de un diálogo: los dos valores de hoy (`--overlay`). Oscurece en los dos temas; un velo hecho con `--brand-ink` aclararía la pantalla en oscuro. |
| `--s-shadow-dialog` | En claro `0 18px 50px rgba(18, 22, 30, .14)`; en oscuro `0 18px 50px rgba(0, 0, 0, .5)` | La sombra de un diálogo: la de hoy (`.modal` con `--shadow`). |

Y en Terra, `--brand-canvas` pasa de `#f8f4f0` a `#f5efe9`: la mesa se separa de la hoja como en
Warm (1,12:1 frente a 1,08) y el texto gris sigue a 4,87:1 sobre ella.

## 2. Los tres tipos de pantalla

### 2.1 `Page` (nueva): una página

**Qué es.** Una pantalla entera de contenido propio, sin lista al lado: título, acciones, unas
herramientas (búsqueda, filtros, vistas) y bloques en hojas sobre la mesa.

**Cuándo.** Tareas, Proyectos, Uso, Buscar, Ajustes y Estado, Nueva sesión, Proyecto. **Cuándo no.**
Si hay una lista y el detalle de lo elegido, es `MasterDetail`. Un formulario que se abre dentro
del detalle de otra pantalla (Nueva rutina y el editor de recetas, en Automatizar) no es una
página: es un detalle (`DetailHeader` y hojas).

**Base.** Ninguna pieza hoy: se toma el aspecto de `bt-search-page` y `bt-page-head`
(`web/src/screens/search-usage.css`) y se le dan la mesa, los anchos y el título de la escala.

**Props.**

```ts
interface PageProps {
  title: ComponentChildren;          // el h1 de la pantalla
  subtitle?: ComponentChildren;      // una línea bajo el título, dato gris («9 abiertas»)
  leading?: ComponentChildren;       // antes del título: el avatar de un proyecto (Proyecto)
  actions?: ComponentChildren;       // a la derecha del título: como mucho un Button primary
  views?: PageTabsProps<string>;     // vistas de la página, pestañas subrayadas bajo la cabecera (Proyecto)
  tools?: ComponentChildren;         // fila bajo la cabecera: búsqueda, filtros, SegmentedControl
  width?: 'wide' | 'narrow';         // 'wide' por defecto
  body?: 'flow' | 'fill';            // 'flow' por defecto; 'fill' para una herramienta que ocupa todo (Ficheros, Terminal en Proyecto)
  class?: string;
  children?: ComponentChildren;      // los bloques: Sheet, GroupHeading, Banner, EmptyNotice
}
```

**DOM y CSS.**

```html
<div class="ds-page ds-page--wide">            <!-- la mesa: background var(--s-desk); min-height: 100% -->
  <div class="ds-page-inner">                  <!-- max-width: var(--s-page-wide | --s-page-narrow); margin: 0 auto;
                                                    padding: var(--s-page-pad-top) var(--s-desk-pad) var(--s-page-pad-bottom);
                                                    display: flex; flex-direction: column; gap: var(--s-page-gap) -->
    <header class="ds-page-head">              <!-- flex; align-items: flex-end; justify-content: space-between; gap: 12px 16px; flex-wrap: wrap -->
      <div class="ds-page-leading">…</div>
      <div class="ds-page-titles">             <!-- flex: 1 1 260px; min-width: 0 -->
        <h1 class="ds-page-title">…</h1>       <!-- --s-text-page-title; 600; --s-lh-title; margin 0; overflow-wrap: anywhere -->
        <p class="ds-page-sub">…</p>           <!-- --s-text-meta; --s-muted; margin: 4px 0 0 -->
      </div>
      <div class="ds-page-actions">…</div>     <!-- flex; gap 8px; flex: none -->
    </header>
    <nav class="ds-page-views">PageTabs</nav>
    <div class="ds-page-tools">…</div>         <!-- flex; flex-wrap: wrap; gap: 8px; align-items: center -->
    <div class="ds-page-body">…</div>          <!-- flex column; gap: var(--s-page-gap) -->
  </div>
</div>
```

- `ds-page` sustituye al relleno de `.screen`: la regla de `web/src/shell/shell.css` que quita el
  relleno a `.bt-projects-page`, `.bt-search-page`… se cambia por `> .ds-page`.
- **Fila de herramientas.** Un buscador ocupa `flex: 1 1 260px`; un `SegmentedControl` o un
  botón, `flex: none`: nunca se encogen ni parten por dentro; si no caben, bajan enteros a la línea
  siguiente, alineados a la izquierda, con 8 px entre líneas. Así quedan los filtros de Buscar a
  760 px: dos líneas ordenadas (los tres filtros y, debajo, los tipos). En el teléfono, un
  `SegmentedControl` de cuatro o más opciones pasa a `Select` a todo el ancho (3.3).
- **`body="fill"`.** `.ds-page-inner` pierde `max-width` y el margen de abajo y el cuerpo ocupa
  el alto que queda (`flex: 1; min-height: 0`): la cabecera y las vistas siguen arriba.
- **Un bloque más ancho que la página: solo el tablero de Tareas.** El tablero tiene cinco columnas
  de 210 px como mínimo con 12 de hueco: necesita 1098 px, y dentro de `wide` hay 1040 (1120 menos
  los márgenes). Es el único bloque que puede salir del tope: mide lo que piden sus columnas
  (`width: min(1098px, 100cqw - 2 * var(--s-desk-pad))`, con `.ds-page` como contenedor,
  `container-type: inline-size`) y se centra bajo la cabecera (`position: relative; left: 50%;
  transform: translateX(-50%)`), que sigue en 1120; las columnas crecen con `1fr` si sobra sitio.
  Donde no caben ni así (a 1280 con la barra lateral abierta, como hoy), el tablero se desplaza de
  lado dentro de su hoja, como hace hoy. Columnas y hueco no cambian (210 y 12): más estrechas, los
  títulos de las tarjetas se parten en dos líneas. El 1098 es una variable local de
  `web/src/screens/task-board.css`, sacada de sus columnas (`--tk-board-min: calc(5 * 210px + 4 *
  12px)`), no de la escala. La tabla, la fila de herramientas y todo lo demás de Tareas siguen
  dentro de 1120. Otro bloque que lo necesite es una propuesta (CONTRIBUTING, «Esquema de diseño»).
- **Ajustes y Estado: página ancha, con su menú de grupos dentro.** Ajustes lleva a la izquierda
  su menú de grupos (210 px, contenido propio de la pantalla, no un `aside` de `Page`) y a la
  derecha la sección elegida, con el nombre del grupo en el título y las secciones del grupo en
  pestañas (`PageTabs`, el primer hijo de la columna `.st-body`); un grupo con una sola sección
  visible no pinta barra. Con `narrow` (760), la sección bajaba de 768 px (los de hoy, a 1280) a
  471: Ajustes › Correo pasaba de campos de 340 a 192, el catálogo de Conectores de tres columnas a
  una y Copia de seguridad partía un botón. Por eso es `wide` (1120): a 1280, con la barra lateral
  abierta, la sección mide unos 750, como hoy; en pantallas más anchas crece hasta unos 890. No hace
  falta pieza nueva. Por debajo de 900 px, el menú se esconde y sale el selector de grupos, con las
  pestañas del grupo debajo, dentro de la columna. Estado es una sección de la misma pantalla y va
  igual.

**Estados.** Sin estados propios. Cargando: el cuerpo enseña lo que ya tiene; nada de esqueletos
que muevan la página (principio 13).

**Móvil (< 900 px).** Márgenes 16 px a los lados, 16 arriba, 32 abajo; el título sigue a 22. Las
acciones bajan bajo el título si no caben. En la fila de herramientas, cada `Field` ocupa toda la
línea (`flex: 1 1 100%`): uno por línea. Así cabe «Todos los proyectos» en los filtros de Tareas.

**Accesibilidad.** Un `h1` (el título). Las vistas son un `PageTabs` con su nombre
(`aria-label`). La página no es un landmark: el `main` ya lo es.

**Sustituye.** Las clases `page`, `screen-head`, `screen-title`, `bt-page-head`,
`bt-page-head-text` y los anchos `max-width` de cada página (`.page.search`, `.status-page`,
`bt-tasks-page`, `bt-projects-page`, `bt-usage-page`…). El cambio que trae `Page` mueve `page`,
`screen-head` y `screen-title` de `PENDING` a `OLD_CLASSES` en `scripts/check-design.ts` con el tipo
`page`, y su base con `--adopt page`.

**En `#/design`.** Una `Page` de verdad (con título, subtítulo, acciones, herramientas y dos hojas)
dentro de un marco de altura fija (unos 420 px, con su propio desplazamiento), para que se vean la
mesa, el ancho centrado y los márgenes sin que la página de muestra ocupe toda la galería. Un
`SegmentedControl` en la ficha cambia entre `wide` y `narrow`.

#### 2.1.1 `Page` con columna lateral y vuelta atrás (`aside`, `back`)

**Qué es.** Una página con una columna estrecha fija a la derecha (acciones y datos de lo que la
página enseña) junto a la columna principal, y un enlace para volver a la lista de la que se viene.
Es una variante de `Page`, no una pieza aparte: la pantalla de un proyecto ya tiene esa forma
(`bt-project-grid`, con `bt-project-col-side`) y la usará, con una condición (abajo).

**Cuándo.** La página de una tarea (2.7) y Proyecto (en su paso de la migración, si sus tarjetas
caben). **Cuándo no.** Si
la columna de la derecha es el detalle de algo elegido en una lista, es `MasterDetail`; si son solo
filtros, van en `tools`.

**Props nuevas de `Page`.**

```ts
interface PageAside {
  label: string;                      // nombre de la columna para el lector de pantalla (aria-label del <aside>)
  actions?: ComponentChildren;        // primera fila de la columna: la acción principal y las demás
  children: ComponentChildren;        // el resto: hojas (Sheet) con los datos, el historial corto…
  phone?: 'fold' | 'after';           // en el teléfono: 'fold' (por defecto) plegada bajo la cabecera; 'after', debajo del cuerpo
  foldLabel?: string;                 // el texto del botón que la despliega en el teléfono («Datos»); obligatorio con 'fold'
}
interface PageBack {
  label: string;                      // «Tareas»: se lee «‹ Tareas»
  href: string;                       // la dirección de la lista (`#/tasks`): enlace de verdad, se abre en otra pestaña
  onClick?: (e: MouseEvent) => void;  // para volver por el historial cuando se vino de la lista (closeTask)
}
// En PageProps: aside?: PageAside; back?: PageBack;
```

**DOM y CSS.**

```html
<div class="ds-page ds-page--narrow ds-page--aside">
  <div class="ds-page-inner">                 <!-- max-width: calc(var(--s-page-<width>) + var(--s-page-gap) + var(--s-page-aside)) -->
    <a class="ds-page-back" href="#/tasks">‹ Tareas</a>   <!-- encima del título: el aspecto de Button variant="link" size="sm", con chevron-left de 14 px -->
    <header class="ds-page-head">…</header>
    <div class="ds-page-columns">             <!-- grid; grid-template-columns: minmax(0, 1fr) var(--s-page-aside);
                                                   grid-template-areas: "body aside"; gap: var(--s-page-gap); align-items: start -->
      <aside class="ds-page-aside" aria-label="…"> <!-- va antes que el cuerpo en el DOM; la rejilla la pone a la derecha.
                                                   position: sticky; top: var(--s-page-pad-top);
                                                   max-height: calc(100dvh - var(--s-topbar-h) - 2 * var(--s-page-pad-top));
                                                   overflow-y: auto; flex column; gap: 12px -->
        <div class="ds-page-aside-actions">…</div>  <!-- flex column; gap 8px; la acción principal a todo el ancho -->
        …
      </aside>
      <div class="ds-page-body">…</div>
    </div>
  </div>
</div>
```

- **El ancho.** Con `aside`, `width` es el de la columna principal y la lateral se suma:
  `narrow` (760 + 18 + 260 = 1038 px como mucho) para la tarea, cuyo brief se lee de arriba abajo;
  `wide` para Proyecto, con tarjetas. La cabecera ocupa las dos columnas.
- **La lateral va antes que el cuerpo en el DOM.** La rejilla la coloca a la derecha en
  escritorio con `grid-template-areas: "body aside"`, pero el orden del documento es el de la
  lateral y después el cuerpo. Es lo que hace que en el teléfono se lea y se tabule primero lo que
  se ve primero —la acción, «Datos» y su contenido—; en escritorio el orden sigue teniendo sentido
  y la lateral es una región con nombre (`<aside>`) que se puede saltar.
- **Proyecto, con condición.** Su columna lateral pasa de un tercio del ancho (hoy
  `minmax(260px, 1fr)` frente a `2fr`, unos 360 px a 1120) a 260 px **si sus tarjetas caben** en
  260 (Últimos entregables, Conectores, Recetas y rutinas, Versiones; en español y en inglés, sin
  partir un botón ni recortar un nombre). **Si no caben, Proyecto se queda con su ancho de hoy** (un
  tercio): usa `Page` sin `aside` y conserva su rejilla de dos columnas dentro del cuerpo. Lo decide
  la revisión del PR de Proyecto (paso 12) con sus capturas, sin volver a la persona.
- **Una variable nueva: `--s-page-aside` (260 px)**, el ancho de la columna lateral, el mismo en
  todas las skins. La trae, con su ficha en `#/design`, el PR que monta esta variante.
- **La columna sigue a la vista** al bajar por la página (`sticky`); si es más alta que la ventana,
  baja con su propio desplazamiento.

**Móvil (< 900 px).** Una sola columna. Con `phone="fold"`: bajo la cabecera, una fila con
`actions` y un botón `foldLabel` («Datos») con `chevron-down` (`Button size="sm"`,
`aria-expanded`, `aria-controls` hacia el contenido); al pulsarlo, el contenido de la columna se
despliega ahí mismo, antes del cuerpo; plegado por defecto, sin recordarlo. Con `phone="after"`, la
columna entera va debajo del cuerpo, sin plegar. `back` sigue encima del título.

**Accesibilidad.** La columna es un `<aside>` con su `label` (un landmark dentro del `main`). El
enlace de vuelta es un `<a>` con su texto («Tareas»; la flecha es `aria-hidden`). El botón de
plegar dice si está abierto (`aria-expanded`). Un solo `h1`, el de la página.

### 2.2 `MasterDetail` (existe): lista con detalle

**Qué es.** Una columna de lista (320 px) y, al lado, el detalle de lo elegido sobre la mesa.
**Cuándo.** Bandeja, Sesiones, Correo, Entregables, Automatizar. **Cuándo no.** Sin lista, es
`Page`.

**Base.** `web/src/design/master-detail.tsx`, tal cual. Su columna es `ListColumn` (2.4). El
detalle va en una hoja (`Sheet` sin `elevated` sobre `ds-md-desk`), salvo `bareDetail` (un
detalle con su propia barra y mesa, como el lector de Entregables). `bareList` deja la lista
entera en manos de la pantalla, que trae su propia `ListColumn` con cabecera (Correo, cuya lista
lee sus datos y dibuja sus pestañas y herramientas). Con `bareList`, la lista es una
`ListColumn as="div"` con su `head`: el `aside` de `MasterDetail` ya es el landmark con nombre y
dentro no puede haber otro.

**Cambios.** Correo lo usa: columna de 320 con `ListColumn` y título «Correo» a 16 en
`ColumnHead`, lector en el detalle con `DetailHeader` y el cuerpo del correo en `.ds-prose`
(letra de la interfaz a 14,5; sección 1).

**Variante `variant="nav"` (Correo).** La misma lista con detalle cuando la pantalla tiene carpetas
propias: una columna de navegación estrecha, `--s-nav-col-w` (216), con `--brand-surface` y borde
derecho, y un área de trabajo ancha sobre la mesa. En el área, la lista ocupa todo el ancho dentro de
la hoja del detalle (`PaperSheet.ds-md-desk`, sin el tope `--s-measure-doc`) y el detalle la sustituye
en el mismo sitio, a cualquier ancho (`pane`), no solo en el móvil. La hoja es una columna con la
altura del panel: su contenido fija las pestañas o la barra y desplaza las filas o el lector dentro.
La columna de navegación se pasa en `nav={{ label, children }}`: es un `<nav>` con ese nombre (no
un `<aside>` que envuelva otro `<nav>` con el mismo nombre), y la pantalla lleva en `children` su
`ColumnHead` y sus filas (Correo: carpetas con `ListRow`). Por debajo de 900 px
la columna no se dibuja: la pantalla ofrece el mismo contenido en un `OverlayDrawer`, y allí lo
nombra el propio cajón (Correo: un `<nav>` alrededor de las mismas filas). El foco va al
destino `.ds-md-back-target` del detalle al abrir (también en escritorio) y vuelve a la fila que lo
abrió al cerrar. Se enseña en `#/design` (ficha «Lista y detalle») y se prueba en
`test/web-design-layout.test.ts`.

**Móvil.** Un panel a la vez (`pane`). La vuelta la da `onBack` y `backLabel`, o, en un detalle
con barra propia (`bareDetail`), la que trae el detalle: un `Button variant="ghost" size="sm"`
con el icono `chevron-left`, marcado `ds-md-back-target`. `MasterDetail` lee esa clase para darle
el foco cuando cambia de panel (Correo).

### 2.3 `PaperSheet` y `ReadingBody` (existen): hoja de lectura

**Qué es.** Un documento en papel sobre la mesa, con la letra de lectura del estilo. **Cuándo.**
Leer un entregable o un documento de un proyecto. **Cuándo no.** El texto largo de la interfaz (un
correo, el brief de una tarea, las respuestas del chat) no es un documento: va en `.ds-prose`, con
la letra de la interfaz. **Base.** `web/src/design/sheets.tsx` y `detail.tsx`, tal cual: radio
`--s-radius-lg`, letra de lectura (`--s-font-reading`) a `--s-text-reading`, medida `--s-measure`.

### 2.4 La columna común: `ListColumn` + `ColumnHead` + grupos + `ListRow`

**Qué es.** La columna de lista de Bandeja, Sesiones y Correo (y de Entregables y Automatizar): un
mismo marco, con lo propio de cada una dentro.

**Base.** `ListColumn` y `ColumnHead` (`web/src/design/column.tsx`), `ListRow`
(`web/src/design/rows.tsx`): Sesiones ya los usa; Bandeja usa `ListColumn` y `ListRow`, con
`GroupHeading` en sus grupos; Correo, solo `ListRow`.

**El marco, igual en las tres.**

- Fondo `--s-panel` (la mesa), ancho `--s-inbox-w`, borde derecho `--s-border`.
- Cabecera `ColumnHead`: título a `--s-text-col-title` (`h1`), número a `--s-text-meta`,
  acciones pequeñas a la derecha, vistas en `PageTabs`, herramientas (buscador `ColumnSearch` y el
  botón de crear), filtros activos (`FilterChip`), avisos. Relleno `--s-col-pad`.
- Grupos de categoría (Te esperan, Para ver, Hoy, Importante…): `GroupHeading` (2.5).
- Grupos de una cosa que tiene filas (un proyecto en Sesiones): `GroupHead` (2.5).
- Filas: `ListRow` (2.6).
- Pie fijo (`foot`): la leyenda de teclas de Bandeja y de Correo.

**Lo propio, que se queda.** El árbol de «le responde» de Sesiones (sangría de 16 px por nivel y
línea guía, dentro de la lista); las teclas J/K, A/D y 1–9 de Bandeja y de Correo; la selección
múltiple de Correo (`ListRow` con `ariaPressed`).

**Móvil.** La columna ocupa todo el ancho; el detalle, aparte (`MasterDetail`).

### 2.4.1 `Tree` + `TreeItem` (existen): el árbol con línea guía

**Qué es.** Una lista cuyos niveles se sangran a la derecha de su padre, unidos por una línea guía
vertical con un tick horizontal en cada fila. **Cuándo.** Una lista con jerarquía (carpetas
anidadas, respuestas de una sesión) en la que la sangría sola no deja claro de qué nivel es cada
fila. **Cuándo no.** Una lista plana, que es una columna con `ListRow`. **Base.**
`web/src/design/tree.tsx`: `Tree` dibuja el nivel (`nested` es un nivel dentro de otro) y `TreeItem`
su fila; dentro va la fila que elija la pantalla (un `ListRow`, un botón, un enlace). Sangría de
22 px por nivel, línea de 1 px `--s-border-strong` y un tick de 8 px en cada fila.

**Lo que falta.** Las dos copias de Sesiones (`.bt-sc-kids` y `.bt-room-kids`) pasan a esta pieza en
su tarea de deuda, no en el cambio que la trae.

### 2.5 `GroupHeading` y `GroupHead` (existen): cabeceras de grupo

**La banda, común a las dos.** Una banda suave a todo el ancho de la columna: fondo `--s-soft` y
una línea de 1 px `--s-border` debajo. Las dos la comparten (`.ds-md-group`), y así se ven en
Bandeja, Sesiones, Entregables y Automatizar.

**`GroupHeading`, el nombre de una categoría de filas.** Versalitas: `--s-text-label`, peso 600,
mayúsculas, `letter-spacing: .04em`, color `--s-muted`; el número tras « · » dentro del mismo
título («TUYAS · 6»). Relleno 8 px arriba, 12 a los lados, 6 abajo. `dot?: Tone` pone un punto de
6 px antes del nombre, del color del tono (ámbar en «Te esperan», verde en «Para ver»). `info`
pone un ⓘ (`InfoTip`) justo tras el nombre, que explica el grupo; `end` va al final, sin
mayúsculas y a peso 500 («Listo con todas», un `Button variant="link" size="sm"`).

**`GroupHead`, la banda de una cosa con filas** (un proyecto con su avatar). La misma banda, con
el nombre a `--s-text-ui` y peso 600, y el resumen («2 activas · 1 te espera») a `--s-text-meta`,
peso 500, al final. El relleno lo lleva su interior: 8 px arriba, `--s-col-pad` (12) a los lados, 6
abajo, y alto mínimo `--s-control-sm` (44 px en el móvil). Con `onClick`, la banda entera es un
botón: `--s-hover` al pasar por encima y, elegida (`aria-pressed`), fondo `--s-row-selected` con
la barra de la fila elegida a la izquierda.

### 2.6 `ListRow` (existe): fila de lista

**Base.** `web/src/design/rows.tsx`, tal cual de API. **Aspecto.** Relleno 10 px 12 px, radio
`--s-radius-sm`, sin borde. Título a `--s-text-ui`, peso 500, en una línea con «…»; subtítulo a
`--s-text-meta` en `--s-muted`, una línea con «…»; `meta` (hora) arriba a la derecha a
`--s-text-meta`; `badge` y `trailing` a la derecha. **Estados.** Hover: `--s-row-hover`. Elegida:
fondo `--s-row-selected` y barra de 2 px `--s-row-selected-bar` a la izquierda. Sin leer: título a
peso 600 y punto de acento de 6 px en `leading`. Foco: el anillo común, dentro (`outline-offset:
-2px`). **Móvil.** Alto mínimo `--s-control-touch`.

**`layout="line"` y `check` (Correo).** La fila de una línea: el nombre (remitente) en una columna
de 170 px, el subtítulo con sus etiquetas en el resto de la línea y la hora al final; sin leer, el
subtítulo en peso 600 y su fragmento gris en 400. Con `check`, la fila lleva un control propio
(una `Checkbox`) **fuera** del `<button>`: un control dentro de un botón no es válido. El envoltorio
es `.ds-row-line` y la casilla `.ds-row-check`; el botón conserva el resto de la fila y su nombre.
Por debajo de 900 px la fila vuelve a dos líneas: el nombre con la hora y, debajo, el asunto y el
fragmento (dos líneas como mucho). Esta disposición no usa `leading` (la marca de la fila va antes
del nombre solo en la apilada) y `check` solo tiene efecto con ella: en la apilada, el control de
elegir iría dentro del `<button>`. Se enseña en `#/design` (ficha «Lista y detalle») y se prueba en
`test/web-design-layout.test.ts`.

**`wrapTitle` (Automatizar y Paneles).** Para una columna estrecha con nombres largos: el título
entero arriba, en dos líneas como mucho, sin nada al lado que le quite sitio; los datos (de dónde
sale, cuándo, un aviso) van debajo, en el subtítulo.

**`dot` (Correo: etiquetas).** Un punto de 6 px antes del título, con el mismo `.ds-group-heading-dot`
y sus tonos que usa `GroupHeading`: dice el color de una etiqueta de la persona sin convertir la fila
en una píldora. El nombre de la etiqueta sigue siendo el texto de la fila; el punto nunca es lo único
que la identifica. Se enseña en `#/design` con la fila «14 min».

### 2.7 La página de una tarea (`#/tasks/<id>`)

**Qué es.** Una tarea se abre en una página propia, con la forma de columna de lectura y columna
lateral (`Page width="narrow"` con `aside` y `back`, 2.1.1). Sustituye al panel flotante de 460 px
(`OverlayDrawer` en `TaskPanel.tsx`), que con un brief largo se quedaba corto. La dirección no
cambia: `#/tasks/<id>`, con recarga, enlace y «atrás», y `openTask` y `closeTask`
(`web/src/tasks.ts`) siguen siendo la única puerta.

**Cabecera.** `back`: «‹ Tareas», un `<a href="#/tasks">`. Su `onClick` llama a `closeTask` y
hace `preventDefault` solo cuando `closeTask` vuelve por el historial (se vino de la lista); en otro
caso deja que el enlace navegue. Con clic central o con una tecla modificadora (⌘, Ctrl, Mayús) no
intercepta nada: el `href` abre la lista en otra pestaña. `title`: el texto de la tarea, el `h1`. `subtitle`: su etapa
(`StatusBadge` con el tono de la etapa), el proyecto («Sin proyecto» si no tiene) y cuándo se creó;
en una subtarea, además, «de» y su tarea principal como enlace (hoy, «Abrir la tarea principal»).
Sin `actions`: las acciones van en la columna.

**Columna principal** (el cuerpo), de arriba abajo, cada bloque en su `Sheet`:

1. **El brief y los criterios de hecho**, en una hoja: cada uno con su título (`h2` a
   `--s-text-heading`) y su lápiz de editar (`IconButton`, como hoy); el texto (`TaskMarkdown`)
   dentro de un contenedor con la clase `.ds-prose`: letra de la interfaz a `--s-text-doc` (14,5
   px), `--s-lh-doc`, medida `--s-measure-doc`. Nunca `ReadingBody`, que pinta la letra de lectura
   a 16,5 (decidido: el brief va en la letra de la interfaz). «Editar» y los lápices abren ahí mismo el
   formulario de hoy (`TaskPanelForm`), en la misma hoja, y el foco vuelve al lápiz al guardar.
2. **Subtareas** («Subtareas · 1 de 3», `TaskPanelSlices`), con su forma de añadir una.
3. **Entrega y revisión** (`TaskPanelDelivery`), solo si la tarea tiene una.
4. **Historial** completo (`TaskPanelHistory`), con `id` para que la columna lateral enlace a él.

**Columna lateral** (`aside`, `label` «Datos de la tarea»): en `actions`, «Lanzar sesión»
(`Button variant="primary"`, a todo el ancho; apagado con su motivo cuando no se puede: sin
proyecto, sin git, worktrees apagados, carpeta sin confianza, con las reglas de `offReason` y
`ariaDisabled` de 3.1), «Editar» y el menú «···» con el resto (`TaskPanelActions`: hecha,
descartar, quitar…). Debajo, una hoja con los datos editables (`TaskPanelMeta` con `Field` y
`Select`: Proyecto, Etapa, Cuándo, Asistente; se guardan al cambiar, como hoy) y otra con el
historial corto: los tres últimos sucesos y «Ver todo», que lleva al historial de la columna
principal.

**Móvil.** `aside phone="fold"`, `foldLabel` «Datos»: bajo el título, «Lanzar sesión» y «Datos ▾»;
el brief empieza enseguida.

**Al llegar.** Llegando por la aplicación (desde la lista, un enlace interno, Bandeja o una
sesión), el foco va al `h1` (`tabindex="-1"`), y el lector de pantalla oye el título. Llegando por
recarga o por un enlace directo (otra pestaña, un marcador), el foco no se mueve: se queda donde el
navegador lo pone al cargar, al principio de la página, y «Saltar al contenido» lleva al `main`.

**Al volver.** Con «‹ Tareas» o «atrás», la lista está como se dejó y el foco vuelve al título de la
fila de esa tarea (`data-task`, como hace hoy `TasksScreen` tras mover una fila). Si la fila ya no
está a la vista (un filtro la oculta, se descartó con las descartadas ocultas, se borró), el foco va
al `h1` de Tareas. Una tarea que ya no existe vuelve a la lista, como hoy.

**El estado de la lista sobrevive.** Hoy la lista seguía montada debajo del panel; con una página
aparte deja de estarlo, así que lo que `TasksScreen` guarda en su estado sale a un estado de módulo
en `web/src/tasks.ts`, que sobrevive a la navegación (no a una recarga, como hoy):

- los filtros de la tabla (`tableFilters`) y «Cuándo» (`filter`);
- el orden de la tabla (`tableOrder`);
- «mostrar las descartadas» (`showDiscarded`);
- las subtareas desplegadas;
- el borrador de una tarea nueva (`draft`) y el proyecto en que caerá (`createProject`): abrir una
  tarea y volver no borra lo que se estaba escribiendo;
- el desplazamiento de la lista.

La vista (tabla o tablero) ya se guarda en las preferencias (`saveUiPrefs`) y sigue así.

**Mientras carga.** Si se viene de la lista, la cabecera enseña ya el título y la etapa que la lista
tenía; el cuerpo aparece cuando llega la tarea, sin esqueletos (principio 13).

**`TaskPanel*`: una carpeta con su fachada.** La página reúne siete ficheros que hoy están en dos
sitios: `web/src/screens/TaskPanel.tsx`, `TaskPanelForm.tsx` y `TaskPanelHistory.tsx`, y
`web/src/components/TaskPanelMeta.tsx`, `TaskPanelActions.tsx`, `TaskPanelSlices.tsx` y
`TaskPanelDelivery.tsx` (con `useTaskWorktree.ts`), que solo usa el panel. Pasan a una carpeta,
`web/src/screens/task-page/`, como `project-home/` (CONTRIBUTING, «Architecture»: tres ficheros o
más, una carpeta y una puerta): `TaskPage.tsx` (la página, sin `OverlayDrawer`), `TaskForm.tsx`,
`TaskHistory.tsx`, `TaskMeta.tsx`, `TaskActions.tsx`, `TaskSlices.tsx`, `TaskDelivery.tsx` y
`use-task-worktree.ts`, con la fachada `web/src/screens/task-page/index.ts`, que exporta solo
`TaskPage`; fuera de la carpeta solo se importa la fachada. El traslado y los nombres van en un
commit propio, sin cambiar nada (estructura); la página, en los siguientes. Las listas de pruebas de
la comprobación rápida que nombran esos ficheros por prefijo (`PIECE_TESTS` en
`scripts/quick-tests.ts`: `web/src/screens/Task`, `web/src/components/Task`) añaden
`web/src/screens/task-page/` en el mismo cambio. Las reglas `.bt-task-panel` del panel se borran con
él. `OverlayDrawer` sigue siendo una pieza para lo
que de verdad flota sobre la pantalla: el formulario rápido «Convertir esta sesión en tarea»
(`TaskFromSessionPanel`), que se queda como está y al crear ya lleva a la página de la tarea
(`openTask`), y el panel de detalles del móvil (`shell/DetailsDrawer.tsx`).

**«Convertir esta sesión en tarea» (decidido).** El formulario rápido sigue como está: un
`OverlayDrawer` desde la sesión, con el texto, el brief y los criterios. Al crear la tarea, lleva a
su página (`openTask`, que ya lo hace hoy); el formulario se cierra y el foco va al `h1` de la
página, como al llegar desde cualquier otro sitio.

**Lo que cuenta en cada caso.** Perfil Oficina: la página es igual; «Lanzar sesión» se apaga con su
motivo donde hoy (sin git o sin worktrees), y ningún dato de desarrollo aparece. Con el módulo de
Tareas apagado, la dirección no abre nada, como hoy. Idiomas: el título parte línea y nunca empuja
la columna; las etiquetas de los datos caben en 260 px en español y en inglés. Accesibilidad: un
solo `h1`, el `<aside>` con nombre, el foco al llegar y al volver; axe recorre `tasks/<id>` (ya
está en `screenGroups`) en claro, oscuro y teléfono, y el caso del perfil Oficina.

## 3. Piezas

### 3.1 `Button` e `IconButton` (existen): botones

**Base.** `web/src/design/buttons.tsx` (`ds-btn`, `ds-icon-btn`).

**Variantes de `Button`.** `primary` (fondo acento, texto `--brand-accent-ink`), `secondary` (por
defecto: fondo `--brand-surface`, borde `--s-border-strong`), `ghost` (sin fondo ni borde,
texto `--s-ink2`), `danger` (fondo `--brand-surface`, borde y texto `--s-red`), **`link`
(nueva)**: sin fondo ni borde ni relleno lateral, texto acento **siempre subrayado** (como hoy
`btnlink`), alto mínimo 24 px; sustituye a `btnlink`. El subrayado no es solo para el hover: casi
todos van dentro de una frase, donde sin él solo los distinguiría el color (WCAG 1.4.1). Y
**`on-dark`**: para superficies oscuras (el aviso pasajero), con texto `--s-code-ink`, borde y
estado hover derivados de él; `IconButton` tiene la misma variante (`variant="on-dark"`), con
solo icono.

**Tamaños.** `md`: alto `--s-control-md` (32), relleno 0 12 px. `sm`: alto `--s-control-sm` (28),
relleno 0 10 px. Los dos con texto a `--s-text-ui` y peso 500 (hoy `sm` va a 12). Radio
`--s-radius-md`. Icono: 15 px en `md`, 14 en `sm`, a 6 px del texto.

**Prop nueva: `wrap?: boolean`.** El texto puede partir en dos líneas (`-webkit-line-clamp: 2`) en
vez de recortarse; sustituye a `btn-named`.

**`IconButton`.** Prop nueva `size?: 'sm' | 'md'`: 24 px (`sm`, sustituye a `xbtn`) o 32 px
(`md`, por defecto). Fondo transparente, hover `--s-hover`, radio `--s-radius-md`, icono 16 (14 en
`sm`). Exige `label` (nombre y tooltip).

**Estados.** Hover y foco: los comunes. `active` / `ariaPressed`: fondo `--s-accent-soft`, texto
acento. Deshabilitado: `offReason`, `ariaDisabled` con `tip`, o `disabled` (cuál, abajo). Ocupado:
`ariaBusy`, el texto se queda y el botón no se puede pulsar otra vez.

**Móvil.** En táctil, alto `--s-control-touch`.

**Sustituye.** `btn` → `Button`; `btn-primary` → `variant="primary"`; `btn-ghost` →
`variant="ghost"`; `btn-danger` → `variant="danger"`; `btn-sm` y `btn.small` → `size="sm"`;
`btn-icon` → `IconButton`; `btn-named` → `wrap`; `btnlink` → `variant="link"`; `xbtn` →
`IconButton size="sm"`.

**Reglas del barrido de botones.**

- **Apagado: `offReason` o `ariaDisabled`.** `offReason` solo cuando pulsar no debe hacer nada:
  conserva el foco, dice el motivo en su tooltip y, al pulsarlo, lo dice en vez de actuar. Si
  pulsar tiene que hacer algo (llevar al primer campo que falta, abrir lo que hace falta antes),
  `ariaDisabled` con `tip` (el motivo) y el `onClick` de quien llama, que decide qué hacer.
  `disabled` solo para lo que no tiene nada que explicar.
- **`title` pasa a `tip`.** El tooltip de la escala (`TooltipLayer`), nunca el `title` del navegador.
- **Un botón que solo es un icono pasa a `IconButton`**, con su `label`; nunca un `Button` sin texto.
- **Las reglas de contexto se borran.** Un selector del CSS viejo que retoca un botón según dónde
  está (`.algo .btnlink`, `.algo .btn`) desaparece con la clase vieja: el aspecto lo da la pieza.
  Lo que sea de colocación (margen, `flex`, alineación) pasa a una clase propia del sitio, en la
  prop `class`, nunca a un cambio de tamaño, color o radio.

### 3.2 `Field`, `Input`, `Select` y `TextArea` (nuevas): campos

**Qué es.** Un campo con su nombre, su ayuda y su error. **Cuándo.** Todo `input`, `select` y
`textarea` de un formulario o de una fila de filtros. **Cuándo no.** El buscador de una columna es
`ColumnSearch`; la caja de escribir del chat es la del compositor (contenido propio).

**Base.** El aspecto de `bt-tasks-page .tk-new-project` y `tk-field` (`web/src/screens/tasks.css`),
llevado a la escala.

**Props.**

```ts
interface FieldProps {
  label: ComponentChildren;          // siempre: el nombre que lee el lector de pantalla
  id?: string;                       // el id del control, cuando algo más lo nombra
  hideLabel?: boolean;               // el nombre solo para el lector (un buscador con icono)
  hint?: ComponentChildren;          // ayuda bajo el control, dato gris
  error?: ComponentChildren;         // sustituye a hint mientras haya error; el control lleva aria-invalid
  inline?: boolean;                  // control y nombre en una línea: la casilla antes del nombre, el interruptor al final de la fila
  group?: boolean;                   // un grupo de controles con un solo nombre: <fieldset> y <legend> (abajo)
  layout?: 'stack' | 'row';          // 'stack' por defecto (etiqueta encima); 'row', etiqueta a la izquierda en el escritorio (abajo)
  class?: string;
  children: ComponentChildren;       // un Input, Select, TextArea, Checkbox o Switch; con group, varios controles
}
// Input, Select y TextArea: los atributos de su elemento HTML, más size?: 'sm' | 'md'
```

**Cómo llega `Field` a su control: un contexto.** `Field` crea con `useId` el `id` del control y
el de su ayuda o su error, y los pone en un contexto de Preact (`FieldContext`, en el mismo fichero
que `Field`, sin exportar fuera de `web/src/design/`). `Input`, `Select`, `TextArea`, `Checkbox` y
`Switch` lo leen y se ponen `id`, `aria-describedby` (la ayuda o el error que haya) y
`aria-invalid="true"` mientras haya error; el `label` de `Field` lleva `for` con ese `id`. Un `id`
o un `aria-describedby` que pase quien llama gana al del contexto (para enlazar algo más). Un
control fuera de un `Field` funciona igual, sin contexto: entonces lleva su propio `aria-label`.

**Un grupo de controles: `Field group`, no una pieza nueva.** Cuando un nombre no es de un control
sino de varios («Con qué se prueba», unas opciones de ejecución, unas casillas o unos radios que se
eligen juntos), es el mismo `Field` con `group`:

- **DOM:** un `<fieldset class="ds-field ds-field--group">` (sin borde, relleno ni margen propios
  del navegador: `border: 0; padding: 0; margin: 0; min-inline-size: 0`) con su nombre en un
  `<legend class="ds-field-label">` (con `padding: 0`), y la ayuda o el error debajo, como en un
  campo. El grupo es lo que el lector de pantalla nombra; la ayuda o el error, su
  `aria-describedby`.
- **Aspecto:** el nombre, idéntico a la etiqueta de un campo (`--s-text-ui`, peso 500, 4 px hasta lo
  de dentro), en el escritorio y en el teléfono: la misma clase, no la etiqueta vieja de cada sitio.
  Los controles de dentro van en columna con 8 px entre ellos, o en fila si son cortos (lo decide
  quien llama con una clase de colocación).
- **El contexto:** con `group`, `Field` no da su `id` a los controles de dentro (cada uno tiene su
  propio nombre: la casilla con su `Field inline`, un radio con su texto); solo marca el grupo con
  `aria-invalid` mientras haya error. `hideLabel` y `inline` no se combinan con `group`.
- **Radios:** hasta que el esquema traiga una pieza de radio, se quedan con el control que tienen,
  dentro del grupo; si hace falta una, es una propuesta (CONTRIBUTING, «Esquema de diseño»).
- **Sustituye** a las etiquetas de grupo hechas a mano en los barridos de campos (un `<p>` o un
  `<span>` con clase propia sobre unas opciones, o un `fieldset` con su estilo de cada pantalla).

**Etiqueta a la izquierda: `Field layout="row"`.** Ajustes tiene formularios con la etiqueta a la
izquierda y el control a la derecha (`.prov-grid` de `web/styles/models.css`: Modelos, Niveles, las
tarjetas de proveedor). Esa forma se conserva como una variante de `Field`, no se pasa a la
etiqueta encima:

- **Prop nueva: `layout?: 'stack' | 'row'`** (`'stack'`, etiqueta encima, por defecto). Con
  `'row'`, en el escritorio cada `Field` es una rejilla de dos columnas,
  `grid-template-columns: var(--s-field-label-w) minmax(0, 1fr)`, con `gap: 0 14px`: la etiqueta en
  la primera, el control y su ayuda o error debajo en la segunda. Varias filas seguidas se alinean
  solas porque comparten la columna; entre ellas, 8 px (la separación de quien las agrupa).
- **Variable nueva: `--s-field-label-w` (150 px)**, el ancho de esa columna, el de hoy. La trae el
  PR que monta la variante, con su ficha en `#/design`.
- **La etiqueta**, como hoy en esas filas: `--s-text-ui`, peso 400, en `--s-muted`. Al lado del valor
  hace de nombre de un dato, como en una lista de datos (`.kv`, los datos de un conector); encima
  (`stack`) sigue a peso 500 y en tinta. Se alinea con la primera línea del control:
  `padding-top: calc((var(--s-control-md) - var(--s-text-ui) * var(--s-lh-ui)) / 2)` (con
  `--s-control-touch` en pantalla táctil); si es más larga que la columna, parte línea.
- **Con `Checkbox` o `Switch`:** el nombre a la izquierda y el control en la segunda columna, al
  principio. `layout="row"` no se combina con `inline` ni con `group`: un grupo va con su nombre
  encima.
- **Una nota que no es de un campo** (lo que hoy es `.prov-full`) va fuera de las filas, a todo el
  ancho del grupo.
- **En el teléfono (< 900 px):** una columna, la etiqueta encima como en `stack` (mismo aspecto que
  `row`, gris y a peso 400), y el control a todo el ancho.
- **Cuándo.** Un formulario de ajustes de varios campos cortos, uno por línea, donde se lee
  «nombre: valor» (Modelos, Niveles, proveedores; y Correo y Conectores si en su paso tienen esa
  forma). **Cuándo no.** Un formulario para escribir (una tarea, una receta), una fila de filtros, o
  campos puestos en dos columnas (la rejilla de Ajustes › Correo): `stack`, con su colocación.
- **Sustituye** a `.prov-grid`, `.prov-grid > .k` y sus reglas de anchos de control (`max-width`
  de los `input`: el control ocupa su columna; uno que deba ser corto lo dice con una clase de
  colocación).

**Aspecto.** Nombre encima, a `--s-text-ui`, peso 500, 4 px de separación. Control: alto
`--s-control-md` (32; `sm`, 28), relleno 0 10 px, texto `--s-text-ui`, fondo `--brand-surface`,
borde 1 px `--s-field-border`, radio `--s-radius-md`. `Select`, con su flecha propia
(`DesignIcon chevron-down`, 14 px, a 10 px del borde derecho) y 30 px de relleno a la derecha; el
texto elegido en una línea con «…». `TextArea`: alto mínimo 3 líneas y se redimensiona a mano
hasta 12 (`max-height`); no crece solo. Ayuda y error: `--s-text-meta`; error en `--s-red`. La línea de error lleva `role="alert"` mientras hay error, para que se anuncie al aparecer; la ayuda no.

**Estados.** Hover: borde `--s-ink2`. Foco: borde acento y el anillo común. Deshabilitado: fondo
`--s-soft`, texto `--s-muted`. Error: borde `--s-red`. Solo lectura: fondo `--s-soft`.

**Móvil.** En táctil: alto `--s-control-touch` y texto `--s-text-touch-field` (16 px). En una fila
de herramientas de una página, a todo el ancho (2.1).

**Sustituye.** Las clases `input`, `field` y `*-field` (`st-field`, `cn-field`, `rc-field`,
`tk-field`, `sk-field`…). El cambio que trae `Field` las mueve de `PENDING` a `OLD_CLASSES` con el
tipo `field`, junto con `switch`, y su base con `--adopt field`.

**`Checkbox` (nueva), una casilla.** Para marcar sí o no algo de una lista o de un formulario
(«Recordar en este equipo», elegir filas). Un `<input type="checkbox">` nativo con
`appearance: none` y su dibujo: 16 px de lado, borde 1 px `--s-field-border`, radio
`--s-radius-sm`, fondo `--brand-surface`; marcada, fondo y borde acento y la marca
(`DesignIcon check`, 12 px) en `--brand-accent-ink`; a medias (`indeterminate`), una raya. El
objetivo para pulsar es la fila entera del `Field inline` (casilla y nombre), de 24 px de alto como
mínimo (44 en táctil). Props: las de su elemento (`checked`, `onChange`, `disabled`…) más
`indeterminate?: boolean`. Estados: los comunes; deshabilitada, fondo `--s-soft` y borde
`--s-border`.

**`Switch` (nueva), un interruptor.** Para encender o apagar algo que surte efecto al momento
(Ajustes: «Ultracode», un módulo, un conector). Base: el `.switch` de hoy (`web/styles/models.css`,
Ajustes › Atajos y Modelos), con sus medidas. Un `<button role="switch" aria-checked>`: carril de
36 × 20 px, radio `--s-radius-round`, fondo `--s-field-border` apagado (hoy `--line-strong`, que no
llega a 3:1) y `--brand-accent` encendido; botón de 16 px en `--brand-surface`, a 2 px del borde,
que se desliza (`--s-motion`; sin animación con `prefers-reduced-motion`); zona de pulsar ampliada
con un `::before` como hoy. El nombre va al lado (`Field inline`) y el estado se lee
por `aria-checked`, nunca solo por el color. Props: `checked: boolean`, `onChange: (on: boolean) =>
void`, `disabled?`, `offReason?` (como en `Button`). Objetivo: la fila entera, como la casilla.

**Cuál.** Algo que se guarda al pulsar «Guardar»: `Checkbox`. Algo que cambia al momento:
`Switch`. Uno de varios: `SegmentedControl` (si son pocos y cortos) o `Select`.

**Sustituyen.** Los `input type="checkbox"` sueltos (12 ficheros) y la clase `switch` (Ajustes ›
Atajos y Modelos, y los interruptores de los conectores); entran en el barrido de campos, y el
cambio que trae las piezas añade `switch` a `OLD_CLASSES` con las demás de campo, en el mismo tipo
`field` (un tipo se adopta una sola vez).

### 3.3 Pestañas: `PageTabs`, `SegmentedControl`, `WorkTabs`, `ClosableTabs` (existen)

**Cuál.** `PageTabs`: las vistas de una página o de una columna (Resumen · Sesiones · Ficheros),
subrayadas. `SegmentedControl`: cambiar entre dos a cinco formas de ver lo mismo (Tabla ·
Tablero, Hoy · Semana · Mes, los tipos de Buscar). `WorkTabs`: los paneles de trabajo de una sesión.
`ClosableTabs`: ficheros abiertos que se cierran. Nada más hace de pestaña: un `role="tab"` fuera
de `web/src/design/` es una de estas cuatro.

**Aspecto.** Texto `--s-text-ui` peso 500 en las cuatro (hoy `SegmentedControl` va a 12,5 y
`WorkTabs` a 12); contadores a `--s-text-label`. `PageTabs`: subrayado de 2 px acento en la
elegida. `SegmentedControl`: fuera radio `--s-radius-md`, fondo `--s-soft`, borde `--s-border`;
dentro radio `--s-radius-sm`, la elegida en `--brand-surface`; alto 28 (`sm`) o 32. `WorkTabs`:
radio `--s-radius-sm`. `ClosableTabs`: rectas (radio 0), pegadas a su barra.

**Móvil.** `PageTabs` y `WorkTabs` se desplazan de lado si no caben (ya lo hacen). Con el dedo
(`pointer: coarse`) cada pestaña de `PageTabs` mide `--s-control-touch` (44 px) de alto. Las flechas
recorren las pestañas e Inicio y Fin van a la primera y a la última.
`SegmentedControl` nunca parte por dentro ni se desplaza de lado: en el escritorio, si no cabe, baja
entero de línea (2.1); en el teléfono, pasa a ser un `Select`.

**Dentro de una columna.** `PageTabs` con `flush` no lleva relleno lateral, para ir como primer hijo
de una columna que ya tiene el suyo: la primera pestaña empieza donde el texto de debajo.

**`SegmentedControl` en el teléfono: un `Select`.** Por debajo de 900 px (`NARROW_QUERY`), con
botones de 44 px, un selector de cuatro o más opciones no cabe en 358 px y partiría en dos filas
(98 px de alto en el filtro de «Todas las sesiones» y en el de proyectos de Modelos). Entonces se
dibuja como un `Select` nativo dentro de un `Field` con `hideLabel` (su `label` es el del selector),
a todo el ancho, como cualquier campo de una fila de herramientas: la lista del sistema enseña todas
las opciones de una vez, sin esconder ninguna fuera de la pantalla, y es lo que el dedo ya conoce.
Desplazar de lado se descarta: las opciones que no se ven no se saben.

- **Prop nueva: `phone?: 'auto' | 'segments' | 'select'`** (`'auto'` por defecto). `'auto'`: hasta
  tres opciones, sigue como segmentos (Tabla · Tablero, Hoy · Semana · Mes); cuatro o más, `Select`.
  `'segments'` o `'select'` lo fijan para uno que, con tres opciones de texto largo, no quepa (o
  que, con cuatro cortas, sí): lo dicen las capturas a 390 del PR que lo usa. La regla no mide nada
  en pantalla: no hay salto al cargar.
- **Cada opción**, una `<option>`: su `label` y, si tiene, su número entre paréntesis («Te toca
  (3)»); el icono no sale; una opción `disabled`, también apagada en el `Select`. Elegir llama al
  mismo `onChange`.
- **Accesibilidad:** el `Select` tiene el nombre del selector (`label`), como el grupo de segmentos.

**Sustituye.** `segbtn` → `SegmentedControl`; los `role="tab"` a mano → `PageTabs`.

### 3.4 `StatusBadge` y `TypeLabel` (existen): etiquetas

**`StatusBadge`**, un estado en píldora: texto `--s-text-label` peso 500, relleno 2 px 8 px, radio
`--s-radius-round`, tonos `neutral` (fondo `--s-soft`, texto `--s-ink2`), `accent` (fondo
`--s-accent-soft`, texto `--brand-accent`), `amber`, `green` y `red` (fondo `--s-<tono>-soft`, texto
`--s-<tono>`); `dot` y `pulse` opcionales. **`TypeLabel`**, el tipo de una cosa en texto sin
píldora, `--s-text-label`.

**Sustituye.** `chip` y sus tonos: `chip ok` → `tone="green"`, `chip bad` → `"red"`, `chip attn`
→ `"amber"`, `chip accent` y `chip running` → `"accent"`, `chip muted` y `chip closed` →
`"neutral"` (`closed` con `dot`).

### 3.5 `EmptyNotice` (nueva) y `EmptyPane` (existe): avisos de vacío

**`EmptyNotice`**, una línea que dice que aquí no hay nada, dentro de una lista o una hoja
(«Ningún otro documento.»). Props: `children` (la frase), `action?` (un `Button variant="link"`) y
`status?: boolean`. Aspecto: `--s-text-ui` en `--s-muted`, relleno 12 px `--s-col-pad`, sin icono
ni borde. Es un `p`; con `status` (el vacío llega tras una acción del usuario: un filtro, una
búsqueda), lleva `role="status"` para que el lector de pantalla lo diga; sin él, es texto quieto.

**`EmptyPane`** (`web/src/design/column.tsx`), un panel o una página entera sin nada que enseñar:
icono de 20 px en un círculo de `--s-empty-icon` (44), título a `--s-text-col-title`, cuerpo a
`--s-text-ui` en `--s-muted`, una acción. Tal cual.

**Cuál.** Una línea dentro de algo: `EmptyNotice`. Todo el sitio de un detalle o de una página:
`EmptyPane`.

**Sustituye.** La clase `empty` (y sus variantes `muted empty`) → `EmptyNotice`. El cambio que la
trae mueve `empty` de `PENDING` a `OLD_CLASSES` con el tipo `empty`, y su base con `--adopt empty`.

### 3.6 `Sheet` (existe): hoja o tarjeta

**Qué es.** Un bloque de contenido en papel: sobre la mesa (una página, el detalle) o dentro de
otra hoja.

**Base.** `web/src/design/sheets.tsx`, tal cual de API (`title`, `subtitle`, `actions`, `elevated`,
`padded`, `fold`, `id`).

**Aspecto.** Radio `--s-radius-lg` (hoy `--brand-radius`: pasa de 10 a 14 en Warm). Fondo
`--s-sheet`. `elevated` (por defecto, sobre la mesa):
`box-shadow: var(--s-sheet-shadow)` y `border: 1px solid var(--s-sheet-border)` (en claro el borde
es transparente; en oscuro la sombra es `none`: borde o sombra, nunca los dos). Sin `elevated`
(plana, `.ds-sheet--flat`: dentro de otra hoja, o los paneles de Proyecto): borde `--s-border`, sin
sombra, el mismo radio `--s-radius-lg`. Título a
`--s-text-heading` peso 600 (hoy 14); subtítulo a `--s-text-meta`; cabecera con relleno 14 px 16
px; cuerpo con relleno 16 px (`padded`).

**Tarjeta.** Una tarjeta de una lista de tarjetas (un proyecto en Proyectos, una cifra en Uso) es
un `Sheet` sobre la mesa; si se pulsa entera, la hoja entera es el botón o el enlace
(`class` para su sitio en la rejilla, nunca para su aspecto).

**Sustituye.** `panel`, `pcard`, `space-card` y las hojas a mano de cada pantalla.

### 3.7 `Dialog` (nueva): diálogo

**Qué es.** Una pregunta o un formulario corto encima de la pantalla. **Base.** El comportamiento de
`web/src/overlay.ts` y `ConfirmDialog` (foco dentro, Esc, devolver el foco) y el aspecto de hoy
(`panel ds-sheet modal`, `web/styles/app.css:362-365`), con sus valores en variables: no es un
rediseño.

**Props.**

```ts
interface DialogProps {
  title: ComponentChildren;          // el nombre del diálogo (aria-labelledby)
  children: ComponentChildren;       // el cuerpo
  actions: ComponentChildren;        // los botones, a la derecha; el principal el último
  onClose: () => void;               // Esc, la X y pulsar fuera
  closeLabel?: string;               // el nombre de la X para el lector de pantalla y su tooltip; si falta, «Cerrar» (common.close)
  size?: 'normal' | 'wide';          // --s-dialog-w (480) o --s-dialog-wide (640)
  alert?: boolean;                   // role="alertdialog": una pregunta que hay que contestar
  // Para pasar los diálogos de hoy a la pieza sin perder lo que cada uno hace:
  initialFocus?: 'title' | (() => HTMLElement | null); // dónde empieza el foco; si falta, la primera parada
  describedBy?: string;              // los id de las líneas que se leen tras su nombre (aria-describedby)
  fallbackFocus?: () => HTMLElement | null; // adónde va el foco al cerrarse si lo que lo abrió ya no está; si falta, la pantalla
  restoreFocus?: boolean;            // false si quien lo abrió pone el foco él mismo al cerrarse (el explorador de carpetas)
  onBackdropClick?: (e: MouseEvent) => void; // sustituye al cierre por pulsar el velo; llama a onClose cuando deba cerrar
  headless?: boolean;                // sin cabecera, cuerpo ni acciones propios: solo la paleta (abajo)
  // La ventana anclada (un correo que se escribe sobre la pantalla):
  placement?: 'center' | 'dock';     // `center` (por defecto): modal sobre su velo; `dock`: abajo a la derecha, sin velo ni trampa de foco
  headActions?: ComponentChildren;   // botones a la derecha de la cabecera, antes de la X (los «–» y «⤢» de la ventana)
  onEscape?: () => void;             // qué hace Esc cuando no es cerrar (una ventana anclada se pliega); la X sigue llamando a onClose
}
```

**Las opciones de foco y de cierre.** Salen de los catorce diálogos que pasan a la pieza, y cada una
conserva lo que uno de ellos hacía:

- **`initialFocus`:** una función que da el elemento (un campo, «Cancelar» en una pregunta de
  confianza, «Cerrar»), o `'title'`: entonces la pieza da `tabindex="-1"` a su `h2` y pone el foco
  ahí (un diálogo que se lee antes de actuar, como «Probar OpenCode»). Sustituye a una prop
  `titleRef`, que sacaba el título de la pieza solo para eso.
- **`describedBy`:** las líneas que el lector de pantalla dice tras el nombre al abrirlo (la
  explicación de una pregunta de confianza).
- **`fallbackFocus`** y **`restoreFocus`:** lo mismo que ya admite `useModalFocus`
  (`web/src/focus-trap.ts`), pasado por la pieza.
- **`onBackdropClick`:** para un formulario que no debe perder lo escrito al pulsar fuera (Añadir
  proyecto con una ruta escrita avisa en vez de cerrarse). Se llama así, y no `onBackdropClose`,
  porque sustituye al cierre: quien la pasa decide si llama a `onClose`. Esc y la X siguen cerrando.
- **`headless`:** solo para la paleta de órdenes (⌘K), que dibuja su propio buscador y su lista: la
  pieza pone el velo, la caja, el foco y Esc, y nada dentro. Con `headless`, `title` es un texto
  (`string`), que la pieza pone como `aria-label` porque no hay título a la vista. Otro diálogo que
  quiera dibujarlo todo es una propuesta.

**La X.** Arriba a la derecha de la caja, en la fila del título: `IconButton size="sm"` con el icono
`close` y `closeLabel` como nombre, como hace `OverlayDrawer` (que usa «Cerrar» (`common.close`) si
falta). Un diálogo con `alert` no la lleva: una pregunta se contesta con sus botones (como hoy
`ConfirmDialog`); Esc y pulsar fuera siguen cerrándolo, como «Cancelar». Con `headActions`, sus
botones van en esa fila, justo antes de la X.

**La ventana anclada (`placement: 'dock'`).** El mismo diálogo, sin velo: una caja fija abajo a la
derecha (16 px del borde derecho y del inferior, `--s-z-dialog`), ancho `--s-dialog-wide`, alto hasta
96 px del borde superior, con los dos radios de arriba y el borde inferior pegado a la pantalla. No
lleva `aria-modal`, no encierra el foco (`useModalFocus` con `active: false`) y no se cierra al
pulsar fuera: la pantalla de debajo sigue usable, que es lo que la ventana de redactar necesita.
Sigue siendo `role="dialog"` con `aria-labelledby` a su título; Esc hace `onEscape` (plegarla) solo
si el foco está dentro de la ventana —fuera, la pantalla de debajo conserva su Esc— y la X
`onClose`. Quien la usa mueve el foco al abrirla y lo devuelve al plegarla. En el móvil no se usa: la
ventana ocupa la pantalla y es modal (su pantalla lo decide). La pila de ventanas —cuántas hay, cuál
está plegada— no es de la pieza: vive en la pantalla.

**Aspecto, el de hoy salvo el radio.** Caja: ancho `min(var(--s-dialog-w), 100%)` (o
`--s-dialog-wide`), fondo `--brand-surface`, borde 1 px `--s-border`, el radio de las hojas
(`--s-radius-lg`; hoy `--brand-radius`), sombra `--s-shadow-dialog` (la de hoy:
`0 18px 50px`, más honda en oscuro), relleno 18 px 20 px, separación de 10 px entre título, cuerpo
y acciones. Título a `--s-text-heading` peso 600; cuerpo a `--s-text-ui`; acciones a la derecha,
con 8 px entre ellas. Velo: `--s-scrim`, a toda la pantalla, con la caja arriba (relleno del velo
140 px arriba y 16 px a los lados y abajo). **Móvil.** Igual: la caja ocupa el ancho menos 16 px a
cada lado.

**Sustituye.** `modal`, `modal-back`, `modal-title`, `modal-body`.

### 3.8 Iconos: `DesignIcon` (existe)

**Base.** `web/src/design/Icon.tsx`, la única puerta de iconos, con los 83 nombres que deja la
unificación de iconos. Trazo 1,7. Tamaño: 16 por defecto, 14 en `Button size="sm"`, en las filas y
junto a datos grises, 20 en `EmptyPane`. Con `label`, `role="img"` y su nombre; sin él,
`aria-hidden`. **Sustituye.** `web/src/components/Icon.tsx`.

### 3.9 Lo que ya está y solo se lleva a la escala

Sin cambio de API; su CSS pasa a las variables de la escala:

| Pieza | Cambia |
|---|---|
| `PopoverMenu`, `ActionMenu` | Panel radio `--s-radius-md`; opción a `--s-text-ui` (hoy 12,5), radio `--s-radius-sm`. |
| `TooltipLayer` | Texto `--s-text-meta` (hoy 11,5), radio `--s-radius-sm`. |
| `BannerBar` | Radio `--s-radius-md`. |
| `FilterPopover`, `FilterChip` | Panel radio `--s-radius-md`; píldora `--s-radius-round`, texto `--s-text-meta`. |
| `ColumnSearch` | Es un `Input` con icono: borde `--s-field-border`, radio `--s-radius-md`. |
| `CanvasBar`, `DetailHeader` | Título a `--s-text-heading`. |
| `ProjectAvatar` | Radio `--s-radius-sm` (iniciales) o `--s-radius-round` (punto). |
| `InlineAskCard`, `DeliverableCard` | Son tarjetas dentro del chat: radio `--s-radius-lg` (hoy 10), borde, sin sombra. |
| `OverlayDrawer` | Recto (radio 0): va pegado al borde de la pantalla. |

### 3.10 Gráficos y cifras (nuevas): las piezas de un panel

Lo que dibuja un panel hecho con el motor de páginas, y cualquier pantalla que enseñe cifras: la
paleta de gráficos, las cifras, los filtros, cada gráfico en su hoja y la tabla con barra. Su ficha
en `#/design` es «Gráficos y cifras de un panel» (`DesignCharts.tsx`). Los gráficos viven en
`web/src/design/charts/` y salen por la fachada como el resto. Son SVG propio: sin librería, con la
letra, la tinta y la paleta del estilo, y legibles por teclado y por un lector de pantalla.

**La paleta.** Ocho tonos por estilo, en claro y en oscuro (`--chart-1` a `--chart-8`, en la capa
1 de cada estilo):

- Cada estilo empieza por el tono más cercano a su acento: verde azulado en Warm, azul en Corp,
  naranja en Terra. El resto del orden es una rotación del mismo, para que los vecinos sigan siendo
  distintos.
- Las series toman los tonos en orden y nunca se reciclan: una novena pasa a «Otros», en gris.
- Cada tono marca a 3:1 o más sobre la hoja de su estilo y tema.
- Dos vecinos se distinguen con visión normal (ΔE OKLab ≥ 15) y con protanopía y deuteranopía
  (≥ 8).
- `test/chart-palette.test.ts` lo comprueba en los tres estilos, en claro y en oscuro.

Además:

| Variable | Para |
|---|---|
| `--chart-muted` | La serie con la que se compara (el año anterior): un gris callado, que se lee por su leyenda y por la tabla. También el tramo en curso de un minigráfico. |
| `--chart-up`, `--chart-down` | Lo que sube y lo que baja (un cliente que crece, uno que cae): dos tonos de la misma paleta, el primero verde o azul de la piel y su rojo, que se distinguen con daltonismo (lo comprueba `test/chart-palette.test.ts`). Nunca los verdes y rojos de estado. |
| `--chart-grid`, `--chart-axis` | Las rayas de la rejilla y la línea del cero, recesivas (`--s-border`, `--s-border-strong`). |
| `--chart-seq-0` a `--chart-seq-4` | Magnitud de un solo tono, de casi la hoja al tono pleno (el calendario por día). |

Una subida o una bajada cuyo signo es lo que significa (un cliente que crece o que cae) usa los
estados `--s-green` y `--s-red`, siempre con su cifra con signo al lado: el color nunca lo dice solo.

| Pieza | Qué es |
|---|---|
| `Indicator` | Una cifra: su nombre (dos líneas reservadas, para que las cifras de una fila queden alineadas), la cifra en una línea (nunca «82,6» arriba y «%» abajo), su cambio con flecha, signo y si es buena o mala noticia, una nota («frente a 2025») y su minigráfico. La cifra va a `--s-text-page-title` (22 px) mientras se decide `--s-text-figure`. Con `name`, lo que va en su sitio es un nombre (un mes, un cliente) y se escribe a `--s-text-col-title`, en dos líneas si no cabe: la cifra grande es solo para números. |
| `IndicatorRow` | La fila de cifras sobre una hoja, de dos a cinco, con una raya fina entre ellas. Por debajo de 640 px (un móvil), dos por fila y sin minigráfico. Dentro de un `ChartGrid` con `class="ds-span-half"` (o `third`) comparte la fila con un gráfico y va de dos en dos, en el centro: así va «Lo más destacado» junto a un anillo. |
| `Sparkline` | El minigráfico de una cifra: solo la forma, sin ejes ni números (la cifra los dice), oculto al lector de pantalla. Todas las cifras de una fila con el mismo tono (`--chart-1`): no son series distintas. El último tramo, discontinuo y en `--chart-muted` si ese periodo sigue en curso, y fuera de la escala, para que no parezca que cae. |
| `ChartFrame` | Un gráfico en su hoja (`Sheet`): título, qué compara y hasta cuándo, la leyenda si hay dos series o más, el dibujo, una nota debajo y «Ver los datos»: el mismo gráfico como tabla, con las cifras alineadas a la derecha (todas las columnas tras la primera, o las que diga `numeric` en una tabla de textos y fechas). `span` dice cuánto ocupa en la rejilla; si la fila es más alta que su dibujo, el dibujo queda en el centro. En un móvil, «Ver los datos» va debajo del título. |
| `ChartGrid` | La rejilla de hojas de un panel, en doce columnas: `wide` 12, `two-thirds` 8, `half` 6 y `third` 4. Por debajo de 640 px, todas a lo ancho. |
| `ColumnChart` | Columnas por categoría, una por serie una al lado de otra, sobre un eje que empieza en cero. El periodo en curso va rayado con su nota («dic.: en curso, hasta el 14»); si la nota no cabe en un tercio del dibujo, se escribe su forma corta («en curso»), y el rótulo de ese mes siempre se escribe bajo el eje. Con `stacked`, una columna por categoría con sus series apiladas: lo que sube hacia arriba desde el cero, lo que baja hacia abajo, una raya de la hoja entre partes y solo la de fuera redondeada. Con muchas categorías (90 días en un móvil) las columnas adelgazan y pierden el hueco entre series para no invadir la de al lado. Con `marks` (`{ at, label }[]`), una raya discontinua en gris en la posición `at` de las categorías (0 la primera; una fracción cae entre dos centros) con su rótulo corto arriba; una fuera de las categorías no se dibuja, y los rótulos se añaden a lo que oye el lector de pantalla. |
| `BarChart` | Barras horizontales, una por elemento, con el nombre a la izquierda (recortado con un solo «…» si es largo, entero en el globo) y la cifra al final de la barra. Con `color="sign"`, las que suben van en `--chart-up` y las que caen, a la izquierda del cero, en `--chart-down`. Un cambio pequeño se ve: toda barra mide al menos 3 px. Con `categories` y `series`, una fila por categoría con una barra por serie (más finas, cada una con su cifra) o, con `stacked`, una barra apilada con su total al final (lo que sube menos lo que baja). |
| `LineChart` | Líneas sobre categorías (meses, días), con un punto por valor. `inverted` pone el 1 arriba para una posición, y entonces el eje no empieza en cero. Con muchos puntos (menos de 14 px por categoría) los puntos se esconden y solo se ve el encendido. Acepta las mismas `marks` que `ColumnChart` («12:28» en una serie por horas), sin cambiar el trazo de la línea. |
| `AreaChart` | Líneas con su área debajo, tenue para que varias se lean a través de otras, y cortada donde falta un valor. Con `stacked`, cada serie es una banda desde la de debajo, más llena, con su línea encima. |
| `DonutChart` | Un anillo de partes de un todo, con su leyenda (nombre y %), al lado si cabe y debajo si no. Ocho partes como mucho. |
| `CalendarChart` | Cada día de un periodo como un cuadrado, más oscuro cuanto más hay, en columnas de semanas con el lunes arriba. Por debajo de 9 px por cuadrado, el año se desliza de lado: se abre en las últimas semanas, las letras de los días se quedan fijas a la izquierda y el día encendido con las flechas se mantiene a la vista. |
| `FunnelChart` | Un embudo: pasos del mismo camino, cada uno una barra tan larga como su parte del primero, con su cifra al final y, entre dos pasos, cuánto del anterior sigue («38,8 % del paso anterior»). Es una lista que el lector de pantalla lee en orden; las barras son solo dibujo. Solo dibuja pasos que se estrechan: quien le da pasos que crecen los enseña de otra forma (un panel, como cifras con sus tasas). En el móvil, el nombre ocupa un poco más y la barra menos. |
| `BarTable` | Una tabla de cifras donde una columna dibuja además su valor como una barra bajo la cifra. Nunca se corta: «Ver las N filas restantes». En el móvil se desliza de lado, no pasa a tarjetas; entonces la caja que se desliza toma el foco (Tab), con el nombre de la tabla, para que el teclado llegue a las columnas que no se ven. Los nombres no se parten: antes se desliza. |
| `FilterBar` | Los filtros de un panel en una fila encima de lo que filtran, cada uno un `Select` con su nombre. Dos por fila en el móvil (menos de 640 px). Lo que dos filtros no pueden enseñar juntos («Desde» después de «Hasta») se dice debajo, con un `BannerBar` ámbar. |
| `TimelineChart` | Hechos por carril a lo largo del tiempo (la cronología de un caso). Cada hecho es una píldora con su punto en su momento y su nombre al lado, nunca encima de otro: lo que no cabe en las cuatro filas de su carril se cuenta en un «+N», que acerca la ventana a lo que reúne (o abre el carril entero si todo cae en el mismo instante). Una fecha que abarca algo visible (un mes, un día entre horas) es un círculo hueco con una raya debajo que dice lo que abarca; lo discutido va rayado y con borde discontinuo. Las horas se leen y se escriben en la zona `timeZone` que da la página, nunca en la del navegador; una zona que no existe se pinta en UTC y lo dice un `BannerBar` ámbar. `visible` filtra sin mover nada: lo que queda fuera se ve tenue en su sitio. Se acerca con ⌘/Ctrl y la rueda (o el pellizco) y con sus botones «Acercar», «Alejar» y «Todo»; se desplaza arrastrando o con Mayúsculas y la rueda; la rueda sola mueve la página. Las marcas del eje caen en números redondos de la zona (cada 5, 10, 15 o 30 minutos; horas, días, meses, años), con el año o el día encima. Por debajo de 600 px, una lista por fecha. |
| `NetworkChart` | Una red de relaciones alrededor de un centro (el de `center`, o el nodo con más relaciones). Cada clase tiene su forma además de su color: persona, círculo; organización, cuadrado; bien, rombo; lugar, chincheta. Colocación por anillos, sin fuerzas ni azar: el centro en medio, lo que toca a los dos lados, y cada anillo siguiente más afuera, del lado de lo que cuelga y a su altura; los nombres hacia fuera, con halo, y las líneas entre columnas salen del final del nombre. La misma entrada da siempre el mismo dibujo. Las líneas son discretas (gris de eje; discontinuas si están discutidas); al elegir o encender un nodo, sus relaciones pasan a tinta con flecha y su tipo escrito, y el resto se apaga. Con más de 60 nodos enseña los 60 con más relaciones (y siempre el elegido), y «Ver 60 más». Por debajo de 600 px, una lista: el centro, sus relaciones agrupadas por tipo y «Entre los demás» en frases. |
| `PeriodChart` | La línea de vida de una ficha: etapas por carril (formación, empleo, empresas, cargos, residencia) como barras en una escala lineal de años, y los hitos como rombos encima. Una etapa abierta llega hasta `today`, que pone la página. Lo discutido va rayado: la etapa entera, o su final hasta la fecha hasta la que pudo durar (`disputedUntil`). Bajo el eje, los años en pasos redondos con la edad, y «hoy». El nombre de una barra va dentro si cabe; si no, al lado (las barras de un carril toman filas para dejarle sitio), y solo si no hay sitio, recortado con «…» y entero en el globo. Ningún rombo queda sin nombre: cada hito lleva el suyo con su guía, o va en el grupo de su vecino («abr 2025 Puerto Seco gana la terminal +3»). Por debajo de 600 px, una lista de hoy hacia atrás, con «Ver los N restantes». |

Las tres de una historia (`TimelineChart`, `NetworkChart`, `PeriodChart`) reciben sus textos ya traducidos (`texts`), son controladas (`selected` y `onSelect`, que emite el id elegido o `null`) y tienen su función pura para «Ver los datos» (`timelineTable`, `networkTable`, `periodTable`), que pasa a `ChartFrame.table` con `numeric` para no alinear textos como cifras. Su colocación y su geometría viven en funciones puras (`timeline-layout.ts`, `network-layout.ts`, `period-layout.ts`, con `time.ts` para fechas y zonas y `label-pack.ts` para los rótulos), probadas aparte. Su ficha en `#/design` es «Cronología, red y línea de vida» (`DesignStory.tsx`).

**Cómo se recorren.** Cada gráfico es una sola parada de Tab. Dentro, las flechas, Inicio y Fin van
de una marca a otra, y Esc suelta. La marca encendida enseña su globo (categoría y valores) y lo dice
una vez al lector de pantalla. Con el ratón, lo mismo al pasar por encima. En esas tres, Intro
(o Espacio) elige la marca encendida; en la línea de tiempo, ← → van por orden de tiempo, ↑ ↓ de un
carril a otro, + y − acercan y alejan, y Mayúsculas con ← → desplaza la ventana; en la red, ↑ ↓ van
dentro de una columna, ← → a la de al lado e Inicio al centro. La marca encendida lleva el anillo de
foco. Con «menos movimiento», nada se desvanece: el resaltado cambia sin transición.

**Rótulos.** Los de un eje se escriben solo si caben. Si no, uno de cada dos (o de cada tres…),
siempre el primero: dos rótulos nunca se tocan. Las cifras del eje van en corto («60 mil») y las del
globo enteras («58.410 €»).

**Varias series** (`ColumnChart`, `LineChart`, `AreaChart`, `BarChart`; su ficha en `#/design` es
«Gráficos de varias series», `DesignChartSeries.tsx`). Cada pieza recibe las series ya calculadas
(`ChartSeries`: nombre, valores en el orden de las categorías, tono y, si hace falta, `axis` y
`compare`) y solo dibuja:

- **El periodo anterior** (`compare: true`) va alineado posición a posición con la serie que
  compara (el día 1 con el día 1) y en su mismo tono: en líneas y áreas, discontinuo, más fino y
  sin puntos; en columnas y barras, una raya corta que cruza la columna a su valor, sobre un halo de
  la hoja para que se vea encima de una columna de su propio tono. Con más de 45 columnas, las rayas
  serían una multitud: pasa a una línea discontinua por el centro de sus columnas, sobre el mismo
  halo, y su entrada de la leyenda también. En una pila, compara el total, y la escala la abarca
  aunque pase de la pila. Si su serie acabó en «Otros», no se dibuja: no tiene con qué compararse.
- **Dos ejes.** Una serie con `axis: 'right'` se lee en el eje derecho, que la pieza recibe con su
  formato (`right`). El derecho tiene tantos pasos como el izquierdo, así sus marcas caen en las
  mismas rayas; si alguno de los dos tiene negativos, además el cero cae en la misma raya en los dos,
  con los pasos redondos que dejan menos hueco. Cada lado del dibujo va en el tono de su serie. La
  leyenda lo dice con palabras
  («eje izquierdo», «eje derecho»): el color nunca lo dice solo.
- **Cuanto menor, mejor** (`inverted`, en todas las formas). El 1 arriba y las marcas de pie sobre
  el suelo: la columna más alta, el área más alta o la barra más larga es la mejor. Nunca cuelgan
  desde arriba, y el eje deja un paso por debajo del peor valor para que aún asome. Apiladas, la
  pila mide su total así y sus partes se reparten esa altura como se reparten el total.
- **Ejes de tiempo** (`time`: `grain` y las palabras de `pages.chart.*`). Las categorías son las
  claves de sus periodos (`2026-11-15T14`, `2026-11-15`, `2026-W46`, `2026-11`, `2026-Q4`, `2026`)
  y la pieza escribe «14 h», «15 nov», «sem 46», «nov 26», «T4 26» o «2026» (en inglés «14:00»,
  «Nov 15», «wk 46», «Nov 26», «Q4 26»), y entero en el globo y en la tabla («15 nov 2026»,
  `periodLabel`). Cuando no caben todos, escribe solo los de sitios redondos: un día de cada dos,
  los lunes, el 1 y el 15, el 1 de cada mes, cada dos o tres meses, enero. Elige el nivel más
  grueso que aún escribe ocho rótulos o más (un año por sus meses, no por sus 1 y 15), y si ninguno
  llega, el más fino que cabe. Sin `Intl` ni la zona de la máquina: la clave se lee tal cual.
- **La leyenda** (`seriesLegend`, que va a `ChartFrame.legend`): un punto por serie, una raya
  discontinua o corta para el periodo anterior según cómo se dibuja, y el eje de cada serie cuando
  hay dos. Como mucho seis series por su nombre; `foldSeries` suma el resto, posición a posición,
  en «Otros», en `--chart-muted`. Siete caben tal cual; el periodo anterior nunca se suma. Solo se
  suman series del mismo eje (nunca sesiones con una tasa): cada eje tiene su «Otros».

Su aritmética vive aparte y se prueba con números: `series-layout.ts` (pilas, el eje derecho
alineado, el eje invertido con su paso de más y el ancho de cada columna), `time-axis.ts` (rótulos
y marcas de tiempo) y `series-legend.ts`. `test/chart-compat.test.ts` guarda la huella de lo que
dibujaban las piezas antes de las series: con los mismos datos, el mismo dibujo.

## 4. Fuera de este lote

Contenido propio de cada pantalla, que se queda dentro del marco y solo pasa sus valores a la
escala cuando su pantalla se migra: la tabla y el tablero de Tareas, el árbol de ficheros, el
terminal, el lienzo de Automatizar, la caja de escribir y las tarjetas del chat, el calendario de
Rutinas y los gráficos de Uso (las columnas de `TokenColumns`, que no pasan a la paleta de 3.10 en
este lote). La vista de impresión (`web/styles/print.css`) tiene su escala de
papel y queda fuera.
