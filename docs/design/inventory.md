# Inventario: cada pantalla y cada pieza, con su estado

La lista de trabajo con la que todas las pantallas pasaron al esquema
([principles.md](principles.md), [pieces.md](pieces.md)). El trabajo terminó el 6 de diciembre de
2026: `web/styles/app.css` y el puente `web/styles/tokens.css` ya no existen. Los números de abajo son los de `main` ese día
(`1a028e80`); los de hoy, por fichero, los da `npm run check:design -- --report`.

El freno no cuenta cero: lo que cuenta está en dos listas. La sección 6 es lo que se queda contado a
propósito, cada cosa con su motivo. La sección 7 es lo que queda contado sin decisión: restos que
llegaron a las hojas de pantalla al borrar `app.css` y que se bajan como deuda, en el trozo que se
toque (CONTRIBUTING, «Architecture»). Una pantalla nueva sigue el esquema desde el principio y no
suma a ninguna de las dos.

Leyenda: **hecho** · **—** no aplica.

## 1. Pantallas

Repasada contra el código: las rutas de `web/src/app.tsx`, las pantallas de `web/src/screens/`,
`web/src/inbox/`, `web/src/panels/`, `web/src/builder/` y `web/src/shell/`, y las rutas que recorre
axe (`screenGroups` y `noDevGroups` en `test/a11y-axe-support.ts`). Un fichero que no sale en las
secciones 6 y 7 no tiene ningún valor suelto, clase vieja ni control a mano.

### 1.1 Lista con detalle

| Pantalla | Ruta y ficheros | Tipo | Estado |
|---|---|---|---|
| Bandeja | `#/your-turn` (`inbox/*`) | `ListColumn` con detalle, sobre la mesa | hecho: grupos con `GroupHeading` y su punto, filas a 13/12, «Listo con todas» y «Ver N más» como enlaces |
| Tarjetas de Te toca y del chat | en Bandeja y en Sesión (`AskCard`, `ProposalCard`, `SessionProposalCard`, `SkillProposalCard`, `ReleaseTurnCard`, `WorktreeCard`, `ShownFileCard`, `TaskProposalDetail`, `TaskReviewDetail`, `AskAgain`, `MergeAction`) | `Sheet` sin `elevated` dentro del detalle | hecho: botones, etiquetas, campos y diálogos por las piezas; la caja «Pide un cambio» de `TaskReviewDetail` sigue a mano (sección 7) |
| Asistente | `#/your-turn?guide=1`, ✦ y ⌘J (`screens/GuideWelcome.tsx`) | Guía propia sobre la mesa | hecho: título a 22, texto a la escala; su ancho de 680, contado (sección 6) |
| Sesiones | `#/sessions` (`SessionsWorkspace`, `SessionsColumn`) | `ListColumn` con detalle | hecho: filas con el nombre a 13 y la segunda línea a 12, `GroupHead` a 600, líneas de la sala a 12 |
| Sesión (chat) | `#/session/<id>` y `#/outside/<id>` (`SessionView`, `SessionPane`, `ChatView`, `SessionQueue`, `SessionActions`, compositor) | Sesiones + chat | hecho: respuestas, burbujas y mensajes entre sesiones en `.ds-prose` (14,5), sus títulos a 16/15/14,5, código y datos del turno a 12, cabecera a 15; la caja de escribir, contada (sección 6) |
| Paneles de trabajo de una sesión | `#/session/<id>/files` y sus pestañas (`WorkspaceSplit`, `WorkTabs`): Ficheros (`FilesPanel`, `FileTabs`, `FileViews`, `TreeViews`, `ImageChanges`, `OfficeView`), Historial, Versiones (`GitPanel`, `GitInit`), Terminal, Actividad, Buscar en el proyecto e Instrucciones | `CanvasBar` + contenido propio | hecho: botones, avisos vacíos, campos y diálogos por las piezas; el editor de Instrucciones, contado (sección 6) |
| Lienzo de Automatizar en una sesión | `#/session/<id>/automate` (`automate-session.tsx`, `automate-canvas.tsx`, `builder/*`) | `CanvasBar` + hojas | hecho |
| Correo | `#/mail` (`MailScreen`, `components/mail/*`, `MailReplyEditor`) | `MasterDetail` variante `nav`: columna de navegación (`--s-nav-col-w`) con carpetas (`Tree`), etiquetas y cuentas (`GroupHeading`); la lista y el correo abierto en la hoja | hecho, rehecha después como cliente diario: filas `ListRow layout="line"` con `check`, adjuntos con `DeliverableCard`, redactar en `Dialog placement="dock"`, árbol de carpetas, etiquetas con `ListRow dot`, barra de formato con `IconButton` |
| Entregables | `#/deliverables` (`DeliverablesScreen`, lector) | `MasterDetail` + hoja de lectura | hecho: grupos con `GroupHeading`, filtros y «Pide un cambio» por las piezas |
| Automatizar (Rutinas, Recetas, Skills) | `#/routines`, `#/recipes`, `#/routines/calendar`, `#/library` (`AutomateScreen`, `Recipes`, `Routines`, `RoutinesCalendar`, `Library`, `CloudRun`) | `MasterDetail` | hecho; el día del calendario se queda como estaba (sección 6) |
| Nueva rutina, editor de recetas y de skills | `#/routines/new`, `#/recipes/_new`, `#/library/_new`, «Editar» (`NewRoutine`, `RecipeEditor`, `RecipeForm`, `RoutineForm`, `SkillForm`, `SchedulePicker`) | Detalle de Automatizar: `DetailHeader` y hojas con campos | hecho; los días de la semana de `SchedulePicker` siguen a mano (sección 7) |

