# Principios de diseño

La vara de medir de cada pull request que toca la pantalla. Cada principio se comprueba mirando la
pantalla o su código; la revisión dice, para cada pantalla tocada, cuáles cumple y cuáles no. Las
piezas que los cumplen están en [pieces.md](pieces.md); el estado de cada pantalla, en
[inventory.md](inventory.md); las normas de trabajo (el freno, cómo crece el esquema), en
CONTRIBUTING, «Esquema de diseño».

1. **Tres tipos de pantalla, ninguno más.** Cada pantalla es una *lista con detalle*
   (`MasterDetail`), una *página* (`Page`) o una *hoja de lectura* (`PaperSheet`). Se comprueba: la
   raíz de la pantalla es una de esas tres piezas.
2. **Un título por pantalla, del tamaño de su tipo.** Un solo `h1` por pantalla: en una página, a
   22 px (`--s-text-page-title`); en una columna de lista, a 16 (`--s-text-col-title`). Los títulos
   de dentro son `h2` o `h3`, y su tamaño lo da su papel: el de una hoja, un diálogo, un detalle o
   una barra de una línea (el lector, la cabecera de una sesión), a 15 (`--s-text-heading`); el
   nombre de un grupo de filas, en versalitas a 11 (`--s-text-label`, `GroupHeading`). Se comprueba:
   un `h1`, de su tamaño, y ningún `h2`/`h3` de otro tamaño que esos dos.
3. **Papel sobre la mesa.** Detrás de todo, la mesa (`--s-desk`); el contenido va en hojas
   blancas (`Sheet`, `PaperSheet`). Sobre la mesa, sin hoja, solo puede ir: la cabecera de la
   página (título, subtítulo, acciones, herramientas), el nombre de un grupo y un aviso de una línea
   (`Banner`). Se comprueba: ningún texto de contenido, tabla o lista queda suelto sobre la mesa;
   `scripts/design-shots.ts` puede medirlo (el fondo bajo cada bloque de texto).
4. **Dos anchos de página, centrados.** Ancho, 1120 px (`--s-page-wide`), para tablas y
   tarjetas; estrecho, 760 px (`--s-page-narrow`), para lo que se lee de arriba abajo. La columna de
   lista mide 320 px (`--s-inbox-w`); la de navegación de una lista con detalle, 216
   (`--s-nav-col-w`); el chat, 720 (`--s-chat-measure`); un documento, la medida de
   lectura (`--s-measure`). Una página con columna lateral (la de una tarea, Proyecto) suma a su
   ancho esa columna, de 260 px (`--s-page-aside`). Ningún otro ancho de página.
5. **Una escala cerrada.** Seis tamaños de letra de interfaz y dos de lectura, tres radios y uno
   redondo, los anchos de arriba: todos en `web/src/design/tokens.css`. Ningún valor escrito a mano
   (lo vigila `scripts/check-design.ts`). Un estilo (Warm, Corp, Terra) cambia solo color, letra y
   radio base; nunca tamaños ni anchos.
6. **13 para la interfaz, 12 para el dato, 14,5 para leer.** Nombres, botones, menús, campos y
   pestañas, a 13 px (`--s-text-ui`). Los datos grises (hora, ruta, proyecto, ayuda), a 12
   (`--s-text-meta`) y en `--s-muted`. El texto largo de leer con la letra de la interfaz (las
   respuestas del chat, el cuerpo de un correo), a 14,5 (`--s-text-doc`); un documento en su hoja,
   a 16,5 en la letra de lectura. En una misma pantalla, un mismo papel tiene un solo tamaño: dos
   nombres de fila nunca miden distinto.
7. **Borde o sombra, nunca los dos.** Una hoja sobre la mesa lleva sombra en claro y borde en
   oscuro (lo dan sus variables: `--s-sheet-shadow`, `--s-sheet-border`). Una tarjeta dentro de una
   hoja, un control o un campo llevan borde y ninguna sombra. La excepción es lo que flota encima
   del contenido (menú, panel flotante, diálogo): lleva su sombra de flotar (`--s-shadow-pop`,
   `--s-shadow-dialog`) y su borde, para separarse de lo que tapa.
8. **Lo de dentro, menos redondo que lo de fuera.** Todo lo que es papel tiene las mismas esquinas:
   el marco, las hojas (con sombra o planas), las tarjetas (también las del chat y una tarjeta
   dentro de una hoja: papel sobre papel), las tablas en su hoja y los diálogos, a `--s-radius-lg`
   (el radio base más 4: 14 en Warm). Controles sueltos (botón, campo, menú): `--s-radius-md`. Lo que
   va dentro de un control o de una lista (fila, opción de menú, botón de un selector):
   `--s-radius-sm`. Píldoras, avatares y puntos: `--s-radius-round`. Lo que va pegado a una barra o
   al borde de la pantalla (las pestañas que se cierran, el panel lateral), recto.
9. **Un color para actuar.** El acento del estilo (`--brand-accent`) es el de la acción principal y
   lo elegido. Rojo solo para borrar y para error; ámbar para «te espera»; verde para «hecho»; el
   color entre sesiones (`--brand-peer`) solo para lo que llega de otra sesión. Ningún color de
   adorno.
10. **Una acción principal por zona.** Como mucho un botón primario en cada cabecera, hoja o
    diálogo; las demás acciones, secundarias o fantasma. Lo que pide algo a la IA lleva la marca
    ✦ (`ai`), nunca otro color.
11. **Un juego de iconos.** Solo `DesignIcon`: 16 px por defecto, 14 en controles pequeños y en las
    filas. Un botón que es solo un icono lleva nombre (`IconButton` lo exige) y su tooltip.
12. **Lo que no cabe se parte o se recorta, nunca se sale.** Un texto largo parte línea; uno que
    debe ir en una línea (nombre de fila, opción de un desplegable) se recorta con «…» y se lee
    entero en su tooltip o al abrirlo. Nada desborda su caja ni tapa a otro, en español ni en
    inglés, a 1280 ni a 390 px.
13. **Lo que cambia no mueve lo demás.** Un estado nuevo (trabajando, guardado, error) no empuja
    la página: tiene su sitio reservado o va en una capa. Se comprueba a mano: dos capturas, antes y
    después del cambio de estado, con el resto en el mismo sitio.
14. **El móvil, una columna.** Por debajo de 900 px: un panel a la vez, márgenes de 16 px, los
    campos de una fila de filtros uno por línea a todo el ancho, y los controles principales de 44
    px de alto en pantallas táctiles (nunca menos de 24 en ninguna).
15. **Accesible en los tres estilos, en claro y en oscuro.** Texto a 4,5:1 o más sobre su fondo;
    bordes de campo, iconos que informan y foco a 3:1; el foco, el anillo común (2 px del acento,
    separado 2 px); todo con teclado. Lo comprueba axe en cada pantalla tocada.
16. **Unificar el marco, no el contenido.** Las piezas comunes dan el marco (columna, cabecera,
    filas, grupos, hojas); lo propio de cada pantalla (el árbol de «le responde» de Sesiones, las
    teclas J/K de Bandeja, la tabla de Tareas) se queda, dentro del marco.