### 1.2 Página

| Pantalla | Ruta y ficheros | Tipo | Estado |
|---|---|---|---|
| Tareas | `#/tasks` (`TasksScreen`, `TaskTable`, `TaskBoard`, `TaskCard`) | `Page` ancha (1120); el tablero sale del tope (pieces.md 2.1) | hecho; el 1098 del tablero, los anchos mínimos de la tabla y dos tamaños, contados (sección 6) |
| Página de una tarea | `#/tasks/<id>` (`screens/task-page/`) | `Page` estrecha con `aside` y `back` (760 + 18 + 260) | hecho: el brief en `.ds-prose`, los datos y el formulario en `Field` |
| Convertir una sesión en tarea | desde una sesión (`TaskFromSessionPanel`) | `OverlayDrawer` (formulario rápido) | hecho: campos en `Field` |
| Proyectos | `#/projects` (`Projects`, `NewProjectBox`, `CloneBox`) | `Page` ancha | hecho: tarjetas a `--s-radius-lg`, añadir un proyecto en `Dialog` ancho; el renombrar, contado (sección 6) |
| Proyecto | `#/project/<id>` (`ProjectHome`, `project-home/*`, `ProjectHeadActions`, `ProjectDescription`, `ProjectActions`) | `Page` ancha con `leading` y `views`; Ficheros, Terminal y Versiones con `body="fill"` | hecho: la columna lateral de 260 se midió y no cabe («Conectores» se sale 22 px), así que el Resumen guarda su reparto de dos tercios y un tercio |
| Sesiones de un proyecto | `#/project/<id>/sessions` (`ProjectSessions`, `ProjectSessionsList`) | Vista de Proyecto; «Todas las sesiones», `Page` estrecha con su vuelta | hecho |
| Todas las sesiones | `#/sessions/all` (`AllSessionsScreen`, `components/session-list/`) | `Page` ancha con `back`; la lista (búsqueda, filtros y filas), la misma pieza que en un proyecto | hecho |
| Documento de un proyecto | `#/project/<id>/document` | Hoja de lectura | hecho |
| Uso | `#/usage` (`Usage`) | `Page` ancha | hecho |
| Buscar | `#/search` (`Search`) | `Page` estrecha con `tools` | hecho |
| Ajustes y Estado | `#/settings`, `#/status` y sus apartados (`Settings*`, `BackupSettings`, `Status`, `Modules`, `RestoreBlock`, `MailMicrosoftGuide`) | `Page` ancha con su menú de grupos dentro y las pestañas del grupo en la sección; por debajo de 900, el selector de grupo | hecho; los interruptores de los asistentes, contados (sección 6) |
| Nueva sesión | `#/new` (`NewSessionScreen`) | `Page` estrecha | hecho; la caja de escribir, contada (sección 6) |
| Primera vez, preparar y proyecto de ejemplo | arranque (`FirstTime`, `Prepare`, `DemoOffer`, `TryOpencode`) | `Page` estrecha con una `Sheet` | hecho |
| Cerrada, bloqueada, módulo apagado | (`Closed`, bloqueada en `app.tsx`, `Modules`) | `Page` estrecha con una `Sheet` | hecho |

### 1.3 El marco, los perfiles y el móvil

| Parte | Ficheros | Estado |
|---|---|---|
| Barra lateral | `shell/NavRail.tsx` | hecho |
| Barra de arriba, con la campana y los indicadores | `shell/Topbar.tsx` | hecho: menús con `PopoverMenu` |
| Barra del móvil y el panel de detalles | `shell/MobileBar.tsx`, `shell/DetailsDrawer.tsx` | hecho |
| Avisos de arriba | `components/ConnectionBar.tsx`, `StartupNotice` | hecho |
| Avisos pasajeros | `components/Toast.tsx` | hecho |
| Paleta (⌘K) | `components/Palette.tsx` | hecho: `Dialog` con `headless`, a 640; su campo, contado (sección 6) |
| Visor de imágenes | `components/Lightbox.tsx` | hecho |
| Diálogos | los catorce de antes (`ConfirmDialog`, `RestartPrepDialog`, `FolderPicker`, `FolderTrustDialog`, `ProjectActions`, `ProjectDescription`, `TryOpencode`, `ReleaseTurnCard`, `GitInit`, `InstructionsPanel`, `Projects`, `RoutinesCalendar`…) | hecho: todos en `Dialog` |
| Menú viejo | `components/Menu.tsx` | hecho por fuera; su importación de `floating.ts`, contada (sección 6) |
| Perfil Oficina (sin herramientas de desarrollo) | las mismas pantallas, sin git, terminal ni worktrees (`a11y-axe-no-dev`) | hecho: las mismas piezas; ninguna pantalla tiene un diseño propio para Oficina |
| Móvil (todas) | < 900 px, `styles/mobile.css` | hecho: lo de cada pantalla, en su pieza; la letra base del teléfono, contada (sección 6) |
| Diseño | `#/design` (`DesignScreen`, `DesignScale`, `DesignExisting` y las fichas `Design*.tsx`) | hecho: todas las piezas y los tokens, en las tres skins; no falta ninguno |

## 2. Piezas (barridos en todo el código)

| Pieza | Sustituye | Estado |
|---|---|---|
| Iconos (`DesignIcon`) | `components/Icon.tsx` | hecho |
| Botones (`Button`, `IconButton`) | `btn*`, `btnlink`, `xbtn` | hecho: 0 |
| Pestañas | `role="tab"` a mano, `segbtn` | hecho: 0 |
| Etiquetas (`StatusBadge`) | `chip` | hecho: 0 |
| Campos (`Field`…) | `input`, `field`, `*-field`, `switch` | hecho: quedan 4, todos en la sección 6 |
| Controles a mano | `<input>`, `<select>`, `<textarea>` fuera de las piezas | hecho (con los barridos): quedan 8, cinco en la sección 6 y tres en la 7 |
| Casillas e interruptores (`Checkbox`, `Switch`) | `type="checkbox"` sueltos, `switch` | hecho |
| Avisos vacíos (`EmptyNotice`) | `empty` | hecho: 0 |
| Diálogos (`Dialog`) | `modal*` | hecho: 0 |
| Páginas (`Page`) | `page`, `screen-head`, `screen-title` | hecho: 0 |
| Hojas (`Sheet`) | `panel`, `pcard`, hojas a mano | hecho con cada pantalla |
| Buscador de columna (`ColumnSearch`) | su `input` propio | hecho: dibuja `Input` |
| Columna de navegación (`MasterDetail` variante `nav`) | — | nueva con Correo: el único token nuevo, `--s-nav-col-w` |
| Fila en una línea (`ListRow layout="line"`, `check`, `dot`) | filas de correo a mano | nueva con Correo |
| Ventana anclada (`Dialog placement="dock"`) | — | nueva con Correo: sin velo ni trampa de foco; modal por debajo de 900 |
| Árbol con línea guía (`Tree`, `TreeItem`) | `.bt-sc-kids`, `.bt-room-kids` | nueva con Correo; las dos copias de Sesiones pasan a la pieza como deuda |
| Nombres que salen de la escala | `--s-text-group`, `--s-text-title`, `--s-text-title-lg`, `--s-text-bar-title`, `--s-sheet-radius`, `--s-indicator-radius` | hecho: borrados; el freno no deja que vuelvan |
| Importaciones por la puerta | — | 1, en la sección 6 |

**Propuesta abierta:** los enlaces externos que hoy son `<a class="ds-btn ds-btn--link">` (Código
fuente, notas de una versión, instalar Claude Code, abrir en la nube) funcionan y toman el subrayado y
el foco de la pieza, pero usan sus clases por dentro. Conviene que `Button` acepte `href` (o que haya
un `LinkButton`) para que también los enlaces entren por una sola puerta.

## 3. Valores sueltos por hoja de estilos

Lo que el freno cuenta hoy, hoja por hoja. Las hojas que no salen cuentan cero.

| Hoja | Tamaños | Colores | Radios | Anchos | Dónde se explica |
|---|---:|---:|---:|---:|---|
| `web/src/shell/shared.css` | 12 | 47 | 24 | 3 | los colores, en la sección 6; el resto, en la 7 |
| `web/styles/session.css` | 6 | — | 10 | 6 | 1 tamaño, 1 radio y 1 ancho en la 6; el resto, en la 7 |
| `web/styles/start.css` | 3 | — | 4 | 1 | sección 7 |
| `web/styles/projects.css` | 2 | — | 2 | 1 | los tamaños, en la 6; el resto, en la 7 |
| `web/src/screens/tasks.css` | 2 | — | — | — | sección 6 |
| `web/src/screens/task-table.css` | — | — | — | 2 | sección 6 |
| `web/src/screens/task-board.css` | — | — | — | 1 | sección 6 |
| `web/src/screens/workspace.css` | — | — | — | 1 | sección 6 |
| `web/styles/instructions.css` | 1 | — | 1 | — | sección 6 |
| `web/styles/mobile.css` | 1 | — | — | — | sección 6 |
| `web/src/shell/base.css` | 1 | — | 1 | — | sección 7 |
| `web/styles/routines.css` | 1 | — | — | — | sección 7 |
| **Total** | **29** | **47** | **42** | **15** | |

En los TSX: 4 `field`, 8 `control` y 1 `import`; botones, pestañas, etiquetas, páginas, avisos
vacíos y nombres retirados, 0.

## 4. Los pasos

Todos los pasos del plan están hechos. Cada paso llevó su rama, la comprobación rápida, las pruebas
de lo que tocaba, el caso axe de cada pantalla cambiada (también en el perfil Oficina), capturas
antes y después y la base del freno bajada en el mismo cambio.

| Paso | Qué |
|---|---|
| 0 y 1 | La escala y las piezas existentes a la escala |
| 2 | Piezas nuevas en `#/design`: `Page`, `EmptyNotice`, `Dialog`, y `Field` con sus controles |
| 3 y 4 | Iconos |
| 5 | Botones |
| 6 | Pestañas y etiquetas |
| 7 | Campos |
| 8 | Avisos vacíos y diálogos |
| 9 | Correo, rehecho después como cliente diario |
| 10 | Páginas anchas: Tareas, la página de una tarea, Proyectos y Uso |
| 11 | Páginas estrechas, Ajustes y Estado |
| 12 | Proyecto |
| 13 | Automatizar |
| 14 | Columnas de Bandeja y Sesiones |
| 15 | Sesión y chat |
| 16 | Paneles de trabajo de una sesión |
| 17 y 18 | El marco y el móvil |
| 19 | Cierre: valores, campos, nombres retirados, `app.css` y el puente |

El freno, el `--adopt` y el tipo `control` llegaron durante el plan; la especificación se fue
ajustando durante la construcción.

## 5. CSS viejo que queda

**Totales del CSS de `web/`:**

| | Al empezar (`1acbc828`, 4 de diciembre) | Ahora (`1a028e80`, 6 de diciembre) |
|---|---:|---:|
| Todo el CSS de `web/` | 11.997 | 12.340 |
| El sistema (`web/src/design/tokens.css`: la escala y las piezas) | 2.584 | 3.563 |
| Las hojas de pantalla y de componentes | 9.413 | 8.777 |
| De ellas, `web/styles/` | 3.044 | 2.275 |

El total sube 343 líneas porque el sistema creció 979 (las piezas nuevas, la galería y la escala);
las hojas de pantalla bajaron 636. `web/styles/app.css` (682 al empezar) y el puente
`web/styles/tokens.css` (256) ya no existen. `web/styles/print.css` (64) es la vista de impresión y
se queda.

Cada hoja, con sus líneas de hoy. Todas leen solo la escala; lo que aún cuentan está en las
secciones 6 y 7.

| Hoja | Líneas hoy | Qué guarda |
|---|---:|---|
| `web/src/components/composers.css` | 822 | la caja de escribir |
| `web/src/shell/shell.css` | 810 | el marco: barra lateral, barra de arriba, `.screen` |
| `web/styles/session.css` | 749 | la sesión, el chat, Ficheros, Terminal, Versiones, las columnas de tokens |
| `web/src/screens/workspace.css` | 740 | el Asistente, las tarjetas de Te toca, la sesión partida |
| `web/src/screens/projects-home.css` | 570 | Proyecto |
| `web/src/screens/sessions-workspace.css` | 542 | Sesiones y su sala de control |
| `web/styles/routines.css` | 523 | Rutinas, Uso, Ajustes y Estado |
| `web/src/screens/automate-canvas.css` | 434 | el lienzo de Automatizar |
| `web/src/screens/automate-screen.css` | 346 | Automatizar |
| `web/src/shell/shared.css` | 335 | lo compartido sin hoja propia y los literales de color |
| `web/src/screens/task-table.css` | 301 | la tabla de Tareas |
| `web/src/screens/task-board.css` | 280 | el tablero de Tareas |
| `web/src/screens/tasks.css` | 259 | Tareas y la página de una tarea |
| `web/styles/activity.css` | 238 | el panel de actividad |
| `web/src/components/deliverables-reader.css` | 232 | el lector de Entregables |
| `web/src/components/mail.css` | 195 | Correo |
| `web/src/screens/search-usage.css` | 192 | Buscar y Uso |
| `web/styles/projects.css` | 172 | Proyectos, añadir y borrar |
| `web/styles/start.css` | 143 | las puertas, Primera vez, Preparar, la paleta |
| `web/styles/models.css` | 117 | Ajustes › Modelos |
| `web/styles/mobile.css` | 113 | el teléfono |
| `web/src/screens/connectors.css` | 113 | Ajustes › Conectores |
| `web/src/screens/automate-edit.css` | 82 | los editores de Automatizar |
| `web/src/screens/automate-new.css` | 64 | Nueva rutina |
| `web/styles/recipes.css` | 61 | Recetas |
| `web/src/screens/settings-mail.css` | 57 | Ajustes › Correo |
| `web/src/components/task-proposal.css` | 51 | la propuesta de tarea |
| `web/src/screens/project-sessions-list.css` | 35 | las sesiones de un proyecto |
| `web/styles/library.css` | 34 | Skills |
| `web/styles/history.css` | 32 | el panel de Historial |
| `web/src/shell/base.css` | 31 | la base de la página: cajas, enlaces, foco, movimiento reducido |
| `web/styles/instructions.css` | 29 | el panel de Instrucciones |
| `web/src/screens/settings-levels.css` | 11 | Ajustes › Niveles |
| **Total** | **8.713** | sin la impresión (64) |

`web/styles/` no se borró entero: sus hojas guardan ya solo el contenido de su pantalla, con la
escala. Pasarlas junto a su código es orden, no diseño, y va en el trozo que se toque.

## 6. Lo que se queda contado a propósito

Cada excepción con su motivo. Están en la base del freno (`scripts/check-design-baseline.json`):
no pueden crecer sin subir el número en un cambio que se revisa, y la mayoría lleva su motivo
también junto a la regla.

| Excepción | Dónde | Cuenta | Motivo |
|---|---|---|---|
| El editor de Instrucciones | `panels/InstructionsPanel.tsx`, `styles/instructions.css` | 1 control, 1 tamaño, 1 radio | Es un editor de un fichero de instrucciones, en letra de máquina a 13 y con 320 de alto mínimo, no un campo de formulario. El cierre lo dejó como estaba, por encargo. |
| El día del calendario | `screens/RoutinesCalendar.tsx`, `styles/routines.css` | 0 | El día y sus marcas se quedan como estaban; sus 50 % y sus alturas ya los admite el freno, así que no suma nada. |
| La letra base del teléfono | `styles/mobile.css` | 1 tamaño | 15 px en el `body` por debajo de 720, la letra de lo que no es una pieza en el teléfono. El cierre la dejó como estaba, por encargo: las piezas y el texto largo ya llevan su tamaño de la escala. |
| El tablero y la tabla de Tareas | `screens/task-board.css`, `screens/task-table.css` | 3 anchos | El tablero mide 1098 (cinco columnas de 210 y huecos de 12) y sale del tope de 1120 de la página (pieces.md 2.1); la tabla tiene sus anchos mínimos de 900, y de 860 por debajo de 900 de ventana, para desplazarse de lado en vez de aplastar las columnas. Los tres, variables locales. |
| El renombrar | `components/RenameField.tsx`, `styles/projects.css` | 1 campo, 1 control, 2 tamaños | La letra sigue al nombre que sustituye (14 en la tarjeta, 13,5 en la fila) para que el texto no salte al entrar ni al guardar. Con dedo, por debajo de 16, iOS puede ampliar la página: queda como deuda hasta que el renombrar sea una pieza con talla táctil. |
| La caja de escribir | `composer/ComposerFrame.tsx`, `composer/ComposerOff.tsx`, `styles/session.css` | 2 controles, 1 ancho | Es contenido propio (pieces.md 4): `TextArea` le ponía su contorno de foco dentro de una tarjeta que ya se marca, dos marcos a la vez. Mide 900, más que la columna del chat (720), porque la caja no es el chat. |
| Los interruptores de los asistentes | `screens/SettingsModels.tsx` | 2 campos | Los de OpenCode y Claude Code llevan `ref`, `aria-busy` y `aria-disabled`, y devuelven el foco al terminar de encender o apagar; `Switch` no cubre eso. |
| El combobox de la paleta | `components/Palette.tsx` | 1 campo, 1 control | Su `input` es un `combobox` con `aria-expanded`, `aria-controls` y `aria-activedescendant`; `Input` deja fuera `role` a propósito. |
| La importación del menú viejo | `components/Menu.tsx` | 1 importación | Importa `design/floating.ts` por detrás de la puerta. `useFloating` no se abre en la fachada hasta que el menú sea una pieza. |
| Los literales de `shared.css` | `shell/shared.css` | 47 colores | Colores sin equivalente en la escala, declarados una vez como propiedades: papel y vídeo (2), la tinta sobre ámbar (1), el diff (4), la marca de búsqueda (1), el terminal (5), la sombra (1), las columnas de tokens (6, una paleta categórica apta para daltonismo) y el visor de imágenes (3), en claro y en sus dos caminos oscuros. No son colores nuevos: vivían en el puente, que el freno no miraba. Una regla de `shared.css` con un color escrito falla. |
| Los tamaños de Tareas sin escalón | `screens/tasks.css` | 2 tamaños | El código dentro del brief a 0,95 em (sigue a la letra que lo rodea) y la frase de la revisión de una tarea a 1,05 rem; ninguno tiene escalón en la escala. |
| La guía del Asistente | `screens/workspace.css` | 1 ancho | 680: no hay pieza de guía, y 720 es la columna del chat. |
| La leyenda de las columnas de tokens | `styles/session.css` | 1 radio, 1 tamaño | El cuadrado de 2 px de cada color de la leyenda: `--s-radius-sm` (6) lo volvería un círculo y perdería su lectura. Y el 10 px de su recuadro, que ningún escalón pide. |

## 7. Lo que queda contado sin decisión

Restos de valores, no excepciones: llegaron a las hojas de pantalla al vaciar `app.css`, que los movió tal cual para no cambiar nada en pantalla, o son controles que ningún barrido
llegó a pasar. No tienen motivo para quedarse; se bajan a la escala o a su pieza cuando se toque esa
parte, y el freno baja con ellos.

| Dónde | Cuenta | Qué es |
|---|---|---|
| `shell/shared.css` | 12 tamaños, 24 radios, 3 anchos | Lo compartido que venía de `app.css`: filas, etiquetas, tarjetas de espera, menús, avisos y formularios, con tamaños de 12,5, 11,5, 10,5 px y 0,95 em, y radios de 2 a 12. |
| `styles/session.css` | 5 tamaños, 9 radios, 5 anchos | Las reglas de la sesión que venían de `app.css`, al principio de la hoja: el nombre a 17 y cuatro textos a 12,5; los radios de la burbuja (12 / 4), las herramientas, la cola, el código y el terminal; el ancho de 52 rem del texto, las herramientas, el razonamiento y los documentos. |
| `styles/start.css` | 3 tamaños, 4 radios, 1 ancho | Las puertas y Preparar: los dígitos del código a 32, dos textos a 14, la tarjeta de elegir y el ancho de 44 rem. |
| `styles/projects.css` | 2 radios, 1 ancho | El botón «nuevo aquí» (7), y el radio de la tarjeta (10) y el ancho de la rejilla (72 rem), que las reglas propias de la hoja ya tapan más abajo. |
| `shell/base.css` | 1 tamaño, 1 radio | La letra base del `body` (13,5) y el radio de `.panel` (10). |
| `styles/routines.css` | 1 tamaño | La tecla de un atajo, a 11,5. |
| `components/SchedulePicker.tsx` | 1 control | Los días de la semana: casillas dibujadas como botones de una letra; `Checkbox` dibuja una caja. Necesita una decisión: `SegmentedControl` de varios o una pieza propia. |
| `components/TaskReviewDetail.tsx` | 1 control | La caja «Pide un cambio» de la revisión de una tarea: cabe en `TextArea`. |
| `composer/session.tsx` | 1 control | El `datetime-local` de «Más tarde…»: cabe en `Input type="datetime-local"`. |
