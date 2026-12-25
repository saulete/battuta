# Battuta: especificación pública (el núcleo)

Esta es la especificación del núcleo: lo que corre en un ordenador o en un servidor, se usa desde el
navegador o el móvil, y lanza, ve y habla con las sesiones de los asistentes de IA (Claude Code y
OpenCode) de todos los proyectos, con el chat dentro y sin terminales. Cada núcleo es de una persona.
Describe el comportamiento y las fronteras; el código y las pruebas son la referencia de
detalle. Servir a varias personas en un mismo servidor no forma parte de este repositorio: se hace por
fuera, sobre el contrato de extensión.

## 1. Qué es y qué no es

**Qué es.**

- Un proceso que escucha en `127.0.0.1` si no se cambia (en un servidor, en un contenedor con su
  volumen y detrás de HTTPS) y habla con una instancia de un motor por sesión. Hay dos asistentes:
  Claude Code y OpenCode. Ninguno es obligatorio: cada uno se enciende o se apaga en Ajustes ›
  Asistente (en un servidor, OpenCode solo si quien lo administra lo permite), y sin
  ninguno listo el primer arranque ofrece, donde se puede, probar OpenCode con sus modelos gratuitos.
  OpenCode está en pruebas. Lo que es propio de Claude Code se dice en «Propio de Claude
  Code» (sección 5).
- El sitio donde se ve lo que espera al usuario («Te toca»), sus sesiones por proyecto y lo que está
  trabajando («Sesiones»),
  las rutinas, los worktrees y los paneles del proyecto (terminal, ficheros y control de versiones).
- Una pieza genérica: no sabe nada de ningún proyecto concreto y no trae datos de nadie.
- Portable y traducible: macOS, Linux y Windows, probados los tres; castellano e inglés desde el primer
  día.

**Qué no es.**

- No es un servicio para varias personas: el núcleo es de una persona y no tiene cuentas, equipos
  ni datos en la nube. Varias personas en un servidor llegan con una capa aparte, sobre el contrato
  de extensión (sección 3), y el núcleo nunca supone una persona por máquina.
- No es otro motor: no reimplementa el agente, las herramientas ni la configuración; usa los del
  motor y respeta sus ficheros.
- **Tareas es un gestor de tareas, de una persona:** `#/tasks` guarda lo que no quieres olvidar, lo
  enseña en una tabla por etapa (Por empezar · En marcha · Esperando · En revisión · Hecha; Descartada,
  oculta), con el tablero como otra vista, y deja filtrarlo por proyecto, etapa y Hoy · Próximo ·
  Algún día, con deshacer; una tarea principal se parte en subtareas, cada una con su sesión y su
  revisión. Es la lista de pendientes de quien usa Battuta, no
  un Trello de equipo ni un gestor de incidencias: las etapas son fijas, sin columnas propias ni
  fuentes externas, y lo que hacen los agentes se ve en las vistas de trabajo.
- No es un IDE completo: el editor propio es ligero, sin LSP, depurador ni extensiones.
- No guarda credenciales en claro: van al almacén de secretos del sistema o, donde no lo hay,
  cifradas en el fichero de Battuta (sección 4).

## 2. Reglas que protegen

| Regla | Qué protege |
|---|---|
| **Genérico.** Ni proyectos, ni nombres, ni rutas, ni costumbres de una persona en el código, los textos, los ejemplos o las pruebas | Que se pueda usar en cualquier equipo |
| **No leer `~/.claude/settings.json`** ni `.credentials.json`; no escribir la configuración de Claude Code | Secretos de la persona |
| **Ninguna credencial en claro en ficheros,** ni en el repositorio ni en `BATTUTA_HOME`. Las que hagan falta, en el almacén de secretos del sistema; donde no lo hay (un contenedor), cifradas en el fichero de Battuta (§4) | Secretos |
| **Solo en `127.0.0.1`, o detrás de HTTPS en un servidor,** y siempre con token o sesión, comprobando `Host` y `Origin` en cada petición, también la de eventos | Que otra web no pueda manejar las sesiones |
| **Una conversación, un proceso.** Battuta no abre una sesión que tiene un proceso vivo en otro sitio (IDE, terminal, un huérfano): la mueve o espera | Un transcript partido |
| **Nada se borra sin vuelta atrás.** Lo que se quita va a la papelera 7 días; lo irreversible confirma | Datos |
| **El panel de Ficheros no lee ni escribe fuera de la carpeta del proyecto** (o de su worktree). Lo que el servidor lee fuera tiene su ruta exacta y se enseña en solo lectura; nunca abre las carpetas de Claude Code ni de Battuta | Secretos y datos de otros proyectos |
| **Lo de Battuta es de Battuta.** Battuta no escribe la configuración de ningún motor; se la entrega al lanzar | Que la configuración de la persona siga siendo suya |
| **Una carpeta de sistema nunca es un proyecto ni se indexa** (`src/system/system-folders.ts`): la carpeta personal entera y la de cualquier cuenta (también bajo `/var/home`, la de una cuenta de dominio `/home/DOMINIO/<x>` y las de Windows vistas desde WSL), la carpeta de las cuentas, la raíz de un disco o volumen, lo que cuelga de `Library`, `AppData`, `.local`, `snap`, `Applications`, `.config`, `.cache` o `.var` de cualquier cuenta, y las del sistema (`/System`, `/usr`, `/etc`, `/lib`, `/nix`, `/snap`, los almacenes de `/var`, `C:\Windows`, `Windows.old`, `Program Files` y sus nombres cortos…). `/tmp`, `/var` y `/private/var/folders` en sí, y lo de dentro de este último, también. No lo son: una carpeta creada dentro de una temporal para un proyecto (`/tmp/x`, la `T` de `var/folders`, `AppData\Local\Temp\x`), ni lo que cuelga de la carpeta de una nube (`Library/CloudStorage/<proveedor>/…`, `Library/Mobile Documents/<contenedor>/…`; esas raíces sí lo son) | Que Documental no copie registros, cachés ni descargas de la persona |
| **Lo que va en el código, en inglés;** los textos de la interfaz, en ficheros de idioma | Que se pueda traducir y liberar |

## 3. Arquitectura

| Pieza | Qué es |
|---|---|
| **Lenguaje** | TypeScript de punta a punta |
| **Servidor** | Node ≥ 24, que ejecuta los `.ts` directamente; `tsc --noEmit` comprueba los tipos. HTTP con `node:http`, sin framework |
| **Motores** | Claude Code con el Agent SDK de TypeScript, versión fijada exacta, con una consulta viva por sesión. OpenCode por ACP (Agent Client Protocol), con su programa en una versión fijada que Battuta descarga y comprueba al encenderlo |
| **Claude Code** | El `claude` más nuevo del `PATH` (con varias instalaciones, gana la de versión más alta) si llega a la versión mínima fijada en Battuta (`CLAUDE_MIN`, hoy 2.1.329, la que trae el SDK en uso); si no llega, no hay ninguno o no responde, el que trae el SDK. Un `claude` por debajo de la mínima sin copia que lo sustituya se usa y Estado avisa; una sesión con el servidor MCP de Battuta no arranca con él (el SDK lo dice con su versión), porque ese servidor le llega por la entrada estándar y nunca en la línea de órdenes. La mínima solo sube cuando un SDK nuevo lo exige y tras las pruebas en vivo. `BATTUTA_CLAUDE_PATH` lo fuerza y nunca se sustituye: por debajo de la mínima, Estado avisa y sus sesiones no arrancan; el chat dice que hay que actualizarlo. Con más de una instalación, Estado y `battuta doctor` dicen las otras, cada una con su versión o «no responde» (no las que no dicen ser Claude Code ni la forzada) |
| **Página** | Preact con señales, empaquetada con esbuild. CodeMirror 6, xterm.js, marked con DOMPurify, Mermaid y KaTeX se cargan al usarse |
| **Transporte** | Server-sent events para lo que empuja el servidor, con número de secuencia y puesta al día al reconectar; POST con JSON para lo que hace el usuario. WebSocket solo para la terminal |
| **Validación** | `zod` para los ficheros de datos y la entrada de la API |
| **Pruebas** | `node --test`, con un engine falso. Sin sesiones reales |
| **Idiomas** | `t()` propio, ficheros JSON por idioma e `Intl` para fechas, números y monedas |

Un cuerpo que no pasa el esquema de su ruta responde `400 { error: 'invalid', fields: [{ path,
code }] }`: los `issues` de zod, solo la ruta del esquema y su código, con cada ruta limitada a 200 y
50 campos como mucho, sin repetidos y sin `unrecognized_keys` (sus claves las escribió quien pide).
Una ruta puede llevar una clave que escribió quien pide (`invalid_key`), acotada por ese límite;
nunca viaja el valor recibido. Quien solo mire `error` sigue igual; una extensión que no lea `fields`
no cambia.

**Carpetas y fronteras.**

```
src/
  main.ts            arranque y órdenes
  wiring.ts          el único sitio que une las piezas
  wiring/            las fases de vida de createApp
  engine/            lo único que importa el SDK
  system/            lo único que toca disco, procesos, el sistema operativo y ~/.claude
  server/            HTTP, autenticación, flujo de eventos y rutas
  core/              sesiones, Te toca, cola, permisos, proyectos, worktrees, rutinas…
  shared/            tipos compartidos e i18n/
web/
  src/               la página (Preact)
  styles/            tokens de color y el resto
test/                pruebas y datos de ejemplo
```

- **`engine/`** expone unos pocos verbos (lanzar, escribir, interrumpir, modelo, permisos, cerrar,
  contexto, modelos, comandos, cuenta, Remote Control) y traduce los mensajes del SDK a un
  vocabulario propio y pequeño de eventos. Los tipos del SDK no salen de `engine/`.
- **`system/`** es lo único que toca el disco, los procesos hijos, `~/.claude`, `BATTUTA_HOME`, el
  almacén de secretos, el arranque automático y las notificaciones nativas.
- **Lo demás es directo:** las rutas llaman a los servicios de `core/`; las funciones puras viven
  junto a quien las usa.
- **Una función de tres ficheros o más vive en su carpeta de `core/`** (`core/mail/`)
  con una sola fachada: desde fuera solo se importa la fachada y sus tipos de error. El tamaño de los
  ficheros y las demás reglas de forma están en CONTRIBUTING, «Architecture».
- **Una prueba vigila las fronteras:** el SDK solo se importa en `engine/`; `node:fs`,
  `node:child_process`, `node:os` y `node:sqlite`, solo en `system/` (y en las pruebas). Fuera de
  `engine/`, ningún código lee los nombres de herramienta de un asistente ni los campos de la entrada
  de una herramienta: la página y el servidor deciden por la vista neutra (`toolCall`). La prueba
  cuenta las lecturas directas de la entrada, las formas de pasarla a una variable (alias,
  desestructurar), los nombres de campo y de herramienta de Claude Code; lo que aún las tiene (reglas de
  «Permitir siempre», preguntas y planes, los lectores de las transcripciones de Claude Code) figura
  con su número exacto de lecturas y la etapa del contrato de asistentes que las quita, y la prueba falla si cambia.
- **ACP donde ACP tiene la palabra, Battuta donde no.** El vocabulario interno usa los nombres de ACP
  v1 (Agent Client Protocol, Apache-2.0) cuando ACP tiene el concepto, y nombres propios en inglés
  cuando no; `src/shared/acp.ts` copia esa parte y `test/acp-schema.test.ts` la compara con el
  esquema oficial fijado (`@agentclientprotocol/sdk`, versión exacta). Una versión nueva de ACP solo
  cambia el traductor de cada asistente, nunca los datos guardados.

  | Qué | De ACP v1 | De Battuta |
  |---|---|---|
  | Llamada a una herramienta | `kind` (`ToolKind`), `title`, `locations`, `content` con `diff` (`path`, `oldText`, `newText`), estados (`ToolCallStatus`) | `detail` (orden, descripción, patrón y carpeta de una búsqueda, dirección, consulta, subagente); `name` e `input` del asistente (`input` es el `rawInput` de ACP) |
  | Permisos | tipos de opción (`PermissionOptionKind`) | la regla de «Permitir siempre», «Aceptar ediciones», el modo de permisos guardado |
  | Plan y uso | `PlanEntry`, `UsageUpdate`, `Cost`, `StopReason`; `Usage` de la respuesta de `session/prompt` (parte inestable de v1, copiada de `schema.unstable.json`) | tokens por turno tal como se guardan (el razonamiento dentro de la salida), origen del coste, acumulado del asistente, límites del plan |
  | Sesión | — | asistente (`assistant`), cola, tareas de fondo y programadas, «responde a», tabla de capacidades |

**Órdenes.**

| Orden | Qué hace |
|---|---|
| `npm install` | Instala. `node-pty`, opcional, solo para la terminal |
| `npm start` (`battuta start`) | Arranca en `127.0.0.1:8790` (`BATTUTA_PORT`; nunca lee `PORT`, que las plataformas ponen por su cuenta). Instancia única |
| `battuta open` | Abre la página con el token |
| `battuta stop` | Para Battuta con orden; en Windows es la forma de pararlo |
| `battuta wait-free` | Espera a que lo que trabaja acabe, para desplegar sin cortar |
| `battuta doctor` | Lo mismo que Estado, en la terminal |
| `battuta rotate-token` | Cambia el token; las pestañas abiertas piden volver a entrar |
| `battuta set-password` | Define la contraseña de esta instalación (sin usuario); cierra las sesiones abiertas |
| `battuta autostart install` / `remove` | Prepara el arranque al iniciar sesión. Lo ejecuta la persona; Battuta no lo instala solo. En macOS, volver a instalarlo con Battuta en marcha la para y la arranca con el fichero nuevo: lo hace un proceso aparte que espera a que launchd suelte el anterior, así que sigue aunque se lance desde una terminal de la misma Battuta |
| `battuta mcp` | Puente por stdio de una sesión: la dirección y la credencial van en su entorno; por la salida, solo MCP |

**El idioma del entorno.** launchd (el arranque automático al iniciar sesión y el `launchctl
kickstart` de una actualización) y el Finder no dan `LANG` al proceso. En macOS, sin `LANG` ni `LC_ALL`,
Battuta toma al arrancar el idioma del sistema (`AppleLocale`): quita lo que va tras `@` y la escritura
(`Hans`), cambia `-` por `_` y lo usa solo si esa localización está instalada (`locale -a`); sin una
región válida (`es_419`), una instalada del mismo idioma (`es_ES.UTF-8`); si no, `en_US.UTF-8`, y si
tampoco, ninguno, nunca uno inválido. Lo hace antes de leer o arrancar nada, así que
las sesiones de Claude Code y de OpenCode y lo que ejecutan lo heredan. Un `LANG` ya puesto se respeta;
en Linux, Windows y el contenedor no se toca nada.

**Instancia única.** `battuta.lock` en la carpeta de datos dice qué proceso la tiene y en qué
puerto. Un bloqueo cuyo proceso no demuestra tener el token se da por caducado, salvo si está
arrancando: un proceso vivo que lo escribió hace menos de 90 s. Entonces `start` y `open` (no `stop` ni `wait-free`, que contestan al momento) esperan
a que responda (como mucho 120 s, contados con un reloj que no mueve la hora del sistema), releen
el bloqueo en cada vuelta y abren esa misma Battuta; si el proceso muere, vuelven a intentarlo. Una
hora de arranque en el futuro no cuenta como reciente. Un bloqueo caducado se aparta con un nombre
único y solo se borra si lo apartado es el que se leyó: el mismo texto y la misma hora de cambio, y el
mismo fichero (`dev`/`ino`) donde el sistema lo dice. Si otra instancia lo había tomado
entretanto, su bloqueo vuelve a su sitio; si ya no puede volver, porque una tercera ocupó el sitio, se
queda apartado, se dice en el log y nunca se borra a ciegas. Justo antes de apartarlo se vuelve a
mirar, para que el hueco entre la comprobación de su dueño (hasta segundos) y el `rename` sea de
microsegundos. Al tomar el bloqueo, Battuta quita los apartados de hace más de un día cuyo proceso
ya no existe. `setPort`, como `release`, solo escribe sobre su propio bloqueo (su token). El dueño
renueva un latido (`heartbeatAt`) cada 10 s; un latido de menos de 90 s cuenta como vivo aunque el
puerto no responda, y uno en el futuro también: un reloj atrasado no caduca un bloqueo vivo. Un
latido caducado, o un bloqueo de una versión anterior sin latido, se trata como caducado. Un bloqueo
con nuestro mismo `host` y nuestro mismo pid es el que dejó un arranque anterior (en un contenedor se
es siempre el pid 1), nunca un dueño vivo: se toma. Cada latido escribe un temporal y lo renombra; si
la escritura o el `rename` falla, borra el temporal. Si el dueño, al latir, encuentra otro token o el
bloqueo ya no está, ya no lo tiene: deja de atender peticiones, cierra los procesos hijos (motores de
las sesiones, terminales, rutinas en marcha) **sin guardar nada en la carpeta de datos** y sale con
código 75, diciéndolo en el registro; un supervisor lo vuelve a arrancar y espera el bloqueo como
cualquier otro. Un error al leer el bloqueo que no sea `ENOENT` (un antivirus, un volumen de red, un
`EMFILE`) no es una pérdida: se reintenta en el latido siguiente, y se dice en el registro si se repite.
El bloqueo guarda también la máquina que lo escribió (`host`: el nombre del equipo, o el id del
contenedor; uno de antes no lo tiene). Desde otra máquina, su pid y su escucha no se pueden comprobar,
así que un bloqueo de otra máquina con latido reciente no se toma: `start` espera hasta 100 s,
releyendo el latido. Un latido que cambia entre dos lecturas cuenta como vivo, sea cual sea su hora;
si en la primera lectura ya parece caducado, se espera un latido (unos 15 s con el sondeo) y se vuelve
a leer: solo se toma si no cambió. Si sigue latiendo, sale con el mensaje. No se abre el
puerto de la otra máquina: la prueba de identidad se hace contra `127.0.0.1:<puerto>`, que desde otro
contenedor no es el suyo. Un bloqueo de otra máquina sin latido (una versión anterior) conserva la
espera de arranque de 90 s y luego se toma, diciéndolo: es el límite de la transición. Cuando se toma
uno de otra máquina se dice bien alto: una línea en el registro y otra en Estado («Carpeta de datos»),
que duran lo que este proceso. El texto dice que tras un despliegue o un contenedor recreado no hay
nada que hacer, y que si otro Battuta sigue en marcha sobre el mismo volumen hay que pararlo: un
volumen de datos es de un solo contenedor. **Límite de relojes:** si dos máquinas difieren en más de
90 s y el latido no cambia entre dos lecturas, un bloqueo vivo puede parecer caducado; se cuenta con
la deriva normal de NTP.

**git, en un solo sitio.** `system/git-bin.ts` encuentra git para todo Battuta, y una prueba falla
si otro fichero lo ejecuta por su nombre. En macOS, `/usr/bin/git` sin las herramientas de línea
de órdenes solo abre la oferta del sistema de instalarlas: si es el único git y no hay git real
detrás (`DEVELOPER_DIR` o `xcode-select -p`), git cuenta como ausente y no se ejecuta. Un git de
otra carpeta se usa siempre. Un git ausente se vuelve a buscar a los 30 s: instalarlo no pide
reiniciar. Sin git, el historial no guarda versiones y lo dice; Estado lo marca como problema solo
con Control de versiones encendido.

**Un git propio para las sesiones en un Mac sin herramientas**. Claude Code ejecuta
`git ls-files` al empezar cada sesión, y `/usr/bin/git` abriría la oferta de instalar las
herramientas. Solo en macOS y solo mientras git cuenta como ausente por esa razón, las sesiones, las
rutinas de script y las de la nube que lanza Battuta llevan delante en el `PATH` la carpeta
`macos-git-stand-in` de la carpeta de datos de la persona, con un único `git`: un script `sh` que
nunca ejecuta `/usr/bin/git`. Si ya hay un git real detrás (la misma regla: `DEVELOPER_DIR` absoluto,
o `xcode-select -p`, con su `usr/bin/git` o el del paquete de Xcode), le pasa la orden; si no, la pasa
al primer otro `git` del `PATH` (uno instalado después), solo en carpetas absolutas (nunca `.`, el
git de un proyecto), sin expandir comodines, saltándose a sí mismo, a otra copia suya (la reconoce
por una línea propia) y a `/usr/bin/git` (también si se llega a él por la carpeta de desarrollo `/`).
Recuerda en `BATTUTA_GIT_TRIED` los `git` del `PATH` a los que ya pasó la orden en esa cadena: un
envoltorio que vuelve a buscar `git` en el `PATH` (asdf, mise) llega al siguiente y nunca da vueltas.
Si no hay ninguno, dice en stderr, en el idioma de Battuta, que git no está y cómo instalar las
herramientas, y sale con 127; también en el caso raro de que un gancho de ese git vuelva a poner el
`PATH` de la sesión. Cubre lo que Claude Code ejecuta él mismo al empezar; una orden `git` que la
sesión escriba en su terminal pasa por la shell que esta prepara, que puede reordenar el `PATH` y
llegar a `/usr/bin/git` (sin comprobar aún en un Mac sin herramientas). El terminal de Battuta no la
lleva: su shell de inicio puede reordenar el `PATH`, y ahí la oferta del sistema es lo que conviene.
La carpeta solo tiene ese fichero y solo la persona puede entrar (0700). En cada lanzamiento (una
comprobación a la vez, así que varios lanzamientos juntos la encuentran lista, y otra vez si otro
Battuta en la misma carpeta de datos le quitó un temporal; lo que dijo `findGit` se guarda 30 s) se
comprueba que la carpeta de datos es de la persona y nadie más puede escribir en ella, y que la
carpeta del script es suya, no es un enlace, nadie más puede escribir, contiene exactamente ese
fichero y su contenido es el esperado (el de otro idioma se reescribe sin más). Si no, se corrige
(sobra un fichero, otros permisos, otro contenido) o, si es un enlace, de otra cuenta o la carpeta de
datos no es solo de la persona, no se añade; las dos cosas quedan en el registro de Battuta. El límite es el
del resto de la carpeta de datos: la misma cuenta puede cambiarla (también con una ACL de macOS, que no se mira) entre una comprobación y el
lanzamiento. Con git real, en Linux, en Windows y en el servidor el `PATH` no cambia.

**La versión empaquetada.** `packaged.json`, junto al código que corre, la distingue de
una copia desde el código. No es un checkout: no llama a git sobre su carpeta al arrancar, su
versión sale de ese fichero y no sigue `main` con git: se actualiza a versiones publicadas. Sus dos scripts fijan
`BATTUTA_APP` con la ruta de la app: `Contents/Resources/bin/battuta` (la entrada estable, que usa
el arranque automático) y `Contents/MacOS/Battuta` (el icono, `src/launcher.ts`). El arranque
automático apunta a esa entrada, nunca al `node` del `PATH`, y se niega mientras la app corre
desde un volumen de solo lectura (la imagen de disco) o desde la copia temporal de macOS; el icono
pide entonces moverla a Aplicaciones. Sin `BATTUTA_APP` (la app arrancada sin sus scripts) pide abrirla
desde su icono. Los textos de entrada y de la terminal dicen «ábrela desde su
icono» en vez de `npm run open`.

**Versiones publicadas.** Cada versión publicada es una etiqueta y una versión publicada en
GitHub con un manifiesto firmado (`docs/releasing.md`). Las versiones sin firma (v0.3.0 a
v0.5.0) son la excepción: código y contenedor, sin firma ni paquete, y por eso sin claves de confianza
(abajo). La v0.5.0 es la primera del repositorio público y la primera etiqueta que tiene.

- **Quién mira:** la app y un contenedor buscan una versión nueva unos minutos después de arrancar
  y luego cada hora, con un margen al azar. Una copia con git no mira: sigue `main` en «Actualizar
  Battuta», como antes.
- **Una copia con git, al actualizar:** antes de aplicar guarda el commit con el que corre en una
  referencia local por worktree (`refs/battuta/previous/<hash de su carpeta>`), y la comprueba antes
  de seguir. Si el historial se reescribe mientras corre, la actualización sigue. La vuelta, en el
  núcleo y en el ayudante, deja `main` en el historial nuevo y arranca el commit guardado **detached**,
  sin mover la rama; la página ofrece «Volver a main». Si git ya no tiene el objeto o no se puede
  guardar la referencia, se niega con `started-gone` y ofrece «Reiniciar con la versión de la carpeta»
  en el mismo sitio.
- **Vuelta al arranque automático (macOS):** una copia arrancada a mano (una terminal, `npm start`)
  con el arranque automático instalado no se queda fuera de él. Al actualizar o con «Reiniciar
  Battuta», si `~/Library/LaunchAgents/dev.battuta.plist` arranca esta misma Battuta (su `main.ts`,
  su carpeta de datos y las mismas variables `BATTUTA_*` que el proceso que corre, salvo
  `BATTUTA_SUPERVISED`), el ayudante la arranca con `launchctl kickstart` y no con un proceso suyo;
  si `launchctl` falla, la arranca él en el acto, y si launchd no arranca nada en 20 s, también. Al
  volver atrás usa `kickstart -k`, que sustituye la versión que el job tenga en marcha. Bajo launchd
  vuelve a tener quien la relance y los permisos de carpetas que macOS dio al arranque automático:
  fuera de él, un flujo que lee Descargas falla con `EPERM`. Un job de otra copia, de otra carpeta de
  datos o con otro entorno (otro puerto, dirección, URL pública o clave) no se toca: se reinicia como
  antes. En macOS, la ficha de «Te toca» de una ejecución que falló con `EPERM` dice qué permitir en
  Ajustes del Sistema › Privacidad y seguridad.
- **Dónde y cómo:**
  - piden `release.json` y su firma a `github.com/<repositorio>/releases/latest/download/`, sin
    usar la API, que limita las consultas por dirección;
  - solo por HTTPS; las redirecciones solo a los servidores de GitHub, cinco como mucho, con tamaños
    y plazos máximos;
  - la firma se comprueba con las claves del código, y solo cuenta una versión mayor que la que
    corre;
  - no se envía nada de la persona, y un fallo no se avisa.
- **Qué ve la persona:** Ajustes › Acerca de enseña la versión nueva con «Ver novedades», que abre
  la página de la versión, construida con el número y nunca con lo que dice el manifiesto.
  - En la app, si la versión pide otra estructura, una versión mínima de partida o no trae paquete
    para ese equipo, dice que hace falta su instalador.
  - En un contenedor, solo avisa: «Pídeselo a quien administra este Battuta».
  - **En Te toca:** una tarjeta en «Avisos», al pie, «Battuta X disponible», que se enseña y no
    cuenta (no espera trabajo de nadie). «Ver novedades» abre un diálogo con las notas firmadas en
    el idioma de la página (o en el otro si faltan), como texto y nunca como HTML, y el enlace a la
    página de la versión. En la app ofrece «Actualizar a la X», con la misma confirmación que
    Ajustes; si hace falta su instalador, «Descargar el instalador» abre la página de la versión; en
    un contenedor dice a quién pedírselo. Durante una actualización dice la fase y lleva a Ajustes.
    «Ocultar» la quita para esa persona hasta una versión mayor: `release-seen.json` en su carpeta de
    datos, solo desde la página con sesión. No sale en una copia con git, con la búsqueda apagada ni
    para la versión que falló en ese equipo.
  - El punto de Ajustes en la barra lateral sale también por una versión publicada que la persona
    no ha ocultado, y lo dice en el nombre del botón.
- **Apagarlo:** `BATTUTA_UPDATE_CHECK=0` lo apaga en cualquier modo. En la app de un equipo de una
  persona, también el interruptor «Buscar versiones nuevas cada hora» (`updateCheck` en
  `settings.json`). Una app servida a otros (`BATTUTA_PUBLIC_URL`) o con una extensión no lo
  enseña ni lo tiene en cuenta: no es de una persona sola, y nadie podría volver a encenderlo.
- **Cuántas consultas:** una por proceso (una por cada Battuta de una persona), que comparten todas
  sus pestañas, y como mucho una por minuto aunque se pulse «Comprobar» seguido.
- **Sin claves de confianza** (`RELEASE_KEYS` vacío: una versión publicada antes de firmarlas)
  no consulta nada, ni al arrancar ni cada hora, y no es un fallo: la vista lleva `off: 'unsigned'`,
  sin «Comprobar», sin interruptor y sin tarjeta en Te toca. Ajustes › Acerca de dice que esta
  versión no busca versiones nuevas por sí sola y cómo se actualiza: en un contenedor, construyendo
  la imagen otra vez desde una copia al día del repositorio; en la app, instalando la nueva en lugar
  de esta. Esto va antes que `BATTUTA_UPDATE_CHECK` y que el interruptor, que no podrían encenderla.
  Con claves, todo sigue como arriba.
- **El resultado:** una consulta que falla (sin red, sin firma válida) dice «No se ha podido
  comprobar», nunca «No hay ninguna versión nueva», y conserva lo que se había encontrado.
- **Con un proxy:** Node no usa `HTTPS_PROXY` salvo con `NODE_USE_ENV_PROXY=1`; detrás de un proxy
  hay que arrancar Battuta con las dos.

**Versiones fuera de la app.** Las versiones que descarga «Actualizar» van en la carpeta de
cada persona, fuera de la app (`~/Library/Application Support/Battuta/versions/<x.y.z>`), con la
misma estructura que la copia de la app: `node/bin/node`, `app/src/main.ts`, `app/src/launcher.ts`,
`app/packaged.json`, `VERSION` y `LAYOUT`. `versions/current` es un fichero de texto con la versión
que corre. Los dos scripts de la app usan esa versión solo si se cumple todo esto: es mayor que la
suya; la carpeta, la versión y los ficheros que ejecutan son de esa persona, no son enlaces y nadie
más puede escribirlos (tampoco por una ACL); y su `node` responde. Si no, corre la copia de la app:
un instalador más nuevo gana a una descarga más vieja, y un puntero roto cae a la app. Sus propias
herramientas salen de `/usr/bin` y `/bin`, nunca del `PATH` de quien los llama.

Mientras se cambia de versión, el ayudante deja `versions/pending` («paso origen destino pid») y
renueva `pending.beat` cada pocos segundos. Escribe `current` antes de decir `switched`, los dos por
renombrado. El ayudante solo cuenta como vivo con su pid vivo (ni 0 ni 1) y un latido de entre 2 s en
el futuro y 15 s de antigüedad. Según el paso:

- `switched` con el ayudante vivo: el destino.
- `copying` o `copied` con el ayudante vivo: no arranca nada hasta que cambie; pasados dos minutos
  se niega con un aviso en vez de poner un segundo proceso sobre los datos.
- `rolling-back`, el ayudante muerto o un paso desconocido: el origen. Un origen que no es mayor
  que la copia de la app es la app. Si el origen falta o está dañado, se niega con un aviso que
  pide el instalador más reciente (el del origen o posterior, que entonces corre como copia de la
  app), antes que correr una copia más vieja sobre datos que tocó una más nueva. Un `pending` que
  no se entiende corre la app: nada más podría, y ningún instalador lo borraría. El aviso sale en
  un diálogo desde el icono y en el registro desde la línea de órdenes y el arranque automático.

Lo que el ayudante tiene que respetar: escribir `current` antes de decir `switched`; decir
`rolling-back` solo cuando ya no escribe datos; y borrar la carpeta del origen solo después de
quitar `pending`.

**Tomar una versión (`src/system/release-install.ts`).** Antes de cambiar a una versión, la app
la descarga y la deja lista en `versions/<x.y.z>`:

- **El manifiesto:** la propia instalación lo verifica con las claves del código, sin fiarse de quien
  la llama.
- **La carpeta:** `Battuta/` y `versions/` son solo de esa persona (0700; si ya existían más
  abiertas, se cierran). Se rechazan si son un enlace, si son de otra cuenta, si otros pueden
  escribirlas o si una ACL se lo permite.
- **Una a la vez:**
  - un bloqueo con el pid, escrito entero de una vez;
  - el de un proceso que ya no está, o de más de dos horas, se quita renombrándolo, así que de dos
    que lo encuentran caducado solo uno se lo queda;
  - cada uno solo quita el suyo;
  - lo que dejó una instalación cortada (`.incoming-*`, `*.partial`) se borra al empezar la
    siguiente, aunque no se pudiera escribir.
- **Nunca:** mientras hay un cambio de versión en marcha (`pending`), sobre la versión de `current`
  ni sobre la carpeta del código que corre.
- **Antes de descargar:** hace falta espacio para el paquete y lo que descomprime (firmado en el
  manifiesto: bytes y número de entradas), con margen.
- **El paquete:** sale de la etiqueta de esa versión (`releases/download/v<x.y.z>/<fichero>`),
  nunca de «latest». Su tamaño y su sha256 se comprueban con el manifiesto mientras llega y antes de
  descomprimir nada.
- **Descomprimir:** con `/usr/bin/tar`, por su ruta, sin el entorno de Battuta y sin dueños,
  atributos extendidos ni ACL.
- **Lo descomprimido:**
  - solo carpetas, ficheros y enlaces que no salen de la versión, ni escritos ni resueltos;
  - sin enlaces duros ni bits setuid, setgid o sticky;
  - nada que otros puedan escribir (y el dueño siempre puede, para poder borrarlo);
  - ni `release.json` ni su firma, que solo escribe la instalación;
  - exactamente las entradas y los bytes firmados;
  - `VERSION`, `LAYOUT` y `packaged.json`, ficheros normales, dicen esa versión, para ese equipo y
    con una estructura que la entrada conoce;
  - su árbol es el que firmó el manifiesto (`release-tree.ts`: cada carpeta, cada fichero por su
    sha256 y cada enlace, con los nombres en NFC, sin dos nombres iguales en NFC, sin los modos y
    sin los restos del Finder).
- **Lo que el paquete deja fuera:** el SDK de Claude (`@anthropic-ai/claude-agent-sdk`) y su
  paquete por sistema, con el binario de Claude Code. Su licencia no da permiso escrito para
  redistribuirlos (`src/system/release-external.ts`), así que se descargan aparte:
  - solo de `registry.npmjs.org`, por HTTPS y sin redirecciones a otro servidor;
  - con la versión exacta y la suma `sha512` del `package-lock.json`, que repite el manifiesto
    firmado (`npm`), comprobada antes de descomprimir;
  - descomprimidos en `app/node_modules/<nombre>` con las mismas reglas que el resto;
  - su `package.json` tiene que decir ese nombre y esa versión.

  Su árbol queda apuntado en `external.json`, junto con las carpetas que la instalación creó para
  ellos, y la comprobación tras arrancar lo revisa aparte. Esa parte no está firmada: encuentra
  accidentes. Sin red, con el registro caído o con una red que deja llegar a GitHub pero no a
  `registry.npmjs.org`, la instalación falla con el error de red y la versión que corre sigue
  intacta. El paquete por sistema tiene que traer `claude` ejecutable. `@anthropic-ai/sdk` (Apache-2.0) sí va dentro.
- **En un contenedor:** la imagen tampoco lleva el SDK ni su Claude Code; el `Dockerfile`
  los quita en el mismo paso que los instala y la construcción falla si queda alguno. Battuta los
  descarga al arrancar (`src/system/sdk-store.ts`):
  - del registro, con la versión y la suma del `package-lock.json` de la imagen y las mismas
    comprobaciones que arriba;
  - en `BATTUTA_HOME/sdk/<versión>` del volumen: una copia por instalación (la carpeta del
    servidor, no la de una persona), unos 400 MB. Las carpetas son del usuario de Battuta; una copia
    que otro usuario puede escribir, que es un enlace o que no está entera no se usa. Un reinicio no
    descarga otra vez; una imagen con otra versión fijada descarga la nueva y borra la anterior
    cuando la nueva está lista;
  - `ready.json` guarda el árbol de cada paquete, que se comprueba en cada arranque y antes de que
    el servidor importe el SDK; si cambió, la copia está dañada y se descarga otra vez. Eso encuentra
    accidentes, no un ataque: las sesiones corren con el mismo usuario que Battuta, que ya puede leer
    el token y los secretos de esa carpeta, y podrían reescribir el árbol y su registro a la vez.
    Separar a las personas entre sí es de la capa de varias personas;
  - antes de darla por lista, su Claude Code tiene que contestar `--version` (un volumen montado
    `noexec` no deja);
  - las dependencias que el SDK pide (`zod`, `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`) son
    las de la imagen, por enlaces;
  - `BATTUTA_HOME/sdk/bin/claude` apunta a su Claude Code. Battuta pone esa carpeta la última en el
    `PATH` de su terminal y de sus sesiones (uno instalado en la imagen va antes), nunca en el
    `PATH` de la imagen: root, que prepara el contenedor al arrancar, no usa nada que el usuario de
    Battuta pueda escribir.

  Battuta arranca sin el SDK: el motor lo carga la primera vez que una sesión lo necesita, y ningún
  fichero lo importa de forma fija (una prueba lo comprueba). Mientras se descarga, Estado dice
  «Descargando Claude Code» y las sesiones de Claude no arrancan; lo demás funciona. Sin red, con
  el registro caído o sin espacio, dice que no se ha podido descargar, no deja nada a medias y lo
  reintenta solo (al minuto y después cada cinco minutos); «Comprobar» lo intenta en el
  acto (justo después de un fallo, contesta con ese fallo durante 10 segundos). Un servidor sin
  salida a `registry.npmjs.org` no puede abrir sesiones de Claude. En escritorio, en la app y en una copia del repositorio nada cambia: el SDK es el que se
  instaló con Battuta.
- **Guardar:** junto a la versión quedan `release.json` y su firma, y se renombra a su sitio. Una
  carpeta de esa versión que ya estaba nunca se reutiliza.
- **Después de arrancar:** una versión descargada que corre se vuelve a comprobar en segundo plano,
  tres minutos después de arrancar (lee todos sus ficheros: unos segundos), y otra vez un minuto
  después antes de decir nada.
  - Un error de lectura no es respuesta.
  - Si ya no es la firmada, entra en `versions/damaged` y Ajustes lo dice en cada arranque, pidiendo
    el instalador más reciente. Sale de la lista cuando una comprobación la encuentra entera o
    cuando esa versión se vuelve a instalar.
  - Sigue funcionando: volver a una copia más vieja podría encontrarse datos que la nueva ya
    escribió.
  - La comprobación la hace el mismo código que comprueba: encuentra accidentes, no a alguien con
    esa misma cuenta.
- **Versiones que fallaron:** una versión que está en `versions/failed` no se vuelve a ofrecer;
  Ajustes dice que no arrancó en ese equipo.
- **Varias personas en la misma cuenta del sistema:** comparten la carpeta, el bloqueo y las listas.
- **El bloqueo:** tomar uno caducado es también exclusivo (un segundo bloqueo, `.lock.take`), y solo
  se aparta el que se juzgó caducado. El cambio de versión de la parte siguiente tiene que tomar el
  mismo `.lock`: una instalación solo mira `pending` al empezar.
- **Límites:** las entradas y los bytes se comprueban después de descomprimir. Durante la
  descompresión, lo único que pone tope es comprobar antes el espacio libre con la cifra firmada.

**Cambiar de versión (`update-helper.ts` en modo `switch`, `release-switch.ts`).**

«Actualizar» solo está en la app de una persona. Ni un servidor, ni un contenedor, ni una app servida
a otros o con extensión.

Al pulsarlo, toma la versión (arriba) y espera a que Battuta esté libre, con la preparación de
reinicio («Preparar y reiniciar», «Reiniciar ya», «Cancelar»). Entonces da el relevo al ayudante y
sale con código 0: `KeepAlive` con `SuccessfulExit=false` no la relanza, así que no arranca nada
mientras se copian los datos.

El ayudante se copia a `BATTUTA_HOME/update-helper/` (0700), se ejecuta con el Node de la versión
vieja y va por pasos, cada uno escrito con renombrado:

1. Toma `versions/.lock` y lo mantiene hasta el final. Antes de parar Battuta ya se ha comprobado
   que las versiones no están ocupadas, así que no se para para nada.
2. Escribe `pending.home` (la carpeta de datos de este cambio; otra persona de la misma cuenta lo
   deja en paz) y `pending` = `copying`, y empieza el latido, que sigue mientras dura la copia.
3. Espera a que termine la vieja.
4. Copia los datos en `BATTUTA_HOME/update-backup/<de>-<a>`: primero en un `.tmp`, cada fichero
   escrito a disco (`fsync`), y se renombra cuando está entera. En macOS, `fsync` no es una
   garantía completa ante un corte de luz (eso pediría `F_FULLFSYNC`); reduce el riesgo, no lo
   elimina.
5. Escribe `copied`.
6. Escribe `current` = `<a>` y después `switched`.
7. Arranca la nueva: con `launchctl kickstart gui/<uid>/dev.battuta` si hay arranque automático, o
   con la entrada estable de la app si no. Si launchd no arranca nada en 20 s, el ayudante arranca
   la entrada él mismo.
8. Espera a que la nueva se confirme: 45 s más un margen, contando solo el tiempo que el ayudante ve
   pasar (como mucho 1 s por vuelta). Un equipo dormido no gasta el plazo; los relojes de macOS
   cuentan el reposo, así que no sirven para esto. Una que no llega a responder vuelve atrás
   enseguida.

El final se decide una sola vez (`pending.final`, creado en exclusiva): o lo confirma la nueva o el
ayudante vuelve atrás, nunca las dos cosas. Si el ayudante falla antes de mover `current`, quita el
cambio y vuelve a arrancar la misma versión; si falla después, vuelve atrás. Battuta nunca se
queda parada.

Cómo termina:

- **La nueva se confirma sola:** al arrancar ve `switched`, es `<a>` y el ayudante vive. A los 30 s
  escuchando borra `pending` y después la copia. El ayudante escribe el resultado y borra las
  versiones viejas: nunca `<de>`, `<a>`, la de `current` ni una que use una Battuta viva
  (`versions/.in-use/<pid>`).
- **No se confirma a tiempo:** el ayudante escribe `rolling-back`, para la nueva y arranca otra vez.
  La entrada elige el origen.
- **La versión a prueba nunca vuelve atrás ella misma:** la copia descargada de `<a>`, si arranca
  mientras el cambio vuelve atrás (o con el ayudante muerto), no toca nada y no arranca (código 3).
  La entrada elige entonces el origen. La copia de la app con esa misma versión (un instalador
  puesto para recuperarse) no es la versión a prueba: resuelve como lo haría el origen, y arranca.
- **El origen restaura al arrancar,** después de coger `battuta.lock` (si otra Battuta responde, se
  abre esa y no se toca nada) y antes de abrir ningún dato. Lo hace si hay un `pending` sin
  confirmar y además es `rolling-back` o el ayudante ha muerto (pid vivo y latido de 15 s como
  mucho):
  1. restaura la copia, si el paso era `switched` o `rolling-back` y la copia está entera (y aparta
     los almacenes que no estaban en ella);
  2. vuelve a poner `current` en el origen, o lo borra si el origen es la copia de la app;
  3. borra `pending` enseguida;
  4. después, si puede: apunta `<a>` en `versions/failed`, escribe el resultado y borra la copia.

  Si la restauración falla, Battuta no abre los datos y el siguiente arranque la repite entera. Una
  vez quitado `pending`, nada vuelve a restaurar encima de lo que se haga después.
- **Ajustes:** dice cómo terminó el último cambio hasta «Entendido».

**Límite de la copia de datos.** Solo se copian los ficheros `*.json` de primer nivel de
`BATTUTA_HOME`, que son los almacenes de la §4. Entre ellos van las claves cifradas
(`secrets.enc.json`, cuando se guardan en fichero), las llaves de acceso (`passkeys.json`) y
`calendar-token.json`, para que volver atrás las deje como estaban; la copia queda dentro de la
carpeta de datos (0700) y se borra al confirmar o al volver. No se copian el token, el bloqueo, la
clave maestra (`secrets.key`), los índices (`index.sqlite`, `docs.sqlite`, que se rehacen) ni las
carpetas (entregables, papelera, historial, biblioteca). Al volver atrás, un `*.json` de primer nivel
que no estaba en la copia (lo creó la versión nueva, o una clave o una llave añadida con ella) no se
borra: se aparta como `<nombre>.rolled-back-<hora>`, que ya no cuenta como almacén. Un cambio de formato dentro de
esas carpetas no tiene copia: sigue la regla de cambiar el formato en dos versiones
(`docs/releasing.md`), para que la versión anterior siga leyendo lo que escribe la nueva.

Una versión que se confirmó y falla más tarde ya no vuelve sola atrás: sus datos ya son suyos.
Volver a mano queda para más adelante.

Las versiones, la copia de datos de la actualización y la carpeta del ayudante son lugares
prohibidos para Ficheros y para las herramientas de Battuta. Límite: un proceso de la misma cuenta
del sistema (también la terminal de una sesión) puede igualmente cambiarlos, igual que la app, el
arranque automático o el shell. Esto protege de otras cuentas y de las herramientas de Battuta, no
de esa misma cuenta. Cómo se publica y se firma una versión, en `docs/releasing.md`.

**Contrato de extensión** (`src/core/extension.ts`, `src/core/tenancy.ts`). Es una promesa pública y
estable: una capa externa (la de equipos) se monta sobre el núcleo sin tocarlo, y el núcleo nunca
importa lo privado. Lleva versión: el núcleo da `contractVersion` (hoy 10) en el contexto que recibe
la extensión, y la extensión puede declarar `contract`, la versión para la que se hizo (sin ella,
1). La 3 añade el hueco `dataStore`; la 4 añade un `purpose` más a `spawnAgent`: `connector`, para un
conector local; la 5 añade el acceso `callback`, para la vuelta de una cuenta: la capa que sirve a
varias personas lleva esa petición al núcleo de la persona cuya sesión de navegador la empezó, y el
núcleo que no conoce su estado contesta lo mismo que a cualquier otro; la 6 añade `enclosed` y
`enclosedNetwork` a `spawnAgent`, para que el lanzador encierre un conector en su carpeta y su red;
la 7 añade `auth.administers(persona)`, quién actúa sobre el servidor entero: todo lo que guarda su
`settings.json`, compartido por todas las personas (tema, carpeta de clonado, tope del coordinador,
avisos, si conectores y flujos llegan a la red privada, las trazas, lo que arrancan las sesiones
nuevas y «Saltarse los permisos», los niveles, el perfil y los módulos, cómo entra Claude, la
primera vez y «Prepara Battuta», la limpieza de worktrees, los días del historial, el equipo, la
búsqueda de versiones y el autor que propone «Iniciar git»), los programas del sistema, su reinicio
(también el preparado) y sus actualizaciones; sin él, nadie lo hace desde la página, y la ruta
responde `403 admin-only` sin guardar nada (`src/server/server-wide.ts` y las rutas que lo miran en
su sitio; el autor de «Iniciar git» solo no se guarda). Lo que se guarda por persona sigue siendo de
cada una: el idioma y la página (`ui.json`), sus asistentes, proveedores, claves, conectores y
correo, en su carpeta de datos. Cada núcleo guarda en ese `settings.json` solo los campos que él
cambió, sobre lo que el fichero tiene en ese momento (`src/core/settings-file.ts`), y cada 2 s mira
si otro lo cambió y lo toma, salvo lo que él está cambiando: nada vuelve a un valor viejo y un ajuste
apagado por otro deja de usarse sin reiniciar. La 8 añade las aplicaciones (abajo, «Aplicaciones») y
`apps`, las carpetas de las que trae la extensión. La 9 añade al kit de las aplicaciones `pdf` y `pageFile`; una aplicación o
extensión que declara 8 sigue cargando y funcionando con lo que tenía. La 10 quita de la barra los
sitios propios de una aplicación: `subs` ya no se lee y `RailSub` no pinta nada; el nombre sigue en
la puerta de la página para que una aplicación que declara 8 o 9 siga abriendo. Una extensión que declara 1, 2 o 3 tiene un lanzador que no conoce el conector: sus
conectores locales no arrancan, y se dice; nunca se arrancan por fuera del lanzador. La versión
sube cuando se añade o se quita algo; nada se quita ni cambia de significado sin una versión que lo diga. Una extensión hecha para una versión mayor que la del núcleo, o para una que el
núcleo ya no habla, no carga, con un mensaje claro en cada caso. `BATTUTA_EXTENSION` nombra el
módulo: si no carga, Battuta no arranca, y nunca se cae a la app de una persona. El constructor de
rutinas (fase 1) no cambia este contrato: sus enlaces se guardan en la carpeta de datos de la
persona, la misma que la extensión ya resuelve con `tenancy.data.forPrincipal`.

- **Obligatorio:** `tenancy.identity.current()` (quién actúa), `tenancy.data.forPrincipal(persona)`
  (dónde están sus datos, nunca los de otra), `tenancy.launcher.launch(persona, spec)` (arrancar un
  programa como esa persona y devolver su código de salida) y `tenancy.audit.record(evento)` (dónde
  se audita; nunca el contenido de una conversación).
- **Opcional, desde la versión 1:**
  - `auth.people` (quién firma una petición) y `auth.onePersonSignIn`;
  - `routes`, rutas propias bajo `/api/`, siempre auditadas; una ruta del núcleo gana a una de la
    extensión; desde la 5 una ruta puede pedir `access: 'callback'`, para la vuelta de una cuenta,
    que la capa lleva al núcleo de la sesión del navegador que la empezó;
  - `state`, un bloque opaco que va en `/api/state`;
  - `shutdown`.
- **Opcional, desde la versión 2:** tres métodos del lanzador, para que los asistentes corran
  como el usuario de cada persona. Si están, tienen que ser funciones. `spawnAgent` sin `agentAlive`
  no carga, porque el tope común no podría saber nunca si sus asistentes viven.
  - `spawnAgent(persona, spec)` arranca un asistente y devuelve:
    - su entrada, su salida y, si la hay, su salida de error (sin ella, «Detalle» sale vacío);
    - una `ref` opaca: letras, cifras y `._:-`, hasta 128, sin rutas ni nada con forma de clave;
    - su `pid`, solo si es el del asistente visto desde Battuta;
    - `exited`, que se resuelve siempre;
    - `kill(señal)`, que para todo su árbol de procesos.

    Un arranque que falla rechaza. `spec` trae `program` (el programa que el núcleo descargó y
    comprobó), `args`, `cwd`, `env` (recortado por el núcleo), `label` (la sesión), `purpose`
    (`opencode` hoy, `claude-code` más adelante) y `signal` (cancela un arranque lento).
  - `agentAlive(ref)` responde `true`, `false` o `undefined` (no lo sabe ahora). Debe poder
    responder desde cualquier proceso de Battuta del servidor, y un asistente terminado acaba dando
    `false`.
  - `prepareAgentHome(persona, carpeta)` hace de la persona, en 0700, `data`, `state`, `cache`,
    `tmp` y `home`. Da a `config` y `system` (del núcleo) el grupo de la persona, en 0750 con
    setgid. Devuelve su `uid` y su `gid`. Llamarlo dos veces deja lo mismo, y nunca sigue un enlace.
  - `sameFileTree: true` dice que los asistentes que arranca ven los mismos ficheros que Battuta, en
    las mismas rutas (otro usuario del mismo equipo). Sin él, Battuta no puede comprobar dónde lee un
    asistente y toda lectura y búsqueda saca tarjeta: un contenedor necesita antes un mapeo de
    rutas.
- **Opcional, desde la versión 3:** `dataStore(persona, carpeta)`, el almacén de datos de esta
  persona (abajo). Con extensión, el núcleo no hace su SQLite: o la capa trae este almacén (el suyo,
  Postgres), o no hay almacén y los módulos que lo usan lo dicen; Battuta arranca igual. Lo que
  devuelve se valida y se envuelve en el núcleo, que pone el dueño y el actor de cada fila; su
  `close()` se llama al cerrar Battuta.
- **Opcional, desde la versión 8:** `apps`, las carpetas absolutas de las aplicaciones que trae la
  capa, junto a las de `BATTUTA_APP_PATHS`. Son de la instalación, las mismas para todas las personas
  a las que sirve; cada persona enciende o apaga el módulo de cada una. Una ruta de la extensión bajo
  `/api/<id>/` de una aplicación instalada no carga: Battuta no arranca.

**Aplicaciones** (`src/core/apps/`, `src/wiring/apps.ts`, `src/system/app-folders.ts`). Una
aplicación vive fuera del núcleo, en una carpeta, y dice en un sitio todo lo que trae. El núcleo no
conoce ninguna por su nombre: todas pasan por el mismo registro.

- **Quién la instala:** quien administra la instalación, nombrando su carpeta en
  `BATTUTA_APP_PATHS` (rutas absolutas, separadas como en `PATH`; el arranque automático la conserva
  y rechaza una relativa, como `BATTUTA_EXTENSION`) o en `apps` de la extensión; esto sirve en todas
  partes. Y, **solo en una instalación sin extensión**, desde la página (Ajustes › Avanzado › Módulos y aplicaciones, abajo,
  «Instalar desde la página»): ahí quien tiene la página ya es dueño del equipo y puede ejecutar
  código en él (sesiones, terminal), así que instalar desde la página no amplía nada. Con una
  extensión no se ofrece y el servidor lo rechaza (`403 extension`): la capa trae sus aplicaciones
  por el `apps` del contrato. El código de una aplicación corre dentro de Battuta y sus pantallas con
  las credenciales de la persona, y pueden hacer todo lo que ella puede: instalarla es confiar en
  ella, como instalar una extensión, y la página lo avisa antes. El conjunto de aplicaciones es de
  la instalación; lo de cada persona es el interruptor de su módulo. Ninguna viene con Battuta: el
  núcleo no trae aplicaciones, solo Paneles, que es parte de la página.
- **Instalar desde la página** (`src/core/app-install/`, `src/system/app-copies.ts`,
  `POST /api/apps/install`, `/api/apps/<id>/update` y `/api/apps/<id>/uninstall`, de quien
  administra): instalar es **copiar, nunca enlazar**. La persona nombra una carpeta del equipo
  donde corre Battuta (con el explorador de carpetas de siempre, que también toma una ruta pegada).
  Antes de copiar nada, Battuta la lee como al arrancar (su `battuta-app.json`, un contrato no mayor
  que el del núcleo, sus entradas dentro de ella por su ruta real, un id que no es del núcleo ni ya
  instalado, por `BATTUTA_APP_PATHS` o por la página, una carpeta de proyectos que no tiene otra) y
  no la toma dentro de la carpeta de datos ni de la de las copias, ni si contiene una de ellas o la
  de proyectos (dentro de un proyecto sí: es el repositorio de quien la hace). Una aplicación con
  pantallas o plantillas solo se toma donde Battuta construye su propia página al arrancar (un
  checkout de una persona): la app de escritorio y el contenedor no la reconstruyen. Lo que falla lo
  dice la página en ese momento, en palabras (cada razón tiene su código), no solo en Estado. Si vale,
  la copia en la carpeta de las copias, una sola y fija junto a la de datos (`<datos>-apps/<id>`, en
  el contenedor dentro del volumen), fuera de la carpeta de datos y de la de proyectos: una sesión de
  un proyecto nunca puede cambiar código que corre dentro de Battuta, y por eso se copia. La copia no
  lleva `.git` ni ningún enlace: un enlace a un fichero de dentro se copia como ese fichero, y
  cualquier otro (que sale, que no lleva a nada o que lleva a una carpeta) rechaza la copia; más de
  20 000 ficheros o 500 MB, también. La copia se hace al lado y se lee otra vez con la regla del
  arranque antes de ponerla en su sitio; solo cuenta el id que esa lectura comprueba, y si cambió
  desde el primer vistazo o la copia trae otro, no se toma. La copia anterior sale de su sitio
  (`.old-…`) mientras entra la nueva: si algo corta entre los dos pasos, al arrancar y antes de la
  siguiente copia vuelve a su sitio, nunca se borra. `<datos>-apps/installed.json` guarda, por id, la carpeta de
  donde vino, cuándo y sus nombres; uno que no se puede leer no se sustituye: no se instala ni se
  quita nada hasta que se repara, y Estado lo dice. Al arrancar, las copias se cargan detrás de
  `BATTUTA_APP_PATHS`, con la misma lectura, los mismos rechazos y la misma página reconstruida (y
  `npm run build:web` también las toma); una copia cuyo `battuta-app.json` trae otro id no carga.
  La carpeta de origen se queda donde estaba. «Actualizar desde su carpeta» la copia otra vez, leída
  antes (si ya no está, lo dice; si trae otra aplicación, no la toma); «Desinstalar» borra el
  registro y la copia, y sus proyectos se quedan, cerrados, como los de cualquier aplicación que no
  está instalada. Todo espera a un reinicio: la página lo ofrece con el reinicio preparado de
  siempre (el del contenedor o el del checkout; donde no hay, lo pide a la persona), y la respuesta
  y el evento `apps` traen la lista nueva, con lo que cambia al reiniciar. Una cosa a la vez. Con
  una extensión, el estado no lleva las copias ni de dónde vinieron.
- **Su carpeta:** real, fuera de la carpeta de datos, de la de proyectos y de cualquier proyecto; es
  un lugar prohibido para toda sesión y todo panel, como la carpeta de las copias. `battuta-app.json`, que se lee sin ejecutar nada
  suyo, da su `id`, el `contract` para el que se hizo (desde el 8; uno mayor que el del núcleo no
  carga), sus nombres y descripciones en los dos idiomas, su icono (del juego del núcleo), su módulo
  (qué necesita encendido y si cada punto de partida lo enciende), sus entradas (`server`, `page`,
  `messages` y, si trae plantillas de páginas, `templates` y `views`, las dos o ninguna), cada una
  dentro de su carpeta por su ruta real, y, si tiene proyectos, `projectsFolder`: la carpeta de sus
  proyectos dentro de la de proyectos, un nombre fijo que no cambia con el idioma.
- **Sus plantillas de páginas** (las de `create_page`, «Páginas»): `templates` exporta `templates`
  (cada una con su nombre, sus campos, sus columnas y sus reglas, que reciben el `Checker` del
  núcleo) y `texts` (la línea y la guía de cada una para las sesiones), y del núcleo solo toma tipos:
  corre en el servidor, en la página y en la caja. `views` exporta `views`, el dibujo de cada una por
  su nombre, y de Battuta solo toma `@battuta/app-kit/page` (`web/src/page-engine/kit.ts`: las piezas
  con que dibuja la caja, los gráficos de series (`LineChart`, `ColumnChart`) y la tabla (`BarTable`, `ColumnSearch`), y sus tipos, como `ChartSeries` o `PeriodSelection`, la selección del gráfico por periodos;
  `warningsAt`, `Problems` y `pageText`, sus propias palabras; cada nombre es del contrato) y el `preact` de la página. Sus páginas son de la aplicación, que lo dice el núcleo
  con su id, nunca la plantilla: no salen en Paneles, y una vista en otro sitio dice que está en
  ella. `create_page` las ofrece solo con su módulo encendido. Una plantilla con el nombre de una que
  Battuta ya tiene, o sin su línea y su guía, y la aplicación no carga; la caja deja fuera entera una
  sin dibujo para cada plantilla. La caja lleva de sus textos solo `<id>.pages.*`.
- **Su id** (minúsculas, cifras y guiones, de 3 a 32) es su carpeta de datos (`<datos>/<id>`), el
  principio de sus rutas (`/api/<id>/`), su pantalla (`#/<id>`), su módulo y el prefijo de sus
  espacios del almacén (`app.<id>.`). Nunca uno del núcleo: ni un nombre que el núcleo pone en la
  carpeta de datos, ni el principio de una ruta, ni una pantalla, ni un módulo
  (`src/core/apps/reserved.ts`; unas pruebas lo mantienen igual que las rutas, el enrutador de la
  página y lo que un núcleo en marcha escribe en su carpeta de datos). Dos carpetas con la misma aplicación,
  o dos aplicaciones con la misma carpeta de proyectos, no cargan. La primera vez, una carpeta de
  proyectos que ya tiene proyectos que no son de la aplicación no se toma; los que `apps.json` ya le
  da (de antes, como los que reclama la semilla) sí son suyos.
- **Lo que trae su entrada del servidor:** `createApp(kit)` devuelve sus rutas (bajo `/api/<id>/`,
  solo para la persona con sesión y de este núcleo, como las del núcleo: otra persona de un Battuta
  compartido recibe 404 antes de que corra nada de la aplicación; detrás de las del núcleo y delante
  de las de la extensión, y apagadas con su módulo), sus herramientas para las sesiones de los proyectos que son suyos (solo
  ellas las ven; cada una dice hasta dónde llega, `inside` o `held`, y si va sin tarjeta; una
  aplicación que diga eso de un nombre de herramienta del núcleo no carga), la nota de inicio de esas sesiones, los límites de sus proyectos
  (abajo), su arranque, su cierre, el aviso de una sesión que se va y lo que hicieron fuera las
  sesiones de sus proyectos (cada arranque, hacia su proveedor; y una vez cada una, una página que
  leyeron, una búsqueda, un conector al que llamaron), igual con cada asistente. Sus textos van en
  `messages/`, un fichero por idioma (`es` y `en`), cada clave de primer nivel empezando por su id.
- **El kit** es lo único del núcleo que recibe: la persona, su carpeta de datos, el almacén limitado a
  `app.<id>.*`, hacer un proyecto suyo sin git en su carpeta de proyectos (apuntado como suyo antes
  de hacer la carpeta) y avisar de que uno cambió, publicar el evento `app.<id>` a la página, sus
  textos, el idioma en que se contesta una petición de sus rutas (`langOf`), si su módulo está
  encendido, avisar de que cambiaron los límites de un proyecto, la hora, el `zod` del núcleo para las
  formas de sus herramientas y de sus rutas, y lo que está mal en la receta de una página por las
  reglas de `create_page` y la caja (`checkPage`). Y lo que el resto de Battuta hace por ella,
  siempre solo en los proyectos que son suyos (`src/wiring/app-services.ts`): ver sus sesiones y
  abrir una como «Nuevo panel» con su primer mensaje (y, detrás, lo que la sesión lee y el chat no
  enseña en la burbuja de la persona, `context`); guardar un fichero en Entregables a su nombre
  (cada vez, una versión nueva), ver sus versiones y borrarlas para siempre; borrar un proyecto suyo
  para siempre («Borrar un proyecto para siempre»), solo dentro de su carpeta de proyectos, que dice
  el núcleo y nunca la aplicación, y disponible desde su arranque (provisional: su forma sigue el
  diario de la primera aplicación que lo usó; cuando otra aplicación lo necesite, la puerta general será una sola llamada,
  `eraseProject(path)`); el texto de un PDF o un documento
  de oficina; un Markdown o un CSV como Word o Excel; un documento hecho PDF por Battuta (`pdf`, de
  `src/core/pdf/`: bloques de texto, listas, datos, tablas que repiten su cabecera en cada página,
  imágenes JPEG o PNG, dibujos, un índice con la página de cada parte y marcadores, repartidos en
  páginas con su cabecera y su pie; sin navegador ni librerías, igual en el escritorio, un servidor o
  un contenedor sin Chrome; con las fuentes estándar del PDF, sin incrustar, que escriben las lenguas
  de Europa occidental: un carácter que no tienen sale como el más parecido o `?`, y un bloque lleno
  `█` como una caja negra, también en un dibujo, la cabecera o el pie; un acento guardado aparte de su
  letra se junta con ella; el mismo documento da los mismos bytes; hasta 3000 páginas y 200 MB; una
  imagen de más de 40 millones de píxeles se rechaza por su cabecera, sin descomprimirla, y un PNG
  nunca se descomprime más allá del tamaño que dice; no lleva etiquetas de accesibilidad; se escribe
  de una vez, sin soltar el servidor mientras tanto: unas 2.200 páginas, cerca de 2 s); una página como un solo fichero HTML que se abre sin red, igual
  que la descarga de Entregables (`pageFile`: su receta comprobada por las mismas reglas, con el motor
  de páginas dentro; sin la página compilada, `503 no-page-engine`; con `{ neutral: true }`, los textos
  del motor que nombran a Battuta dicen «el sistema», para un fichero que sale sin la marca); la red, sin este ordenador ni su red (una
  dirección así se rechaza ya escrita, con el código `address`, y por la red al resolver su nombre); dejar un
  borrador en el correo de la persona, nunca enviarlo; y con qué responden sus rutas (`HttpError`,
  `sendJson`). La carpeta de una sesión que abre y el fichero que guarda se miran también por su ruta
  real: un enlace de su carpeta que sale de ella no cuenta como suyo, y una sesión cuyo proyecto
  Battuta encuentra fuera (un repositorio git por encima) se va antes de arrancar. Sus tipos se importan con `import type` del núcleo al que se fija (se borran al
  ejecutarse); nada más del núcleo. El kit da solo lo estable y general, lo que otra aplicación
  querría; lo que tiene la forma de una aplicación o puede cambiar (normalizar un texto, un CSV, un
  nombre de carpeta, un zip, HTML como texto) lo lleva ella copiado. Una aplicación que use las
  tareas o las rutinas necesitará que el kit crezca, en una versión del contrato.
- **Lo que se guarda de ellas** (`<datos>/apps.json`, del núcleo): cada aplicación que esta carpeta de
  datos ha tenido, con su carpeta de proyectos y si los sujeta a límites, y cada proyecto que hizo.
  Se escribe entero y se renombra; uno que no se puede leer nunca se sustituye: hasta que se repara,
  todo proyecto dentro de una subcarpeta de la de proyectos falla en contra, y Estado lo dice.
  **La semilla** (`src/core/apps/seed.ts`): una aplicación de investigación (`inteligencia`) venía con
  Battuta antes del contrato y ya no viene; se instala como cualquier otra. Una carpeta de datos que
  la usó tiene sus casos (`<datos>/inteligencia/<caso>/project`, con la ruta del proyecto de cada uno)
  y quizá ninguna entrada suya en `apps.json`. En cada arranque (también tras restaurar una copia),
  antes de tomar las aplicaciones, mientras esté la carpeta de sus datos, esté instalada o no,
  `apps.json` recibe su entrada si no la tiene (`Inteligencia`, sujeta a límites) y, como suyo, el
  proyecto que nombra cada caso y nadie ha reclamado: una sola escritura de `apps.json` cuando falta
  algo, ninguna si no, y nada más. Ni los casos ni sus carpetas se tocan, una entrada que ya está no
  cambia y un proyecto que ya es de otra aplicación sigue siéndolo. Así, el caso que trae una copia
  vieja restaurada sobre una carpeta usada (que conserva su `apps.json`) queda reclamado en ese
  arranque. Solo se leen carpetas de caso (carpetas de verdad, con nombre de id de caso), y si algo de
  sus datos no se puede leer (la carpeta o el `project` de un caso), la semilla no escribe: lo que sí
  se leyó, y la entrada si no la tiene, vale para ese arranque en memoria, y el siguiente lo intenta
  otra vez. Lo que se escriba después en ese arranque escribe `apps.json` entero con lo que vale
  entonces: la entrada que la aplicación recuerda al tomarse (`remember`, que no escribe si ya es la
  misma) o el proyecto de un caso nuevo llevan la entrada, sin los proyectos que no se pudieron leer,
  y el siguiente arranque reclama los que falten. Con `apps.json` ilegible no se escribe nada, y los proyectos que nombran los casos que se
  pueden leer fallan en contra también fuera de la carpeta de proyectos. Si `apps.json` no se puede
  escribir, la entrada vale para ese arranque. Un límite conocido: el proyecto de un caso que no se
  puede leer no se sabe, así que, si está fuera de `Inteligencia/` y no estaba ya reclamado, ese
  arranque corre sin sus límites; hace falta a la vez un disco o unos permisos que fallan y un caso
  fuera de su carpeta.
  Mientras no esté instalada, sus casos fallan en contra («Fallan en contra», abajo) y sus datos se
  quedan donde están; quien administra la instalación la instala nombrando su carpeta en
  `BATTUTA_APP_PATHS` (con el arranque automático, que la conserva) o, sin extensión, desde
  Ajustes › Avanzado › Módulos y aplicaciones y, al arrancar, sus casos son suyos otra vez con sus límites.
  Un caso cuyo proyecto está fuera de `Inteligencia/` sigue con sus límites, sus herramientas y su
  nota, pero abrir una sesión desde el caso o guardar su página se rechaza (`not-its-project`): el kit
  solo deja a una aplicación los proyectos de su carpeta.
- **Fallan en contra.** Las aplicaciones arrancan con Battuta, antes de retomar las sesiones de un
  reinicio preparado; un proyecto de una que aún está arrancando espera a que termine (hasta dos
  minutos), así que una sesión retomada sigue en cuanto su aplicación está lista. Un proyecto de una
  aplicación que no está instalada, que no cargó o que no terminó de arrancar en ese tiempo no
  arranca sesiones (`app-unknown`, 409, con `why: not-ready`; en el chat, que esa aplicación, por su
  nombre, no está lista), tampoco retomadas ni al escribir en una que ya existe, si la aplicación
  sujetó alguna vez sus proyectos a límites; la puerta de permisos rechaza descargas y órdenes
  nombrando la aplicación, y sus herramientas que podrían salir se rechazan. Una que está lista pero
  no puede leer los límites dice eso, no que no está lista («Los límites de un proyecto»). Nada suyo se toca ni se borra: su carpeta, sus espacios del almacén y sus proyectos se
  quedan como estaban, y al instalarla otra vez lo recoge todo. Una aplicación que no carga no para
  Battuta: Estado (`apps` en `/api/state`) dice cuáles están, cuáles no se tomaron y por qué, y cuáles
  tuvo esta carpeta de datos y no están instaladas; Ajustes › Avanzado › Módulos y aplicaciones, en «Aplicaciones», pone el
  interruptor de cada una, la que no cargó y la que tiene datos aquí y no está instalada, y, sin
  extensión, «Instalar aplicación», cada copia con de dónde vino y sus dos botones, y las de
  `BATTUTA_APP_PATHS` como tales, sin ellos.
- **En la página** (`web/src/app-kit/`): su entrada de la página se apunta en el registro
  (`registerApp`) con su id, su icono, su nombre y su pantalla (`#/<id>`), y cada enganche que usa:
  su sitio en la barra bajo «Aplicaciones» (una sola fila, con un número que espera a la
  persona; a sus propios sitios se llega desde su pantalla), en «Más» del móvil y en la paleta («Ir a <nombre>»); lo que
  lee al empezar y al cambiar los módulos; su evento `app.<id>`; sus filas de «Te toca», cada una con
  su hoja; el nombre con que las listas dicen uno de sus proyectos; y, en una sesión de uno de sus
  proyectos, su panel junto al chat (la primera pestaña, `#/session/<id>/app`, abierto al llegar en
  el escritorio si lo pide), una franja sobre el chat y lo que añade al cuadro de escribir (su `@`,
  su texto de espera, sugerencias sobre el cuadro vacío). También puede tener su hoja en el resumen
  de cada proyecto (se pliega como las del núcleo), dibujar su pantalla de borde a borde como las
  listas y, si lista sus páginas, que una página de sus plantillas vista en otro sitio diga que está
  allí también, con «Abrir en <nombre>». Se ve con su módulo encendido y mientras el
  servidor no diga que no cargó. Sus proyectos no salen en Proyectos, en la barra, en la paleta ni
  al elegir el proyecto de una tarea nueva: los lista su aplicación. Paneles y las aplicaciones van
  juntas bajo «Aplicaciones», después de Automatizar y antes de Proyectos; sin ninguna encendida, el
  grupo no sale, y plegada cada una es su icono, con un punto ámbar mientras algo suyo
  espera. Ninguna pantalla del núcleo nombra una aplicación. Lo que
  la página le pide mientras dibuja (su nombre, su número, sus filas, el nombre de un proyecto, lo que
  añade al cuadro) y lo que dibuja ella (su franja, su panel, una hoja) va aparte
  (`web/src/app-kit/guard.tsx`): una que falla deja su parte vacía o con el texto del núcleo (su
  id por nombre), el resto de la página sigue, y el registro del servidor lo apunta una vez,
  nombrándola.
- **Sus pantallas van en la página**, compiladas por `scripts/build-web.ts` (`scripts/web-build.ts`):
  las que nombra la instalación (lo mismo que toma el arranque, con la extensión cargada si hay una:
  su `createExtension` corre también al compilar, sin servir nada, y no debe dar por hecho que
  arranca Battuta), con la misma regla de sitio que el arranque (fuera de la carpeta de datos y de
  la de proyectos), cada una con sus textos,
  sus plantillas y luego su entrada de la página, después de las aplicaciones propias de la página
  (`web/src/apps/installed.ts`, vacío en el repositorio); sus plantillas, con sus dibujos y sus palabras, también en la caja
  (`web/src/page-engine/installed.ts`). Una aplicación importa de la página solo
  `@battuta/app-kit/web` (`web/src/app-kit/index.ts`; cada nombre es del contrato: se puede añadir
  uno, y cambiarlo o quitarlo pide una versión nueva) y `@battuta/app-kit/page`, y recibe el `preact`
  de la página, nunca uno suyo. La puerta da solo lo estable y general que una aplicación usa hoy:
  `registerApp` y sus tipos; las piezas del diseño que usa; ir a un sitio, abrir una
  sesión y leer la dirección (`go`, `openSession`, `routeId`, `routeRest`, `routeQuery`), la hora
  (`now`), si un módulo está encendido (`isOn`) y el idioma de la persona (`personLang`); avisos
  (`showToast`, `showToastActions`); las peticiones a Battuta con la sesión de la persona (`request`,
  `post`, `ApiError`, `sessionHeader`); guardar, imprimir y el título (`saveResponse`, `saveAs`,
  `printDocument`, `pageTitle`); fechas (`ago`, `longDate`); abrir una sesión en uno de sus
  proyectos (`launchSession`, que pide la confianza de la carpeta si hace falta y dice el rechazo de
  sus límites con sus palabras) o la caja de lanzar con un primer mensaje escrito (`openLaunchBox`);
  elegir y nombrar un modelo (`ModelMenu`, `ModelText`, `modelText`), con qué asistente y quién lo
  sirve, como lo dice la caja de lanzar (`readyAssistants`, los asistentes listos; `knownAssistants`,
  todos los que Battuta sabe llevar, listos o no, porque un caso puede nombrar un modelo antes de que
  su asistente esté listo; `assistantsOfModel`,
  los que lo ejecutan; `assistantName`; `providerName`, adónde van las palabras de la sesión;
  `sessionDefault`, el modelo y el proveedor con que arranca un asistente si no se dice); los tipos que
  le dan sus puntos de enganche (`SessionSummary`, `ProjectView`, `Mention`); comprobar una receta
  como la caja (`validateRecipe`); y `appText`, sus propios textos. Lo que tiene la forma de una aplicación (un
  plural, normalizar un texto, comparar nombres) lo lleva ella copiado. Todo lo demás que leen sus
  pantallas (sus ficheros, sus paquetes) tiene que estar dentro de su carpeta por su ruta real, como
  sus entradas. Se dejan fuera, y se dice, una que lee algo fuera de su carpeta (un fichero al lado,
  un enlace que lleva fuera, un paquete de más arriba), una con un icono que no es del juego del
  núcleo, una cuyas pantallas no compilan o piden un nombre que la puerta ya no tiene, una cuyas plantillas toman algo de Battuta y una cuyos
  dibujos toman `@battuta/app-kit/web` (la caja no tiene estado ni peticiones). El sello de la compilación (`build.stamp`) nombra, de
  cada una, todos los ficheros que leen sus pantallas y su huella, y las que dejó fuera con el porqué
  y la huella de lo que leyó de ellas. Van en el mismo paquete que el resto de la página, que se
  sirve también antes de entrar: lo que hay en una pantalla no es un secreto. Una aplicación que el
  arranque toma y que falla después (dentro de un proyecto, con una carpeta de proyectos ajena, o su
  servidor) sigue en el paquete: la página no la enseña mientras Estado diga que no cargó.
- **Al arrancar**, Battuta mira en el sello si la página que sirve tiene las pantallas de cada
  aplicación instalada tal como su carpeta las tiene ahora. Si compilarla otra vez la cambiaría (le
  falta una, la tiene vieja, tiene una que ya no está, o una que dejó fuera ha cambiado desde
  entonces) y Battuta compila su propia página (una instalación de una persona desde el código
  fuente, sin extensión, que sirve su `web/dist`), la compila antes de servir, solo con las carpetas
  que el arranque tomó, y hasta dos minutos. Una que se dejó fuera y sigue igual no se compila en
  cada arranque. En otro caso (con extensión, en el contenedor, la app empaquetada, o una página
  dada al arrancar) no la compila. La aplicación cuya pantalla falta, es vieja o se dejó fuera no
  arranca y falla en contra, y Estado dice por qué y que quien administra compile la página otra vez
  (`npm run build:web`) y reinicie. «Actualizar Battuta» ya compila la página con las aplicaciones
  nombradas.
- **Copias de seguridad:** la copia lleva `<datos>/<id>` de cada aplicación que esta carpeta ha tenido,
  instalada o no, y la nombra en su manifiesto (`apps`); al restaurar, se toma de la copia por ese
  nombre, con la regla del id, esté o no instalada donde se restaura. Mientras `apps.json` no se
  puede leer, la copia lleva toda carpeta con nombre de aplicación que no es del núcleo. Una copia
  vieja sigue restaurando las carpetas que llevaba; `<datos>/inteligencia`, la de la aplicación que
  venía con Battuta antes del contrato (`FORMER_APP_DIRS`), se lleva y se restaura siempre, también
  de una copia de antes de que la nombrara su manifiesto.
- **Lo que guarda una aplicación** no cambia de forma mientras se pueda volver a un núcleo anterior:
  la regla de cambiar el formato en dos versiones vale también para ella.
- **Sus pruebas:** el núcleo trae un kit de pruebas (`test/app-kit/`): un Battuta con el motor de
  prueba y sus carpetas, con las aplicaciones nombradas instaladas y sus módulos encendidos, con
  sesión, y con el sello de una página que tiene sus pantallas; espera a que cada una haya
  arrancado. Las partes que no arrancan un Battuta toman las aplicaciones que nombra
  `BATTUTA_APP_PATHS`: `test/app-kit/prepare.ts` (su módulo, sus textos y sus plantillas) y
  `test/web-dom.ts` (sus pantallas, sus dibujos y sus palabras, como las trae la compilación). El
  arnés de accesibilidad (`test/a11y-axe-support.ts`) abre una página compilada con ellas
  (`openA11y({ apps, webRoot, modulesOn, seed })`), con sus datos y lo que enseña cada pantalla
  suya (`showWhen`). El repositorio de una aplicación se fija a un commit del núcleo y corre sus
  pruebas dentro de él con este kit. La aplicación de ejemplo (`test/fixtures/apps/example/`) lo usa
  de punta a punta, con sus sitios en la barra y su panel junto a una sesión, y su pantalla, compilada
  en la página, tiene su caso de accesibilidad; la de límites (`test/fixtures/apps/held/`) sujeta sus
  proyectos a los que fija una prueba, para las de «Los límites de un proyecto».

**Un núcleo, una persona.** Cada núcleo es de la persona de `tenancy.identity.current()`, y
solo a ella le responde. Con `auth.people`:

- Toda ruta del núcleo que pide sesión (`session` y, firmada con la sesión de la página,
  `session-or-master`) responde 404 a una petición cuya persona no es la del núcleo. La persona
  puede ser otra, desconocida (`people` devuelve `null`) o imposible de saber (`people` falla o
  no contesta en 2 s, el mismo tope que la auditoría y compartido con ella).
  Eso incluye el flujo de eventos (`GET /api/events`) y lo que repite al reconectar. La comprobación
  va antes del interruptor de módulos y antes de la ruta. El 404 es el mismo que el de una ruta que
  no existe, también con un método equivocado: no sirve para saber qué hay.
- **La terminal** se comprueba igual, sobre la petición que abre el WebSocket (solo lleva las
  cookies; la sesión de la página llega después): a otra persona, 404 antes de aceptar la conexión,
  sin abrir shell. Antes que eso, una petición de otro sitio o con un `Host` desconocido recibe el 403
  del WebSocket, sin preguntar a `people` ni al interruptor del módulo: no sirve para saber si la
  terminal está encendida. Cualquier otro WebSocket se rechaza siempre: la terminal es el único que hay.
- **Quedan fuera, en una lista fija** que una prueba revisa (`test/people-isolation.test.ts`): la
  página y sus ficheros, el manifiesto y los iconos, `whoami`, las formas de entrar (código, este
  equipo, passkeys, la contraseña de la instalación) y lo que pide el token maestro, que es el
  servidor y no una persona. La página y el
  manifiesto no dicen nada de la persona dueña: llevan el idioma del navegador (inglés si no es
  uno de Battuta) y el tema del sistema; solo en un equipo que no sirve a nadie más (sin dirección
  pública, extensión ni contenedor) y pedidos desde ese mismo equipo, nunca por un túnel, llevan su
  idioma y su tema, para que no destellen. Al entrar, la página toma los de la persona. También queda
  fuera el calendario de rutinas (`GET /api/routines/calendar/ics/<token>.ics`): un programa de
  calendario no manda sesión. Lo protege su propio token, del que solo se guarda el resumen; uno
  equivocado da 404, y solo enseña nombres y horarios de rutinas.
- **Las rutas de la extensión** no pasan por esta regla: deciden ellas quién las usa. El despachador
  las distingue por dónde llegaron (`routes` de la extensión), nunca por una marca en la ruta. Una
  ruta de la extensión en el camino de una del núcleo no la abre: gana la del núcleo, con su regla.
  Un panel de administración o de soporte va por las rutas de la extensión con el token maestro,
  nunca por la sesión de página de otra persona.
- **Obligación de la extensión:** `people` tiene que saber quién es cada petición que deja llegar a
  un núcleo, también la que entró con el código de `battuta open`. A la que no reconoce, el núcleo le
  responde 404.
- **Un flujo ya abierto no se vuelve a comprobar:** se dejó pasar por su petición, y la petición no
  cambia. Si alguien cierra sesión en la extensión, cerrar sus flujos y terminales es cosa de la
  extensión; la página, al reconectar, vuelve a pasar por la regla.
- El núcleo lo dice al cargar la extensión: `isolatesPeople: true` en el contexto que recibe. Una
  extensión puede comprobarlo y negarse a montarse en un núcleo sin ello. La regla necesita
  `auth.people`: sin él no hay a quién distinguir y toda petición con sesión es de la persona del
  núcleo, así que una extensión de varias personas lo trae siempre. No sube la versión del
  contrato: el contrato ya decía que cada núcleo es de una persona, y esto lo cumple.

**Claves y datos sensibles con un lanzador.** El núcleo solo pone las claves del proveedor en el
entorno de `spec`. Si una aparece en el programa, `args`, `cwd` o `label`, no arranca, con lanzador o
sin él (`keysOnlyInEnv`, en cada arranque de OpenCode; Claude Code lo cumple pasando sus servidores MCP
por la entrada estándar): los argumentos de un proceso los puede leer cualquier usuario del equipo.
Es un control de último recurso, no detecta una clave codificada. El lanzador trata los argumentos
como confidenciales igual que el entorno. La extensión solo puede usar las claves para arrancar ese proceso: no las
registra, no las copia y no las mueve a sus propios argumentos (`docker exec -e …`). El núcleo no lo
puede verificar ni protegerse de una extensión maliciosa: instalar una extensión es confiarle las
claves. El núcleo nunca escribe un `spec` en un registro, en un error ni en «Detalle»; un error del
lanzador se enseña sin claves. El conector de Battuta viaja en la cabecera de `session/new`, por la
entrada del proceso, nunca en argumentos ni en el entorno.

**Lo que el núcleo sigue haciendo con lanzador.**
- La configuración de OpenCode, las claves, el tope y las comprobaciones de carpetas son del núcleo.
  El lanzador solo arranca y dice si vive.
- **El camino al programa:** `servidor` y `servidor/assistants` en 0711 (se atraviesan, no se ven
  por dentro); la carpeta de la versión y el ejecutable en 0755; todo del usuario de Battuta. Si el
  sistema tiene ACL, además `u:<uid>:--x` para el usuario de la persona.
- **El camino a las carpetas de la persona:** su carpeta de datos, `assistants` y
  `assistants/opencode` en 0711 y de Battuta. `config` y `system` de Battuta, con el grupo de la
  persona. Lo demás, de la persona.
- **Lo que hay junto a esos caminos:** Battuta lo cierra al arrancar y, desde entonces, escribe sus
  ficheros y carpetas solo para sí (umask 077). Antes de cada sesión lo comprueba: si algo está
  abierto para otros, OpenCode no arranca, y el chat y Estado lo dicen.
- **El grupo de la persona** tiene que ser solo suyo: si el lanzador da a una persona el grupo de
  otra ya vista en este servidor, no arranca. Si la extensión da un mismo grupo a varias
  personas por otra vía que el núcleo no ve, cualquiera de ese grupo puede leer el `config` de las
  demás.
- **No se fía del lanzador:** si `exited` no llega 10 s después de pedir parar, el asistente se da
  por muerto, se libera su hueco y se apunta. Si `agentAlive` dice «no lo sé» durante 24 h seguidas,
  ese hueco deja de contar, con aviso en el registro.
- **Auditoría:** una línea por arranque (`agent.start`) y otra por final (`agent.end`, o
  `agent.lost`), con la persona, el asistente y la sesión, nunca el `spec`.

**Límites con lanzador, dichos.** El umask 077 vale para todo lo que arranca ese proceso de Battuta:
también las sesiones de Claude Code y la terminal crean sus ficheros solo para su usuario, así que
lo que escribe uno no lo lee el asistente que corre como el usuario de la persona, ni al revés. Un
enlace junto a los caminos no se mira (manda lo que haya donde apunta). La duda de 24 h de
`agentAlive` se cuenta en cada proceso, desde que arranca. Sin `prepareAgentHome` solo se abre el
camino al programa; las carpetas de la persona siguen cerradas y de Battuta. Las comprobaciones de
permisos son de sistemas con usuarios y modos (Linux y macOS); en Windows no se hacen. Un
`prepareAgentHome` o un `spawnAgent` que no contesta en 2 minutos se abandona y la sesión lo dice; si
`spawnAgent` contesta después, ese asistente se para. Un uid o un gid 0 se rechaza. La carpeta de
datos de una persona no puede ser la del servidor: los dos caminos se cruzarían y no arranca.

**Sin lanzador** (una persona en su equipo, o una capa sin estos métodos) todo sigue igual: el
núcleo arranca el asistente con su usuario, en sus carpetas de 0700, y el tope comprueba por pid.
Sin `prepareAgentHome`, las carpetas siguen siendo del usuario de Battuta. Un proceso sin
`agentAlive` que encuentra un hueco de lanzador lo conserva.

**Claude Code más adelante.** El SDK acepta `spawnClaudeCodeProcess(options)`, que es síncrono. Un
adaptador del núcleo devolverá al momento un proceso intermedio y llamará a `spawnAgent` con
`purpose: 'claude-code'`. Cuando llegue el handle, conectará sus flujos, sacará de él `killed`,
`exitCode` y `signalCode`, y convertirá un fallo tardío en el aviso `error`. La credencial de la
pasarela de conectores ya no va en los argumentos: Battuta le pide al SDK que le pase los servidores
MCP a Claude Code en su petición de arranque, por la entrada estándar (`mcpServersDelivery:
'initialize'`), nunca en `--mcp-config`. El contrato no cambiará.

**Lo que le toca a la extensión que arranca los asistentes:**
- arrancar como la persona (por ejemplo, con su uid y gid, o en su contenedor con `docker exec -i`);
- rematar los asistentes de un Battuta que muera, porque el núcleo no puede matar procesos de otro
  usuario o contenedor;
- si usa contenedores, las mismas rutas dentro que fuera, una carpeta temporal donde se pueda
  ejecutar, y el conector de Battuta alcanzable;
- límites de memoria si los quiere;
- el mismo entorno para todos los procesos de Battuta.

## 4. Datos y seguridad

**Lo que Battuta lee de Claude Code, solo lectura.**

| Fuente | Para qué |
|---|---|
| `~/.claude/sessions/<pid>.json` | Sesiones vivas de fuera, sus estados, su carpeta y su nombre |
| `~/.claude/projects/<slug>/<sessionId>.jsonl` | Historial del chat y de las sesiones de fuera; se lee desde el final, por partes |
| `~/.claude/projects/<slug>/<sessionId>/subagents/` | Subagentes y su árbol |
| Resultados de tareas en segundo plano | Solo rutas con la forma exacta que Claude Code escribe para esa sesión |
| `~/.claude/plans/` | El fichero de un plan que pide aprobación |
| `~/.claude/skills/` y `.claude/skills/` del proyecto | Las capas de solo lectura de Skills: nombres y `SKILL.md` |

La carpeta de Claude Code sale de `CLAUDE_CONFIG_DIR` o de `~/.claude`. Battuta nunca lee
`settings.json` ni `.credentials.json`. Las copias de seguridad leen las conversaciones de las sesiones
de la persona. En `~/.claude` solo escribe tres cosas: mover a su papelera
la sesión que la persona borra, el título de una sesión que renombra y, al restaurar una copia,
las conversaciones de sus sesiones que no estén ya, solo para proyectos que sigan en su ruta
y sin sobrescribir nunca un fichero que exista.

**Lo que guarda Battuta,** en `BATTUTA_HOME` (por defecto `~/.battuta`). Cada fichero lleva `version`,
se valida al leerlo y se escribe entero en un temporal de la misma carpeta antes de renombrarlo.
Los ficheros principales son `settings.json`, `ui.json`, `sessions.json`, `seen.json`,
`permissions.json`, `queue.json`, `drafts.json`, `scheduled.json`, `projects.json`,
`routines.json`, `proposals.json`, `builders.json` (version 2: un registro por sesión con su
borrador y lo que creó; el enlace de una sesión que ya no existe espera en `legacy` con el id de su
sesión, como mucho los 500 más nuevos, y lo que una versión anterior dejó ahí se conserva tal cual y
no se lee como enlace; una prueba que nombra `legacy` nunca se tira por huérfana; cada enlace tiene
su `kind` (`routine`, `recipe` o `skill`) y una receta o skill creada va por su nombre de Skills,
`l-<nombre>`; una versión que solo conoce rutinas aparta entero en `broken` el registro de una sesión
con receta o skill, y esta lo vuelve a leer al arrancar si cabe entero; por persona),
`folder-trust.json` (la confianza de carpeta: solo rutas, huellas y fechas, en 0600), `deliverables.json` (y `deliverables-pruned.jsonl`), Skills, el índice de Buscar, el uso, la papelera, el
token, `battuta.lock` y `logs/`. En `sessions.json`, cada sesión puede llevar `withoutSettings`: un
campo opcional que dice que su último arranque fue sin los ajustes de su carpeta. Un fichero de sesiones dañado se aparta y se avisa durante 7 días;
Battuta arranca sin él antes que escribir encima. Si `sessions.json` no se puede escribir (disco
lleno, sin permiso), el fallo no se calla: Estado lo dice («Índice de sesiones», desde cuándo y
qué hacer según el motivo) y Battuta lo vuelve a escribir sola, con lo que haya entonces, a 1 s, 5 s,
30 s y después cada minuto, hasta que lo consigue; entonces el aviso se va. Un mensaje que se deja en
la cola de una sesión mientras tanto se queda en ella y sale como siempre si Battuta no se reinicia;
la respuesta a `POST /api/sessions/:id/messages` es la misma de siempre (202) con `{ notSaved: true }`,
nunca un error, para que nada lo vuelva a mandar, y la página avisa de que se perdería con un reinicio
(también al pedir un commit desde Git y al pedir qué automatizar). «Enviar ahora» y quitar un mensaje
de la cola responden igual con `{ notSaved: true }`, y la página avisa de que, tras un reinicio, la
cola volvería a como estaba. Al apagar no queda ningún reintento, y cada escritura que falla mientras
se apaga se registra.

`sessions.json` se escribe agrupado: la actividad, los contadores y el estado de turno que se rehace
solo esperan como mucho 500 ms entre escrituras. Lo que permite reanudar una sesión (el identificador
del motor, su carpeta y su worktree, el paso a cerrada o soltada) y lo que retiene o suelta un
reinicio se escribe al momento, igual que el cierre, el apagado, los mensajes que responden
`notSaved` y los que se acaban de entregar al motor. Al apagar se vacía lo agrupado. Un corte de luz
puede perder la actividad no prometida de la última fracción de segundo, nunca el identificador ni el
sitio para reanudar. El formato no cambia, salvo el campo opcional `withoutSettings`: se pone cuando
un arranque fue sin los ajustes de la carpeta (no confiada, o cambiados) y se borra en el siguiente
arranque con ellos; una versión anterior lo descarta al reescribir el registro, y una sesión que no
lo tiene no lleva la marca.

Un `builders.json` de otra versión (anterior o posterior) no se lee ni se
escribe: se queda tal cual, Estado lo dice («Automatizar», y que uno de una versión anterior se aparta
para empezar la pestaña de cero) y, mientras tanto, «Automatizar» no abre borradores (409
`automation-unread`). Con sesiones en duda (un registro apartado, un fichero apartado entero), la
limpieza de arranque no suelta ningún enlace por no encontrar su sesión. Restaurar de la Papelera una
sesión cuyo registro esta versión no lee responde 409 `record-unreadable` y la deja en la Papelera. Los registros de `sessions.json` y `routines.json` que
no validan (por ejemplo, un `origin` que esta versión no conoce) se quedan apartados tal cual y Estado
dice cuántos hay («Datos apartados»); un campo que esta versión no conoce se descarta al reescribir el
registro.

**El almacén de datos** (`src/core/data-store.ts`, `src/system/data-store-*.ts`). Uno por
instalación, en la carpeta de datos de la persona (`store.sqlite`, 0600), fuera de los proyectos.
Lo usan las piezas que guardan registros (el correo es la primera); nadie abre la base por debajo.
Una instalación de una persona lo tiene en SQLite; con extensión, solo el Postgres que trae la capa
de varias personas, y sin él no hay almacén (no se cae a un SQLite por persona); si su almacén no
está disponible al arrancar, Battuta arranca sin él y la página lo dice. Se abre al primer uso: si
ningún módulo lo pide, no hay proceso ni fichero.

El envoltorio del núcleo fija el dueño en la persona de ese núcleo: un contexto con otra persona se
rechaza, y el motor no decide de quién es una fila. La clave es `(dueño, id)`: el mismo id en dos
personas son dos registros.

- **Espacios y campos:** un espacio declara sus campos con tipo (`text`, `number`, `boolean`,
  `time` —milisegundos enteros, sin tipos de fecha de cada motor—). Cada registro lleva además
  `id`, el dueño (la persona), el actor (persona, sesión, agente, app o automatización), la tanda
  opcional, el ámbito (`project` con el id estable del proyecto, `home` para Mi Espacio, o `all`) y
  sus tiempos de creación y cambio. El nombre del espacio lleva el prefijo de su pieza (`mail.`,
  después `app.<id>.`). Un campo nuevo se añade con `ALTER TABLE`; nunca se quita ni se cambia de
  tipo.
- **Operaciones:** `open`, `insert`, `find`, `count`, `update`, `delete`, `trim` (recorta por tope,
  con un orden explícito) y `batch`. Una tanda es una sola transacción enviada entera al motor: o
  entra toda o no entra nada; las lecturas de la tanda ven sus escrituras. Los filtros son
  `=`, `!=`, `<`, `<=`, `>`, `>=`, `in`, es nulo y no es nulo; el orden es por bytes en el texto,
  con los nulos al final y el `id` como desempate. El texto con NUL o con una pareja UTF-16 suelta se
  rechaza; los números son finitos y los enteros, seguros. Una tanda tiene tope de filas y de bytes.
- **Versiones:** `format_version` separa lo que rompe (un programa anterior se niega y no toca el
  fichero) de `additive_level`, que deja a un programa anterior abrir el almacén e ignorar las
  columnas que no conoce; un nivel aditivo mayor se conserva y uno menor se sube. Cuando se niega, el
  error tipado llega a quien use el almacén y el fichero entra igual en la copia.
- **Tiempo límite y procesos:** SQLite va en dos procesos hijos, uno que escribe y otro que lee, para
  que una consulta lenta no pare a la otra parte ni a la pantalla. Pasado el plazo de una consulta,
  el padre mata el proceso con `SIGKILL`, espera a que salga y solo entonces contesta `timeout` y
  abre otro; una transacción cortada queda deshecha por SQLite. Un hijo que muere solo se relanza y la
  operación en curso falla con un error claro: una escritura no se reintenta nunca sin saber si llegó
  a confirmarse. Sin uso, los dos hijos se cierran y vuelven al siguiente uso.
- **Copias:** el almacén hace su propia copia coherente con `VACUUM INTO`; en esa copia quita las
  tablas marcadas `rebuild` («se vuelve a bajar», como el correo reciente) y sus filas del registro de
  espacios. Al restaurar, los `store.sqlite-wal`, `-shm` y `-journal` viejos se borran antes de abrir
  la base restaurada, y los espacios `rebuild` se recrean vacíos. Con Postgres, las copias las hace
  quien administra la base, y Ajustes lo dice. Una copia que sale sin el almacén se dice en Ajustes
  y al restaurarla.
- **La batería común** (`src/core/data-store-battery.ts`) la pasan SQLite y un Postgres real de
  prueba en el CI, y la puede pasar la capa de varias personas con su motor: tipos, tiempos, orden,
  filtros, recortes, transacciones, escrituras a la vez, dueños, ámbitos y migraciones aditivas. En
  el CI, el trabajo `tests` levanta un `postgres:17` y da `BATTUTA_TEST_POSTGRES`; con
  `BATTUTA_TEST_STORE_REQUIRED=1` (solo ese trabajo) saltarse la batería es un fallo, no un verde. En
  local se pasa con un Postgres y esa variable; sin ella, la prueba se salta con su aviso.

**Propuestas que esperan respuesta,** en `proposals.json`: las de sesión, de skill y de
receta (las de rutina van en `routines.json`). Lleva lo que propuso cada sesión, con el texto de sus
prompts, así que se escribe siempre con 0600 (en Windows, en la carpeta del perfil de la persona). Un
fichero por persona, en su carpeta de datos; como mucho 200 propuestas, las más nuevas. Uno roto o de
otra versión se aparta como `proposals.json.broken-<hora>` y no se recupera nada de él. Una versión
anterior, si se vuelve atrás, no lo lee: sus propuestas se pierden como antes de que sobrevivieran a un reinicio, y la tarjeta
ofrece «Pedir de nuevo».

**Copias de los entregables,** en `deliverables/<proyecto>/` dentro de `BATTUTA_HOME` (la carpeta
de datos de cada persona, por `Paths`; en un servidor, dentro del volumen). Cuando una sesión enseña
un fichero con `show_file`, Battuta lo copia ahí antes de contestarle, escrito en un temporal y
renombrado. Una subcarpeta por proyecto, elegida la primera vez por el nombre de su carpeta y
recordada en `deliverables.json` por su ruta: dos proyectos con el mismo nombre no la comparten y
renombrar un proyecto no la parte. Dentro, una versión por contenido, con un nombre que se lee
en el explorador de archivos: la fecha local y el nombre limpio (en minúsculas, sin nada que
Windows rechace, la extensión solo letras y números), `AAAA-MM-DD nombre.ext`; si ese nombre ya está
ocupado, la hora, `AAAA-MM-DD HH.MM nombre.ext`; y si aun así coincide (dos contenidos distintos en
el mismo minuto), ` (2)`, ` (3)`… detrás. Ocupa un nombre un fichero en disco, sea cual sea su
contenido, o una fila que lo tiene, también en la papelera: la primera versión del día borrada hace
que la siguiente de ese día lleve hora, para que su «Deshacer» encuentre el sitio libre. Nunca se
sobrescribe un fichero: la copia se pone con un enlace que falla si el nombre ya existe (donde el
sistema no los admite, se renombra tras mirar). El mismo contenido en el mismo proyecto, con
cualquier nombre, es un solo fichero: antes de guardar se busca por su huella en las filas, y basta
ver que el fichero sigue ahí y es un fichero normal del mismo tamaño, sin abrirlo; si no lo es, se guarda otra vez. Una copia que un corte dejó sin su fila, con el mismo contenido y bajo el nombre que tocaría, se toma en vez de guardar otra (otro día o en otro minuto se guarda de nuevo y la huérfana se queda). Un
documento borrado o un contenido descartado no vuelven porque otro fichero tenga su contenido. Las
versiones guardadas por huella (`<sha256>.<ext>`, de una versión anterior) y las copias de antes
(`AAAA-MM-DD nombre (n).ext`) se quedan como están, sin moverlas ni renombrarlas. Cada versión deja
una ficha en `deliverables/.records/<proyecto>/<sha256>.json` (cada vez que se guardó: ruta,
proyecto, sesión, fecha, si fue enseñada y el nombre del fichero), escrita aparte y renombrada como el registro y con
sus permisos, fuera de la carpeta de copias para que el visor y la búsqueda no la vean; sirve para
rehacer el registro: al arrancar, un registro perdido o apartado (sin filas) con fichas en
disco se rehace solo. Las fichas se leen como datos de fuera (pueden venir de una copia restaurada):
solo ficheros normales de tamaño acotado, nunca por un enlace. Se añaden las filas que faltan, una
por ruta y sesión (su guardado más nuevo, enseñada si alguno lo fue, con el tamaño de su copia), sin
tocar las que están y sin borrar nada. No vuelven las podadas a propósito
(`deliverables-pruned.jsonl`), las que ya no tienen su copia en disco ni las de una copia a la que ya
apunta alguna fila (un documento seguido a otra ruta, uno borrado que comparte contenido). Una
carpeta es de un proyecto: el del registro o, si lo olvidó, el que dicen todas sus fichas y nadie
más tiene; las fichas de una carpeta que no es de su proyecto se dejan, y tampoco entra una ruta con
caracteres de control, la raíz del disco como proyecto ni una fecha futura (vale hoy). Lo que hizo
queda en el registro de Battuta. La copia se ve y se descarga con el nombre `AAAA-MM-DD nombre.ext`, la
fecha del primer día que se enseñó el documento (sin ella si el nombre ya trae una fecha), nunca la
hora del fichero en disco; «Mostrar en el Finder» lleva al fichero, salvo en una versión por huella,
que abre su carpeta de copias en vez de un fichero de nombre desconocido. La fecha y la hora del
nombre son las del ordenador que guarda; en un servidor, las de su zona horaria (`TZ`). Lo enseñado no caduca: borra el usuario, desde Entregables. Un nombre que parece
una clave, una contraseña o configuración (la regla del Historial: claves privadas y certificados,
`.env` y cualquier `*.env`, ficheros de acceso como `.netrc`, `.pypirc`, `.dockercfg`,
`.git-credentials` o `auth.json`, tokens y secretos de OAuth, credenciales de Google y de cuentas
de servicio, variables de Terraform, y notas, documentos, PDF u hojas llamados «passwords»,
«contraseñas» o «claves»), o un fichero de más de 50 MB (el límite del Historial), se enseña pero
no se copia: la respuesta de `show_file` lo dice y su fila de Entregables apunta al original con el
motivo («parece un secreto», «demasiado grande»). La copia se lee de un único descriptor, abierto
sin seguir enlaces y sin esperar, y comprobado antes de copiar nada: un fichero normal dentro del
límite. Un enlace o un FIFO puesto en su lugar después de las comprobaciones de `show_file` no se
copia, y una copia que pasa de dos minutos, contados desde antes de abrir el fichero, se abandona
sin dejar nada. Con el módulo Entregables apagado no se copia nada. No se crea ninguna carpeta en
los proyectos. `deliverables.json` guarda hasta 20 000 filas enseñadas, la más nueva primero; al
pasar el tope, la más antigua sale con su copia, que va a la papelera de Battuta salvo que otra fila
la use. Las versiones automáticas no cuentan para ese tope ni lo hacen salir: tienen su presupuesto.
Un nombre de carpeta o de copia que no es uno de los que Battuta da (un registro editado a mano) no
se usa, pero se conserva tal cual en el registro al guardar. Al arrancar se borran los temporales de
las copias cortadas a medias (`.<uuid>.partial`) y nada más.

**Versiones anteriores de Battuta**. El registro sigue en `version: 1` y todo lo nuevo es
opcional, así que una versión anterior lo lee sin apartarlo. La de antes de los nombres legibles
 abre las versiones por huella y las que no llevan hora; una con hora la toma por un nombre que
no da: la fila sigue y abre el original, y la copia se conserva tal cual al guardar. La de antes de las versiones por huella
toma `<carpeta>/<sha256>.<ext>` por un nombre que no da, lo conserva tal cual al guardar y no toma su
fila por muerta; su «Borrar» y su tope no mandan a la papelera ni esas versiones ni sus fichas.
Descarta los campos nuevos (`auto`, `by`, `size`, `from`, `wt`, `discarded`, `superseded`, `apart`, `removed.doc`): no caduca nada y una familia separada vuelve a agruparse; una
versión automática se ve allí como enseñada; un documento superado vuelve a la lista; un contenido descartado puede volver a guardarse al
seguir el fichero; y un documento borrado entero cuyas copias usa otro vuelve a la lista cuando su
entrada sale de la papelera, porque sin `removed.doc` se juzga por su copia. Un campo nuevo con una forma que esta versión no conoce
se descarta solo, sin apartar el registro. Una versión anterior a la 0.3.0 no conoce las copias. Por la vuelta atrás de una
actualización, la primera versión publicada con copias tiene que llevar ya la regla del paso 1
(conservar las copias de nombre no reconocido), que es la que hace segura esa vuelta.

**Seguimiento**. Un entregable sigue a su fichero: cuando cambia, el cambio se guarda como una
**versión automática**, sin vigilar ficheros en vivo. Se sigue la versión más reciente de cada
documento que tiene copia, no está borrado y se enseñó o cambió hace menos que los días del Historial
(90 por defecto, el mismo ajuste); pasado ese plazo sin cambios deja de seguirse, y vuelve si una
sesión lo enseña otra vez. Con el módulo apagado no se sigue nada. Se mira en dos momentos:
**al acabar cada turno** de una sesión (después de la mirada a su carpeta), los documentos de su
proyecto; y **al abrir Entregables, un entregable o Paneles**, las filas que se ven cambiadas, 20 como mucho
cada vez, en segundo plano, una pasada a la vez y ninguna otra en el minuto siguiente (la página se
pone al día una sola vez al terminar, y esa recarga no es otra apertura). La lista de Paneles no mira
los originales: cada panel que enseña se mira en la pasada (primero sus metadatos), y el minuto de
espera empieza solo si la pasada guardó algo, así que una lista sin cambios no esconde uno hecho justo después. Antes del turno se mira que
la carpeta del proyecto responde, y la pasada para en la primera consulta que no responde. Primero solo metadatos (`lstat`,
dos segundos como mucho): otro tamaño que la copia u otra fecha que la comprobada. Nunca se lee un
fichero que puede estar solo en la nube: en Mac, uno con tamaño y sin bloques en disco; en cualquier
sistema, lo que cuelga de las carpetas habituales de iCloud Drive, OneDrive (también la de su
variable en Windows), Dropbox y Google Drive, de las carpetas conectadas de Battuta y de su caché;
ahí quedan el aviso y «Actualizar». Antes de copiar, dentro de la cola, repite las comprobaciones de
«Actualizar» (proyecto de la persona, `show_file` sobre la ruta exacta, no vacío) y las de la copia
(sin enlaces, sin FIFO, 50 MB, secretos). Un secreto, un fichero demasiado grande, vacío o ilegible,
o el disco lleno, no crean fila: queda el aviso, y no se vuelve a intentar mientras el fichero siga
igual. El mismo contenido que la última versión solo guarda la fecha comprobada. **Quién lo cambió**
(`by`): la sesión si su turno lo cambió con certeza (sus ediciones y lo que encontró la mirada a su
carpeta); si esa mirada no lo ve (carpetas ocultas), por la fecha dentro del turno solo si ninguna
otra sesión trabajaba a la vez en el proyecto y Battuta es de una sola persona; si no, «fuera de tus
sesiones». Lo que se capta al abrir Entregables es siempre «fuera de tus sesiones». Una versión
automática hereda la frase de la enseñada, sale como nueva en Te toca solo si la cambió una sesión de
la persona, y dice «actualizado el …», «por la sesión X» si no fue la que lo enseñó, o «fuera de tus
sesiones» (el cambio a mano o de otra persona; nunca el nombre de una sesión ajena). **Presupuesto:**
desde la última versión enseñada, como mucho 50 automáticas y 200 MB por documento, y 5000 por
persona (`BATTUTA_DELIVERABLES_AUTO_MAX`, para quien administra un servidor); al agotarse deja de
guardar y quedan el aviso y «Actualizar». Una versión enseñada reinicia el del documento; el de la
persona se libera con la caducidad de lo automático.
**Worktrees:** un documento enseñado desde un worktree (`wt`, o una carpeta `.battuta-worktrees`,
`.claude/worktrees` o `.worktrees` del proyecto) pasa a la carpeta principal cuando el worktree ya no existe con certeza y
en la principal está el mismo nombre relativo, normal, no vacío, que pasa `show_file` y es posterior
a su última versión (un worktree descartado sin integrar deja el de antes, que no se sigue): todas sus
filas toman esa ruta, se juntan con lo que ya hubiera en ella y guardan la anterior en `from`, que
permite deshacerlo. **Varias personas:** cada una tiene su registro; el turno de otra persona no
toca el mío, y su cambio se capta al abrir Entregables, como «fuera de tus sesiones».

**Caducidad de lo automático**. Una versión automática caduca con la regla del
Historial: más días que los suyos (90 por defecto, el mismo ajuste). Nunca caduca una versión enseñada
(sin `auto`: las de antes, las « (n)», las de «Actualizar», también cuando «Actualizar» la encuentra al
día, y una automática que una sesión enseña después con el mismo contenido pasa a enseñada), ni la más
reciente de su ruta, ni una que ya está en la papelera. Una copia que ninguna otra fila usa va a la
papelera de Battuta con su ficha, en una entrada por carpeta, y sus filas se ocultan hasta «Restaurar»;
una copia que usa otra fila no se mueve y la fila sale del registro, escrita antes en
`deliverables-pruned.jsonl`. El estado de Te toca de ese contenido se borra solo si no lo usa otra
fila. Corre en la pasada diaria de segundo plano, con el módulo encendido, y caduca como mucho 500 por
pasada (un reloj que salta hacia delante caduca poco a poco). Los días se limitan como los del Historial (uno como mínimo). Lo que no puede avanzar (una carpeta de
copias que hoy no se abre) no cuenta para el tope. Una fila cuya copia ya no está en disco sale del
registro como una compartida. Lo restaurado de la papelera queda para siempre: pasa a enseñado y no
vuelve a caducar. Una versión caducada no sale de la papelera porque una sesión enseñe ese contenido:
se guarda otra copia. La ficha que vuelve se junta con la que se haya escrito entretanto, nunca la
pisa. Una fila con una copia de nombre que esta versión no da (de una versión posterior) no caduca.

**«Sustituye a»**. `show_file` admite `replaces`: la ruta de un documento enseñado
antes que el nuevo sustituye, con las mismas reglas que `path` (desde la carpeta de la sesión o desde
su proyecto; una ruta absoluta, también a través de un enlace a ellas; también la del worktree de un
documento que pasó a la carpeta principal; sin caracteres de control). Solo vale un documento del
mismo proyecto en el registro de la persona, no borrado, y nunca el propio fichero; solo si la copia
del nuevo se guardó (si no, la respuesta lo dice). El viejo pasa a **«Superados»**
(`superseded`, por ruta, con quién lo sustituye y cuándo): sale de la lista, de Te toca y del
seguimiento, y queda al final de Entregables, plegado, con su número; se lee al abrirlo
(`superseded=1`) y cada uno tiene «Recuperar» (`POST /api/deliverables/recover`). Enseñarlo otra vez
lo recupera solo («Actualizar» no); en un ciclo gana lo último enseñado; si su documento pasa de un
worktree a la carpeta principal, o vuelve, lo superado lo acompaña, y un documento vivo que llega a
una ruta superada no queda oculto. Si se borra el documento que lo sustituía, vuelve a la lista (y
no vuelve a «Superados» si aquel se restaura). La
respuesta de `show_file` dice si lo sustituyó, o por qué no, y la tarjeta del chat dice «Sustituye a
…» solo cuando lo hizo (la línea entera, con la ruta pedida). Cuando crece «Superados», también de
cero a uno, la página lo avisa; cambiar de filtro no cuenta. Cada fila de «Superados» dice su ruta en
el proyecto, quién la sustituye y su proyecto; «Recuperar» deja el foco en el título de la sección. **Lo que se dice a las sesiones** (`SHOW_FILE_NOTE` y la descripción de la
herramienta): enseñar un documento cuando esté listo para leerlo; para mejorarlo, reescribir el mismo
fichero (Battuta guarda cada versión y sigue los cambios); no crear copias como `-v2` o `-final`; si
un documento nuevo sustituye a otro con otro nombre, decirlo con `replaces`.

**Copias sueltas de versión**. Dos ficheros son versiones uno del otro por el nombre
cuando están en la misma carpeta, tienen la misma extensión y el mismo nombre sin coletillas de versión
(`v2`, `ver2`, `version 2`, `rev3`, `final`, `definitivo`, `def`, `último`, `nuevo`, `new`, `copia`, `copy`,
`borrador`, `draft`, una fecha, ` (1)`, y «copia de»/«copy of» delante; las cortas solo como palabra
entera al final), al menos uno lleva coletilla y no llevan los dos fechas distintas (una serie, como un
informe al día, no son versiones). Un documento sin fecha con hermanos de dos o más fechas distintas
(`informe.md` con `informe-2026-11-01.md` e `informe-2026-11-02.md`) no es versión de ninguno de ellos:
esos hermanos son una serie; con sus versiones sin fecha (`informe-final.md`) sí lo es, y con un
solo hermano con fecha, también. Cuentan todos los documentos de la vista, también uno separado; una
misma fecha escrita `20261101` o `2026-11-01` es una sola; un superado no cuenta. La misma regla vale
para la vista y para el aviso. **Al enseñarlo** (opción B): si un fichero así es versión de otro
documento de la misma sesión y del mismo proyecto, sin `replaces`, la respuesta de `show_file` lo dice
y explica cómo usar `replaces`; el nombre que repite va limpio, como en `read_document`. **En la vista**
(opción C): los documentos que son versiones uno del otro y comparten sesión forman una familia, una
fila con la versión más reciente y las demás debajo, con su nombre; la fila dice con quién está
agrupada, para que la búsqueda de la página la encuentre. Solo cambia la vista: cada ruta sigue siendo
su documento para el seguimiento, «Actualizar», `replaces` y «Borrar», que quita solo la ruta que se ve,
con sus versiones (la siguiente pasa a ser la cabeza). No agrupan Te toca, los paneles, una fila pedida
por id ni «Superados». **«Separar»** parte la familia en sus documentos (`apart`, rutas leídas entrada a
entrada) y su «Deshacer» la vuelve a juntar tal cual; una ruta separada no vuelve a agruparse.

**Filas muertas**. Una fila sin copia cuyo original ya no existe no abre nada y sale del
registro; nunca se borra un fichero. Sale si se cumple todo: no tiene copia (tampoco una que el
registro conserva sin usar) ni está en la papelera; la carpeta de su proyecto existe, se puede leer y
no está vacía (si falta, por un disco desenchufado o un volumen sin montar, la fila se queda, y la de
un proyecto borrado no se limpia nunca); y `lstat` de su ruta da `ENOENT` o `ENOTDIR`, en las dos
formas de los acentos, sin un marcador `.<nombre>.icloud` al lado y con su carpeta existente más
cercana que no sea un enlace (que podría llevar a un disco desenchufado). Cualquier otro error
(permisos, «operación no permitida», E/S, tiempo agotado) la deja, y también una ruta relativa de un
registro editado a mano. Una ruta fuera de su proyecto pide además su volumen: su carpeta existente
más cercana no está vacía (un punto de montaje sin nada montado); en Windows existe la raíz de su
unidad; en los demás, esa carpeta no está en `/Volumes`, `/mnt`, `/media` o `/run/media/<persona>`
ni es un punto de montaje. Si al acabar con un proyecto su carpeta ya no está, nada de él sale. Una
fila anterior a las copias (13 de noviembre de 2026) sale en la primera pasada; las demás, tras 7
días seguidos así (`goneSince`, que se borra si el fichero vuelve) y, además, vista ausente por
pasadas de al menos tres días distintos (`goneLooks`): un equipo apagado una semana no la quita con
una sola mirada. Una fila apartada en «Para luego» puede
salir así sin aviso. La pasada corre en segundo plano poco después de arrancar y cada 24 horas, en el
registro de cada persona: mira el disco de una ruta en una ruta, fuera de la cola de copias, con un
tiempo máximo por consulta. Una consulta que no responde deja ese proyecto para el día siguiente, y
con dos sin respuesta (también de pasadas anteriores) no se pregunta nada más hasta que respondan.
Antes de quitar filas las escribe enteras, con la fecha, en `deliverables-pruned.jsonl` (junto al
registro, hasta 1 MB, sin lo más viejo y nunca lo de esta pasada); si no puede, no quita ninguna.
Cada pasada deja una línea en el registro de Battuta con cuántas quitó. Una versión anterior de
Battuta descarta `goneSince`, y la espera vuelve a empezar.

Entregables lee en solo lectura la carpeta `deliverables/` de los datos de Battuta, que para todo
lo demás sigue prohibida: solo las subcarpetas de proyecto que Battuta eligió, con el visor de
Ficheros y sus comprobaciones (enlaces resueltos, nada fuera de la subcarpeta): ver, descargar,
buscar y abrir con la app del sistema; nada de escribir, renombrar, borrar ni git, y nunca desde una
terminal o el Historial. Con una extensión de tenencia, la carpeta de cada persona está dentro de
otras prohibidas (la de las personas y la del servidor); para esa subcarpeta se levantan todas las
que la contienen, y el visor sigue sin salir de ella. Una subcarpeta cambiada por un enlace (a la
carpeta de datos o a la de otra persona) no se abre: su ruta real tiene que ser exactamente la de
`deliverables/` con su nombre. Estado enseña lo que ocupan las copias.

**Una fila por documento**. Entregables agrupa lo entregado por la ruta original, tal cual
está escrita (sin juntar mayúsculas; la ruta de un worktree es otro documento hasta que lo sigue a la
carpeta principal, en «Seguimiento»): una fila, la versión más reciente, enseñada o automática, y
debajo, plegadas, las anteriores, cada una con su fecha, su frase, si es automática y su propia
copia para ver o descargar. Agrupa antes de filtrar y de paginar: un documento entra en un
filtro si alguna de sus versiones lo cumple, «Mostrar más» cuenta documentos y nunca parte uno. Una
fila pedida por su id (pedir un cambio, mostrar en el Finder) se encuentra aunque sea una versión
anterior; Te toca, los sugeridos y el panel de proyecto no cambian. Piden la agrupación (`group=1`)
la pantalla Entregables y la columna derecha de una sesión, que añade `brief=1`: como se refresca con
cada cambio de la sesión, no mira ningún original (no dice «el original ha cambiado» ni guarda
versiones automáticas al leer). La pantalla mira los originales al abrirse y al pedir más filas; al
elegir otra fila no vuelve a mirarlos. La
tarjeta de un fichero enseñado en el chat vuelve a preguntar por su copia solo con el aviso de
Entregables o cuando su propia sesión escribe ficheros, no con cada refresco de la bandeja (otras
sesiones, rutinas, nombres). La columna derecha enseña un documento
por fila, su última versión, si la sesión enseñó la última o alguna anterior, y lo cuenta una vez en
el árbol; uno cuyo original ya no está sigue mientras tenga su copia. Una versión anterior sin copia
no se abre (diría lo que el fichero es hoy): lo dice. Las anteriores con el contenido de la fila
dicen «Mismo contenido».

**«El original ha cambiado»**. La fila más reciente de un documento con copia, en Entregables
y al abrir su copia (la pantalla pide los documentos con `group=1`), dice si el original
cambió desde la copia: otro tamaño
que la copia, u otra fecha de modificación que la que tenía el original al copiarse (`checkedMtime`,
que cada copia nueva guarda; las filas anteriores comparan con cuándo se enseñaron). Se compara con
el reloj del propio fichero, no con el de Battuta, así que un disco con la hora adelantada no deja el
aviso puesto. Solo con metadatos (`lstat`, sin seguir enlaces y con dos segundos como mucho; si no
responde, no se dice nada): nunca se lee el original, así que un fichero que solo está en la nube no
se descarga. Un original vacío, o que ahora es un enlace, no es una versión: no se dice nada. Los
paneles no lo miran. «Actualizar» solo vale para la versión más reciente del documento (si otra
sesión lo enseñó entretanto, se dice y la lista se pone al día) y solo si su proyecto sigue siendo uno
de los de la persona en Battuta. Dentro de la cola de copias, justo antes de copiar, repite las
comprobaciones de `show_file` (dentro de la carpeta de la fila o de su proyecto, enlaces resueltos,
nunca `.git`, la carpeta de Claude ni un almacén de credenciales) y solo sigue si encuentran
exactamente la ruta de la fila; con el módulo apagado se rechaza. Copia el original con la sesión, la
rutina y la frase de la fila como una versión enseñada nueva, que no caduca y no sale como nueva en
Te toca (la ha pedido la persona); la anterior se queda. Si el original vuelve al contenido de una
versión anterior, esa versión pasa a ser la fila. Si el contenido es el de la fila, no copia nada: la
fila guarda la fecha comprobada y el aviso no vuelve mientras no cambie (git reescribe ficheros al
cambiar de rama sin cambiar su contenido). Un original que ahora parece un secreto o pasa de 50 MB
deja una fila sin copia con su motivo, como `show_file`. Cada rechazo dice su motivo (versión más
reciente, módulo apagado, disco lleno, original vacío o ilegible). Una versión anterior de Battuta
descarta `checkedMtime`: como mucho, avisa una vez más.

**Abrir un entregable**. La carpeta de copias es el almacén interno de Battuta, no una carpeta
para navegar: sus nombres (algunos de huella, de antes de que las copias tuvieran nombre legible) no
se enseñan en la página y las copias existentes no se renombran. Un documento se abre siempre por la
misma puerta. Desde la tarjeta de una sesión o un enlace de sus respuestas, si la copia es de esa
misma sesión, se abre la pestaña **Entregables** de la sesión
(`#/session/<id>/document?doc=<fila>`); si la copia es de otra sesión, o el clic viene de Te toca, de
Proyecto o de una lista, se abre la sección (`#/deliverables?doc=<fila>&from=<origen>`) con «‹ Volver»
a ese origen. `from` no se mezcla con el filtro `origin` de la sección; sobrevive a una recarga, a un
enlace, a «Atrás», a un cambio de filtro y a elegir otra fila. Un origen de proyecto vuelve al
proyecto. Sin `from`, la sección abre el documento y no dibuja «‹ Volver». La pestaña de la sesión y
la sección usan el mismo lector. Proyecto › Entregables conserva su propio lector y su `?doc=` (P1):
desde Proyecto la sección se usa solo para lo que no se lee allí; la pestaña del proyecto es la misma
lista y el mismo lector.

La sección busca `?doc=` en la página que tiene, en las versiones de sus documentos y en
«Superados»; una fila que no está en esa página se pide sola por su id, y la sección la pide con
`group=1`: vuelve su documento con todas sus versiones y esa elegida, nunca la lista entera. Sin
`group`, `?id=` devuelve solo esa fila, como antes, para «Pedir un cambio» y «Mostrar en el Finder».
Una versión dentro de la página abre su documento
con esa versión elegida y su lista de versiones; una que solo se encuentra por id hace lo mismo. La
columna izquierda enseña los
documentos entregados (y los sugeridos), con el nombre que les dio la sesión y su fecha; el lector de
la derecha es el mismo de la pestaña de la sesión: «Versiones (N)» despliega las del documento, con
la última marcada «Última» y la abierta marcada para el lector de pantalla; una sin copia no se abre.
«Descargar», «Descargar como…» e «Imprimir» usan el nombre que le dio la sesión. «El original ha
cambiado» solo se dice de la última versión, y si el original ya no está, una línea lo dice: «esta es
la copia que guardó Battuta». En el móvil, un panel cada vez: se abre en el documento y
«‹ Entregables» lleva a la lista; elegir un documento vuelve a él; los botones miden 44 px.

Con el módulo Entregables apagado no hay sección ni pestaña de documento: abrir un entregable lleva a
su original en Ficheros, y si el original ya no está, un aviso lo dice y no se abre nada.

**El nombre de una fila**. Cada fila lleva `name`, el nombre que la sesión le dio a su
fichero, y la página lo usa en Entregables, en el visor, en la columna derecha, en el panel del
proyecto y en Te toca, cortado por el final si no cabe y con la fecha aparte. El servidor nunca guarda
el nombre de una copia como ruta de una fila, pero una copia de Battuta puede volver a un proyecto (una
descarga hecha antes de que «Descargar» usara el nombre de la sesión, o una sesión que la copia desde
otro sitio) y enseñarse o encontrarse allí: si el nombre del fichero es el de una copia del registro,
la fila toma el del original que guardó esa copia, y también lo usa para descargarla. Si el registro no
lo sabe (o dos originales dieron ese nombre), se quitan la fecha, la hora y el «(n)» que puso Battuta.
Un fichero de la persona que solo se parece a una copia conserva su nombre.

**La tarjeta de un fichero enseñado**. Cuando Entregables guarda una copia (nueva o ya
guardada con ese contenido), la respuesta de `show_file` y de `export_file` lleva una segunda línea,
`copy: <id>`, con el registro de esa copia: la versión enseñada en ese momento. Después va siempre
`where: <ruta absoluta>` (codificada como la de la primera línea): dónde estaba el fichero al
enseñarlo, en la tercera línea con copia y en la segunda sin ella. La tarjeta solo lee esas líneas en
su sitio fijo, así que la ruta, que va más abajo tal cual, no puede colar otra. Una `where:` que no es
absoluta o que lleva una parte `.`, `..` o vacía no se tiene en cuenta. Si no se guardó copia,
la frase de la respuesta que dice por qué (un nombre de secreto, más de 50 MB, una copia que falló)
también la lee la tarjeta y la muestra.

Una tarjeta es la llamada terminada a `mcp__battuta__show_file` o `mcp__battuta__export_file`, por
su nombre exacto: el nombre con que Claude Code llama a las herramientas de Battuta, que nadie más
puede tomar. Otro asistente no tiene esa garantía (en OpenCode, `battutaToolPrefix` es nulo), así que
la página no reconoce ningún otro nombre ni ningún texto. Es el traductor de ese asistente
(`src/engine/`) el que, cuando sus rasgos lo declaran (`battutaCards` del descriptor ACP: los nombres
que da a esas herramientas, `battuta_show_file` y `battuta_export_file` en OpenCode, y las suyas que
envuelven otras llamadas, `execute` en su modo de código), hace las tarjetas:

- A una llamada con el nombre de la herramienta le da el nombre de la tarjeta con un `tool-update`,
  si su respuesta es la de Battuta (su primera línea `shown: v2 …`).
- Una llamada que envuelve otras sigue siendo una llamada, y detrás de ella sale una tarjeta por cada
  respuesta de Battuta que hay en lo que devolvió: la respuesta misma, el JSON de lo que devolvió su
  código (`Promise.allSettled`, una lista, un objeto: sus cadenas que son respuestas) o las líneas que
  escribió (cada respuesta, de su primera línea a la siguiente). Como mucho 20. El pie de cada una sale
  de las llamadas que el asistente dice que hizo (`rawOutput.metadata.toolCalls` en OpenCode), por la
  ruta del fichero o por su orden.

Todas van marcadas con `via` (el nombre propio de la llamada). Esas tarjetas son «envueltas»: un
texto con la forma de una respuesta puede ser cualquier cosa que la llamada escribió, así que solo
abren una copia registrada de esa misma sesión (por su id, o por ruta y tamaño entre lo que esa sesión
enseñó), nunca un original ni su `where:`. Sin esa copia no abren nada y lo dicen; sin copia guardada
(un secreto, demasiado grande) dicen por qué. Un chat de OpenCode de antes de esto no tiene esas tarjetas: sus copias están en
Entregables. La prueba se apoya en trazas reales de OpenCode 2.3
(`test/fixtures/opencode-2.3-execute-show-file.jsonl`).

Al dibujarse pregunta `GET /api/deliverables/shown?sessionId=&path=&id=&size=`, que contesta
`{ copy }` con la copia o `null`: por id, solo de esa sesión (la ruta no hace falta: un documento que
siguió a la carpeta principal la cambia). Una tarjeta de antes, sin id, o con un id que el registro ya
no tiene, busca entre lo que esa sesión enseñó en esa ruta (también la del worktree, `from`) la copia
del tamaño que dice la tarjeta (la más reciente si hay varias) o, si solo hay una, esa. Si la fila de
ese id se borró en Entregables y sigue en la papelera de Battuta, contesta `{ copy: null, inTrash:
true }`, sin buscar otra copia en su lugar. La ruta pedida es la de `where:` (en una tarjeta de
antes, la de la carpeta de la sesión), solo se compara con el registro y nunca se mira en el disco.
Una copia que ya no está o que ahora es un enlace es `null`. Solo mira el registro de la persona; con
Entregables apagado la ruta contesta `module_disabled`, como las demás del módulo.

**Una tarjeta con `copy:` es esa copia, y solo esa.** Lee de ella (imagen, tamaño y «Descargar» con el
nombre que le dio la sesión) y «Abrir» la abre en la pestaña Entregables de su sesión. Ni `ShownCopy`
ni la copia de `LinkedAnswer` llevan la sesión dueña: `shownCopy` solo devuelve copias de la sesión que
pregunta y la copia de un enlace es del enlace de esa sesión, así que una copia guardada por otra
sesión no llega por estas dos puertas. Nunca lee el original:
que el temporal se borre, que el worktree desaparezca o que la sesión esté ahora en otra carpeta no
la cambia. Si la pregunta no tiene respuesta (Battuta reiniciándose, el móvil dormido, la red) o
falla el servidor (5xx), la repite al segundo, a los tres y a los diez segundos, y después dice «No
se pudo cargar la copia» con «Reintentar»; una negativa (4xx) es una respuesta y no se repite. Al
volver la conexión pregunta otra vez. Una vez conocida, la copia se queda: una pregunta posterior que
falla o que vuelve vacía no la quita. Si la copia está en la papelera de Battuta lo dice, con «Ver la
papelera», desde donde se recupera. Si Entregables ya no la tiene, dice «La copia ya no está en
Entregables». En ningún caso abre el original en su lugar. Si el original ya no está, una línea dice que es la copia de
Battuta. Si hay algo más nuevo dice «Hay una versión más nueva» con «Verla»: una versión posterior que
Battuta guardó de lo que enseñó esa misma sesión o una versión automática del fichero, la editara
quien la editara (se abre su copia; lo que otra sesión enseñó con la misma ruta nunca, ni da la
fecha del nombre de descarga) o el original cambiado después (por tamaño y fecha, sin leerlo; se
abre en Ficheros). Mientras no sabe de nada más nuevo, vuelve a preguntar cuando llega un aviso de
Entregables o su sesión escribe ficheros.

**Sin copia** (un secreto, demasiado grande, una copia que falló, el módulo apagado) no pregunta por
ella cuando la respuesta dice por qué, lo muestra, y lee el original donde se enseñó (`where:`, o como
se escribió en una tarjeta de antes) por el panel de Ficheros de la carpeta de la sesión o de su propio
proyecto, nunca de otro proyecto de la persona. Si no está, lo dice. Una tarjeta de antes de las copias
pregunta por la copia por ruta y tamaño y, si no hay, hace lo mismo; si la pregunta falló, lee el
original mientras tanto y vuelve a preguntar al volver la conexión o con el siguiente aviso.

El registro de cada versión guarda también el id de su fila. Si el registro se reconstruye desde ellos,
vuelve una fila por cada id distinto, con ese id (salvo que otra fila ya lo tenga), enseñada si alguna
de sus entradas lo fue: un contenido que vuelve a uno anterior como versión automática no se funde con
la fila enseñada. Las entradas de antes de los ids se funden como siempre, una fila por ruta y sesión.
Cuando un registro pasa de sus 200 entradas, se quedan primero la entrada enseñada más reciente de cada
fila y la más reciente de cada una de las demás; las tarjetas del chat siguen encontrando su copia.

**Las piezas de un documento.** Al copiar en Entregables un documento Markdown (`.md`) o HTML
(`.html`), por `show_file`, como versión automática o como copia de un enlace, Battuta guarda con él
sus piezas: las imágenes que enseña con una ruta relativa (`![…](graficos/x.svg)`, `<img src>`) y, en
un HTML, sus hojas de estilo locales (`<link rel="stylesheet" href>`). Nunca un script local (el visor
no los ejecuta), una dirección de la web, una `data:` ni una ruta desde la raíz
(`src/shared/doc-assets.ts`). El Markdown se lee con el mismo lector que lo pinta (`marked`): imágenes
por referencia, direcciones entre `<…>` con espacios, un `%` suelto como parte del nombre, y nunca lo que
va en código (en línea o sangrado); el HTML, como lo lee un navegador (comillas, entidades, un `alt`
con «>»). `./a.png` y `a.png` son la misma pieza.

Un solo nivel: no se sigue lo que una hoja de estilo nombra dentro (`url()`, `@import`), ni un
`srcset`, una fuente de `<picture>`, una `<image>` de un `<svg>` ni un `url()` en un estilo de la página
(`style="…"` o `<style>`). Todo eso se lee igualmente y cuenta como «Falta» con su motivo («Battuta no
sigue esta forma de enlazar»), nunca como un hueco callado. Cada pieza se resuelve desde la carpeta del documento y solo se guarda si:

- está dentro de la carpeta de la sesión o de su proyecto, con las comprobaciones de `show_file`
  (sin enlaces hacia fuera, nunca `.git`, la carpeta de un asistente ni un almacén de credenciales);
- es una imagen (png, jpg, gif, webp, svg, avif) o una hoja de estilo (`.css`) y su nombre no parece un
  secreto;
- caben: como mucho 30 piezas por documento, 10 MB cada una y 50 MB entre todas. Lo que añaden en
  disco (sin contar una pieza que ya estaba) cuenta además en el tope de 1 GB de las copias de enlace y
  en el presupuesto de versiones automáticas de su documento (`AUTO_PER_DOC`), y la que no cabe queda
  como «sin espacio».

Una pieza con el mismo tamaño y la misma fecha que en la versión anterior del documento no se vuelve a
leer: se usa la que ya estaba. El índice sale de la copia recién hecha del documento, nunca del
original leído otra vez, y `.assets` es solo de su dueño (0o700). El documento se lee para buscar sus
piezas en un hilo aparte, con 3 s como mucho y solo sus primeros 512 KB (de una hoja de estilo, su
primer MB): lo que no se leyó se dice como «demasiado largo», y el servidor sigue atendiendo a todos
mientras tanto. El índice se escribe solo si se puede leer después: con su forma comprobada y dentro
de un mismo tope (4 MB) al escribir y al leer.

Las piezas van en `deliverables/<proyecto>/.assets/`, cada una una sola vez por su contenido
(`<sha256>.<ext>`): una imagen sin cambios no se vuelve a copiar en las versiones siguientes. Cada copia
lleva un índice (`.assets/<hash>.json`) con las piezas guardadas, por la ruta que escribe el documento,
con el tamaño y la fecha que tenían, y las que no se pudieron guardar, con el motivo (fuera, sitio prohibido, no estaba, no es imagen ni
hoja de estilo, secreto, demasiado grande, demasiadas, el total, demasiado largo para leerlo entero, fallo). La fila de Entregables, la
ficha de su versión en `.records` y la entrada de una copia de enlace guardan el hash del índice
(`bundle`). Lo que es una versión es el documento más la lista de sus piezas (ruta y hash, y lo que
falta), nunca sus fechas: el índice se nombra por eso. Una imagen sobrescrita con el mismo nombre y el
texto igual es otra versión, con su propia fila y su propio fichero de copia (el mismo texto con otras
piezas es otro fichero), guardada como nueva y «Nuevo» en Te toca. «Borrar», «Descartar» y «Nuevo» van
por versión: borrar una nunca se lleva otra con el mismo texto. «El original ha cambiado» lo ve igual
que un cambio del texto: una pieza con otro tamaño, o con otra fecha que la del índice y posterior a la
fila (o a su último «Actualizar» que la encontró igual). Y al seguir un documento, ese cambio guarda una
versión automática. Al arrancar, una fila que perdió su índice (un registro guardado por una versión
anterior, que no conoce el campo) lo recupera de la ficha de su versión en `.records`.

Las piezas no van nunca a la papelera. Una pieza o un índice se quita solo en el barrido (al arrancar y una vez al día),
cuando ya no lo nombra ninguna fila (tampoco una en la papelera, que puede volver) ni ninguna copia de
enlace (`alsoUsesBundle`), y pasados 8 días. Si un índice nombrado está pero no se puede leer en
ese momento, el barrido no quita nada en esa pasada. «Nuevo» de una versión con piezas se guarda con
una clave corta (un hash del texto y del índice). Así, una pieza que usa otra copia nunca se va con la
primera. Si Battuta se para entre guardar las piezas y guardar el registro, la ficha de la versión en
`.records` ya lleva el índice y la reconstrucción devuelve la fila con sus piezas. Si se para antes
incluso de la ficha, las piezas quedan sin nombre y el barrido las quita pasados sus días.

El lector de la copia pide cada pieza a `GET /api/deliverables/asset?id=&src=` (el id de la fila o de
la copia de enlace, y la ruta como la escribe el documento), que solo sirve lo que nombra su índice:
una imagen como imagen (un SVG con su propia política, como en Ficheros) y una hoja de estilo como
texto. En un Markdown, las imágenes se leen así y nunca de la carpeta por su ruta. En un HTML, que se
ve en su marco aislado (no carga nada por sí mismo), sus imágenes entran como `data:` y sus hojas de
estilo como `<style>`. `GET /api/deliverables/bundle?id=` dice qué lleva la copia y qué le falta, y el
visor lo dice encima del documento: «Falta 1 imagen: graficos/x.svg (está fuera de la sesión y de su
proyecto)», con los límites configurados en las palabras, nunca un hueco sin explicación. Un índice
que no se puede leer se dice como tal, nunca como una copia de antes. Lo que se mete en una página
tiene un tope de 20 MB; lo que no cabe se queda fuera. Una copia de antes de las piezas dice cuántas imágenes le
faltan («Faltan 2 imágenes») y que es de antes. «Descargar» baja solo el documento: cuando la copia
lleva piezas, el visor lo dice («Al descargar va solo el documento: sus 2 piezas no van dentro»).

**Enlaces del chat.** Los ficheros que un asistente nombra en su respuesta sin `show_file` (un enlace,
una imagen Markdown, una ruta entre comillas invertidas o en el texto) también se guardan, con otras
reglas. Al acabar cada turno, el servidor lee las respuestas de ese turno (las del asistente
principal, igual para Claude Code y OpenCode; nunca las que un asistente cuenta de nuevo al retomar
una conversación, marcadas `replay`, ni un turno que acabó sin resultado) con las mismas reglas con
que el chat convierte rutas en botones (`src/shared/path-refs.ts`), y resuelve cada ruta contra la
carpeta de la sesión de ese turno. La lectura es lineal: los enlaces se buscan desde cada `](` a
distancias fijas, como mucho los primeros 200 000 caracteres de cada mensaje y 500 rutas, y el
servidor atiende otras cosas entre mensaje y mensaje. Guarda copia solo de lo que cumple todo:

- es un documento o una imagen por su extensión (Markdown, PDF, imágenes, Office, OpenDocument, RTF,
  EPUB, CSV, HTML, texto), nunca código ni datos de un programa;
- pasa las comprobaciones de `show_file`: dentro de la carpeta de la sesión o de su proyecto (también
  su `.battuta-tmp/`), un fichero, sin enlaces hacia fuera, nunca `.git`, la carpeta de un asistente
  ni un almacén de credenciales;
- su nombre no parece un secreto;
- pesa 20 MB como mucho; son 20 copias por turno como mucho, y 1 GB entre todas las de una persona
  (cada fichero una vez).

Un fichero que una tarjeta de ese mismo turno enseñó con copia (de esa misma sesión) no se copia otra
vez: su entrada nombra la fila de esa tarjeta (`card`) y no cuenta en las 20 del turno. Si el turno
lo enseñó varias veces (v1, editado, v2), es la última tarjeta: la versión con la que acabó. «El mismo
turno» es el turno, no el mensaje: la tarjeta es una llamada a herramienta y el texto suele ir en un
mensaje posterior. Las tarjetas se leen de las llamadas del turno como las lee el chat (`shownFileOf`,
por su línea `copy:`), también la llamada de otro asistente que su traductor renombra (OpenCode). Si
la tarjeta no tiene copia (un nombre que parece una clave, más de 50 MB), el enlace sigue las reglas
de siempre.

Como mucho se miran 100 rutas por turno y se recuerdan 40 sin copia. Las rutas de otros repositorios
o los nombres de ejemplo, que no existen ahí, no se resuelven ni se copian. Un fichero con el mismo
tamaño y la misma fecha que cuando se copió no se vuelve a leer: se usa esa copia.

Las copias van en la carpeta de copias del proyecto (`deliverables/<proyecto>/`), con nombre legible,
para que el visor de Entregables las abra; cuentan en el espacio de Entregables de Estado. Un
contenido que ya está allí es ese mismo fichero, y Entregables nunca manda a la papelera un fichero que
usa un enlace (`alsoUses`) al caducar una versión automática o al pasar su tope de filas: solo quita
la fila. No son filas de Entregables: no salen en sus listas, no tienen ficha en `.records` ni salen
en Te toca. Las recuerda `linked-copies.json`, una entrada por sesión, mensaje y ruta tal como se
escribió, con dónde estaba el fichero, su tamaño y su fecha, su copia o por qué no se guardó (secreto,
demasiado grande, el límite del turno, el espacio de la persona). Se guarda tras cada copia; si
Battuta se para justo entre colocar una copia y guardar su entrada, ese fichero queda en la carpeta de
copias sin nombrar (no se usa ni se borra solo). Tope de 5000 entradas por persona. Caducan a los días del Historial (acotados como los suyos), y con la
sesión cuando se borra (también al borrar su proyecto); su copia va a la papelera de Battuta salvo
que otra entrada o una fila de Entregables use el mismo fichero.

Al pulsar un documento o una imagen de una respuesta, la página pregunta
`GET /api/deliverables/linked?sessionId=&msg=&ref=` (`msg`: el mensaje de la respuesta, su id de chat
antes de `#`), que contesta `{ at, exists, copy, card?, why?, reason? }`:

- `at` es dónde estaba el fichero al nombrarlo; en un chat de antes, desde la carpeta de la sesión de
  ahora.
- `exists` dice si sigue ahí, con las comprobaciones de `show_file`.
- `reason` (`outside`, `forbidden`): esas comprobaciones no pueden decirlo, porque está fuera de la
  carpeta de la sesión y de su proyecto o en un sitio que nunca se enseña.
- Una ruta relativa que Battuta nunca vio y que no está en la carpeta de la sesión puede estar escrita
  desde otro proyecto de la persona (`research/referencia/x.md` en una sesión de otro proyecto): si su
  primera parte es el nombre de la carpeta de uno de sus proyectos y el fichero está ahí (con las
  comprobaciones de `show_file` en ese proyecto), `at` es ese fichero y `exists` es cierto. Solo se
  miran los proyectos de la lista de la persona, nunca otra carpeta, y nunca cuando la carpeta de la
  sesión o su proyecto tienen una carpeta con ese nombre (es esa la que se quiere decir). Si está en
  más de un proyecto con ese nombre, no se adivina: `reason` es `ambiguous`, `places` dice dónde, y el
  chat lo dice sin abrir ninguno. Si no está en ningún sitio, `reason` es `not-found`: el chat dice que
  no se encuentra, nunca que «ya no» existe.
- `copy` es la copia del final de ese turno o, si no la hay, la copia más reciente que Entregables
  guarda de esa ruta para esa sesión.
- `card` (con `copy`): el fichero tenía tarjeta con copia en ese turno, y `copy` es la de la tarjeta,
  la versión que enseñó, aunque el fichero cambiara antes de acabar el turno. El enlace abre lo mismo
  que la tarjeta: esa copia en la pestaña Entregables de su sesión, también mientras el original está,
  sin aviso. El lector ofrece «Abrir el original» mientras el original sigue ahí (`original` de la
  fila: su sitio en los Ficheros de su sesión o de su proyecto).
- `inTrash`: la copia de esa tarjeta se borró de Entregables y sigue en la papelera de Battuta, y el
  original ya no está. El chat lo dice como la tarjeta («La copia está en la papelera de Battuta»),
  nunca que el fichero ya no existe.

Solo mira lo de esa persona y de esa sesión. Si el original está, se abre en Ficheros, sea cual sea
su versión. Con `reason`, el enlace se abre como siempre: en el proyecto de la persona que lo contiene,
con las reglas de Ficheros, o el chat dice dónde está; nunca «ya no existe». Si ya no está y hay
copia, se abre la copia en el lector de Entregables con el aviso «El fichero ya no está; esta es la
copia de cuando se escribió». Si no hay nada, lo dice, con el motivo si se sabe. El código
(`src/app.ts:42`) y lo que no es un documento se abren en Ficheros al momento, sin preguntar. Con
Entregables apagado, o sin respuesta, el enlace se abre como antes.

Las imágenes de una respuesta terminada se pintan en el chat con la misma regla, cuando entran a la
vista, con una sola pregunta y una sola lectura por imagen aunque salga varias veces: el original
leído con la sesión (solo de su carpeta o de su propio proyecto, nunca de otro proyecto de la persona:
se lee sin pulsar), si no la copia y, si no, su nombre con el motivo. Mientras la respuesta se escribe
es texto y no se pregunta nada.

«Borrar», en la fila de Entregables, borra **el documento entero**: todas sus versiones van a
la papelera de Battuta (siete días, con «Deshacer» y «Restaurar» en Ajustes › Datos › Papelera) en una sola
entrada, con una ficha de la retirada (`.<id>.removed.json`, sus filas como estaban), y sus filas se
ocultan hasta que se restaura, por cualquier vía (Papelera, «Deshacer», Ficheros). Así siempre hay
entrada y «Deshacer», también si otro documento usa todas sus copias: esas copias se quedan, porque
las usa otro. El aviso y el nombre del botón dicen cuántas versiones van. Se borran los estados de
sus contenidos y deja de seguirse. Si la entrada sale de la papelera para siempre, sus filas se
olvidan al arrancar; si su ficha ha vuelto a la carpeta, vuelven. «Descartar» en Te toca es otra
cosa: lleva a la papelera ese contenido (todas sus copias, aunque tengan otro nombre o estén en otro
proyecto, cada una con su entrada, y «Deshacer» las devuelve todas) y deja las demás versiones del
documento; Battuta recuerda ese contenido (`discarded`, por ruta) y no lo vuelve a guardar al seguir
el fichero ni a marcar como nuevo, ni dice que el original cambió, hasta que el fichero tenga otro
contenido; si se restaura, o una sesión enseña otra vez la ruta, se olvida. El original no se toca
nunca, y una fila sin copia solo sale de la bandeja. En el servidor es la única forma de quitar una
copia. La papelera devuelve un fichero a la carpeta de datos solo dentro de `deliverables/`, con las
mismas comprobaciones que cualquier otro.

**Lo nuevo y lo apartado de Entregables**. Cada contenido entregado tiene un estado para la
persona, guardado en `deliverables.json` aparte de las filas, por el hash de su copia (una fila sin
copia, por la fila): **nuevo** (en «Para ver» de Te toca), **visto en el chat** (llegó con su chat
en pantalla: fuera de Te toca, pero Entregables lo sigue marcando como nuevo), **para luego** (en
«Para luego») o, sin estado, **visto**. Decide el contenido, no el nombre: un contenido es nuevo
solo la primera vez que se enseña; enseñado otra vez, por la misma sesión o por otra, conserva su
estado, y otro contenido es una versión nueva, nueva. Una fila sin copia (un secreto, un fichero
demasiado grande) vuelve a ser nueva cada vez que se enseña, también si estaba apartada en «Para
luego»: sin su contenido no se sabe si cambió.
Como el estado es del contenido, abrir,
apartar o descartar vale para todas las filas que lo comparten, y Te toca lo enseña una vez, con la
última sesión que lo enseñó. Abrir, descargar o ampliar lo da por visto; lo apartado no sale de
«Para luego» abriéndolo, desde ningún sitio: solo con «Listo». «Para luego» aparta también lo ya
visto («lo abro y lo aparto»). «Listo» y «Para luego» de la tarjeta de una sesión solo tocan lo que
esa tarjeta enseña, lo nuevo: nunca sacan lo apartado ni apartan lo ya visto en el chat. Descartar es
«Borrar»: las copias de ese contenido a la papelera y todas sus filas ocultas; vuelva por
«Restaurar» o porque una sesión enseña otra vez el mismo contenido (entonces sale de la papelera, o
se usa la copia que un «Restaurar» ya devolvió, nunca un «(2)»), vuelve visto. El «Deshacer» que
sale justo al descartar es otra cosa: devuelve todas las copias (si una falla, sigue con las demás y
lo dice) y después el estado que tenía, así que lo deja exactamente como estaba, nuevo o apartado. Lo que ya
había en Entregables al actualizar no tiene estado: visto, no inunda Te toca. Una versión anterior
lee todas las filas y olvida los estados; un estado que esta versión no conoce (de una versión
posterior o editado a mano) se pierde solo, sin tocar las filas ni los demás estados. Con el módulo apagado no se marca nada como nuevo. El
estado es de cada persona (su carpeta de datos, por `Paths`) y sobrevive a un reinicio.

**Copias de seguridad**. Una copia es de una persona: su carpeta de datos (`Paths`) y las
conversaciones de Claude Code de sus sesiones. Se configura en Ajustes › Datos › Copia de seguridad
(`backup.json` en esa carpeta).

- **Dónde.** En un escritorio la persona elige la carpeta la primera vez. Battuta propone las de
  Dropbox, Google Drive, iCloud Drive y OneDrive (la personal y las de cada organización, con su
  nombre) que encuentra en los sitios habituales de cada sistema: solo
  mira que existen y no escribe nada en ellas, porque una carpeta en la nube sincroniza al momento.
  Vale cualquier otra carpeta, elegida con el selector de carpetas. La carpeta que se elige, y solo
  esa, se prueba al elegirla y antes de cada copia: Battuta escribe un fichero pequeño, lo lee y lo
  borra, con cinco segundos de límite. La carpeta de datos
  (`<datos>/backups`) solo se usa si se elige a propósito, con el aviso de que un disco que falla se
  lleva los datos y las copias a la vez. Sin carpeta elegida no hay copia diaria. En un servidor la
  carpeta es siempre `<datos>/backups`, en el volumen, y Ajustes ofrece «Descargar copia» de cada
  una.
- **La carpeta elegida** es una carpeta que la persona aceptó para escribir sus copias:
  - tiene que ser absoluta, existir y poderse escribir;
  - no puede estar dentro de un sitio prohibido ni contener uno, salvo `<datos>/backups`;
  - Battuta solo escribe ahí `battuta-AAAAMMDD-HHMM.battuta-copia` y su `.part`;
  - solo borra sus propias copias, después de comprobar su nombre y su cabecera, y los `.part` que
    deja una copia cortada.
- **Descargar** va siempre con la sesión de la persona, en la cabecera de cada petición: no hay
  dirección de una copia que se pueda abrir sin ella. Donde el navegador lo permite, la copia se
  guarda en disco a medida que llega.
- **Cuándo.** «Hacer copia ahora» y la copia diaria, que se apaga y se enciende. La hora sale de
  Ajustes (por defecto las 3:00). La copia diaria se hace también al arrancar si la última buena
  tiene más de un día. Si hay una sesión trabajando, espera; a las seis horas de espera se hace de
  todos modos y Ajustes lo dice. Una copia que falla se vuelve a intentar a la hora.
- **Cuántas.** Se guarda la última de cada uno de los días más recientes (7 por defecto) y la
  primera de cada una de las semanas ISO más recientes (4 por defecto). Una copia que cuenta para
  las dos se guarda una sola vez, y la más reciente nunca se borra.
- **Qué entra:**
  - los `*.json` y `*.jsonl` de la carpeta de datos, también las copias apartadas `*.broken-*`;
  - `settings.json`, solo cuando la carpeta de la persona es la del servidor;
  - Biblioteca, Entregables (copias y fichas), Historial, rutinas y el chat de los asistentes ACP;
  - los adjuntos de las sesiones de la persona;
  - las conversaciones de OpenCode (`assistants/opencode/data` y `state`, sin su registro). Su base
    SQLite va como una foto coherente hecha con `VACUUM INTO`, aunque esté abierta;
  - de `~/.claude`, en solo lectura, el `.jsonl` de cada sesión de la persona, por su id, y las
    conversaciones de sus subagentes, sin seguir enlaces.

  Cada fichero se abre sin seguir un enlace y, ya abierto, se comprueba que su ruta lleva, sin
  enlaces, a ese mismo fichero en su sitio real: una carpeta cambiada por un enlace mientras tanto
  no trae otro fichero. La base de OpenCode y su WAL se copian así antes de que SQLite los abra.
- **Qué no entra nunca:**
  - las claves y credenciales: el fichero cifrado de claves guardadas (`secrets.enc.json`), el que
    se apartó por estar dañado (`secrets.enc.corrupt-*.json`) y su candado, `secrets.key`,
    `.secrets.key.*`, `secrets.dpapi`, `token`, `passkeys.json`, `password.json` (y su copia
    `password.json.broken-*`), `calendar-token.json` y `backup.password`, la lista de claves que
    esperan a que se escriban otra vez (`keys-held.json`), y los
    inicios de sesión que OpenCode guarda en claro (`auth.json`, `mcp-auth.json`) y el registro de su
    servicio de fondo, con su contraseña (`service.json`, `service-<versión>.json`);
  - lo que Battuta rehace sola: índices, `run`, `tmp`, `generated`, `docs-git`;
  - los programas (`sdk`, el de OpenCode y sus carpetas de configuración y caché);
  - los registros, la papelera y las propias copias;
  - nada más de `~/.claude`.

  Lo que se queda fuera va al manifiesto con su ruta y su motivo, nunca con su contenido. Si las
  carpetas de OpenCode no se pueden leer (un servidor cuyo lanzador lo ejecuta con el usuario de la
  persona), el manifiesto y Ajustes dicen «no incluido: conversaciones de OpenCode».
- **Formato.** Un fichero por copia:
  - una cabecera en claro: firma `BTTCOPIA`, versión del formato, parámetros de scrypt, sal y
    prefijo del nonce;
  - después, cifrado, un tar con gzip escrito a medida que se lee, sin cargarlo en memoria.

  El tar solo lleva ficheros y carpetas. Lleva primero `battuta-copia.json` (formato, versión de
  Battuta, fecha), luego `data/…` y `claude/projects/…`, y al final `manifest.json`. El manifiesto
  dice cada fichero con su tamaño y su sha256 (y la `version` de un JSON), cada conversación de
  Claude Code con su sesión y su proyecto, y lo excluido con su motivo. Un fichero que encoge
  mientras se lee para la copia: nunca queda uno relleno. Se escribe en `.<nombre>.part`, se vuelca
  al disco y se renombra al terminar. Ajustes guarda cuánto ocupó la última copia y cada parte.
- **Cifrado.** Siempre con una contraseña de la persona, de 10 caracteres como mínimo; sin
  contraseña no hay copia.
  - La clave sale de scrypt con N = 2^17, r = 8, p = 1, `maxmem` explícito de 257 MiB y una sal
    nueva por copia.
  - Al leer, una cabecera que pida más de N = 2^18, r = 16, p = 4 o más memoria que ese máximo se
    rechaza antes de calcular nada.
  - El contenido va en trozos de 1 MiB con AES-256-GCM, al estilo STREAM. El nonce de cada trozo es
    el prefijo aleatorio, su número y una marca de último trozo. Los datos autenticados son la
    cabecera entera, el número y la marca.
  - Un trozo cambiado, quitado o movido, una cabecera tocada o una copia cortada no se descifran.
  - La contraseña se guarda en el almacén de secretos (`backup.password`, en base64 para que valga
    cualquier carácter) y nunca vuelve a la página. Con `BATTUTA_SECRETS=env` no se guarda: la da
    `BATTUTA_SECRET_BACKUP_PASSWORD`, y Ajustes lo dice.
  - Cambiarla vale para las copias nuevas; las anteriores se abren con la suya.
- **Revisar entregables.** Ajustes › Avanzado › Hora y número de copias rehace a petición las filas
  que falten en Entregables a partir de sus fichas.
- **Restaurar**. En Ajustes › Datos › Copia de seguridad se elige una copia de la carpeta de copias
  (en el escritorio, también de otra carpeta elegida con el selector, que no puede ser un sitio
  prohibido) y se escribe su contraseña, que no se guarda.
  1. **Comprobar antes de tocar nada.** La copia se descifra entera a `restore-tmp/<id>/`, dentro
     de la carpeta de datos y en el mismo disco, comprobando cada trozo. Se rechaza entera:
     - con una contraseña mala o un trozo que no se autentica;
     - si es de un formato o de una versión de Battuta más nueva;
     - si lleva algo que no sea un fichero o una carpeta (un enlace, un enlace duro, un
       dispositivo, un FIFO);
     - si lleva un nombre fuera de su sitio, o uno que una copia nunca lleva por las reglas de qué
       entra (una clave, el `token`, un programa, la configuración o los inicios de sesión de
       OpenCode), mirado en minúsculas;
     - si una conversación de Claude Code del manifiesto no es de una sesión de la propia copia,
       en la carpeta que Claude Code usa para su proyecto, o si lleva una que el manifiesto no
       nombra;
     - si lleva un nombre dos veces (también por mayúsculas donde el disco no las distingue), o en
       Windows un nombre que el sistema no admite;
     - si pasa del sitio libre, dejando siempre 512 MB;
     - si sus ficheros no son exactamente los del manifiesto, con su tamaño y su sha256.

     Una excepción: las copias de versiones anteriores pueden llevar el fichero cifrado de claves
     (`secrets.enc.json` o uno apartado). No se rechazan por eso: se comprueba como los demás y se
     deja fuera, sin escribirlo en ningún sitio.

     Nada de la copia se usa antes de que acabe entera y bien.
  2. **Resumen:** de cuándo es y de qué versión, qué trae y qué hay ahora (proyectos, sesiones,
     rutinas, entregables), cuántas conversaciones de Claude Code se recuperan, cuántas ya están y
     cuántas son de proyectos que no siguen en su ruta. Solo recuentos, nunca contenido. Dice también
     que las claves guardadas no van en la copia y en una Battuta nueva hay que escribirlas otra vez,
     aunque tenga la misma clave maestra, y nombra las conexiones que se quedarán sin clave y por qué
     (la copia cambia su destino, o no estaban aquí). Se repite al terminar.
  3. **Confirmar** deja `restore-pending.json` y la página reinicia Battuta con el reinicio
     preparado (relanzar en el escritorio, reiniciar en un servidor). Donde no hay reinicio
     automático, la persona cierra y abre Battuta. Hasta entonces se puede cancelar.
  4. **Al arrancar, antes de leer nada** de la carpeta de la persona:
     - cada parte que trae la copia (cada nombre de arriba; de `assistants`, solo las dos carpetas
       de conversaciones de OpenCode) se aparta a `trash/restore-<fecha>/` y la de la copia ocupa
       su sitio;
     - un diario (`restore-journal.json`) apunta cada paso, así que un corte a mitad termina el
       cambio en el siguiente arranque. Si el disco se niega (permisos, sitio), se deshace y todo
       queda como estaba; si tampoco se puede deshacer, el diario se queda, no se vuelve a intentar
       y lo apartado no se borra;
     - una restauración confirmada hace más de siete días sin reiniciar ya no se aplica;
     - lo que la copia no lleva se queda: las claves guardadas (en fichero o en el llavero), `token`,
       programas, registros, `settings.json` en un servidor, el registro de la papelera y, dentro de
       las carpetas de OpenCode, sus inicios de sesión, su registro y sus plugins;
     - **una clave guardada solo va adonde iba.** Las conexiones vuelven de la copia y las claves no, así
       que se compara el destino de cada una antes y después: de un proveedor, su origen; de una cuenta
       de correo, su usuario, IMAP, SMTP (servidor, puerto y cifrado) y su aplicación de Microsoft; de
       un conector, su definición entera (dirección, u orden con sus argumentos, variables,
       cabeceras, versión y huella) y su encierro; de Trazas, su dirección; de un programa de una
       página, los programas aprobados con esa clave. Si cambia, si no estaba aquí, si deja de estar, si
       su identificador sale dos veces o si no se puede saber, la clave se queda en su almacén pero
       **retenida**: `keys-held.json` apunta su nombre y la única puerta por la que se leen todas (`system/held-keys.ts`, sobre el fichero, el
       llavero o el que sea) responde que no hay. Así cada pieza dice lo que ya sabía decir, que falta
       la clave, y escribirla otra vez la suelta. La lista se escribe con las partes ya en su sitio y
       antes de que nada las lea; si no se puede escribir, la restauración se deshace, y deshecha no
       retiene ninguna. Vale igual para una que empezó una versión anterior. No se retienen la clave de
       Claude (su dirección no viene de la copia), la contraseña de las copias (no se envía), la de una
       página web (su nombre lleva su dirección) si ya estaba, ni las de variables `BATTUTA_SECRET_*`;
     - las conversaciones de Claude Code se escriben como dice la regla de `~/.claude`, nunca para
       un proyecto en un sitio prohibido; una que no se puede escribir se cuenta y no para nada.

     Lo apartado dura siete días, como la papelera. Entregables rehace las filas que falten,
     los índices de búsqueda se rehacen solos y Ajustes dice una vez qué se restauró.

**Seguridad.**

- El servidor escucha en `127.0.0.1`; en un servidor, solo detrás de HTTPS, con su dirección.
- Cada petición comprueba `Host`, `Origin` y las cabeceras de aislamiento del navegador. La página
  lleva una sesión en una cabecera, nunca en una URL; el token maestro solo lo usa la terminal.
- Un GET no cambia nada, salvo uno: abrir Entregables, un entregable o Paneles (`GET /api/deliverables` con
  `group` y sin `brief` ni `look`, o con `id`; `GET /api/dashboards`) pide en segundo plano la mirada del **Seguimiento**,
  que puede guardar versiones automáticas de los documentos cambiados. La respuesta no la espera. Los
  demás cambios van por POST.
- **Entrar con un código de un solo uso:** `battuta open` pide uno con el token maestro
  (`POST /api/open-code`) y lo pone tras `#c=` en el enlace, así que el navegador no lo envía en la
  dirección. Dura un minuto, sirve una vez (se gasta al intentarlo) y vive solo en memoria: un
  reinicio lo pierde. La página lo canjea con `POST /api/login` (en el cuerpo) por la sesión de la
  página, que guarda en `localStorage`. Dos vías:
  - **La dirección:** al abrir el enlace; la página quita el código de la dirección antes de
    canjearlo. Es la única escritura que hace la página al arrancar.
  - **«Pegar código o enlace»,** en la pantalla de entrar, para una ventana sin barra de direcciones
    (la aplicación de Safari, la de la pantalla de inicio de iOS) o un servidor: el enlace de
    `battuta open --print` o solo su código. Solo se envía cuando la persona pulsa «Entrar»; el
    campo empieza vacío y nada de la dirección lo rellena. Del enlace solo se toma el código de
    `#c=` (ni el fichero ni la pantalla: no se abre nada). Se perdona lo que suele venir al pegar:
    espacios, comillas o `<…>` alrededor, un punto detrás, palabras delante, el enlace sin
    `http://` o solo `#c=…`. No se envía nada si no es un código (16 a 200 caracteres de base64url)
    o si el enlace es de otro Battuta (otro origen: dirección, puerto o protocolo); el aviso
    sugiere pegar solo el código, que vale aunque el mismo Battuta se abra por dos direcciones. El campo se vacía tras cada intento, sin autocompletar ni corrector; el código no se
    guarda ni se escribe en ningún registro (el del servidor anota solo la ruta). Un Battuta cuya
    capa de varias personas no acepta códigos responde 403 `people-sign-in` y la página lo dice;
    otro 403 (una dirección u origen que el servidor no conoce) o ninguna respuesta es «no se pudo
    entrar».
  - **La orden completa, en el propio equipo.** La respuesta pública de
    `GET /api/passkeys/available`, que ya pide la pantalla de entrar, lleva `openCommand`: la orden
    `open --print` con rutas absolutas (el `node` que corre y el `main.ts` de esta copia, o la
    entrada estable de la app empaquetada), con `BATTUTA_HOME` delante si no es la de siempre, para
    que funcione desde cualquier carpeta sin `npm` ni `node` en el `PATH`. En macOS y Linux, comillas
    simples de shell solo donde hacen falta; en Windows, PowerShell (`& '…' '…'`, comillas simples:
    un `$` de la ruta no se expande). La página la enseña con «Copiar» y el texto «abre la app
    Terminal (en Windows, PowerShell), pega esto y pulsa Intro; copia el enlace que sale y pégalo
    aquí abajo». Sin portapapeles, la orden queda seleccionada y la página dice cómo copiarla con el
    teclado; nunca lee el portapapeles. Las rutas llevan el nombre de usuario del sistema y la
    pantalla se ve antes de entrar: la orden solo se envía si la petición pasa la comprobación del
    mismo equipo (la de «Mostrar en el Finder»), y nunca en el modo servidor, en un contenedor, con
    una extensión, con la app fuera de su sitio ni si una ruta lleva un salto de línea u otro
    carácter de control, o una barra invertida fuera de Windows (fish la lee como escape aun entre
    comillas simples): no se escapa, no se envía. En otro caso, `null` y el texto de siempre.
    Otra persona del mismo equipo puede pedirla con un programa suyo y ver la ruta; no lleva ningún
    secreto y la entrada la sigue protegiendo el token, que no puede leer. Un reenvío del mismo
    puerto (`ssh -L` al mismo número, el reenvío de puertos de un editor remoto) no se distingue de
    una petición local, como ya pasa con «Mostrar en el Finder»: quien lo hace ve la ruta y el
    nombre de usuario del equipo que reenvía, que ya puede ver porque entra en él.
- **Entrar con la contraseña de la instalación.** Una sola, sin usuario: Battuta en modo de una
  persona tiene una carpeta y una sesión, no una lista de cuentas. `battuta set-password` la pide dos
  veces sin mostrarla (o la lee de la entrada con `--stdin`), guarda en la carpeta del servidor
  `password.json` con un hash scrypt y su sal (0600) y cambia el token: las sesiones abiertas se
  cierran. `GET /api/password/available`, público, dice si hay una, y la pantalla de entrar solo
  enseña el formulario entonces; `POST /api/login/password` recibe `{password}` y da la misma sesión
  que el código, la passkey o «Entrar en este equipo». Cinco fallos en diez minutos desde una
  dirección, o treinta entre todas, responden 429 (ver «Límites al entrar»); un
  fallo es 401 sin decir qué parte falló; ni la contraseña ni su hash van a un registro. La
  contraseña es de la instalación: una copia del volumen la lleva, la copia de seguridad de Battuta
  no (es un secreto, como el token o las passkeys). El formulario se ve también en el escritorio;
  allí «Entrar en este equipo» sigue siendo la primera vía. Con una extensión que firma a las
  personas, la contraseña del núcleo no se ofrece.
- **Límites al entrar** (`src/core/sign-in-limit.ts`). Cada intento ocupa su sitio al llegar, antes
  de la comprobación lenta (el hash de la contraseña tarda una décima), así que muchos intentos a la
  vez no pasan del límite; y se comprueba un hash cada vez, para no ocupar los hilos de Node que leen
  ficheros. Se cuenta por dirección: la de la conexión y, con `BATTUTA_PUBLIC_URL`, además la última
  de `X-Forwarded-For` (la que añadió el proxy), junto a la del proxy, para que una cabecera mandada
  directamente al puerto no pase por la de otro navegador; sin dirección pública esa cabecera no se
  lee. El proxy tiene que añadir la dirección que vio o sustituir la cabecera: si deja pasar la del
  navegador tal cual, quien ataca elige su dirección (gasta los intentos de la de la persona o estrena
  una en cada intento) y solo quedan el tope común y las passkeys. Una IPv6 cuenta por su /64. Se
  recuerdan como mucho 10.000 direcciones a la vez; con la tabla llena se olvida la más antigua sin
  intentos abiertos (sus fallos siguen en el tope común), nunca se rechaza una dirección nueva por
  eso. La contraseña tiene además un tope entre todas las direcciones (treinta fallos en diez
  minutos), que no frena a una dirección que entró con la contraseña hace menos de 30 días; su propio
  límite sí. Esas direcciones (20 como mucho) se guardan junto al token, solo como HMAC con una clave
  propia (`sign-in-key` y `sign-in-known`, 0600, fuera de la copia de seguridad), así que un
  reinicio o una actualización no las olvida; un fichero que falta, roto o ilegible es una lista
  vacía. Mientras dura un ataque desde muchas direcciones, una dirección nueva espera con la
  contraseña: las passkeys y el enlace de un solo uso de `battuta open` siguen siendo la entrada.
  Las passkeys solo cuentan por dirección
  (diez fallos por minuto, y treinta retos pedidos por minuto): una firma no se adivina, así que un
  tope común solo serviría para dejar fuera a la persona. Una passkey inventada cuenta solo para su
  dirección. Los retos no se guardan: van firmados con una clave del proceso y duran dos minutos, así
  que pedir muchos no echa el de nadie; un reto se gasta cuando una passkey lo firma bien, y dos
  respuestas al mismo dan una sola sesión. Un reinicio invalida los retos en curso.
- **Las sesiones de la página** duran 30 días. **Cerrar sesión en todos los dispositivos**
  (Ajustes › Servidor, `POST /api/sign-out-everywhere`, con sesión) apunta la hora en
  `sessions-since`, junto al token en la carpeta del servidor (0600), y desde entonces se rechaza
  toda sesión emitida antes, también tras reiniciar; la página que lo pide sale a la pantalla de
  entrar. El token maestro, las passkeys y la contraseña no cambian, y las sesiones de los asistentes
  siguen. Los flujos de sucesos y las terminales abiertos con una sesión que ya no vale se cierran en
  el acto (por esto o por `rotate-token`), y en su siguiente latido si algo se escapara. La copia de
  seguridad no lleva ese fichero. Solo si falta vale como «nunca»; ilegible o roto, cuenta como
  cerrado en ese momento (se rechazan las sesiones de antes y se anota en el registro), y una hora
  futura cuenta como la de ahora. Tras un compromiso real (alguien usó una sesión, no solo la tuvo
  abierta) también hay que cambiar el token con `battuta rotate-token`: desde una terminal o una
  sesión de un asistente pudo leerlo.
  Con una extensión que firma a las personas no se ofrece (`GET /api/passkeys/available` dice
  `signOutAll: false` y la ruta responde 404).
- **Añadir o quitar una passkey** pide una sesión emitida hace menos de 10 minutos: una passkey
  sobrevive a la sesión y al cambio de token, así que una sesión olvidada en un dispositivo ajeno no
  basta. Si no, 403 `sign-in-again` (no 401, que la página lee como «sesión cerrada») y la página
  ofrece volver a entrar.
- **Cabeceras:** toda respuesta lleva una `Permissions-Policy` que apaga cámara, micrófono,
  ubicación, pagos, USB, puerto serie, HID y Bluetooth; con una dirección pública https, también
  `Strict-Transport-Security: max-age=31536000` (sin `includeSubDomains`: el nombre puede compartir
  dominio con otras webs).
- **«Entrar en este equipo»**: en el escritorio, la pantalla de entrar pone arriba un botón
  que pide a Battuta mostrar en la pantalla del equipo un aviso del propio sistema; solo entra si
  la persona lo acepta. Debajo, en pequeño, «¿Desde otro sitio?» con el campo de pegar y, plegado,
  cómo sacar el código.
  - **Dónde:** solo en un Battuta de escritorio de una persona: nunca en un contenedor, con
    dirección pública ni con una extensión cargada (aunque acepte códigos). Ahí la ruta no existe y
    el botón no sale. Tampoco sale desde otro equipo (`isSameMachine`) ni donde el aviso no se puede
    mostrar.
  - **El aviso:** macOS, `/usr/bin/osascript` (`display dialog`); Windows, el PowerShell de la
    carpeta del sistema (una ventana Sí/No por encima de las demás); Linux con escritorio gráfico
    (`DISPLAY` o `WAYLAND_DISPLAY`), `zenity` o, si no está, `kdialog`. Siempre por su ruta
    completa y sin intérprete de órdenes; el botón por defecto es «No»; dura 45 segundos. Solo
    lleva texto fijo, en el idioma de Battuta, y cuatro cifras; el texto va como argumento (con
    `on run argv` en macOS, sin marcas en Linux) o en el entorno (Windows), nunca dentro de la
    orden. Solo un «Permitir» explícito concede; un error, el aviso cerrado, el tiempo agotado o
    una respuesta que no se entiende es «no». Si el aviso no se puede mostrar, el botón desaparece
    cinco minutos y la página remite al campo de pegar.
  - **Quién puede pedirlo:** `POST /api/local-sign-in` y su espera exigen un `Origin` que es el de
    Battuta (sin él se rechaza), `Sec-Fetch-Site` `same-origin` si viene, la comprobación de mismo
    equipo y que la conexión la abriera la misma cuenta del sistema con la que corre Battuta:
    `/proc/net/tcp` y `tcp6` en Linux, `lsof` en macOS, PowerShell en Windows, con un tiempo
    máximo (3 s, 8 s en Windows) y como mucho dos consultas a la vez (las demás, 409 `busy`). Si no se
    sabe, se rechaza (`unknown-user`) y la página lo dice.
    Así otra web no lo dispara y otra cuenta del equipo no hace saltar el aviso en otra pantalla.
  - **Límites:** un aviso a la vez (409 `busy`) y cinco cada diez minutos, también los denegados
    (429). Lo rechazado antes del aviso (origen, equipo, cuenta) no ocupa el turno ni cuenta.
  - **El número y la petición:** el aviso muestra cuatro cifras al azar que la página enseña
    también, para que la persona compruebe que el aviso es el suyo. La petición se identifica con
    un número aleatorio y largo (como el código de un solo uso) que es lo que entrega la sesión:
    vale para una sola entrega y muere con el aviso. El aviso se abre cuando la página espera la
    respuesta con él (`POST /api/local-sign-in/wait`), así que una respuesta rápida siempre tiene
    a quién ir; una petición que nadie espera en quince segundos no abre nada y libera el turno. Si
    la página se va o pulsa «Cancelar», también mientras se comprueba la cuenta, el aviso se
    cierra o no llega a abrirse.
  - **La sesión** es la misma que da el código de un solo uso. Todo vive en memoria: un reinicio
    cierra el aviso pendiente y no concede nada.
- Battuta se instala como aplicación desde el navegador con un manifiesto (`/manifest.webmanifest`)
  y sus iconos (`/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`,
  `/apple-touch-icon.png`), dibujados en el código. Son públicos como los recursos de la página y
  pasan las mismas comprobaciones de `Host`, `Origin` y aislamiento; no llevan token, sesión ni
  código, y se sirven con `no-store`. La ventana instalada abre `/` y entra igual que una pestaña;
  bloqueada, se recarga cuando otra pestaña del mismo navegador guarda una sesión (evento `storage`),
  y una ventana en uso nunca se recarga por eso. Sin service worker: nada se guarda en caché y nada
  funciona con Battuta parada. El HTML no se guarda, y `app.js` y `app.css` se piden con
  `?v=<hash de su contenido>`: al desplegar cambia la URL y ni el navegador ni un proxy con caché
  sirven la página vieja.
- **Una pantalla que falla nunca deja la página en blanco.** Cada pantalla se dibuja dentro de una
  protección (`ErrorBoundary`): si algo falla al dibujarla, la barra lateral y los avisos siguen, y la
  pantalla dice «Algo ha fallado en esta pantalla» con «Recargar». Si la pestaña es de una versión
  anterior a la de Battuta (se actualizó desde que se abrió), lo dice. Ir a otra pantalla la dibuja
  otra vez sin recargar. Una segunda protección rodea la página entera.
- **Los errores de la página van al registro del servidor** (`POST /api/client-errors`, solo con
  sesión), para saber dónde se rompió: el mensaje, la pila, el nombre de la pantalla (`routines`,
  `session`…, nunca su id ni su dirección), la versión de la página que corre la pestaña, dónde se
  atrapó y la hora. Nunca el texto de un chat, una ruta de fichero, una dirección con su consulta ni
  algo con forma de clave: la página los quita (`scrubClientText`) y el servidor los vuelve a quitar
  y corta el mensaje a 500 caracteres y la pila a 4000. La página manda como mucho 5 por minuto y el
  mismo error una sola vez cada 10 minutos; el servidor acepta 20 cada 10 minutos por página con
  sesión (después, 429) y solo escribe una línea en su registro («page error: …»), sin guardarlo en
  ningún otro sitio.
- Una conversación, un proceso. Battuta no abre una sesión que ya tiene un proceso vivo en otro sitio.
- Las claves de proveedores y conectores van al almacén de secretos del sistema, nunca en claro a un
  fichero. En un contenedor, o con `BATTUTA_SECRETS=file`, van al fichero cifrado de Battuta:
  `secrets.enc.json` en la carpeta de datos de la persona, 0600, cada entrada con AES-256-GCM bajo una
  clave derivada (HKDF) de la clave maestra y de la persona, con el nombre de la entrada como dato
  asociado. La clave maestra es `BATTUTA_SECRETS_KEY` (32 bytes en base64) o, sin ella, una generada
  una vez en la carpeta del servidor (`secrets.key`, 0600); una variable mal formada no deja guardar
  y nunca cae a la generada. Una entrada que no se abre (otra clave maestra) se lee como ausente y se
  deja como estaba; un fichero ilegible se aparta (`secrets.enc.corrupt-<fecha>.json`) y nunca se
  borra. Las variables `BATTUTA_SECRET_*` mandan sobre lo guardado, `BATTUTA_SECRETS=env` no guarda
  nada y cualquier otro valor cuenta como `env`; una variable vacía o mal formada no es una clave, y
  con una válida Ajustes › Asistente no ofrece escribir otra. Rotación: cada entrada dice con qué
  clave maestra se cifró; la anterior (`BATTUTA_SECRETS_KEY_OLD`, o la generada mientras la variable
  toma el relevo) la abre, y se vuelve a cifrar con la actual al arrancar y al leer. Con una persona
  (dicho por Battuta, sin extensión; nunca deducido de las carpetas), la clave generada se borra en un
  arranque que no movió nada, cuando ninguna entrada la necesita: con el cerrojo, apartándola primero y
  releyendo el fichero, que la devuelve a su sitio si alguna entrada la necesita. Cada cambio del
  fichero va con una cola en el proceso y un cerrojo entre procesos (`secrets.enc.json.lock`, con el
  pid, el arranque del proceso y su espacio de procesos); se retira uno de más de 30 s o de un proceso
  que ya no existe en el mismo espacio (de otro contenedor, solo por su edad), apartándolo para que
  nadie retire uno recién puesto, y quien lo tiene comprueba que sigue siendo suyo antes de escribir.
  Estado lee el fichero de la persona que mira y, con varias personas, nunca dice que
  `BATTUTA_SECRETS_KEY_OLD` se pueda quitar.
  En Linux de escritorio, el fichero solo cuando no hay Secret Service (sin `secret-tool`, sin bus de
  sesión ni `$XDG_RUNTIME_DIR/bus`, un bus sin el servicio, o un servicio sin colección; se pregunta de
  nuevo pasado un minuto); con el llavero bloqueado o sin respuesta se queda el llavero
  y se pide desbloquearlo, nunca se escribe en el fichero. Se lee la variable, el fichero y el llavero.
  Qué llega a lo que lanza Battuta (`exec.ts`): las claves de Battuta (`BATTUTA_SECRET_*`,
  `BATTUTA_SECRETS_KEY`, `BATTUTA_SECRETS_KEY_OLD`) no llegan a nada; las herramientas del sistema que
  lanza por su cuenta (git, gh, npm, `ps`, `lsof`, `apt-get`…) pierden además las claves de asistentes
  y proveedores del entorno (`CREDENTIAL_VARS`: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`…; `withoutSecrets`);
  las sesiones reciben `childEnv`, como siempre (sin las variables de un Claude Code o un editor padre:
  las que empiezan por `ANTHROPIC`, `CLAUDE`, `MCP_`, `OTEL`, `VSCODE` o `TMUX`);
  los scripts de rutina y la terminal, que son el código y la shell de la persona, reciben `personEnv`:
  su entorno entero (`OPENAI_API_KEY` y `ANTHROPIC_API_KEY` incluidas) menos las claves de Battuta y
  las marcas del programa que arrancó Battuta (`CLAUDECODE`, `TMUX`, `VSCODE_*`…), con una sola
  persona (escritorio o servidor). Con varias personas el entorno es el de quien administra: los
  scripts de rutina y la terminal pierden además las claves de asistentes y proveedores
  (`CREDENTIAL_VARS`), como las herramientas, y lo que una sesión nunca recibe (`ANTHROPIC*`,
  `CLAUDE*`, `MCP_*`, `OTEL*`) (`personEnv` con `shared`). Solo los ayudantes que vuelven a
  arrancar Battuta (actualizar, cambiar de versión, el icono) conservan su entorno entero, para que
  Battuta tenga sus claves al volver. Una prueba recorre el código en busca de un programa lanzado
  sin entorno, y otra comprueba cada caso.
- La papelera guarda 7 días; lo irreversible pide confirmación.

**Riesgos aceptados** (de una auditoría del código de noviembre de 2026). Lo que queda y por
qué se acepta. En todos, quien pudiera aprovecharlo tendría que ser ya el mismo usuario del sistema
que corre Battuta, y podría tocar igual la carpeta de datos o el perfil de su shell.

- **SEC-11 · La versión descargada no se comprueba por contenido justo antes de ejecutarse.** Antes de
  usarla, el lanzador mira que su carpeta y las de encima sean de la persona, no sean enlaces y nadie
  más pueda escribirlas (también las ACL de macOS). Unos minutos después de arrancar, Battuta vuelve
  a comprobar la firma en segundo plano y lo avisa si no coincide. Esta comprobación busca
  accidentes, no a alguien que ya usa esta cuenta.
- **SEC-15 · Hueco entre volver a mirar una ruta y renombrarla** (Ficheros y la papelera). Se vuelve a
  mirar justo antes del `rename`; Node no tiene `renameat` con `O_NOFOLLOW`, así que queda un hueco de
  microsegundos. Para cambiar una carpeta por un enlace dentro de él hay que poder escribir ya en las
  carpetas de la persona.
- **SEC-16 · Sin enlaces duros, guardar una versión de un entregable renombra sobre el destino.** Solo
  pasa en un volumen que no hace enlaces duros, después de comprobar que el destino no existe. El
  destino es la carpeta `deliverables/` de Battuta, con nombres que pone Battuta, y un solo proceso
  tiene la carpeta de datos (el bloqueo).
- **SEC-17 · Hueco entre comprobar el programa del asistente y ejecutarlo.** El fichero que se comprueba
  es un fichero normal, del usuario de Battuta y que solo él puede escribir, en carpetas cerradas a los
  demás; con varias personas, los demás pueden ejecutarlo pero no escribirlo. Cambiarlo en el hueco
  pide ser el mismo usuario.
- **SEC-18 · La orden de una rutina automática (sin IA) la escribe la sesión que la propone.** Una
  propuesta no crea nada: la persona pulsa «Crear» viendo la orden entera, con cada argumento escapado
  para que no se esconda nada. El formulario de la página no deja escribir una orden. Corre sin shell y
  sin las variables de las claves, y la sesión que la propone ya podía ejecutar órdenes por sí misma.
- **SEC-19 · La prueba de que el proceso en marcha es este Battuta (`isOurBattuta`) va antes de cada
  llamada de la línea de órdenes, no dentro de `masterCall`.** Todas las llamadas pasan por esa
  prueba, que nunca manda el token. Solo queda el caso de otro proceso local que ocupe el puerto entre
  la prueba y la llamada. Moverla dentro sería orden del código, no un arreglo de seguridad.
- **SEC-20 · El enlace del calendario lleva su token en la dirección.** El token solo deja leer el
  calendario: nombres y horarios de las rutinas, nunca sus instrucciones, órdenes ni proyectos. Se
  puede cambiar y revocar, solo se guarda su huella (en 0600) y se compara en tiempo constante. Sin
  dirección pública, Battuta solo escucha en `127.0.0.1`, así que en claro solo viaja dentro del
  propio equipo.

**SEC-21** (los eventos en vivo se leen sin protegerlos) no es un riesgo de seguridad, porque solo los
manda el propio servidor de la página, pero sí un fallo de robustez: un evento ilegible hace que la
página vuelva a conectar sin fin.

## 5. El motor de sesiones

Battuta habla con el motor detrás de `engine/`; la interfaz lo llama «el asistente» y nunca
«motor». Hoy hay uno, Claude Code, con el Agent SDK. Un segundo motor reutiliza el
vocabulario de eventos, la cola, «Te toca» y el ciclo de vida de esta sección.

**Propio de Claude Code.** Los textos lo nombran solo cuando lo que cuentan es suyo:

- su instalación, su versión mínima (`CLAUDE_MIN`), la copia que trae el SDK y `BATTUTA_CLAUDE_PATH`;
- su forma de entrar (cuenta, clave de API o proveedor compatible con Claude) y los límites del
  plan de Claude;
- las sesiones de fuera, que se leen de `~/.claude`, y sus capas de skills;
- Remote Control y la app de Claude, y las rutinas de la nube en claude.ai;
- el puente de Skills, su sandbox, sus reglas de permisos y el modelo por defecto que da.

Lo demás (el chat, la cola, los permisos y preguntas, los subagentes, el contexto) se cuenta en
neutro: «el asistente», «la sesión».

- **Confianza de carpeta.** Claude Code, arrancado con el SDK y los ajustes del proyecto
  (`settingSources: user, project, local`), ejecuta los hooks de la carpeta, arranca sus servidores
  MCP y toma sus permisos y variables sin la pregunta que hace en la terminal. Se comprobó en vivo.
  Por eso Battuta pregunta:
  - **Qué se mira.**
    - `.claude/settings.json` y `.claude/settings.local.json`, desde la carpeta de la sesión hasta la
      raíz del repositorio.
    - `.mcp.json`, desde la carpeta hasta la carpeta personal (sin incluirla) o hasta la raíz del
      disco. Claude Code lo lee también por encima de la raíz del repositorio; se comprobó en vivo.
    - Los comandos, agentes y skills del proyecto (`.claude/commands`, `.claude/agents`,
      `.claude/skills`), desde la carpeta hasta la raíz del repositorio: Claude Code también los lee
      de las carpetas de arriba.
    - Nunca la carpeta personal ni lo que está por encima: allí están los ajustes de la propia
      persona.
  - **Qué pide confianza.**
    - En los ajustes: hooks, la línea de estado, los `*Helper` y `aws*` (órdenes que se ejecutan
      solas), servidores MCP y su aprobación, permisos que dejan hacer sin preguntar (`allow`,
      `defaultMode`, `additionalDirectories`), variables de entorno, plugins y cualquier clave que no
      esté en una lista corta de inofensivas.
    - En `.mcp.json`: cualquier servidor.
    - En un comando, agente o skill: una cabecera que nombre `hooks`, `allowed-tools`, `mcpServers` o
      `permissionMode`, se escriba como se escriba (con comillas, sangría, otra grafía, una marca BOM
      delante), o una orden de shell, `` !`orden` `` o un bloque ```` ```! ```` (se ejecutan al usarlo).
      Los que no traen nada de eso no preguntan. Los enlaces a carpetas dentro del repositorio se
      recorren. Más de 400 ficheros, más de 6 niveles o una carpeta que no se puede leer piden
      confianza tal cual, con una huella de lo que se vio.
    - **Los ficheros que ejecutan las órdenes:** una ruta relativa o absoluta en una orden de hook,
      de la línea de estado, de un `*Helper` o `aws*`, o de un servidor MCP local, que resuelve a un
      fichero normal dentro de la carpeta o del repositorio, sin salir por enlaces y con el tope de
      256 KB. Su contenido entra en la huella del fichero de ajustes y el diálogo lo nombra. No se
      cubren las órdenes con variables o subshells, lo que cargue un intérprete por su cuenta, un
      paquete de `npx` ni un script fuera del repositorio. En Windows, una ruta con `\`
      (`scripts\hook.ps1`) no se reconoce y queda fuera. Un fichero de más de 256 KB o sin permiso no
      se lee: entra en la huella por su tamaño y su fecha de modificación, así que tocarlo vuelve a
      preguntar.
    - `cleanupPeriodDays` no es inofensivo: un valor bajo haría que Claude Code borrase las
      conversaciones antiguas de la persona.
    - **Enlaces:** uno cuyo destino real está dentro de la misma carpeta, o del mismo repositorio si
      lo hay, se sigue y se juzga su contenido; a dónde apunta forma parte de la huella. Uno que sale
      de ahí, o que no lleva a nada, pide confianza, y su huella cubre a dónde apunta y lo que hay
      allí. Igual con una carpeta `.claude` que es un enlace.
    - Un fichero roto, que no es un objeto, de más de 256 KB, sin permiso o que no es un fichero
      normal pide confianza. Nada de esto cuenta nunca como «no hay nada».
    - **El mismo fichero que se miró:** al abrirlo se comprueba su identidad (dispositivo e inodo)
      contra la que se vio antes. Uno cambiado entre la mirada y la apertura no se lee. En Windows,
      donde no existe `O_NOFOLLOW`, esa comprobación es la que rechaza el enlace que aparece en
      medio; en macOS y Linux se suma a `O_NOFOLLOW`. En FAT o en algunas carpetas de red de Windows,
      `ino` puede valer 0: ahí la identidad no añade nada, pero tampoco empeora; las demás
      comprobaciones siguen.
  - **La confianza es por fichero:** su ruta real y la huella de la parte que ejecuta algo. Un `git
    pull` que cambia un hook vuelve a preguntar; cambiar el modelo no. Si la carpeta se mueve, su
    confianza no la sigue. «No: abrir sin sus ajustes» también se recuerda, hasta que el contenido
    cambie, y nunca retira la confianza dada a ese mismo contenido en otra carpeta (un `.mcp.json` de
    una carpeta de arriba). La huella cubre el texto de las órdenes y los ficheros del proyecto a
    los que apuntan: un `git pull` que solo cambia `scripts/hook.sh` vuelve a preguntar. Al
    actualizar, una carpeta ya confiada hereda una vez, fichero a fichero, cuando su huella guardada
    es la de la regla anterior y los scripts que ejecuta no son posteriores a la confianza (abajo,
    «Al actualizar»); lo demás pregunta. Cada persona guarda lo suyo en su carpeta de datos (`folder-trust.json`), sin las órdenes,
    solo las huellas. Battuta nunca escribe la configuración de Claude Code.
  - **Lo que es de confianza sin preguntar:**
    - una carpeta sin nada que ejecute. Mi Espacio y el proyecto de ejemplo, tal como los hace
      Battuta, no traen nada; lo que se les añada después (un repositorio clonado dentro, un hook
      escrito por una sesión) pregunta como en cualquier carpeta;
    - un worktree cuyos ficheros son iguales a los confiados en su carpeta principal (misma ruta
      relativa), si esa carpeta principal apunta de vuelta a él (`.git/worktrees/<nombre>/gitdir`):
      un fichero `.git` falso que nombra un repositorio de confianza no basta. Un fichero que solo
      tiene el worktree pregunta.
    - **Un worktree nuevo, igual:** Battuta lo crea antes de arrancar la sesión (6, «Worktree
      nuevo»), así que se mira como cualquier carpeta desde el primer arranque. Si trae otros ajustes
      que los confiados en su carpeta principal (la rama de la que nace los cambió), arranca sin ellos
      y el chat lo dice. Solo una sesión guardada antes de este cambio, que pidió a Claude Code su
      propio `--worktree` y nunca llegó a arrancar, conserva el caso de antes: su primer arranque va sin
      los ajustes del proyecto, porque ese worktree aún no existe para mirarlo.
  - **Sin confianza,** Claude Code arranca con `settingSources: ['user']`. Eso deja fuera también el
    `CLAUDE.md`, los comandos y las skills del proyecto. Las instrucciones son texto, no código, así
    que Battuta las carga aparte, también las de un repositorio ajeno:
    - en cada carpeta, desde la raíz del repositorio hasta la de la sesión, lee lo que leería el
      asistente según la tabla de «Instrucciones del proyecto» (`INSTRUCTIONS_FILE`): el primer
      fichero de su lista que haya (para Claude Code, `CLAUDE.md` y, si no hay, `AGENTS.md`) y, si su
      lista tiene `CLAUDE.md`, también `.claude/CLAUDE.md` y `CLAUDE.local.md`;
    - un `CLAUDE.md` que solo importa `AGENTS.md` (la forma que reconoce la pestaña) se lee como el
      `AGENTS.md` de esa carpeta; ninguna otra `@importación` se sigue;
    - solo ficheros normales: un enlace no se lee, y tampoco se toma en su lugar el siguiente fichero
      de la lista; un tope de 60 000 caracteres;
    - la cabecera del texto nombra los ficheros leídos (`CLAUDE.md → AGENTS.md` cuando uno importa el
      otro);
    - van detrás del contexto de Battuta. Los comandos, las skills y los agentes del proyecto no
      están hasta que se confía, y la pregunta lo dice.
  - **Cuándo se mira.** En cada arranque del proceso de Claude Code: sesión nueva, reanudada, tras
    hibernar o reiniciar, rutina o receta. Justo antes de lanzar se vuelve a leer y se compara la
    huella; si cambió entretanto, arranca sin los ajustes y el chat lo dice. **La ventana que queda**
    va de esa segunda lectura a la de Claude Code al arrancar, milisegundos: quien pueda escribir en
    la carpeta en ese instante ya puede escribir en ella lo que quiera, también fuera de Battuta.
  - **La pregunta.**
    - Una sesión nueva desde la página o «Lanzar» en una propuesta de sesión responde 409
      `folder-trust` con lo que trae la carpeta, y la página pregunta «¿Confías en este proyecto?»
      para alguien que no sabe qué es un hook: qué pasa (se ejecutan programas en su ordenador) y por
      qué se pregunta, con las órdenes literales y recortadas plegadas bajo «Ver qué trae». Botones:
      «Sí, confío: usar sus ajustes», «No: abrir sin sus ajustes» y «Cancelar», con el foco en
      «Cancelar» y Esc para cerrar. Fuera de «Ver qué trae» los textos dicen «proyecto» y nunca
      «hook», «MCP», «servidor» ni «worktree».
    - Confiar envía las huellas que se enseñaron. Si el contenido cambió entretanto, 409
      `folder-changed` y se enseña otra vez.
    - Una sesión que ya existe y arranca sin los ajustes lo dice una vez en el chat, con «Revisar».
    - Las rutinas y recetas nunca esperan la pregunta: arrancan sin esos ajustes y su chat lo dice.
      También lo dicen fuera del chat: la fila de la rutina (su última ejecución), su tarjeta en Te
      toca y la sesión de una receta en la lista llevan «Sin los ajustes de su carpeta», y Ajustes
      de la rutina y la tarjeta ofrecen «Revisar los ajustes».
    - Ajustes › Permisos › Proyectos de confianza lista cada carpeta con su ruta real, lo que se respondió y
      desde cuándo, con «Volver a preguntar».
    - OpenCode no lee la configuración del proyecto (`OPENCODE_DISABLE_PROJECT_CONFIG`, plugins
      prohibidos) y nunca pregunta.
  - **Al actualizar,** una sola vez:
    - una carpeta ya confiada antes de esta versión hereda la confianza con su contenido actual,
      scripts incluidos, sin volver a preguntar, pero solo fichero a fichero: un registro confiado
      adopta la huella nueva cuando su huella guardada es la de la regla antigua (el texto de los
      ajustes o de `.mcp.json`, sin scripts) y cada script que ejecuta una orden se lee y tiene una
      fecha de modificación igual o anterior a la de la confianza. Un script más reciente, uno que no
      se puede leer o un registro sin fecha vuelven a preguntar. Un script cambiado conservando una
      fecha antigua (`cp -p`, `rsync -a` o copiado de un archivo comprimido) hereda sin preguntar en
      esta migración; después, cualquier cambio de contenido pregunta. La respuesta que escribe esta
      versión queda marcada (regla 2, también en el cálculo de su huella), así que no vuelve a
      heredar aunque una versión anterior reescriba el fichero sin la marca. El fichero de un
      worktree hereda en un registro propio, con su ruta, y de la carpeta principal solo lee su
      huella y su fecha: nunca la escribe;
    - una carpeta que ya tiene sesiones de Claude Code en Battuta queda confiada con su contenido
      actual solo si todo ya se ejecutó allí: cada fichero cambió (la más tardía de su fecha de
      modificación y de cambio de estado, porque un archivo comprimido o `cp -p` conservan la
      primera, nunca la segunda) antes de que empezara su última sesión, ninguno es un enlace que
      sale ni ilegible, y sus ficheros de ajustes están en la propia carpeta (Claude Code lee los
      hooks solo allí);
    - las demás salen en un diálogo único, «¿Sigues confiando en estos N proyectos?», que dice por
      qué aparece ahora («Battuta ahora pregunta antes de usar los ajustes de un proyecto»), con
      «Sí, confío en todos» (solo con el contenido con que se listaron) y «Preguntarme en cada uno»
      (se pregunta al abrir cada uno).
- **Las escrituras de git de Battuta, solo en repositorios confiados.** Al escribir con git
  (hacer commit, preparar, cambiar de rama, juntar, crear o quitar un worktree), git ejecuta lo que
  trae el propio repositorio: sus hooks, filtros, drivers de merge y programas de firma. Así que
  Battuta **no hace ninguna de esas escrituras en un repositorio que su persona no ha confiado**: el
  servidor se niega antes de que corra git, y nada cambia en el repositorio. Con confianza, todo va
  exactamente como siempre.
  - **Qué escrituras:** las cinco del panel Git (preparar, quitar de lo preparado, descartar, commit y
    cambiar de rama: 409 `repo-untrusted` con lo que trae el repositorio), «Juntar con main» (409
    `repo-untrusted`), el worktree nuevo de una sesión, con cualquier asistente (409 `repo-untrusted`:
    la caja lo dice con un botón que abre el panel Git), el worktree de cada ejecución de una rutina o
    de su prueba (la ejecución falla con el motivo `repo-untrusted`, que la fila y Te toca dicen en
    palabras: «este repositorio necesita tu confianza para crear el worktree de la rutina») y quitar un
    worktree en la limpieza
    (`worktree remove` y `branch -d`; se queda donde está y la limpieza lo apunta).
  - **Quién da la confianza:** la persona, con «Confiar en este repositorio» en el panel Git, en Te
    toca, junto a «Dónde» en el formulario de una rutina o en el aviso de «Juntar con main» que no pudo
    salir («Ver qué trae y confiar…», `askRepoTrust`: lo que trae y el mismo «sí»; sin él no se
    junta nada). Sin las herramientas de desarrollo dice «Confiar en este proyecto». Cuentan también como confiados un
    repositorio que Battuta hizo («Iniciar git») o clonó («Clonar»), que nacen con esa confianza para
    lo que traen entonces. El «Sí, confío» de una carpeta, cuando es la raíz de su repositorio,
    apunta también el «sí» del repositorio para lo que trae en ese momento: queda como su propia
    respuesta, no se deduce de la carpeta en cada escritura, así que un hook que aparezca después vuelve
    a preguntar y «Volver a preguntar» de la carpeta no lo quita. Un repositorio que no trae nada a la
    vista también pide un «sí» una vez, a propósito: «no trae nada» depende de lo que la detección ve, y
    git tiene vías que se le han escapado antes (un `includeIf` condicional, `gc.recentObjectsHook`,
    filtros de submódulos, un `core.hooksPath` global que apunta dentro); con un paso libre, cada hueco
    sería un paso sin aviso.
  - **Dónde se ve y se quita:** Ajustes › Permisos › Proyectos de confianza tiene dos grupos, los ajustes de Claude
    Code (las carpetas) y, con Control de versiones, los repositorios (`GET /api/folder-trust/list`,
    `repos`), cada uno con su fecha y su «Volver a preguntar» (`POST /api/folder-trust/remove-repo`
    borra las respuestas de ese repositorio; su próxima escritura pregunta). El aviso del panel dice
    que lo que haga una sesión por su cuenta (sus propios commits) no pasa por aquí.
  - **Cuándo se vuelve a preguntar:** la respuesta vale para una huella de lo que trae el repositorio
    (`src/system/repo-runners.ts`): el nombre y el contenido entero de cada hook ejecutable (de la
    carpeta de `core.hooksPath` del repositorio, o de la global de la persona cuando es relativa o
    apunta dentro del repositorio; si no, `hooks/` del directorio git común) y, en la config del
    repositorio y del worktree, filtros, drivers de merge, programas de firma, ayudantes de ssh,
    askpass y credenciales y `remote.*.uploadpack/receivepack`. Si la huella cambia, el repositorio
    vuelve a estar sin confianza hasta un nuevo «sí». La huella nunca deja pasar nada sin preguntar.
    Si no se puede comprobar (un tiempo agotado, una carpeta de hooks que no se puede situar, un git
    anterior a 2.31), se dice «No se ha podido comprobar…» y no se escribe.
  - **Dónde se guarda:** en `folder-trust.json` de cada persona (`repos`): por directorio git común,
    un conjunto de huellas confiadas (las 50 más recientes), así que dos worktrees con hooks distintos
    piden cada uno su «sí» sin deshacer el del otro. Esta confianza no decide los ajustes de Claude
    Code, que siguen con la suya. Una versión anterior que reescriba el fichero pierde estas
    respuestas (vuelve a preguntar).
  - **Rutinas que ya existen:** una rutina que corre en un worktree de un repositorio sin confianza
    sale en Te toca antes de su hora («Las rutinas X necesitan que confíes en este repositorio», con
    el botón); el formulario lo avisa junto a «Dónde» y se puede guardar igual.
  - **Datos que ya existen:** los repositorios de la persona que Battuta no hizo ni clonó, y cuya
    carpeta no está confiada, preguntan una vez antes de que Battuta escriba en ellos. Una vez, al
    actualizar a la versión que apunta el «sí» de la carpeta como respuesta del repositorio
    (`reposFromFolders`): cada carpeta confiada hoy, raíz de su repositorio, le da ese «sí» para lo que
    trae ahora, y nadie pierde una confianza que tenía. Si alguno no se pudo comprobar (git no
    respondió), la marca no se pone y el paso se repite en el siguiente arranque. El arranque lo espera
    unos segundos como mucho; lo demás sigue en segundo plano (una escritura entretanto se niega y
    pregunta, nunca pasa). Un «No» que la persona dio al repositorio para lo mismo se respeta, aquí y
    con el «Sí, confío» de la carpeta. Una versión anterior que reescriba el fichero quita la marca y el
    paso se repite sin daño.
  - **Fuera de esta regla:** fetch, pull y push (`gitNetwork`) ya van con el endurecimiento de las
    lecturas, sin hooks ni programas del repositorio; «Iniciar git» crea el repositorio con
    `core.hooksPath` vacío. Ningún asistente crea ya sus propios worktrees: Battuta los crea todos.
    Al crearlos, los hooks son los de la carpeta principal, los que la persona confió: un
    `core.hooksPath` relativo se fija a esa carpeta, nunca al árbol que trae el worktree nuevo.
- **«Subir» una rama nueva.** Una rama que aún no sigue a ninguna del remoto se crea allí con su
  nombre y queda enlazada (`push --set-upstream <remoto> HEAD:refs/heads/<rama>`, con el
  endurecimiento de las llamadas de red); las siguientes van como siempre (`git push`). El remoto es
  `origin`, o el único que haya; con varios y ninguno llamado origin, o sin ninguno, no se adivina:
  409 `no-remote`, dicho en palabras (también `no-branch` sin rama). El estado dice a dónde iría
  (`pushTo`) y el resumen, «rama sin subir». Nunca fuerza: una rama del remoto con ese nombre y otro
  trabajo lo rechaza, como en git, y se queda como estaba.
- **«Subir» con los hooks del repositorio.** En un repositorio en el que la persona confía,
  «Subir» va como en git: con su config, credenciales y ssh, y con los hooks del repositorio, así que un
  `pre-push` (la comprobación de un proyecto antes de cada subida) corre y puede decir que no, en el
  idioma de la persona, como git. Lo que sigue siendo de Battuta: sin `ext::`, el `receive-pack`
  fijado, ningún submódulo subido con ella (`push.recurseSubmodules=no`, `submodule.recurse=false`:
  sus hooks y su config no son lo que la persona confió) y `push.default=simple`. Con un hook
  `pre-push`, va en segundo plano, una a la vez por repositorio, hasta 2 horas, en su propio grupo de
  procesos (pasado el tiempo se para con todo lo que lanzó: `timeout`) y guardando solo el final de lo
  que imprime: la respuesta es 202 con su inicio (`since`), el estado (`push`) dice que sigue y luego
  cómo acabó (una hora), y el panel lo enseña mientras corre y avisa al acabar. Sin hook `pre-push`,
  al momento. Si falla, el motivo sale de la misma subida en ensayo (`--dry-run`), sin nada del
  repositorio y en inglés: si el ensayo pasa, fue un hook (`hook-refused`, con sus últimas líneas); si
  no, el motivo de siempre. Se pierde con un reinicio de Battuta (el proceso de git sigue en su grupo
  hasta acabar). En un repositorio sin confianza, «Subir» sigue como antes: al momento y sin nada del
  repositorio. En los dos casos «Subir» nombra solo la rama actual y su rama del remoto
  (`branch.<b>.remote` y `branch.<b>.merge`) con `remote.<x>.mirror=false`: un `remote.<x>.push` o un
  `mirror` del repositorio nunca fuerzan ni suben otras ramas. «Subir» tras «Juntar con main» es la
  misma subida (`src/core/push-jobs.ts`, una lista de trabajos para los dos botones): con los hooks en
  un repositorio de confianza y en segundo plano con un `pre-push` (202; el aviso lo sigue con
  `GET /api/worktrees/push-status` y dice cuándo acaba). Un `core.gitProxy` (un programa para los remotos `git://`) entra en la huella de la
  confianza de repositorio, y en las llamadas de red sin confianza no corre (`GIT_PROXY_COMMAND`
  vacía, que gana a cualquier `core.gitProxy`).
- **Cuando «Traer», «Actualizar» o «Subir» fallan.** Esas llamadas corren git en inglés (`LC_ALL=C`,
  solo las de red y sin hooks; la subida con hooks lo averigua con su ensayo), y los motivos de siempre se distinguen de sus palabras (`src/system/git-errors.ts`):
  el remoto tiene commits que la rama no (`remote-ahead`), los dos lados tienen commits propios
  (`diverged`), la rama no sigue a ninguna (`no-upstream`), cambios sin guardar en ficheros que llegan
  (`local-changes`), sin acceso (`auth`), sin conexión (`offline`) y una rama que solo admite PR
  (`protected`). La respuesta (409) lleva el motivo como `error` y las últimas líneas de git como
  `detail`; la página lo dice en palabras y, para los dos primeros, ofrece que una sesión lo junte (la
  de ese panel, o una nueva en el proyecto) con un merge, sin forzar. Lo demás, con las palabras de git.
  «Subir» tras «Juntar con main» dice lo mismo.
- **Nunca un commit con un autor inventado.** Sin autor en la config, git se inventa uno con el
  nombre de la cuenta del equipo y su nombre de red (`Nombre <usuario@equipo.local>`), y ese commit lo
  lleva adonde se suba. Por eso (`src/system/git-author.ts`) el autor sale solo de la config de git
  (la de la persona o la del propio repositorio) o de las variables `GIT_AUTHOR_*` /
  `GIT_COMMITTER_*`, nunca de una suposición (`user.useConfigOnly=true`). La variable `EMAIL` y el
  nombre de la cuenta del equipo ya no cuentan como autor:
  - **Los commits de Battuta:** «Hacer el commit» del panel y el commit de merge de «Juntar con main»
    (solo cuando hace falta uno: un avance rápido no lleva autor) se niegan antes con 409 `no-identity` (comprobado con `git var`, que no depende del idioma de
    git), sin escribir nada y sin dejar un merge a medias. La página lo dice en palabras («git no sabe
    a nombre de quién firmar…», con dónde ponerlo) y Estado vuelve a mirar el autor, para no seguir en
    verde. «Iniciar git» ya pedía el autor antes.
  - **Los commits de las sesiones:** el entorno de cada sesión que lanza Battuta, de Claude Code y de
    OpenCode, lleva `user.useConfigOnly=true` en `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` /
    `GIT_CONFIG_VALUE_n`, añadido detrás de lo que ya hubiera en esas variables (un recuento que git no
    puede leer se deja como está). Sin autor, el `git commit` de la sesión falla y el asistente lo dice.
    OpenCode arranca con su propio `XDG_CONFIG_HOME`: si la persona no tiene `~/.gitconfig` pero sí
    `~/.config/git/config` (o tiene `GIT_CONFIG_GLOBAL`), ese fichero va en `GIT_CONFIG_GLOBAL`, para
    que su autor siga contando como en su propio git.
  - **Con varias personas:** el autor de cada una vive en su `battutaHome` (`git-author.json`), y
    Estado, Ajustes › Servidor y la comprobación `gitAuthor` leen ese fichero, nunca el global del
    proceso. El entorno de sus sesiones, de su terminal, de los scripts de rutinas y de los commits
    de Battuta lleva `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` y
    `GIT_COMMITTER_EMAIL` con esos valores y, con `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` /
    `GIT_CONFIG_VALUE_n`, anula lo que el global del proceso tenga de credenciales, firma y ssh:
    `credential.helper` vacío, `commit.gpgsign=false`, `tag.gpgSign=false`, `user.signingkey` vacío,
    `gpg.format=openpgp`, `gpg.program=false`, `gpg.ssh.program=false`,
    `gpg.ssh.defaultKeyCommand=false` y `core.sshCommand` = `ssh -o IdentitiesOnly=yes -o
    IdentityAgent=none -o IdentityFile=none -o BatchMode=yes -F /dev/null` (`NUL` en Windows);
    alias, `safe.directory` y el resto siguen leyéndose. Las sesiones, la terminal, los scripts de
    rutinas, «Traer», «Actualizar» y «Subir» de Versiones y «Clonar» no leen las credenciales ni el
    ssh globales. Su entorno lleva `GH_CONFIG_DIR` = `gh` dentro de su carpeta de datos y no lleva
    `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ni `GITHUB_ENTERPRISE_TOKEN`: `gh` usa la
    sesión de la persona, no la del administrador. Si la persona tiene en `gitconfig`, dentro de su
    carpeta, sus propias claves (`credential.helper`, la firma y `gpg.*`, `core.sshCommand`), se
    aplican después; si no, no usan las del administrador. Ese fichero se lee al usarlo (caché por
    fecha de cambio), no solo al arrancar; en un servidor lo pone quien administra o una capa
    externa; un ajuste para editarlo en la página está pendiente. Sin el fichero no se bloquea nada:
    simplemente no hay credenciales ni firma propias. Con una sola persona no se añade nada: el
    global de siempre.
  - **«Clonar» con varias personas:** usa la configuración y el ssh de la persona, como Versiones.
    `GET /api/clone/gh-repos` no usa el `gh` del proceso: devuelve `null`, así que la página solo
    ofrece una URL pública o la que la persona escriba. «Usar mi cuenta de GitHub» tampoco se ofrece:
    el `gh` del proceso es el del administrador.
  - **Aislamiento real:** con un mismo usuario del sistema, estas variables evitan usar sin querer
    las credenciales del proceso, pero una terminal o una sesión que ejecuta órdenes puede leer a
    propósito `~/.git-credentials`, `~/.ssh/id_*`, el token de `gh` o el anillo de `gpg`. El
    aislamiento de verdad pide un usuario o un contenedor por persona, o un servidor sin credenciales
    globales; es cosa de quien sirva a varias personas sobre el contrato de extensión. Por lo mismo,
    las claves globales `http.*` y `url.*` que
    lleven un token pueden seguir leyéndose en una sesión o terminal; la persona puede poner las
    suyas en `gitconfig`.
  - **Copias por id de Entregables:** `GET /api/deliverables/bundle` y `/asset` comprueban que la
    petición es de la persona del núcleo, como el resto de rutas con sesión; el id se busca en su
    registro. No se atan a la sesión: una fila sugerida no tiene sesión, y una persona con varias
    identidades en un mismo núcleo queda fuera del contrato (un núcleo es de una persona).
  - **«Usar mi cuenta de GitHub»:** donde Battuta pide el autor (Estado, Ajustes › Servidor, el diálogo
    de «Iniciar git» y el aviso `no-identity`), si `gh` tiene sesión, propone como nombre el usuario de
    GitHub y como email su dirección privada, `ID+usuario@users.noreply.github.com`, leídos con
    `gh api user` (`GET /api/git-author/github`, `src/system/gh-author.ts`: el propio usuario, ningún
    permiso más), con el entorno de esa Battuta (el `gh` y el `HOME` de su persona). Solo propone: en
    escritorio escribe la orden `git config --global …` en la terminal de Estado (la persona la lanza o
    la cambia; sin terminal, se copia); en Ajustes › Servidor y en «Iniciar git» rellena los campos, que
    se guardan como siempre al pulsar «Guardar» o «Iniciar git». Sin `gh`, sin sesión o con una
    respuesta que no es un usuario de GitHub, el botón no sale. El aviso `no-identity` lleva esa acción
    (o, sin `gh`, la de poner el autor), que lleva a Estado o a Ajustes › Servidor.
    El terminal y los scripts de las rutinas son de la persona: van con su entorno, sin tocar.
- **Asistente de cada sesión:** cada sesión guarda qué asistente la lleva (`assistant`; las guardadas
  antes son de `claude-code`). Lo que puede hacer cada asistente está en una tabla de capacidades
  (`src/shared/assistants.ts`): la página le pregunta a ella, nunca al nombre del asistente, antes de
  ofrecer algo que solo tienen algunos (hoy: Remote Control, el medidor de contexto y «Cancelar» en un
  mensaje en camino). Una
  sesión que nombra un asistente que esta versión no conoce se aparta en `broken` con su cola, nunca se
  ejecuta como Claude Code, y vuelve sola cuando una versión que lo conoce carga el fichero; si ya hay
  una sesión con ese id, manda esa. Ninguna versión escribe un asistente nuevo hasta que la versión
  publicada anterior ya lea el campo (la vuelta atrás). OpenCode (`opencode`) entró antes de la
  primera versión publicada con paquetes (se enciende en Ajustes, etapa 5): por eso **la
  v0.3.0 no puede publicarse sin el campo `assistant` de `sessions.json` (con lo desconocido apartado)
  ni sin las reglas de `permissions.json` separadas por asistente**. Así ninguna
  versión publicada abre como de Claude Code una sesión o una regla de OpenCode.
- **Un motor por asistente:** cada sesión usa el motor de su asistente (un registro en `src/wiring/assistant-registry.ts`:
  Claude Code y OpenCode). Lo que tiene forma de Claude Code (leer sus ficheros para el historial,
  los títulos y el seguimiento; las reglas de «Permitir siempre»; dejar pasar las herramientas de
  Battuta por su nombre) solo vale para un motor que lo declara en sus características
  (`EngineTraits`). Un asistente que da su propio id de conversación lo guarda en
  `assistantSessionId` para retomarla.
- **Procesos de los asistentes que no son Claude Code:** sin shell, con una lista de variables de entorno
  permitidas (nunca secretos de Battuta ni claves de otros), en su propio grupo para terminar el árbol
  entero, con su salida de error recortada y sin secretos. Su pid y su hora de inicio se apuntan en
  `run/agents.json`; al arrancar, Battuta termina los que dejó vivos una Battuta que murió, y solo esos.
- **Proveedores de cada asistente:** cada proveedor preparado dice a qué asistentes sirve. Los de
  Claude Code hablan la API de Claude en su dirección; los de OpenCode, OpenCode los alcanza en su
  propia dirección con la misma clave. Una sesión de Claude Code nunca toma uno que solo es de
  OpenCode. Una sesión de OpenCode recibe la clave en la configuración de OpenCode, con ese proveedor
  como el único encendido. OpenCode Go, la suscripción de OpenCode, es solo de OpenCode: se añade con
  la clave de su consola, va bajo su nombre de OpenCode (`opencode-go`) y sus modelos son
  `opencode-go/…`; su lista de modelos y su comprobación son `/inference/go/v1/models` en
  `opencode.ai`.
- **Qué rellenar para añadir un asistente:** lo propio de cada uno vive en su ficha, sus rasgos o sus
  capacidades; ninguna rama por nombre debe hacer que un tercero caiga en el caso de otro. Lo que hay que
  rellenar, y qué lo vigila:
  - **Su id, su nombre, sus capacidades, sus precios y sus modelos** (`src/shared/assistants.ts`:
    `KNOWN_ASSISTANTS`, `AssistantId`, `ASSISTANT_NAMES`, `CAPABILITIES`, `ASSISTANT_PRICING`,
    `ASSISTANT_MODEL_SOURCE`, `ASSISTANT_MODE_NAMES`): el compilador exige la entrada de cada tabla
    (`Record<AssistantId, …>`); `test/assistant-tables.test.ts` recorre `KNOWN_ASSISTANTS`, y el precio tiene
    además `test/assistant-pricing.test.ts`. `ASSISTANT_MODEL_SOURCE` dice qué proveedor trae sus modelos y si
    son el catálogo de la página o una lista gratuita; no es `ASSISTANT_PRICING.ownProvider`, que solo nombra
    el proveedor gratuito que cuesta 0 (Claude Code no tiene uno). `ASSISTANT_MODE_NAMES`, los nombres propios
    de sus modos. `ASSISTANTS` es la parte que se puede elegir y no puede nombrar a uno desconocido.
  - **Sus órdenes** (`src/engine/assistant-commands.ts`: `ASSISTANT_COMMANDS`): sus `builtins` y si lee las
    carpetas de Claude Code (`readsClaudeFolders`) y si las recetas y skills de Battuta son órdenes `/battuta:`
    suyas (`battutaCommands`; si no, el cuerpo de la receta se pega tras la línea); lo vigilan el compilador y
    `test/assistant-tables.test.ts`.
  - **Su motor y sus rasgos** (`src/engine/engine.ts`: `Engine` y `EngineTraits`; para un agente ACP,
    `src/engine/acp/descriptor.ts`: `AcpDescriptor`): declara o no la sintaxis de las reglas, las
    transcripciones y el prefijo de las herramientas de Battuta, y cómo dice su modelo (`modelRefs`: una
    referencia `<proveedor>/<modelo>` cada vez que cambia, como un agente ACP, o el id que se mandó a su
    proveedor al empezar cada turno, como el SDK de Claude Code; de eso salen el modelo y el proveedor de
    cada turno en Uso), si su proceso carga los ajustes propios de la carpeta (`projectSettings`: entonces se
    mira antes la confianza de carpeta) y si toma de Battuta el entorno de una tarjeta de proveedor
    (`providerEnv`, como el SDK de Claude Code: la tarjeta se comprueba al lanzar; si no, su arranque propio da
    el entorno y un modelo de una tarjeta que no le sirve se rechaza al elegirlo). Solo el motor del asistente
    por defecto (el de Claude Code) toma los rasgos de Claude Code si no declara otros; cualquier otro motor
    sin rasgos no tiene ninguno, así que nunca recibe la clave de Anthropic. `src/core/session-runtime/deps.ts` solo declara el tipo
    `engines?: Partial<Record<AssistantId, Engine>>`: un `Partial`, pero el motor de cada asistente sale del
    registro de los asistentes (`src/wiring/assistant-registry.ts`: `appAssistants` devuelve
    `Record<AssistantId, AssistantEntry>`), y el compilador exige su entrada con `engine` dicho a mano (`null`:
    aquí no puede correr). Una sesión usa el motor propio de su asistente (`src/core/session-assistants.ts`):
    su entrada en `engines` o, para el asistente por defecto, `engine`; un asistente sin motor aquí no arranca
    y su chat es el registro de Battuta, nunca los ficheros de Claude Code.
  - **Su interruptor y su arranque** (`src/wiring/assistant-registry.ts`: su entrada con `on`, `offWhere`,
    `engine`, `launch` (`null` si su motor arranca solo sus sesiones, como Claude Code), `serves` y, si los
    tiene, `idleMs`, `onCatalog` y `onLevels`): lo vigila el `Record<AssistantId, AssistantEntry>` del registro.
    Las puertas (`assistantDoors`) solo leen la entrada del id que se les pide: `src/wiring/sessions.ts`
    (`assistantOn`, `assistantServes`, `assistantLaunch`, `assistantOffWhere`, `hibernate.idleMsFor`) y las
    ramas del interruptor de `src/wiring/` las usan, y un id sin entrada está apagado, no sirve a ningún
    proveedor y su arranque falla con «no launch for <id>». `test/assistant-registry.test.ts` lo prueba con
    Claude Code, OpenCode y un tercero inyectado sin tocar `AssistantId`. **Sin vigilancia** todavía:
    `assistantsReady` (`src/core/startup.ts`, que pone Claude Code
    primero), `AssistantSettings`, `opencodeView` y `turnOffProblem` (`src/core/assistant-settings.ts`), el
    programa de OpenCode (`src/wiring/assistants.ts`) y sus rutas de Ajustes
    (`src/server/routes/assistant-settings.ts`: una factoría por asistente, así que un tercero no tendría su
    interruptor en Ajustes).
  - **Lo que las sesiones preguntan a su asistente** (`src/core/session-assistants.ts`): su motor propio
    (`ownEngine`), si puede arrancar (`ready`), sus rasgos (`traits`: los que declara su motor; el motor por
    defecto, que es el de Claude Code (`DEFAULT_ENGINE_OWNER`), los de Claude Code si no declara otros;
    cualquier otro sin rasgos, ninguno), si su chat está en
    los ficheros de Claude Code (`claudeFiles`), su proveedor propio (`providerOf`, de `ASSISTANT_MODEL_SOURCE`),
    el proveedor de cada turno (`turnProvider`, por `modelRefs`) y si lo retiene el límite del plan
    (`planHolds`, por `rateLimits`). `src/core/session-assistants.ts` pregunta lo demás igual: ultracode y el esfuerzo
    entre proveedores por sus capacidades (`ultracode`, `effortExact`), la receta pegada por `battutaCommands`,
    la confianza de carpeta por `projectSettings`, el lanzamiento y el modelo que puede elegir por
    `providerEnv`, y adónde va el catálogo de un proceso por `ASSISTANT_MODEL_SOURCE`. Lo vigilan el freno de
    nombres (`test/boundaries.test.ts`) y `test/session-assistants.test.ts`, con un tercero inyectado con cada
    valor. `engineOf` aún cae en el motor por defecto como último recurso, solo para un proceso que puede
    arrancar o ya corre. En `src/core/session-runtime/` solo quedan tres nombres: uno al tomar una sesión nacida
    fuera, que se leyó de los ficheros de Claude Code y por eso es suya (como el valor de `transcripts`, no un
    valor por defecto), y dos valores del rasgo `rulesSyntax`. Una sesión creada sin elegir asistente toma
    el primero listo (`defaultAssistant`, con `firstReadyAssistant`); `DEFAULT_ASSISTANT` solo cuando no hay
    ninguno listo (abajo).
  - **Sus proveedores** (`src/core/providers/`: `presets.ts` con `Preset`, `assistants` y el campo
    `opencode?:`, propio de OpenCode; `service.ts` con `Providers`, `servesOf`, `idFor`, `serves` y
    `opencodeLaunch`; `catalogs.ts` con las lecturas de modelos, sin depender de Battuta; `openai.ts` con
    las reglas puras del servicio añadido a mano; e `index.ts` como única puerta): cada proveedor dice a
    qué asistentes sirve, pero no lo vigila el compilador: el campo `opencode` y las decisiones por
    `'opencode'` (el encendido, la traducción de nombres y `preset?.opencode`) son de OpenCode. **Sin
    vigilancia**; no se exige un proveedor preparado para cada asistente, porque puede no tenerlo.
    **«Otro compatible con OpenAI»** (`custom-openai`) es un servicio añadido a mano que habla la API de
    OpenAI: sirve solo a OpenCode y solo mientras está encendido; su clave es opcional. La dirección es la
    base que da el servicio (normalmente acabada en `/v1`); sin ruta se añade `/v1` y la página lo dice.
    Los modelos salen de `<base>/models` o se escriben a mano, y la pregunta corta va a
    `<base>/chat/completions`. En OpenCode es un proveedor `@ai-sdk/openai-compatible` con su `baseURL`,
    su clave solo si existe y sus modelos, y es el único encendido; su nombre allí lleva el prefijo
    `battuta-`, que nunca sale a la página ni a las referencias de Battuta (`idFor` lo traduce de vuelta).
  - **Sus validadores de entrada** (`src/core/team/tools.ts` y su `BAD_ARGS`, `src/core/tasks/tool-free.ts` y
    `src/server/routes/tasks.ts`): escriben `z.enum(['claude-code', 'opencode'])` a mano, así que un tercero
    sería rechazado ahí. Los demás validadores usan `z.enum(ASSISTANTS)` o `z.enum(KNOWN_ASSISTANTS)`.
    **Sin vigilancia**.
  - **Sus ficheros de instrucciones** (`src/shared/instructions.ts`: `INSTRUCTIONS_FILE` e
    `INSTRUCTIONS_LINKS_READ`): qué lee y si lee enlaces; lo vigilan el compilador, `test/instructions.test.ts`
    y `test/assistant-tables.test.ts`.
  - **Sus niveles** (`src/shared/levels.ts`: `LevelView.suggestions` y `LevelView.variants`;
    `src/core/levels/migrate.ts`, `src/core/levels/resolve.ts` y
    `src/core/levels/store.ts`): los valores por defecto se deciden por asistente y `ultracode` es una
    capacidad más de `CAPABILITIES`, así que el compilador exige su valor para cada asistente conocido.
    La usan la resolución de niveles, su guardado, la migración, los valores por defecto de Ajustes y
    los selectores; `store.ts` recorre `KNOWN_ASSISTANTS` y un nivel guardado con ultracode se lee
    igual. En la página, `models.ts` (`defaultFor`), el `EffortPicker` de `ModelPicker.tsx` y
    `session-proposal-actions.ts` ya preguntan `can(…, 'ultracode')`. **Sin vigilancia** en el servidor,
    pendientes de pasar a la capacidad: el lanzamiento y `setEffort` de `src/core/session-runtime/`,
    `session-proposals.ts`, `composer/launch.tsx` y `Recipes.tsx`. El
    tiempo de reposo por asistente de la hibernación sale de `idleMs` en su entrada del registro
    (`src/wiring/assistant-registry.ts`, hoy solo OpenCode); sin él, el común.
  - **Su elección de modelo** (`src/core/model-choice/choice.ts`: `ModelQueryDeps.defaults.byAssistant`): el
    compilador vigila las claves y `test/model-choice.test.ts` la elección. En la página, `web/src/models.ts`
    y `ModelPicker.tsx` ya no tratan «no es `claude-code`» como OpenCode: el catálogo
    y la lista gratuita son datos del asistente (`ASSISTANT_MODEL_SOURCE`, con su `source`), sus proveedores
    los de `servesOf`, la capacidad `effortExact` dice si manda el nivel tal cual (Claude Code) o si su motor
    lo traduce, sus nombres de modos `ASSISTANT_MODE_NAMES`, su ultracode `can(…, 'ultracode')` y la regla del
    asistente listo de Ajustes y Correo `readyAssistant`. Lo vigilan `test/boundaries.test.ts`
    (las filas de esos ficheros) y `test/web-model-third-assistant.test.ts`; quedan en `models.ts` los valores
    por defecto de la 7 y los presets y proveedores de Claude Code para más adelante, y en `EngineSelectors`
    la rama de `onAssistantChooses`, que sigue en «Asistentes · later».
  - **Su programa y sus huecos** (`src/system/assistant-binary.ts`, `src/core/assistant-slots.ts`): la
    descarga, la comprobación y el tope son genéricos; el programa de OpenCode está en la constante
    `OPENCODE_RELEASE` (`src/system/opencode-release.ts`), que importa el cableado, y sus tallas y versión son
    datos de su release, no una tabla que completar. Los prueban `test/assistant-binary.test.ts` y
    `test/assistant-slots.test.ts`.
  - **Sus datos guardados y sus valores por defecto** (`src/shared/assistants.ts`): dos hechos que hoy son
    Claude Code y se escriben aparte.
    - `LEGACY_ASSISTANT`: lo que significa un dato guardado sin asistente (una sesión, rutina, propuesta,
      turno de Uso o proveedor de antes del campo, o el estado de un servidor de antes): era de Claude Code,
      porque entonces solo existía él; es historia y no cambia nunca. Lo leen `savedAssistant` (con `??`: un
      valor vacío no se rellena, y los esquemas lo apartan), el valor por defecto del esquema de
      `sessions.json` (`src/core/sessions-file.ts`), a quién sirve un proveedor sin campo (`servesOf` en la
      página y su igual en `src/wiring/engine.ts`) y la lista de listos de un servidor de antes (Ajustes › Asistente).
      Guardar Claude Code sin campo compara con él, la misma regla al revés: el cambio de una rutina
      (`src/core/routines.ts`, `update` y `settingsOf`) y la elección de la página de rutinas (`src/wiring/http/work-routes.ts`).
    - `DEFAULT_ASSISTANT`: el asistente con que se crea algo cuando nadie lo elige y no hay ninguno listo;
      puede cambiar sin mover datos viejos. Lo que se crea sin elegir toma el primero listo
      (`firstReadyAssistant`: una sesión, una receta o propuesta de la página, la confianza de carpeta al
      empezar algo nuevo) y solo sin ninguno listo cae en él. Lo leen además, directamente, la última
      salida de `create` en `src/core/session-runtime/create.ts` (sin `defaultAssistant`), los parámetros por defecto de
      un llamador que no dice asistente (`launchCommands`, el esfuerzo de `models.ts`, `suggestionOf`,
      `runSettings`, `ModeMenu`), el menú de órdenes cuando se pide un asistente desconocido y los
      formularios de rutina cuando no hay ninguno listo.
    - El dueño del motor por defecto (`DEFAULT_ENGINE_OWNER`, `src/core/session-assistants.ts`) es un tercer
      hecho: el motor `engine` es el de Claude Code, que toma sus rasgos; no sigue a `DEFAULT_ASSISTANT`.

    Lo vigilan `test/assistant-defaults.test.ts` y las pruebas de datos existentes
    (`test/sessions-load.test.ts`, `test/routines-assistant.test.ts`, `test/proposal-staleness.test.ts`,
    `test/web-assistant-legacy.test.ts`).
  - **Su importación, su copia y su pregunta corta** (`src/core/adopt.ts`; `src/system/backup-write.ts` y
    `src/system/backup-read.ts`; `src/wiring/assistants.ts` y `src/core/short-question.ts`): hoy nombran las
    carpetas de OpenCode y sus rutas. **Sin vigilancia** para un tercero; `test/adopt.test.ts`,
    `test/backups.test.ts`, `test/restore.test.ts` y las pruebas de la pregunta corta cubren solo los dos de hoy.
  - **Su estado en la página y sus textos** (`src/shared/api/state.ts`: `assistants`, `opencode` y `claudeCode`;
    `web/src/assistants.ts`: `can()` y `assistantOff()`; `web/src/screens/SettingsModels.tsx`: la tarjeta de
    cada asistente; `web/src/components/Pill.tsx`: `AssistantPill`; `web/src/screens/SettingsLevels.tsx`: sus
    opciones; `web/src/screens/task-page/TaskForm.tsx`: sus `<option>`; los textos de `src/shared/i18n/messages/`):
    `can()` pregunta la tabla de capacidades, pero la tarjeta, los selectores y los textos están escritos para
    dos. **Sin vigilancia**.
  - **El freno de nombres de asistente** (`test/boundaries.test.ts`, tabla `STILL_NAMES`; regla
    `countAssistantNames` en `test/assistant-boundary.ts`): cuenta los literales y las funciones con nombre de
    asistente fuera de `src/engine/` y de las pruebas, y solo deja bajar el número de cada fichero.
- **Ajustes › Asistente:** la sección se llama así para todos; Estado llama
  «Proveedores» a su lista. Ningún asistente va delante por ser el de siempre:
  - **Asistentes:** primero los encendidos y después los apagados, cada grupo por nombre. Claude Code
    forzado cuenta como encendido. Cada uno encendido es una tarjeta (una región con su nombre como
    título) con su estado en palabras y el punto de Estado («Listo», «Falta algo», «Descargando…»,
    según lo que dice el servidor), su interruptor y, en el mismo orden para todos, «Cómo entra» y
    «Qué modelos usa». En la de Claude Code va la forma de entrar (clave, cuenta o proveedor) y su
    aviso a todo lo ancho; en la de OpenCode, su programa, sus modelos gratuitos y «Probar sin cuenta ni
    clave».
  - **Un asistente apagado** es una sola línea con «Encender», que pasa por la misma confirmación.
    La de OpenCode dice por qué no se puede encender (quien
    administra el servidor, el sistema) con «Encender» desactivado, y tras una descarga fallida dice el
    motivo con «Reintentar» en su lugar. Línea y tarjeta son el mismo componente: una prueba sin cuenta
    ni clave empezada en la línea sigue a la vista en la tarjeta.
  - **Foco:** solo por una acción en esa pestaña. Al encender va al título de la tarjeta; al apagar, al
    «Encender» de la línea; al cancelar una confirmación, al control que la abrió.
  - **Proveedores:** cada uno dice siempre a qué asistentes sirve, por nombre. Uno que solo sirve a
    asistentes apagados se ve más apagado y lo dice («Sirve a OpenCode, que está apagado»); sus
    controles siguen activos. Cada servicio por añadir dice para quién sería.
  - **Direcciones:** siguen `#/settings/providers` y `#/settings/providers/key`; esta abre la tarjeta
    de Claude Code en «Clave de API», y con Claude Code apagado solo enseña su línea.
- **Encender OpenCode:** lo enciende cada persona en Ajustes › Asistente, con la etiqueta
  «en pruebas»; apagado al empezar. Su elección va en su `assistant-settings.json` (`opencode.on`; si
  falta, no ha elegido y está apagado). En el escritorio puede siempre que haya programa de OpenCode
  para ese sistema; en un servidor, solo si quien lo administra pone `BATTUTA_OPENCODE=allow`.
  «Encendido» es las dos cosas a la vez: si se quita el permiso, queda apagado para todos sin borrar
  lo que eligió cada uno. Donde se puede encender, su programa, su motor y lo que prepara el lanzador
  existen desde el arranque, aunque nadie lo encienda, para que encenderlo no pida reiniciar. Al
  encenderlo se pregunta antes, en un solo diálogo igual para todos (qué es, el tamaño de la descarga,
  adónde va lo que se escribe y que sale del equipo, por si se trabaja con datos de otras personas), y
  se descarga su programa: la elección se guarda solo cuando está
  comprobado. Mientras llega, el estado del programa lleva los bytes recibidos y el total del
  archivo (`received`, `total`), sin avisar a cada pestaña por cada trozo: la página que enseña la
  barra lo pregunta cada segundo. Un fallo de la descarga se dice con «Reintentar» y lo deja apagado; apagarlo mientras
  descarga la para; un reinicio a mitad deja la descarga limpia al arrancar y OpenCode apagado. Al
  apagarlo, una sesión que trabaja termina su turno y deja ir su proceso; una que espera a la persona
  (un permiso, una pregunta) lo deja ir al momento y su tarjeta se retira; las dormidas no arrancan ni
  se cierran, y dicen dónde se enciende (o, si lo retiró el servidor, quién lo decide), una vez. Como con
  Claude Code apagado, el mensaje directo de la persona se rechaza (409 `assistant-unavailable`) y lo
  demás (la respuesta de una sesión que le responde, el mensaje de otra sesión o de Battuta, «Al
  acabar») espera en su cola y sale en su orden al volver a encenderlo. Si Battuta se reinicia entre
  medias, lo que esperaba se carga retenido por el reinicio y al encenderlo no sale solo: espera a
  «Seguir» o al siguiente mensaje. Nunca pasan a Claude Code y no se borra nada. El cambio llega en vivo a las
  pestañas abiertas (el selector de «Nueva sesión», los proveedores, Estado). Una versión anterior no
  conoce el interruptor y deja OpenCode apagado; sus sesiones esperan.
- **Modelos gratuitos de OpenCode:** apagados (`OPENCODE_DISABLE_FREE_MODELS=1` para el proceso) salvo
  que la persona los encienda, tras el aviso (un solo diálogo, igual para todos: los proveedores
  externos, que no son para datos de otras personas y la política de cada modelo); es una elección de cada persona, en su carpeta de datos
  (`assistant-settings.json`). En un servidor, solo con `BATTUTA_OPENCODE_FREE_MODELS=allow`. Un equipo
  que ya los apaga con la variable de OpenCode los deja apagados.
- **Probar sin cuenta ni clave:** OpenCode y sus modelos gratuitos encendidos en un paso
  (`POST /api/assistants/opencode/try`), para quien quiere empezar sin cuenta de Claude ni clave. Solo
  donde se pueden encender los dos (en un servidor, con `BATTUTA_OPENCODE=allow` y
  `BATTUTA_OPENCODE_FREE_MODELS=allow`; el estado lo dice con `opencode.canTry`); si no, 403
  `opencode-not-allowed` o `free-models-not-allowed`, y no se ofrece. Una frase dice antes del botón
  qué se envía y a quién (los modelos gratuitos son de OpenCode y pueden cambiar), y el botón la
  nombra como su descripción. Esa frase es el aviso entero (adónde va lo que se escribe, que algunos
  lo guardan o lo usan para mejorar sus modelos, que pueden estar fuera de la UE y para qué no usarlo)
  y pulsar el botón es el consentimiento: no hay un segundo diálogo que lo repita. Dos pulsaciones
  seguidas mandan una sola petición. Los
  dos se guardan juntos, en una sola escritura de `assistant-settings.json`, y solo cuando el programa
  está comprobado: una descarga que falla o se para no deja los modelos gratuitos encendidos. Es de
  cada persona; en un servidor, encenderlo una no lo enciende para otra. Se ofrece en la pantalla de
  la primera vez («Probar gratis»), en «Nueva sesión» cuando ningún asistente está listo, en Estado y en el aviso de una sesión
  de Claude Code que no arranca, y en Ajustes › Asistente, en la línea o la tarjeta de
  OpenCode.
- **El modelo por defecto, por asistente:** cada asistente tiene el suyo en `defaults.byAssistant`
  (modelo, esfuerzo y ultracode) y se usa si ese asistente lo sirve. El modelo único de antes se copia
  al arrancar a los asistentes que sirven ese modelo y se queda como respaldo de los que no tienen
  entrada; el campo viejo no se borra. Cambiar el modelo global de Ajustes borra el mapa y vuelve al
  comportamiento de antes. El esfuerzo por defecto va también a OpenCode con su modelo (su motor lo
  traduce); ultracode es una capacidad que hoy solo tiene Claude Code. **El esfuerzo, en el menú del modelo:** una sola pieza para
  Claude Code y OpenCode
  (`EffortPicker`), fija bajo la búsqueda del menú del modelo y fuera de la lista larga (se alcanza en el
  móvil y con el teclado), en la caja de nueva sesión, en la sesión, en las tarjetas de propuesta de
  rutina, en el formulario de rutina, en el detalle de una rutina, en Recetas y en Ajustes › Asistente;
  el menú de permisos queda con los modos y, en una sesión, su interruptor de lecturas y la nota de
  OpenCode. «Saltarse los permisos» apagado en Ajustes sigue en ese menú, en gris y con el camino para
  activarlo. Enseña los niveles del modelo: con OpenCode, los que dio
  su motor para ese modelo, que ganan sobre los del proveedor. Marca el elegido y rellena hasta el nivel
  que se aplica, que con OpenCode puede ser otro (`medium` → `high`, dicho en una línea; en una sesión,
  el que dijo su proceso). Un modelo que se sabe que no toma esfuerzo lo dice («Este modelo no admite
  esfuerzo»), y unos niveles sin confirmar para ese modelo también. Ultracode sale solo con Claude Code y
  nunca en una rutina. Con OpenCode se envía el nivel elegido mientras el modelo tome alguno; el
  servidor lo traduce o lo rechaza al guardar una rutina o lanzar una propuesta (409
  `effort-unavailable`, dicho con palabras). Ajustes › Asistente
  ofrece los modelos de los asistentes encendidos y listos: con solo OpenCode, sus modelos gratuitos por
  su nombre, sus proveedores y «el que elija OpenCode»; con Claude Code, su menú de siempre y, si OpenCode
  también está listo, sus modelos gratuitos y sus proveedores, cada asistente bajo su nombre. Sin ningún
  asistente listo no se ofrece ningún modelo: la sección dice qué falta y da «Probar sin cuenta ni clave»,
  entrar en Claude Code y añadir un proveedor. OpenCode encendido pero sin modelos gratuitos ni un
  proveedor que le sirva no está listo: no se ofrece nada suyo y se dice cómo dejarlo listo. «Nueva sesión»
  sigue el mismo criterio: el selector de asistente sale solo con los dos listos. Un modelo por defecto que
  no usa ningún asistente encendido (de uno apagado, o de un proveedor que ya no está) no se borra: no se
  usa, cada asistente usa el suyo y la sección lo dice. El arranque de Claude Code, sus rutinas de
  plantilla, sus propuestas y los avisos de proveedores miran el modelo por defecto solo cuando Claude Code
  lo sirve. El modelo rápido es de cada proveedor y se escribe a mano en Ajustes › Avanzado ›
  Dirección y modelos de los proveedores: no es un valor por defecto global. «Otro compatible con Claude» y «Otro compatible con
  OpenAI» se añaden allí mismo.
- **Los cuatro niveles (spec 6, fase 2):** `fast`, `normal`, `advanced` y `superior`, con los nombres
  visibles Rápido, Normal, Avanzado y Superior, cada uno con una variante por asistente en
  `settings.levels`: modelo, esfuerzo, ultracode, una lista ordenada de reservas (un modelo o
  `{ level }`) y, opcional, `permissionMode`. Los identificadores no cambian; el nombre y la frase
  visibles se guardan aparte (`settings.levels.labels`) y se editan en Ajustes › Avanzado › Niveles, así que
  renombrar no rompe una rutina ni una receta, que guardan el identificador. Cada nivel tiene un
  coste fijo, €–€€€€, y una frase, visibles en la tarjeta y en Ajustes. Normal no se guarda aparte:
  lee `defaults.byAssistant` (y el modelo global como respaldo), así que no hay una segunda migración;
  guardarlo en Ajustes › Avanzado › Niveles escribe ese mismo mapa. Superior no lo usa ningún tipo de serie, su
  reserva es Avanzado y la tarjeta avisa de que es el más caro. Al lanzar, `src/core/levels/` resuelve
  el modelo concreto de la pieza, el nivel de la pieza, el nivel de su tipo y Normal, en ese orden;
  dentro del nivel, la primera entrada que el asistente sirve y que la persona tiene configurada, y las
  demás quedan como reserva. Un nivel sin variante para el asistente cae a Normal y lo dice; una
  pieza que nombró modelo o nivel y no tiene ninguna entrada servida falla con 409 `model-unavailable`.
  La tabla de tipos es `session`, `proposal`, `routine`, `recipe` en Normal, `mail-classify` en
  Rápido y `mail-reply` en Normal. La sesión guarda el modelo resuelto, su `level` y `modelChain`
  (las entradas que quedan), y un reinicio no vuelve a resolverla. A mitad de turno, un fallo antes de
  completar una herramienta con efectos se reintenta con la siguiente entrada; después de un efecto no
  se repite el turno: se cambia el modelo, se conserva el transcript y la conversación sigue con la
  siguiente entrada (el siguiente mensaje o «Reintentar»), sin cambiar de asistente. `find_model` mira
  también los modelos de los niveles, después de favoritos y defectos. Ajustes › Avanzado › Niveles
  (`web/src/screens/SettingsLevels.tsx`) tiene una pestaña por asistente, los cuatro niveles y la tabla
  de tipos; `SettingsModels.tsx` no crece.
- **La tabla de familias de cada nivel:** `src/core/levels/tiers.ts`, por familia y no por versión
  (`haiku`, `sonnet`, `flash-lite`, `qwen…max`…), agrupada en Anthropic, OpenAI, Google y modelos
  abiertos. Con los catálogos en caché de los proveedores configurados y los modelos que sirve el
  asistente, Ajustes › Avanzado › Niveles sugiere un modelo para el nivel y puede añadir los del mismo nivel de
  otros proveedores como reservas, siempre dichas y editables; nunca elige uno sola ni usa un
  proveedor que no esté configurado. Un patrón que no casa con ningún catálogo no sugiere nada. La
  columna de modelos abiertos se llama así también en la guía.
- **Automatizar una sesión de OpenCode:** como con Claude Code, «Proponme qué automatizar» manda a
  la sesión un mensaje fijo que le pide proponer con `propose_routine`, `propose_recipe` o
  `propose_skill`; ese mensaje, y los de crear o cambiar una skill o una receta, no nombran
  herramientas de un asistente concreto. La rutina que propone queda con el asistente de la sesión solo si está encendido en ese
  momento, y con el modelo de la sesión cuando es de un proveedor; con los modelos gratuitos de OpenCode
  no se fija ninguno. Una receta no guarda asistente: se elige al lanzarla. «Llevar a la terminal» sigue
  siendo solo de Claude Code: con OpenCode 2.3.0, sus propias reglas no pueden dejar libres las lecturas
  de dentro de la carpeta sin dejar escapar algo de fuera (`grep` y `glob` piden permiso con el patrón de
  búsqueda, y `read` casa el nombre, no el sitio real: un enlace que sale o `.git/config` pasan igual),
  y en la terminal Battuta ya no contesta por ella; la opción sale desactivada y lo dice.
- **Lo que una sesión de OpenCode sabe de Battuta:** recibe el mismo texto de inicio que una de
  Claude Code (proponer rutinas, recetas, sesiones y habilidades, `show_file`, `export_file`…), escrito
  para cada sesión en un fichero que OpenCode lee como instrucciones, antes del `AGENTS.md` del
  proyecto. Una rutina que propone una sesión de OpenCode es de OpenCode si la propuesta no dice otro
  asistente. Una rutina de OpenCode sin modelo es válida mientras sus modelos gratuitos están
  encendidos: OpenCode elige uno al arrancar cada ejecución. Una rutina de plantilla se crea con el
  primer asistente listo; el «modelo por defecto del momento» de las plantillas es solo para las de
  Claude Code, y una plantilla que correría con OpenCode sin sus modelos gratuitos se rechaza (409
  `assistant-model`) antes de copiar nada. Al tomar el asistente de quien propone, un modelo de Claude
  Code se descarta, y un cambio de una rutina (`replaces`) conserva el asistente de esa rutina. El
  texto que lee OpenCode no habla de ToolSearch ni de los nombres de herramienta de Claude Code; con el
  lanzador de varias personas, si su fichero no queda con el grupo de la persona, la sesión arranca sin
  él y se dice en el registro.
- **Lo que solo existe con Claude Code, con él apagado:** se oculta sin borrar nada. Las rutinas
  en la nube no se piden ni se listan (cada petición es una sesión de servicio de Claude Code: sus rutas
  responden 409 `assistant-unavailable` y la página deja de refrescarlas), tampoco en el calendario.
  Con él listo, Rutinas refresca sola una lista de más de una hora (`POST
  /api/cloud-routines/refresh` con `auto`); tras un fallo, el servidor hace esperar a la siguiente
  automática 15 minutos, el doble tras cada fallo seguido y como mucho un día (429 `backoff`, en
  memoria: un reinicio vuelve a probar una vez), y un éxito lo borra. Un fallo automático no se
  dice; solo uno de «Actualizar» a mano pone la línea, que se olvida al salir de Rutinas.
  Encendido pero sin poder trabajar (sin instalar o sin con qué entrar, fuera de `ready`), Rutinas no
  las refresca sola: solo «Actualizar» las pide, y si falla la cabecera lo dice en una línea, con la
  salida a Ajustes › Asistente y «Reintentar», sin la tarjeta entera del arranque. Las
  sesiones de fuera dejan las listas (barra lateral, Te toca, En marcha, Proyectos, contadores), pero su
  pantalla se sigue abriendo para leer, sin «Seguir en Battuta» (adoptar responde 409), porque sirve para
  recuperar un `sessions.json` dañado, ver las sesiones que Battuta soltó y abrir resultados de búsqueda;
  los límites del plan no salen en Uso, la barra lateral ni las sesiones. Estado no enseña el programa
  `claude`, la cuenta ni Skills en Claude Code, ni los cuenta. En el menú de una sesión cuyo
  asistente está apagado, «Abrir en la app de Claude», «Llevar a la terminal», «Proponme qué automatizar»
  y «Convertir en receta» salen desactivados con «<asistente> está apagado»; «Abrir en la app de Claude» no sale nunca
  en una sesión de otro asistente. En el calendario, una rutina cuyo asistente está apagado, no
  está listo (Claude Code sin instalar o sin sesión, OpenCode sin su programa) o no tiene modelos
  gratuitos ni un proveedor que le sirva —o cuyo modelo ya no sirve— sale como «no arrancará» y nunca
  como retenida por el límite; su ficha ofrece «Usar OpenCode» cuando OpenCode puede elegir uno de sus
  modelos gratuitos, y la rutina pasa a OpenCode solo cuando la persona lo pulsa. El calendario `.ics`
  no incluye esas rutinas: se filtran por `readiness().ready` y la comprobación de asistente y modelo.
  La confirmación de apagado cuenta también las rutinas de Claude Code que no arrancarán. Los textos
  que valen para cualquier asistente no nombran solo a Claude Code.
- **Apagar Claude Code:** cada persona tiene un interruptor de Claude Code en Ajustes › Asistente,
  en su `assistant-settings.json` (`claudeCode.on`; si falta, encendido, así que nada cambia al
  actualizar y una versión anterior lo deja encendido). Tiene que quedar al menos un asistente
  encendido: no se apaga Claude Code con OpenCode apagado ni OpenCode con Claude Code apagado (409
  `last-assistant`), y tampoco Claude Code mientras OpenCode no puede responder (sin programa, ni
  modelos gratuitos ni un proveedor que lo sirva: 409 `other-not-ready`); el interruptor queda encendido
  y dice por qué. Al apagarlo se pregunta antes, con lo que corta contado justo antes
  (`GET /api/settings/claude-code`): sesiones trabajando (terminan su turno y se paran), sesiones que
  esperan un permiso o una pregunta (pierden ese turno y su tarjeta sale de Te toca), tareas en segundo
  plano, tareas programadas de la sesión (`/loop`) y rutinas en marcha (terminan su turno; las
  siguientes no arrancan y lo dicen). Las sesiones abiertas en la terminal o el IDE no se tocan; el
  enlace de Remote Control se corta con su proceso y las rutinas en la nube siguen en claude.ai. Una
  sesión dormida de Claude Code no arranca con Claude Code apagado (409 `assistant-unavailable`, y su
  chat dice dónde se enciende, una vez), nunca como de otro asistente; ningún proceso de Claude Code
  arranca mientras esté apagado, tampoco por Remote Control, una cola que se suelta o un reinicio
  retomado. Lo que no es un mensaje directo de la persona (la respuesta de una sesión que le
  responde, el mensaje de otra sesión, «Al acabar») espera en su cola y sale al volver a encenderlo.
  Al soltar el proceso, su enlace de Remote Control y sus tareas programadas se van con él. Al volver a
  encenderlo, una sesión dormida arranca con el siguiente mensaje, con su chat. Con Claude Code apagado no hay selector de asistente, «Nueva sesión»
  empieza con OpenCode y Estado dice que está apagado, sin contarlo, con «Encender Claude Code». Si
  quien administra un servidor retira OpenCode a quien tenía Claude Code apagado, Claude Code cuenta
  como encendido para esa persona (`claudeCode.forced`) sin olvidar lo que eligió, y Ajustes lo dice.
- **Asistentes listos:** el estado lleva `ready`, los asistentes con los que se trabaja ahora,
  Claude Code primero: Claude Code salvo que no esté configurado en absoluto (sin programa o sin nada
  con qué entrar: `engine-missing`, `engine-broken`, `engine-download-failed`, `no-credentials`, `other-engine`, `server-login`,
  `key-env-only`); OpenCode si está encendido, su programa está comprobado y tiene los modelos
  gratuitos o un proveedor que lo sirve sin clave o con ella. Un bloqueo pasajero de Claude Code (un
  proveedor que no responde, una clave caducada, su descarga) no lo quita de `ready`: nada pasa solo
  a otro asistente ni manda datos a otro sitio. `blocked` dice que ninguna sesión puede arrancar
  (Claude Code bloqueado y OpenCode no listo): la pantalla de la primera vez ofrece entonces las formas
  de tener uno, su paso del arranque (`settings.prepare`) se contesta solo en cuanto deja de estarlo, y Estado solo entonces cuenta el bloqueo de Claude Code como algo
  que arreglar (si no, su línea sigue, sin alarma). `startup.block` sigue siendo el de Claude Code,
  para sus sesiones y sus rutinas en la nube. «Nueva sesión» y Recetas empiezan con el primero de
  `ready`, y una sesión pedida sin asistente (la API, una página anterior) es del primero, o de Claude
  Code si no hay ninguno; las recetas, las rutinas y la prueba de una rutina propuesta lanzan siempre
  con su asistente por nombre. «Probar» con OpenCode ya encendido pero sin su programa (una versión
  nueva fijada) lo descarga antes de encender los modelos gratuitos. Sin ninguno listo, «Nueva
  sesión» no ofrece la caja: dice que hace falta un asistente y da los dos caminos, configurar Claude
  Code o probar sin cuenta ni clave. Quien ya tiene Claude Code listo no ve ningún cambio y no se le
  escribe ningún ajuste nuevo.
- **Nombres de los modelos gratuitos de OpenCode:** Battuta no guarda ninguna lista propia (cambian casi
  cada semana). Guarda la última que dio OpenCode, con su fecha, en `assistants/opencode/models.json` de
  la persona: la de cada sesión de OpenCode al abrirse (sus opciones de modelo por ACP) y la de
  `opencode models --standalone` (su servidor propio, nunca el de fondo; 20 s como mucho), que se pide al
  terminar la descarga y al encender los modelos gratuitos, solo con ellos encendidos y sin el lanzador
  de varias personas (allí la trae la primera sesión). En «Nueva sesión», Recetas y las rutinas, el menú
  de OpenCode ofrece «Un modelo gratis de OpenCode (lo elige OpenCode)» y cada nombre con la fecha de la
  lista; una lista vieja se usa igual y la siguiente sesión la refresca. Un fichero que no se puede leer
  se aparta y solo queda la entrada genérica. Un modelo que el agente ya no ofrece para el arranque con
  un error claro («OpenCode ya no ofrece el modelo X: elige otro»), nunca con otro en su lugar; la
  ejecución de una rutina falla con ese motivo y sale en «Te toca». El catálogo de una sesión de otro
  asistente nunca sustituye el menú de modelos de Claude Code.
- **El programa de cada asistente** (`src/system/assistant-binary.ts`): no va en el paquete ni se
  toma del PATH. Se descarga al encenderlo (y, si aún faltara, al empezar una sesión), de la versión
  fijada en el código (`src/system/opencode-release.ts`: por plataforma, el archivo y su único
  ejecutable, cada uno con su tamaño y su sha256), solo desde GitHub. El archivo se comprueba al
  llegar; de él solo se acepta el ejecutable declarado, por su nombre exacto y como fichero normal
  (otra entrada, `../`, un enlace o una carpeta rechazan el archivo entero), y se comprueba también.
  Vive en `BATTUTA_HOME/assistants/<id>/<versión>/`, carpetas del usuario de Battuta que nadie más
  puede escribir, comprobadas antes de cada uso (también `BATTUTA_HOME`, que puede ser un enlace
  pero no puede ser de otro usuario ni escribible por otros: un volumen montado así no sirve para el
  asistente): una carpeta que no pasa no se usa, un ejecutable que cambió se vuelve a descargar. Al
  arrancar se borran las descargas a medias y las otras versiones, salvo las de una descarga en
  curso de otro proceso. Una sola descarga para todo el servidor: un cerrojo entre procesos
  (`assistants/<id>/.download.lock`, creado en exclusiva) con el pid, su arranque, el de la máquina
  y una marca propia; los demás procesos esperan y usan lo que baje. El de un proceso muerto (otro
  arranque, su pid sin vida o con otro arranque), de más de 45 minutos o ilegible desde hace más de
  10 segundos se toma de forma atómica: se aparta con un nombre propio y se comprueba que es el que
  se juzgó muerto. Cada proceso suelta solo el suyo, y la limpieza del arranque solo se hace con él.
  Bajo el cerrojo se vuelve a mirar si el programa ya está entero justo antes de borrar lo que haya
  en su sitio: uno comprobado nunca se borra. La persona puede parar una descarga (al apagar
  OpenCode), que vuelve a «no descargado» sin dejar nada. Desde Estado solo se descarga con OpenCode
  encendido: encenderlo es del interruptor, que pregunta antes.
- **El Python de las rutinas** (`src/system/python/`, su puerta `index.ts`): para los pasos de código
  de las rutinas, CPython 3.13 de *python-build-standalone*, paquete `install_only_stripped`, nunca el
  del sistema ni del PATH. `release.ts` fija la versión, la compilación y, por plataforma (macOS y
  Linux arm64 y x64, Linux musl, Windows x64 y arm64), el paquete con su tamaño y su sha256, cuántas
  entradas y bytes lleva, la huella de su árbol y dónde está el intérprete; el `SHA256SUMS` de la
  publicación no va firmado y no se usa. Se descarga la primera vez que hace falta o con «Descargar
  ahora» de Estado (`POST /api/routines/python/download`; `GET /api/routines/python` dice su estado,
  nunca su ruta), solo con el módulo Rutinas encendido, solo desde GitHub, con el tamaño y el sha256
  comprobados mientras llega y antes el sitio en el disco (paquete, árbol y 16 MB de margen; si no
  cabe, «disco» sin empezar). `extract-tree.ts` lo saca en una carpeta nueva con el lector de tar.gz
  común (`src/system/tar-gz.ts`) y rechaza el paquete entero ante una ruta absoluta o con `..`, `.` o
  partes vacías, un enlace que sale del árbol o que pasa por otro enlace (en cualquier sistema, aunque
  el nombre solo coincida sin mirar mayúsculas ni la forma de un acento: el paquete de Linux puede
  estar en un disco que las junta), un enlace duro, un
  dispositivo, una cabecera de extensión, una ruta repetida, un fichero donde va una carpeta, escribir
  a través de un enlace y, donde el disco las junta (macOS y Windows), dos rutas que solo cambian en
  mayúsculas o en la forma de un acento; en el de Windows, además, cualquier enlace, un nombre
  reservado (`CON`, `NUL`, `COM1`…), `:`, una barra invertida o un nombre que acaba en punto o
  espacio. Topes de entradas y de bytes (los del paquete fijado) también mientras descomprime. Quita
  setuid, setgid y toda escritura: ficheros y carpetas quedan de solo lectura (por eso, borrar a mano
  la carpeta de datos de Battuta pide antes `chmod -R u+w` sobre ella). Lo sacado tiene que dar
  la huella fijada (el sha256 de la lista ordenada de ruta, tipo, tamaño y sha256 o destino del
  enlace, `tree.txt`): ni falta ni sobra nada. Después se le pregunta su versión al intérprete
  (`-I -S -B`, entorno vacío; si el volumen no deja ejecutar, «noexec») y solo entonces se mueve de
  una vez a `BATTUTA_HOME/runtimes/python/<versión>-<compilación>/tree/`. Las carpetas propias y el
  cerrojo entre procesos son los de los asistentes (`src/system/download-place.ts`,
  `runtimes/python/.download.lock`). **Antes de cada uso se comprueba el árbol entero, no solo el
  intérprete:** `tree.txt` con la huella fijada, cada ruta del árbol en la lista con su tipo, su
  tamaño, su destino y sus permisos (del usuario de Battuta, sin escritura), nada de más (un `.pth`,
  un `sitecustomize.py`) y nada de menos; un fichero se vuelve a leer entero solo si cambió su
  tamaño, sus fechas, su inodo o su modo. Si no cuadra, se descarga otra vez. Al arrancar se barren
  las otras versiones y lo que dejó un proceso cortado (`.dl-*.part`, `.x-*.part`).
- **OpenCode como asistente** (en pruebas, encendido por cada persona): sesiones con
  `assistant: "opencode"`, por el motor ACP, con el programa descargado (`opencode acp`). Cada sesión
  arranca con sus carpetas en la carpeta de datos de la persona (`assistants/opencode/{config,data,
  state,cache,tmp,system,home}`, solo del usuario de Battuta, comprobadas antes de cada arranque; una
  configuración o un plugin que alguien dejó en ellas impide el arranque, y el aviso nombra el fichero.
  Lo único que se admite en `config/opencode` es lo que escribe OpenCode 2.3 para su servicio de fondo:
  `service.json` o `service-<versión>.json`, un fichero normal del usuario de Battuta, de 4 KiB
  o menos, con un objeto JSON cuya única clave es `password`, de texto; se lee solo para comprobar esa
  forma y su contenido no sale en ningún log, aviso ni error; `tmp`, su carpeta temporal en `TMPDIR`,
  `TEMP` y `TMP`, se vacía al arrancar y una vez al día de lo que lleva más de 3 días sin cambiar,
  contando lo de dentro y sin seguir enlaces), `OPENCODE_TEST_HOME` en
  `home` (sus planes), sin la configuración del proyecto ni la de Claude Code, y toda su configuración
  dada por Battuta en `OPENCODE_CONFIG_CONTENT`: preguntar antes de editar, ejecutar órdenes, traer
  páginas o salir de la carpeta; plugins y búsqueda web prohibidos; sin compartir; solo el proveedor
  de la sesión con su clave; las skills que la persona guarda en Battuta; el `AGENTS.md` del proyecto si es un fichero
  normal (no un enlace). Tope de procesos: por persona y en todo el servidor (10 y 12, o
  `BATTUTA_OPENCODE_MAX_PER_PERSON` y `_MAX_TOTAL`; el total nunca queda por debajo del de cada persona,
  Dado uno solo, el otro se ajusta a él; dados los dos con el total menor, no arranca), contado en un registro común a todos los procesos
  de Battuta del servidor (`run/opencode-slots/` en la carpeta del servidor, solo de su usuario): un
  fichero por hueco, publicado entero con `link`, con el hash de la persona, el pid y el arranque
  (según el sistema) de su Battuta y de su OpenCode y el arranque de la máquina. Un hueco vive mientras
  su OpenCode (o, antes, su Battuta) tenga ese pid y ese arranque; uno ilegible ni bloquea ni concede y,
  pasados 2 s y si no es propio, se aparta a `bad/`. Ante la duda (un arranque o el arranque de la
  máquina que no se pueden leer) un hueco se conserva: en el caso raro de un pid reutilizado cuyo
  arranque no se puede leer, ese hueco sigue ocupado hasta que termina ese proceso. Los huecos se conceden por orden de llegada,
  confirmados con una segunda mirada. La que pasa espera y lo dice, y cerrar la sesión o parar Battuta
  deja de esperar. Una sesión de OpenCode sin turno, sin tarjeta y sin nada que mandar suelta su
  proceso a los 5 minutos y queda dormida. En el tope de la persona, antes de esperar, se duerme
  la sesión suya de OpenCode que lleva más tiempo sin usarse (nunca una que trabaja, espera a la
  persona o se usó en el último medio minuto) y el chat de la que espera lo dice; en el tope del
  servidor no, porque ese hueco puede ir a otra persona. Mientras espera, la sesión dice qué tope es,
  por qué existe y enlaza las sesiones de la persona que ocupan hueco (las de otras personas no se
  enseñan); ese dato vive solo en memoria. Las carpetas se vuelven a
  comprobar justo antes de arrancar el proceso. Una sesión de OpenCode solo toma modelos de proveedores
  que sirven a OpenCode, nunca cuenta para los límites del plan de Claude y nunca lee ni escribe los
  ficheros de Claude Code. Una sesión de OpenCode con el motor apagado no arranca, y nunca como de Claude Code. Lo
  comprueba contra el binario real `test/opencode-real.test.ts` (con `BATTUTA_TEST_OPENCODE_BIN`, en
  macOS y sin red).
- **Motor ACP** (`src/engine/acp/`): un cliente de ACP v1 con un proceso por
  sesión. El esfuerzo: OpenCode 2.3 lo ofrece como opción de categoría `thought_level` solo
  para el modelo elegido, con los niveles de ese modelo. La categoría la nombra la ficha del asistente
  (`effortCategory` del descriptor ACP), no una constante del motor; una ficha sin ella no manda
  esfuerzo. Battuta guarda el nivel elegido (al arrancar y en cada cambio de esfuerzo) y lo traduce
  a los niveles del modelo: el mismo si lo tiene, si no el
  más cercano por arriba y si no por abajo (`medium` → `high` en un modelo con low/high/max). Lo aplica
  al arrancar, tras cada cambio de modelo y en cada cambio de esfuerzo; sin nivel elegido, pone el
  valor por defecto del modelo (`default`, o el que tenía al elegirlo). Un modelo cuyos niveles quedan
  todos fuera de la escala de Battuta (`none`, `minimal`) no toma esfuerzo: el guardado no se aplica,
  se dice en el log y se conserva para el siguiente modelo. El motor dice los niveles del modelo y el
  nivel aplicado (evento `effort`): el resumen de la sesión enseña el aplicado (`appliedEffort`) y
  guarda el elegido para el siguiente arranque. Los niveles de cada modelo de OpenCode visto se guardan
  por referencia de Battuta en `assistants/opencode/levels.json` (como mucho 500, se van los más
  viejos; uno ilegible se aparta), con `seen` cuando algún modelo ya los ha dado, y se publican
  (`opencode-levels` y `GET /api/assistants/opencode/models`). Ultracode es solo de Claude Code; un
  cambio de proveedor conserva el esfuerzo en una sesión de OpenCode. Battuta aplica sus modos de permiso: el agente se queda en un modo que pregunta y se le
  contesta siempre «una vez». Una petición repetida con el mismo `toolCallId` (OpenCode 2.3 pide cada
  permiso dos veces) recibe la misma decisión que la primera, con las opciones de la copia, sin
  otra tarjeta, sin otra copia en Historial y sin otro aviso; si la primera se denegó, la copia también.
  Cada sesión guarda esas decisiones mientras se espera la respuesta y dos minutos después, con un tope
  de 256; una petición que se canceló al parar el turno no se guarda. «Aceptar ediciones» deja pasar sola una edición solo si todos sus
  ficheros (los de `locations` y los de cada cambio) pasan las comprobaciones de `show_file` (también un
  fichero que aún no existe), ninguno es `.git`, la configuración de un asistente, el worktree de otra
  sesión en `.battuta-worktrees/` ni un sitio prohibido, y no trae orden. Una orden de terminal
  (`execute`) pasa sola solo si es claramente de lectura dentro de la carpeta, y Battuta la analiza él
  mismo, igual para cualquier asistente al que ponga ese modo (`src/core/read-only-command.ts`): se lee
  de la entrada del agente (`command` y `workdir`, la carpeta donde corre el shell; `cwd` es solo la
  nota de OpenCode con la carpeta de la sesión y se acepta si su ruta real es esa carpeta; cualquier
  otro campo, o una orden en lista, pregunta), y tiene que coincidir con la de la tarjeta; es una sola orden de `ls`, `pwd`, `cat`,
  `head`, `tail`, `wc` y `file`, por su nombre a secas; solo lleva letras, cifras, `.`, `_`, `-`, `/` y
  espacios (nada de `;`, `&`, `|`, `>`, `<`, comillas, `` ` ``, `$`, `~`, comodines, `=`, `\`, tabuladores
  ni saltos de línea); sus opciones son de una lista corta de cada orden (`ls -laAh1`, `cat -n`,
  `head`/`tail -n N`, `wc -lwcm`; nada de `-R`, `-f` ni `--`); y la carpeta donde corre y cada ruta
  pasan las comprobaciones de una lectura sin tarjeta (existe, su ruta real queda dentro, sin enlace
  fuera, sin `.git`, ficheros que parecen secretos como `.env` ni sitios prohibidos) y no son la
  configuración de un asistente. Cada ruta y `workdir` se leen como los leen el sistema y OpenCode, o
  pregunta: sin un tramo `..` (el sistema lo resuelve después de seguir un enlace), sin `~` (para
  OpenCode es su propia carpeta) y, en Windows, sin empezar por `/` (OpenCode lo lee como una unidad,
  como Git Bash). Importa también porque OpenCode vuelve a pedir permiso con la misma entrada cuando
  una orden sale de la carpeta (`external_directory`), y esa petición pasa por aquí. `find` no entra
  (`-exec`, `-delete`). Todo lo demás, o lo que no se
  puede comprobar, pregunta como antes. Claude Code aplica sus propios modos y no pasa por aquí. En `plan` se pregunta por todo cambio u orden. El permiso es un sí a lo que el agente
  describe: solo un aislamiento del sistema impediría que escriba en otro sitio. El cliente no ofrece
  acceso a ficheros ni a terminal, y sí formularios (`elicitation.form`): las preguntas del agente
  a la persona (la herramienta `question` de OpenCode) llegan como `elicitation/create` y salen como la
  misma tarjeta que las de Claude Code, cada campo una pregunta (su `description`, con su `title` de
  cabecera), con sus opciones y la respuesta libre (que va a su campo `<clave>_custom`); la respuesta
  vuelve por campo, con los valores de las opciones; lo que no tiene sitio en el formulario se dice en el
  chat. Un formulario que Battuta no sabe mostrar no saca tarjeta: el chat lo dice y el agente sigue sin
  respuesta. OpenCode no manda él mismo las preguntas con palabras de claves (`password`, `token`,
  `api key`…): esas siguen sin llegar a Battuta. Escribir en el chat con la tarjeta abierta la cierra
  y el mensaje le llega al agente como uno más. Las lecturas y búsquedas también preguntan: OpenCode toma por
  suyo todo el repositorio git alrededor de la carpeta, sigue enlaces que salen de ella y pregunta por una
  búsqueda según lo que busca, no según dónde. Su configuración empieza con `*: ask` y solo deja pasar
  `question`, `todo`, `skill`, `subagent`, `execute` (cada llamada de dentro pregunta por su cuenta) y
  las herramientas de Battuta (`battuta_*`), y ninguna carpeta de fuera. Le quita sus propias
  herramientas de `execute` (`opencode_*`: mover la sesión a otra carpeta, crear worktrees, renombrar):
  con la sesión movida, leería las rutas relativas desde otra carpeta que la que comprueba Battuta.
  Un subagente no puede lanzar otro (OpenCode solo admite un nivel). Battuta contesta sola, sin
  tarjeta ni nada en el chat, un `read`, `grep` o `glob` cuya ruta real (enlaces resueltos) está dentro
  de la carpeta de la sesión, o un `read` de la copia de skills de esa sesión o, por su ruta absoluta,
  de un fichero que Battuta le adjuntó (la misma excepción que `read_document`), en cualquier modo. Saca
  tarjeta lo que no existe, un comodín en una ruta, `~`, un patrón de `glob` absoluto, con `..`, con
  `\` o que nombre un fichero con pinta de secreto (`.env`, `.npmrc`, claves…), esos ficheros, la
  carpeta `.git` y los sitios prohibidos, aunque estén dentro; también una búsqueda con un sitio
  prohibido debajo y toda búsqueda con un filtro de ficheros (`include` de OpenCode, `glob` del Grep
  de Claude Code), porque un filtro pasa por encima de `.gitignore` y de los ocultos (`*.sh`
  encuentra un `.env.sh` ignorado). La persona puede encender en la sesión el interruptor «Leer y
  buscar sin preguntar dentro de esta carpeta»: cubre las lecturas y las búsquedas sin filtro;
  una búsqueda con filtro sigue preguntando siempre, porque cerrarla bien exigiría recorrer la
  carpeta. Con OpenCode, `.env`, `.git` y los sitios prohibidos siguen preguntando, y la ruta se
  resuelve con `realpath` (un enlace dentro que apunta fuera pregunta). La ayuda del interruptor dice
  que solo alcanza lo que Battuta comprueba dentro de la carpeta, sin prometer para Claude Code lo que
  su propio motor decide. Entre la comprobación y la lectura cabe cambiar un enlace: el agente
  no actúa entre su petición y su lectura, y otro proceso suyo necesita la terminal, que pregunta. Una
  búsqueda por una carpeta de dentro encuentra también los ficheros ocultos que git no ignora (un
  `.env` fuera de `.gitignore`), como pasa con Claude Code: OpenCode llama a `rg` con `--no-config` y
  no lee ninguna configuración que lo excluya. Lo
  comprueba `test/opencode-real-outside.test.ts` con el binario real, que también falla si la versión
  ofrece otras herramientas. Un mensaje escrito con el turno en marcha espera al final (ACP no
  admite dos turnos) salvo que la ficha del asistente nombre una extensión de `steering` (la de
  OpenCode, `_session/steering`) y el agente la anuncie; mientras espera se puede retirar. La copia
  previa del Historial se guarda al recibir el permiso, solo de los ficheros que pasan esas
  comprobaciones. Si no se pudo guardar porque el fichero está fuera de la carpeta, en un sitio
  prohibido, es demasiado grande o llegó tarde, el chat lo avisa con el motivo, una vez por sesión
  y motivo; no se avisa de un fichero fuera de la carpeta y del proyecto que la propia sesión creó
  en ella (no existía antes de su primera escritura) ni de uno en la carpeta temporal del sistema,
  porque ahí no hay nada de la persona que proteger; uno que ya existía fuera del proyecto sí se
  avisa. Lo que el Historial no guarda a propósito (carpetas ocultas como `.battuta-tmp`,
  `node_modules` y otras de herramientas, ruido, lo que git ignora, enlaces) no se avisa. Las extensiones de ACP que se usan están en un único registro
  (`src/engine/acp/extensions.ts`), con un tope de cinco. La ficha del asistente dice también cómo
  hallar un modelo que el agente no ofrece con ese mismo nombre (`modelValue`: OpenCode busca el único
  `<proveedor>/<modelo>`, del proveedor con el que arrancó la sesión) y qué subagente hizo una llamada
  (`subagentOf`, leído del `_meta` de la llamada: OpenCode, `opencode/child-session`); sin ellos, el
  motor solo toma el valor que el agente ofrece con ese nombre y no lee ese `_meta`. La ficha dice
  también cómo va un resumen de la conversación (`compactionOf`, leído del `_meta` de
  `session_info_update`: OpenCode, `opencode/compaction`, `started` y luego `completed`, con
  `reason: 'auto'` o `'overflow'` cuando lo hace solo), que el motor da como el evento `compact` de Claude Code,
  con el contexto que había antes y `auto: true` si el asistente lo hizo por su cuenta. Un permiso
  denegado hace que OpenCode termine el turno (`cancelled`): si Battuta respondió «rechazar» en ese
  turno y no lo paró ella, el
  turno queda como `denied`. El chat dice que se paró porque se denegó un permiso y que espera
  un mensaje; no es un fallo de arranque ni avisa «Ha fallado», y la tarjeta de Te toca dice «Permiso
  denegado». No cuenta como turno terminado bien: una rutina así no sale bien ni su respuesta va a
  la coordinadora.
- **Retomar con un asistente ACP:** con el id de conversación que dio el agente, `session/resume` si
  Battuta aún tiene el chat (no se cuenta dos veces) y `session/load` si no (el agente la cuenta de
  nuevo y llena el chat como reproducción); si no puede, empieza una nueva y lo dice. Battuta «tiene el
  chat» si su proceso corrió en esta ejecución o si su registro del chat (abajo) es de fiar.
- **Registro del chat de las sesiones ACP:** el agente no deja ficheros que Battuta lea,
  así que Battuta apunta él mismo cada entrada del chat de una sesión ACP según llega, en la forma
  neutra de la página (`ChatInput`): mensajes, respuestas, herramientas con su vista neutra y su
  resultado, avisos y fallos. No apunta el texto a medio escribir (sí su mensaje final), los avisos de
  límite, las tarjetas de propuestas (salen de su llamada y su desenlace, como con Claude Code) ni las
  preguntas, que no sobreviven a su proceso. Vive en `chats/<id de la sesión>.jsonl`, en la carpeta de
  datos de cada persona (`Paths`), una línea por entrada (`{ v: 1, at, e }`); el fichero es 0600 y la
  carpeta 0700, y nunca se abre a través de un enlace. Las escrituras van en fila por sesión, y una que
  falla (disco lleno) se apunta en el registro de errores sin parar ni retrasar el chat. Una línea no
  pasa de 256 KB: si la pasa, sus textos largos se cortan a su principio (marca `cut`), así que el
  registro puede quedar distinto de lo que se vio en directo. Un fichero no pasa de 20 MB: al pasarlo
  se queda con sus últimas líneas enteras (unos 10 MB), escritas aparte y renombradas encima, y el chat
  dice que solo se guarda la última parte. Una sesión dormida enseña su chat desde ahí, sin arrancar
  nada. Es de fiar si su última línea no es anterior al fin del último turno (`lastTurnAt` de la
  sesión): si lo es, una versión anterior de Battuta siguió la sesión sin apuntarla (o el reloj fue
  hacia atrás), y el registro se descarta al retomarla, cuando se pide la conversación de nuevo (mirarla
  no lo borra). Lo que llega al chat de una sesión dormida antes de juzgar su registro espera en
  memoria y se apunta después, para que una línea de ahora no haga pasar por bueno un registro viejo. Una sesión
  sin registro (de antes de la etapa 6) lo dice en el chat, que se verá al retomarla si el agente
  conserva su copia, y al retomarla su reproducción queda apuntada. «Borrar» quita el registro en el
  momento, sin papelera; al arrancar se quitan los de sesiones que ya no están (y lo que un recorte
  cortado a medias dejó aparte), y al parar Battuta se termina de escribir lo pendiente. Claude Code no escribe
  registro (tampoco con un proveedor compatible). Sin el lanzador de varias personas, los agentes corren
  con el usuario de Battuta, así que el registro no protege a una persona de otra en esa máquina.
  Búsqueda, Actividad y papelera para las sesiones ACP quedan fuera.
- **La llave del conector es de un solo arranque:** cada arranque de una sesión recibe una llave nueva de
  la pasarela (`battuta`), que deja de valer al cerrar, al terminar su proceso y al reiniciar Battuta; a
  un agente ACP se le da en una cabecera, nunca en los argumentos. La pasarela solo acepta peticiones
  del propio equipo y rechaza las que dicen venir reenviadas.
- **Trazas de la pasarela:** con Trazas encendido (Ajustes › Avanzado › Trazas), cada llamada de una sesión
  a una herramienta de Battuta o a un conector deja su tiempo exacto medido donde ocurre, no deducido de
  los sucesos. El tramo es el `execute_tool` que ya tiene el turno —nunca otro, como piden las
  convenciones MCP de OpenTelemetry, en desarrollo— y la pasarela lo completa con
  `mcp.method.name = tools/call`, `gen_ai.tool.name` sin el prefijo del asistente (`mcp__battuta__`,
  `battuta_`), `network.transport = tcp`, `battuta.time.exact` y `battuta.gateway.ms` (la llamada
  entera). El error real sustituye al de los sucesos: `_OTHER` cuando la herramienta contesta
  `isError` (lo que fija la convención MCP), `cancelled` si el turno se fue y `not_recorded` si la
  tenencia no dejó registrarla. En `run_tool` se añaden `battuta.connector.name` y
  `battuta.connector.tool` (nunca su clave, ni lo que entra o sale), `battuta.connector.ms` (la
  llamada MCP del propio conector), `battuta.permission.ms` (la tarjeta de la persona) y
  `battuta.connector.transport` (`pipe` si es local, `tcp` si es remoto): lo que quede de
  `battuta.gateway.ms` es lo que puso Battuta. El nombre del conector y el de la herramienta salen
  del fichero del conector, no del texto libre del modelo: un nombre inventado no llega a la traza.
  Solo se empareja con un tramo abierto; una llamada que llega después de que su herramienta se
  cerrara deja un tramo propio marcado `battuta.gateway.unmatched` y no toca otro cerrado. Una
  llamada que llega antes de que el suceso del turno abra su herramienta espera a él; si su
  herramienta no llega nunca (un `ping`, un suceso perdido), deja también su tramo propio. En
  OpenCode la herramienta de Battuta llega dentro de su `execute` (Code Mode): una tarjeta trae el
  id `<execute>:card:<n>` y el `execute` de detrás se quita; `run_tool` y `find_tools`, que no
  traen tarjeta, se cuelgan del único `execute` abierto. Dos llamadas en paralelo a la misma
  herramienta pueden intercambiar sus tiempos exactos: el asistente no manda su id de llamada a la
  pasarela; el total y el error siguen siendo los de la pasarela.
- **Conectores:** la sesión no ve una herramienta por cada herramienta de cada conector, sino dos:
  `find_tools` (busca por palabras y devuelve el nombre, lo que hace, sus argumentos y si preguntará) y
  `run_tool` (ejecuta por `conector__herramienta`). Con muchos conectores la lista que ve el modelo no
  cambia, así que la caché de prompts se conserva; lo que devuelve un conector entra **marcado como
  contenido de fuera**, nunca como instrucciones. Buscar no arranca un conector global (su lista está
  guardada); uno de proyecto aprobado se arranca la primera vez tras un reinicio para listar sus
  herramientas. Ejecutar arranca el conector y lo para a los 10 minutos sin uso. Cada llamada deja su
  línea de registro, la de `run_tool` y la del conector.
  - **Catálogo como datos** (`src/mcp/catalog.ts`): cada entrada dice qué campos pide (cuáles son
    secretos y dónde va cada uno: una variable de entorno del proceso local o una cabecera de la
    petición remota), cómo arranca o su dirección, cómo se entra con la cuenta, su versión y su
    respaldo, más su grupo (`category`), la página oficial de la que salen sus datos (`source`) y el día
    en que se probó (`tested`). Añadir un conector al catálogo es añadir una entrada, escrita desde la
    documentación del servicio. Trae 15:
    - Con la cuenta de la persona (OAuth cuyo registro dinámico acepta a Battuta como cliente):
      TelemetryDeck, Notion, Linear, Atlassian, Sentry, Stripe, Vercel, Intercom (una entrada por
      región: EE. UU. y la UE, cada una con su dirección), Zapier y Cloudflare.
    - Con una clave: GitHub (token personal, en `Authorization`).
    - Sin nada: Hugging Face.
    - Programas que Battuta instala: Archivos (`@modelcontextprotocol/server-filesystem@2.4.1`, el
      `latest` de npm; el 2026.8.31 por fecha no lo es), con una carpeta, y Brave Search
      (`@brave/brave-search-mcp-server@2.2.0`), con su clave en `BRAVE_API_KEY`.

    Cada remoto se prueba de verdad con `node scripts/check-catalog.ts`. Usa el mismo descubrimiento
    que Battuta y, en los de cuenta, hace también el registro (el POST al `registration_endpoint`, sin
    entrar con ninguna cuenta). Distingue así «se descubre» de «deja registrar a Battuta». Usa la red,
    así que no corre en las pruebas, donde los dos pasos corren contra servidores falsos de cada tipo.
    No están:
    - lo que pide una aplicación propia de la persona (Google, Microsoft 365, Slack, Asana, Box);
    - un servicio cuya dirección no está en su propia documentación (PayPal, monday, Canva);
    - uno cuyo registro solo admite clientes revisados (Figma).

    Todos se pueden añadir a mano por su dirección. «Añadir por
    dirección u orden» sigue aceptando una orden local (stdio) o una dirección (HTTP). Una clave nunca va en los argumentos de una orden, en la dirección ni en un
    fichero: va al almacén de secretos y de allí a su variable o su cabecera, nunca a la vista ni al
    registro. `BATTUTA_SECRETS=env` no puede guardar claves ni cuentas: se dice y no se ofrece.
  - **Una versión instalada y fijada** (`src/mcp/npm-lock.ts`, `src/mcp/install.ts`): un conector que
    Battuta trae dice su árbol cerrado (nombre, versión e integridad de cada paquete, como un
    `package-lock.json` versión 3). Se descarga solo de `registry.npmjs.org`, cada paquete se comprueba
    contra su integridad antes de descomprimir, se descomprime con las mismas reglas que una versión de
    Battuta (nada fuera, ni enlaces que salgan, ni setuid, ni escritura de otros) y se pone en su sitio
    con un renombrado, bajo un candado con su pid; la carpeta cuelga de `Paths` (`connectors/packages/
    <id>-<versión>`) y es 0700. No se usa npm ni npx, ni un `.cmd`: el servidor arranca con el
    `process.execPath` de Battuta sobre el fichero instalado; `{package}` es la carpeta del propio
    paquete (`node_modules/<nombre>`). Un paquete que npm anida (otra versión de un nombre que ya está
    arriba) lleva su `path` del lock y se instala donde npm lo puso, después del paquete en el que va;
    un `path` bajo un paquete que el lock no tiene, o un ámbito que empieza por punto, se rechaza antes
    de descargar nada. Cada paquete de un árbol declara su licencia (`TREE_LICENSES`; una que no es
    SPDX, revisada a mano en `REVIEWED_LICENSES`): la instalación rechaza un paquete que declara otra, y
    las pruebas comprueban cada una contra la lista permitida (`src/shared/licenses.ts`, la misma de
    `check:licenses`). Ningún conector arranca en la carpeta de trabajo de Battuta, que «Encerrada» no
    deja leer y donde un `.env` ajeno se colaría:
    - un programa instalado del catálogo arranca en la carpeta que se le dio (Archivos) o, si no, en
      la de su propio paquete;
    - una orden que la persona añadió, en una carpeta vacía propia (`connectors/work/<nombre>`, 0700,
      que se va con el conector) o, «Encerrada», en la carpeta temporal del encierro;
    - la de un proyecto, en el proyecto.

    Están cerrados los árboles de Archivos y de Brave Search (`@brave/brave-search-mcp-server@2.2.0`,
    97 paquetes). La huella del conector incluye el árbol
    cerrado: una versión nueva vuelve a pedir los permisos. Una carpeta solo se reutiliza si su marcador
    y la versión de cada paquete siguen siendo los del árbol; si no, se instala otra vez. La entrada
    guarda la versión y la integridad que la persona aceptó: si el catálogo trae otra, la vista dice
    «hay versión nueva» y no se ejecuta hasta que la acepte (`POST /api/connectors/:name/update`).
    Al reemplazar, la carpeta vieja se renombra aparte y luego entra la nueva, nunca se borra primero:
    un Windows con el servidor en marcha puede renombrar lo que no puede borrar. Una instalación que
    va a reemplazar la carpeta (la misma versión con otro árbol, o una carpeta rota) para antes cada
    conector que arranca de ella: corre con su carpeta de trabajo dentro, y eso Windows no deja
    renombrarlo. Añadir otra vez uno del catálogo se rechaza antes de instalar nada.
  - **Direcciones seguras:** un conector remoto va por https, o por http solo a esta máquina; una
    dirección con clave o cuenta, además, nunca a una red privada (rangos 10/8, 172.16/12, 192.168/16,
    IPv6 ULA, `.local`, `.internal`, y sus formas IPv4 mapeadas o NAT64). La comprobación literal
    (`src/shared/address.ts`) quita el punto final y es el primer rechazo barato. Además, la conexión
    usa un `lookup` propio: mira **todas** las respuestas del nombre antes de abrir el socket y
    rechaza el nombre entero si alguna es privada, loopback o link-local, salvo que
    `allowPrivateNetworks` esté encendido; así una respuesta pública seguida de otra privada no
    cuela (DNS rebinding). Link-local se trata como red privada: se permite con ese ajuste. Lo que
    **nunca** se abre es una dirección de metadatos o credenciales de una nube (`169.254.169.254`,
    `169.254.170.2`, `169.254.170.23`, `169.254.0.23`, `100.100.100.200`, `fd00:ec2::254`,
    `fd00:ec2::23`, `metadata.google.internal` y sus formas mapeadas o NAT64). Un nombre literal de
    esta máquina (`localhost`, `*.localhost`, `host.docker.internal`, `0.0.0.0`) se trata como esta
    máquina y no como red privada; `host.docker.internal` apunta al anfitrión del contenedor. En un
    contenedor o con varias personas, este equipo y el anfitrión del contenedor cuentan como red
    privada: un conector remoto solo llega a ellos con el ajuste encendido. El
    ajuste (apagado de serie) puede permitir una red privada para un servidor MCP propio por https. Los flujos tienen el suyo, al lado:
    `flowsPrivateNetworks`, «Los flujos pueden llegar a la red privada», para el índice de librerías
    de un flujo y los pasos de código con internet (su intermediario); nunca abre este equipo, los
    metadatos de una nube ni el enlace local, y sin encierro no se hace cumplir para los pasos. Los dos son del servidor, apagados de serie, y se ven en **Ajustes ›
    Avanzado › Red** como dos interruptores (`GET`/`POST /api/settings/general`, que da
    `administers`). Solo los cambia quien administra: la única persona; con varias, quien diga la
    capa (`auth.administers`, contrato 7), y nadie desde la página si no lo dice. Para los demás se
    ven como están, con «Lo decide quien administra Battuta», y la ruta responde `403 admin-only` sin
    guardar nada de ese cambio. La misma pieza (`src/shared/address.ts`)
    vale para los proveedores. El cliente MCP no sigue un redirect a otro origen, y una respuesta no
    se registra: ni su cuerpo ni sus cabeceras. Las peticiones de la cuenta pasan todas por la misma
    comprobación (metadatos, autorización, token y registro), con `redirect: 'manual'` y solo el mismo
    origen; cada salto vuelve a resolver y comprobar el nombre. La dirección de la vuelta también se
    comprueba antes de abrirla. El transporte MCP conserva el streaming (SSE) a través de `undici`;
    `undici` se importa solo en `src/system/safe-net/`, la puerta del HTTP de los conectores. Una
    dirección escrita como IP no pasa por el resolvedor: cada conexión, también la de un redirect, la
    mira antes con la misma regla. `leer_web`, la red de una aplicación (`kit.fetch`) y las fuentes de una página
    sin red privada (`neverThisComputer`) nunca abren este equipo por ninguna de sus direcciones,
    tampoco la pública de un servidor.
  - **Cuentas (OAuth 2.1 con PKCE):** una entrada remota con `auth: 'oauth'` entra con el SDK
    (`OAuthClientProvider`): descubrimiento, registro dinámico del cliente, canje del código y refresco.
    Battuta guarda en **un solo secreto largo** (base64url, troceado en entradas normales del almacén)
    el refresh token, el cliente registrado y el emisor; el access token vive **solo en memoria**. El
    `redirect_uri` es uno fijo, `/api/connectors/callback`, con el puerto en el escritorio; si cambia el
    puerto, el cliente registrado para el anterior no vale y se registra otra vez. El estado del login
    es de un solo uso, dura 10 minutos, vive en memoria y lleva la sesión de la página que lo empezó;
    la vuelta es un `GET` de navegación de nivel superior, sin sesión (`access: 'callback'`), y la
    página que contesta es fija, sin leer el `code` ni escribir nada de la consulta; el resultado va por
    el flujo de eventos. Un estado que este núcleo no conoce (de otra persona, o repetido) recibe la
    misma página neutra. La vuelta se audita antes del canje, con la persona y esperando el registro;
    publica un solo evento `connector-account` cuando sale bien, nunca la vista entera; luego comprueba
    el conector y lo dice con otro `connector-account` (`listed`, o `failed` con su problema guardado),
    para que la pantalla enseñe sus herramientas sin otro clic. El refresco lleva
    siempre el refresh guardado, aunque haya un access en memoria, y comparte un solo candado con el
    login y el canje: una petición de token a la vez por conector. El nuevo refresh se escribe antes de
    usar el access. Si el servidor pide que la persona entre, la llamada falla diciendo «necesita
    entrar», nunca abre un navegador desde el núcleo. Quitar el conector borra su cuenta y sus claves.
    Con una extensión anterior al contrato 5, que no puede llevar la vuelta a la persona, la vista dice
    `canSignIn: false` con el motivo, y no se ofrece.
  - **Detectar la cuenta** (`detectAccess` en `src/mcp/oauth.ts`, `Connectors.detect`): un remoto sin
    forma de entrar (`auth: 'none'`) pregunta a su servidor como manda la autorización de MCP: un
    `initialize` sin credencial; un 401 nombra en `WWW-Authenticate` su `resource_metadata`, que nombra
    sus servidores de autorización (también en otro host), cuyos metadatos dicen cómo entrar. Todas
    esas peticiones van por `safeOAuthFetch`, con 8 s de tope cada una y 256 KB por documento de
    metadatos. Lo que el servidor dice de sí mismo se comprueba: el `issuer` es la dirección a la que se
    pidieron sus metadatos (RFC 8414 §3.3), el `resource` cubre la dirección del conector (RFC 9728) y
    cada extremo pasa `safeRemoteAddress`; si algo no cuadra, se trata como uno que pide clave. Con
    OAuth y registro dinámico, el conector pasa a `auth: 'oauth'` y queda en «necesita que entres», con
    lo descubierto guardado en su cuenta; sin registro dinámico, o sin OAuth, es uno que «necesita una
    clave». Lo hallado se recuerda 10 minutos por conector y dirección; solo «Comprobar» y «Reintentar»
    vuelven a preguntar. Una forma de entrar que la persona eligió a mano (`authChosen`, también
    «sin nada») no la cambia nunca una detección. Se pregunta al traer
    un remoto sin cabeceras (otro asistente guarda sus tokens fuera de su fichero), la primera vez que la
    lista enseña uno sin herramientas (en segundo plano, una vez por proceso, y avisa con el evento
    `connectors`) y cuando una comprobación o una llamada de un remoto sin forma de entrar fallan; así
    los ya traídos se arreglan solos. Lo de buscar sin que nadie lo pida (al traer y al listar) se apaga
    en las pruebas sin red (`autoDetect`). La llamada de una sesión que no puede entrar devuelve a la
    sesión que la persona debe entrar (o poner la clave) en Ajustes › Conectores.
  - **Claves a mano y editar** (`POST /api/connectors/:name/edit`): un remoto que la persona añadió
    elige cómo entra: con una cuenta, con una clave o sin nada. La clave es una cabecera
    (`Authorization: Bearer …` de serie; con las herramientas de desarrollo, otra) y su valor va al
    almacén de secretos con el mismo nombre que una cabecera traída. Una clave nueva sustituye las
    cabeceras que había (salen de la petición y del almacén); volver a «sin nada» o a «cuenta» las
    borra, y cambiar el origen de la dirección también: la clave no viaja a otro servidor y el conector
    queda en «falta la clave». Una clave nunca va en una cabecera que enmarca la petición (`Host`,
    `Content-Length`, `Transfer-Encoding`, `Connection`, `Content-Type`, `Accept`, `Cookie`, `Upgrade`,
    `TE`, `Trailer`, ni las `Mcp-*`, `Proxy-*` o `Sec-*`), ni a mano ni traída. El texto de un error
    tapa los valores exactos de las claves del conector y de los tokens de su cuenta. `POST /api/connectors/:name/keys` pone o cambia cualquier clave del conector: un
    campo secreto del catálogo, o una variable (`env:NOMBRE`) o cabecera (`header:Nombre`) traídas o
    puestas a mano. La misma ruta de editar cambia el nombre en pantalla (`label`, que no es parte de
    la definición), la dirección o la orden (no las de un conector del catálogo, que vienen de su
    entrada) y `global: true` (encendido en todos los proyectos). Un cambio de dirección, orden o forma
    de entrar es otra definición: sus concesiones se borran, su modo vuelve a «preguntar», lo que
    estaba en marcha se para y una cuenta de otra dirección se cierra.
  - **El problema de cada conector** (`problem` en `connectors-v2.json`, fuera de la definición): una
    comprobación o una llamada que fallan guardan su código (`needs-sign-in`, `needs-key`, `bad-key`,
    `unreachable`, `not-found`, `bad-address`, `update`, `enclosed`, `unavailable`, `failed`) y la hora;
    el texto crudo, que viene de fuera, se queda solo en memoria (este fichero entra en la copia), con
    lo que parece una credencial tapado, para el «Detalles» plegado. Responder con su lista lo borra,
    y también entrar o poner la clave que faltaba. Sin arrancar nada, la vista ve además una clave que falta y un local cuyo programa no está
    en este equipo (ruta absoluta que no existe, o nombre que no está en el `PATH`; con el lanzador de
    una extensión no se mira). `POST /api/connectors/:name/probe` contesta 200 con la vista y el código
    del problema, si lo hay.
  - **Traer los de otro asistente** (`src/system/assistant-import.ts`): solo cuando la persona lo pide
    (`/api/connectors/import/:source`), Battuta abre `~/.claude.json` (o el de `CLAUDE_CONFIG_DIR`),
    y de él solo `mcpServers` y `projects[*].mcpServers`, nunca `.credentials.json`; o la
    configuración global de OpenCode (`OPENCODE_CONFIG`, o `~/.config/opencode/opencode.json` y su
    `.jsonc`) y el `opencode.json`/`.jsonc` de un proyecto, y solo su clave `mcp`. La vista previa enseña nombres, nunca
    valores; los argumentos y las URL con forma de clave, una asignación `NOMBRE=valor`, una cabecera
    `Authorization` o unas credenciales en la URL se tapan y no se importan. Se copian los elegidos:
    cada valor de entorno o de cabecera va al almacén de secretos y la definición guarda solo sus
    nombres; la entrada de un proyecto queda encendida solo en ese proyecto. La vista lleva una huella
    por candidato y la importación la exige: si el fichero cambió, se dice y no se copia otra orden.
    El fichero no se escribe nunca, y el `.mcp.json` de un proyecto sigue entrando como definición de
    proyecto sin secretos, por la confianza de carpetas.
  - **Puente por stdio** (`src/mcp/bridge.ts`, `battuta mcp`): para un asistente que solo acepta un
    servidor MCP por proceso. Cuando un motor lo necesite, recibe la dirección del gateway y la
    credencial de ese arranque en su entorno (`MCP_BATTUTA_URL`, `MCP_BATTUTA_KEY`), nunca en un
    fichero ni en la orden; hoy no se ponen en todas las sesiones, para que una orden del asistente
    no herede la credencial. Reenvía cada mensaje y escribe solo MCP por la salida estándar; una línea
    que no es JSON se avisa por stderr y no corta el puente. No carga el servidor ni su cableado.
    Terminal y editor de fuera de una sesión quedan pendientes.
  - **«Encerrada»** (`src/system/enclose.ts`): un ajuste por conector local. Donde el sistema lo cubre,
    los del catálogo nacen con él encendido y los propios lo ofrecen; sin cobertura, la vista dice por
    qué y no se enciende. El proceso se limita a escribir en su carpeta (la del catálogo, o la del
    proyecto) y, todo o nada, a la red, encendida de serie. macOS lo hace con `sandbox-exec` y Linux
    con `bwrap` si está: los dos cubren lectura, escritura y red. En macOS se permite leer los ficheros
    del sistema, la carpeta del conector, su paquete y su Node; la carpeta personal (`/Users`) y la
    de datos de Battuta quedan fuera, salvo esas rutas, y los metadatos se permiten para poder mirar
    si algo existe. El `/tmp` de macOS es el compartido del sistema. Windows no lo cubre. La cobertura
    no se deduce de que el programa exista: al arrancar se hace una prueba real con el mismo
    envoltorio (con un Node, no con `/usr/bin/true`), y un `sandbox-exec` anidado que falla se detecta
    y se dice. Con extensión, el encierro se pide al lanzador (`enclosed` y `enclosedNetwork` en
    `AgentSpawnSpec`, contrato 6), que declara qué cubre; si no lo declara o la extensión es anterior,
    no se cubre y se dice. Los conectores que trae un proyecto no llevan el ajuste: su definición no
    lo pide y la vista lo dice.
  - **`connectors-v2.json`**, por persona. La primera vez se lee `connectors.json` y se **copia**: el
    viejo no se escribe nunca, así que una Battuta anterior sigue viendo sus conectores. Los de hoy,
    que iban por proyecto, pasan a globales encendidos solo en sus proyectos. Un conector nuevo es
    global (encendido en todos) y cada proyecto lo apaga con su interruptor; el interruptor va por ruta
    absoluta, así que un proyecto que se muda vuelve con el conector encendido hasta que la mudanza
    re-mapee. Entra en la copia de seguridad; las claves y la cuenta no (se vuelven a pedir).
  - **Permisos de Battuta en `access.json`**, aparte de `permissions.json` (las reglas del motor, en su
    sintaxis). Una sola lista y una sola comprobación con quién (la persona, o algo que trabaja para
    ella), sobre qué (conector y herramienta), qué puede hacer (ver, añadir, cambiar, borrar, enviar) y
    quién lo decide. Por conector, tres modos: preguntar, permitir todo o elegir herramienta a
    herramienta; de serie solo las de solo lectura quedan permitidas y el resto pregunta. La decisión
    de una herramienta y «Permitir siempre» van atadas a una huella: la definición del conector y el
    contrato de la herramienta (esquema y anotaciones); si cambia cualquiera, se vuelve a preguntar.
    Un `no` y un `preguntar` no llevan huella: son la voluntad de la persona sobre esa herramienta y
    valen aunque el servidor cambie lo que hace. «Permitir siempre» vale por proyecto. Un `no` gana; lo más
    concreto gana a lo general; nada hace más que la persona para la que trabaja (un techo por encima
    solo puede bajar). La tarjeta es la de siempre, en Te toca, y la llamada espera dentro de ella,
    sin tope propio (medido: 600 s en una llamada, con Claude Code y con OpenCode); parar el turno o
    cerrar la sesión la cancela. Ajustes › Permisos enseña y quita también estos permisos. Un buzón de
    correo es otro sujeto (`mailbox`): la persona puede leerlo, enviarlo, cambiarlo y borrarlo, y su
    clic es la decisión para todo (su defecto es `sí` en ver, enviar, cambiar, borrar e importar);
    el de una sesión es `preguntar` para las cuatro cosas de escribir. Por eso una concesión «puede
    enviar sin tu decisión» a la sesión basta: el `sí` de la persona que nunca tuvo que preguntar
    no la limita, y dejar esa concesión en `no` (o quitarla) vuelve a pedir o rechaza. La persona no
    puede guardarse un `preguntar` ni un `no` sobre su propio envío: su clic es la decisión. Un
    actor de **otra** persona es `no` antes de mirar las
    concesiones: la sesión de una persona no usa el buzón de otra. La concesión la da solo la página
    de la persona (su sesión) a una sesión, app, agente o rutina suyos; nunca la pasarela de
    herramientas, y nunca a sí misma. La app `mail` tiene `ver` en `sí` para sincronizar, y un `no` de
    la persona a ver detiene esa sincronización sin abrir conexión, también a mitad de una pasada;
    el vigilante se reinicia cuando cambian las concesiones, para que el `no` no
    espere al IDLE y para volver a sincronizar cuando se levanta. Las filas de un buzón salen en
    Ajustes › Permisos con el nombre de su cuenta y para quién son; la concesión de la propia persona
    no se lista como «enviar sin tu decisión». Al borrar la cuenta se van sus concesiones. La de una
    **rutina con pasos** (actor `flow`) lleva la huella de los pasos que corre (`nombre@versión` de su
    flujo, `MailDeps.routines`): la pregunta de enviar de esa rutina pasa la huella de ahora, así que
    con otros pasos la concesión deja de contestar y vuelve el `preguntar` de serie; la fila de
    Permisos dice el nombre de la rutina (`actorName`), y al borrar la rutina se van sus concesiones
    (ver «Correo, enviar desde una rutina»).
    **Dejar un borrador** (`mail_draft` de una sesión, `battuta__dejar_borrador` de un flujo; ver
    «Correo, dejar un borrador») es el `cambiar` del buzón y lo decide Battuta, no el asistente: el sí
    que pida el motor no cuenta (no todos lo piden, y saltándose los permisos no existe), así que la
    herramienta pasa sin tarjeta (`BATTUTA_FREE_TOOLS`) y la puerta va dentro. Un `no` lo rechaza
    (otra persona, o la persona lo prohibió en Permisos para esa sesión, rutina o flujo); `sí` y
    `preguntar` lo dejan, porque un borrador nunca sale y «Descartar» lo deshace: lo que se guarda es
    el «Enviar» de la persona. La única excepción es un paso de flujo cuando la propia persona puso
    `preguntar` en Permisos (no el `preguntar` de serie): entonces hace falta su decisión del caso
    antes del paso, o el paso se rechaza con `needs-confirmation`.
  - **«Solo lectura» puesta por la persona** (`src/core/connector-reads.ts`): muchos servidores no
    declaran `readOnlyHint`, y sin él Battuta pregunta en cada uso y un panel no puede leer de la
    herramienta. La persona marca esa herramienta (o todas las que están así, de una vez) en Ajustes ›
    Conectores, con una pregunta que dice el riesgo: Battuta no puede comprobarlo. Desde entonces
    cuenta como una de solo lectura en todas partes: sesiones, fuentes de un panel y pasos de un flujo.
    - **Solo la persona.** La única entrada es `POST /api/connectors/:name/reads`, con la sesión de la
      página; ninguna herramienta de una sesión la pone, y la pasarela no llega a ella.
    - **Solo donde el servidor calla.** Una herramienta que no es de solo lectura y declara
      `readOnlyHint`, `destructiveHint` o `idempotentHint`, con cualquier valor, no se puede marcar, ni
      sola ni con «Marcar las N»: en MCP los dos últimos solo tienen sentido en una que escribe
      (`destructiveHint: false` es «solo añade»). `title` y `openWorldHint` no dicen nada de eso. Una
      marca escrita a mano en el fichero no cuenta.
    - **Atada a lo que la persona vio** (`reads` en `connectors-v2.json`): la huella de la definición
      del conector y del contrato de la herramienta (nombre, descripción, esquema y anotaciones). Con
      cualquier cambio la marca deja de valer, la herramienta vuelve a preguntar, sus paneles dejan de
      leerla y la pantalla dice «Cambió desde que la marcaste»; al volver a marcar, sola o con «Marcar
      las N», la pregunta nombra las que cambiaron. Se compara con la lista que el servidor da en cada llamada, así que un cambio en marcha se nota antes de ejecutar. El clic
      manda la huella que enseñaba la pantalla: si la herramienta ya es otra, `409`. Cambiar la clave
      de cabecera conserva las que valían, y no revive una caducada; cambiar la dirección, la orden o
      la forma de entrar las quita todas.
    - Es un dato de la herramienta, no un permiso: un `no` o un «Preguntar» de la persona ganan
      siempre, se elijan antes o después de marcar y también con «Confiar en lo que hago en mi
      ordenador» encendido (en una sesión y en la fuente de un panel), y cambiar de modo no la quita.
      Los conectores que trae un proyecto no se pueden marcar.
    - **La lectura de un panel** lleva `onlyReads`: si en la propia llamada la herramienta ya no es de
      solo lectura (perdió la marca, o su servidor lo dejó de decir), no se ejecuta.
  - **Apagado en el proyecto, pero de la persona:** `find_tools` nombra al final los conectores que la
    persona tiene apagados en ese proyecto (nombre y nombre en pantalla, nunca sus herramientas), para
    que la sesión lo diga en vez de explicar cómo añadir uno que ya existe; `run_tool` con uno de
    ellos contesta lo mismo. La sesión no puede encenderlo. En un proyecto con las fuentes limitadas
    solo se nombran las que sus límites permiten.
  - **Confiar en lo que hago en mi ordenador** (Ajustes › Avanzado › Permisos con menos preguntas), por persona: se guarda en su
    `access.json` (`trust: { on, at }`), así que en un núcleo con varias personas el de una no vale
    para otra, y un actor de otra persona nunca lo toma. Apagado de serie en todas partes (una
    instalación nueva, el contenedor, el servidor y quien ya usaba Battuta); encenderlo dice antes, en
    una línea, lo que sigue preguntando, y se confirma una vez. Una sola puerta, `Access.trusted(quién,
    qué)`, que consultan todas las tarjetas, y una sola regla de lo que sigue preguntando
    (`src/core/trust/`). Encendido no pregunta por: las fuentes de un panel (programas del proyecto,
    herramientas de lectura de conectores, peticiones web `GET`); los pasos de código de un flujo que
    necesitarían la casilla de la persona, en una rutina o en `try_flow`; el código de una rutina
    automática (sin IA) que cambió desde su «Permitir», que no tiene huella aún o que se movió a mano de proyecto
    (`kind: 'program'`, con el actor de la rutina: su orden donde corre, en su proyecto; pregunta como
    esa línea en una sesión y, además, si corre en una carpeta del sistema o una carpeta personal
    entera: ver «Rutinas»); los permisos de una sesión
    que pasan por la tarjeta de Battuta (leer, escribir y ejecutar dentro de su carpeta y la de su
    proyecto, con las comprobaciones de «Aceptar ediciones»; leer de la web), igual con Claude Code que
    con OpenCode, y las herramientas que su conector declara de lectura aunque la persona las dejara en
    `preguntar` (una que solo lee por la marca de la persona sí pregunta entonces). Es una comodidad, no
    una caja cerrada: se leen las órdenes, no lo que hace un programa por dentro, así que el código que la sesión escribe o ejecuta (un script, `python -c`, `node -e`)
    puede leer y enviar todo lo que puede la persona, un programa que la regla no conoce puede leer
    fuera de las carpetas si no nombra un sitio prohibido, y una lectura de la web (`GET`) puede llevar
    datos en su dirección; Ajustes lo dice primero, en la misma línea. Sigue preguntando siempre: leer
    fuera de sus carpetas con un programa que lee ficheros (`cat`, `grep`, `ls`, `find`, `base64`, `sed`
    sin `-i`, `xargs -a`, `git grep`/`git diff --no-index`… con sus ficheros también pegados a una
    opción, `-f/etc/x`, y lo que entra por `<`); nombrar desde cualquier programa los sitios que ningún
    panel abre: los datos de Battuta, su carpeta del servidor y los almacenes de claves
    (`forbiddenPaths`), por su ruta real y escritos de cualquier forma desde una carpeta personal (`~`,
    `$HOME`, `${HOME}`, `%USERPROFILE%`, `%APPDATA%`, `%LOCALAPPDATA%`, `$env:…`, con `./` o `//` de
    más); una ruta con un comodín tras la carpeta personal, `~otro`, una variable de Windows que no
    expande o una variable de la línea que apunta fuera (`H=~; … $H/…`, `for k in ~/.ssh`) también
    pregunta; escribir con una orden (`cp`, `tee`, `>`, `sed -i`, `rm`, y por una opción: `-t.claude`,
    `--target-directory=…`, `curl -o`, `wget -O`, el nombre que toma una descarga, `sort -o`, `uniq`
    con salida, `git checkout REF -- …`, `git restore`) los ajustes de un asistente, la carpeta de git
    o un `.env`, como la regla de «Aceptar ediciones»; lo que escribe nombres que no se ven antes
    (descomprimir con `tar x`, `unzip` o `ditto -x`, `patch`, `git apply`, `git am`, una descarga
    recursiva o con el nombre que da el servidor); borrar fuera de su carpeta o vaciar la papelera;
    subir permisos o ejecutar en otra máquina (`sudo`, `ssh`); enviar un correo o un mensaje; publicar
    (un `git push` que no sea de la rama actual a su propio remoto: a la rama principal, sin rama,
    forzado con `+` o `--force`, con `*`, una etiqueta u otra referencia, con cualquier opción que no
    sea de las que no cambian nada, o a una URL, una ruta u otro remoto; el remoto de la rama es su
    `pushRemote`, `remote.pushDefault` o el que sigue, y `origin` si aún no sigue ninguno, leído de los
    ficheros de git, y solo desde un repositorio cuya carpeta está en una de las de la sesión o por
    encima: uno clonado dentro pregunta, así que una carpeta de trabajo con varios repositorios dentro
    pregunta al subir; `git subtree push`, `send-pack`, `http-push`, `lfs push`, `--receive-pack`,
    `--exec`; cambiar o quitar los remotos, los alias, las reescrituras de URL, `http.*` o
    `credential.*` con `git remote`, `git config` o `-c`; una opción de git antes de la orden que no
    conoce, o `--exec-path`; `gh pr merge`, una versión, un paquete, un despliegue)
    o mandar datos a la web (`POST` y otros métodos que escriben); escribir una clave en un almacén de
    secretos o darle una clave guardada a un programa o una dirección nuevos; y una herramienta de
    conector que escribe o envía. La regla de órdenes es una heurística, no un intérprete de shell:
    mira cada orden de la línea, a través de `env` (también `env -C`), `xargs`, `sh -c` o `npx`, de
    las palabras del shell (`if`, `for`, `{ … }`, el cuerpo de una función) y siguiendo cada `cd`: uno a
    una carpeta que no existe, a través de un enlace, en un bloque, en una tubería o en segundo plano,
    tras `||`, o tras `&&` para lo que no sigue esa cadena, deja la carpeta sin saber, `popd` también, y
    uno dentro de `( … )` o de otro shell acaba con él; `cd`, `cd ~` y `cd $HOME` van a la carpeta
    personal. Un `..` tras un enlace sube desde donde apunta el enlace. El código que se da en línea o
    por un here-document (`python3 - <<EOF`) también se lee. Una línea que no puede leer entera
    (`$(…)`, comillas invertidas) pregunta si nombra cualquiera de esos programas, uno que lee o
    escribe ficheros, o lleva una redirección; `$(cat <<'EOF' … EOF)` con la etiqueta entre comillas,
    como se da un mensaje de commit, se lee como su texto. Un here-document con la etiqueta sin
    comillas (`<<EOF`) ejecuta lo que lleve en `$(…)` o entre comillas invertidas, y eso también la
    deja sin leer entera. Si no nombra ninguno, cada orden escondida
    en `$(…)`, comillas invertidas, `<(…)` o `>(…)` se lee como una línea propia, y la línea de
    alrededor con una palabra desconocida en su lugar: `find ../fuera -delete; echo $(date)` pregunta,
    `echo $(date)` no. Un subcomando de `git` o `gh` que no se ve (`git $(printf pu)sh`) pregunta, y el
    nombre de la rama nueva de `git checkout -b` no se toma por una ruta, salvo después de `--`. En
    Windows, una `\` que bash tomaría por escape, o un `^` sin comillas (el escape de cmd), no deja
    saber cómo la lee cada shell: la línea se lee como la corre Git Bash y como la corren cmd y
    PowerShell (cada `\` un separador de carpetas, sin el `^`, y un `^` al final de línea uniéndola con
    la siguiente), y pregunta si pregunta cualquiera de las dos. Un programa que la regla no conoce pregunta
    si en su línea hay una palabra de borrar, enviar o publicar (`rm`, `curl`, `push`, `rmtree`…). Las
    rutas se comparan por su ruta real, siguiendo enlaces. Una carpeta del sistema, una carpeta personal
    entera o su Documentos, Escritorio o Descargas nunca cuentan como carpeta de trabajo, aunque la
    sesión esté abierta ahí. Un flujo que sale fuera (la web, un conector, la red privada, o un servidor
    que comparten varias personas) se sigue preguntando en `try_flow`. Lo que es un límite no cambia: un proyecto sin web, sus modelos y
    unos límites que no se pueden saber (`app-unknown`), el techo de una empresa, un `no` de la persona, el modo plan (solo pasa lo que lee),
    los frenos y topes de Ajustes y otro índice de Python que no sea PyPI. Lo que pasa así no se guarda
    como aprobación: se pregunta cada vez y, al apagarlo, todo vuelve a preguntar como antes. Queda
    apuntado: en la Actividad de la sesión, «Aprobado por confiar en tu ordenador», una línea agrupada
    por cada diez minutos con cuántas veces; lo que no tiene sesión (una rutina, un panel que se pone al
    día), en la auditoría, una línea por cada diez minutos.
  - **Definiciones de un proyecto** en `.battuta-project/connectors.json`, leídas desde la carpeta de la
    sesión (worktree incluido). Solo orden local y sin claves: una entrada con `env`, cabeceras o una
    dirección se deja fuera y se dice. No arranca sin que la persona apruebe **ese contenido exacto**
    (ruta real y huella, en el almacén de confianza de carpetas, con la regla del worktree); si el
    fichero cambia, se vuelve a preguntar. Aprobar una definición aprueba **la orden exacta** que se
    ejecuta, no el contenido del programa o script al que llama: si ese script cambia, la definición
    aprobada sigue siendo la misma y lo que el conector haga lo deciden sus permisos por herramienta.
    No se lee si su ruta real cae en la carpeta de datos de Battuta o en un sitio prohibido, tampoco
    a través de un enlace. Una orden con un argumento con forma de clave (`--token=…`) se deja fuera y
    se dice: la clave va en su entorno o en una cabecera. Es una heurística, no una garantía: una
    opción con una forma que no se conoce puede llevar una clave; por eso el conector corre con sus
    permisos y, si se enciende «Encerrada», dentro de su caja.
  - **La pantalla** (`web/src/screens/SettingsConnectors.tsx`, con el detalle en
    `connector-detail.tsx`, las reglas en `connector-rules.tsx` y el alta en `connector-add.tsx`):
    Ajustes › Conectores enseña la lista de la persona y, al abrir uno, sus herramientas y permisos,
    cómo entra, sus claves (solo si están puestas, con «Cambiar»), dónde está encendido (todos, todos
    menos unos, o solo unos; con «Encender en todos»), «Encerrada» con lo que cubre este sistema y su
    versión. De lo que hace cada herramienta la fila dice una línea (`toolLine`: la primera frase de
    su descripción, sin Markdown) y «Ver todo» abre debajo la descripción entera, tal como la escribe
    el conector; en el móvil esa línea va bajo el nombre. La fila dice, en cualquier modo, las reglas «Permitir siempre» que la
    permiten ahora —«Preguntar · permitido siempre en Ventas», o «en 2 proyectos»—, con su proyecto o
    «en todos», y «Quitar regla» al lado: es la misma ruta de Ajustes › Permisos
    (`POST /api/permissions/:rid/remove`), con el mismo «Deshacer» (`…/restore`). Una regla atada a
    una huella que ya no es la actual no sale: no permite nada. La misma marca, con cuántas
    herramientas, está en el panel de conectores de la página de cada proyecto. Lo que necesita a la
    persona va primero: su problema en palabras llanas, en español e inglés, con su salida («Entrar»,
    «Poner la clave», «Revisar la orden» o «Revisar la dirección» con las herramientas de desarrollo, o
    «Reintentar», que vuelve a comprobar ese conector); el texto crudo solo en un «Detalles» plegado.
    Entrar abre la vuelta en otra pestaña y deja el enlace por si no se abrió; actualizar pide
    confirmación. **Quitar conector** (ese es el nombre del botón) pide confirmación con lo que se
    pierde en palabras: la clave guardada y que no se puede recuperar, los permisos y las reglas
    «Permitir siempre» (cuántos) y los proyectos donde estaba encendido; ofrece además «Apagar en todos
    los proyectos», que escribe `off` (sin borrar nada: definición, claves, permisos y proyectos
    siguen), y tras quitar deja un aviso con «Deshacer» (`POST /api/connector-undo/:id`): vuelven la
    definición, los permisos, los proyectos y las reglas, y no la clave, que se borró en el momento y
    nunca se guarda para el viaje de vuelta. Lo que el deshacer necesita (la definición sin secretos,
    su sitio en la lista y los ids de sus reglas) vive en memoria dos minutos
    (`src/core/connector-undo.ts`); si Battuta se reinicia, ya no está. «Editar» cambia el nombre en
    pantalla y, con las herramientas de desarrollo, la dirección o la orden. El catálogo está en la
    propia pantalla: sin conectores es la pantalla («Elige tu primer conector»), y con ellos va debajo
    de la lista («Añadir del catálogo»). Es una cuadrícula con un buscador (por nombre, qué hace o
    grupo) y los grupos. Cada tarjeta dice su nombre, una línea de qué hace y cómo se entra («Con tu
    cuenta», «Con una clave», «Sin nada»), con sus campos (la clave también sin herramientas de
    desarrollo).
    - «Añadido»: una entrada sale así cuando hay un conector añadido desde ella o uno con su misma
      dirección (uno traído con otro nombre), nunca solo por tener su nombre. «Abrir» lleva al
      conector que la cubre.
    - Una entrada se añade una vez. Si el nombre está ocupado por uno de la persona que va a otro
      sitio, se añade con un número (`github-2`), y sus claves con ese nombre.
    - Al añadir, el foco va a «Abrir» de esa tarjeta. Una con cuenta abre su detalle, donde está
      «Entrar», y abrir un conector pone el foco en el título del detalle.

    El detalle de una del catálogo enlaza su fuente. Con las herramientas de desarrollo,
    «Añadir por dirección u orden» ofrece una orden local o una dirección, esta con cómo se entra
    (averiguarlo, cuenta, clave o nada); el nombre es libre —sus herramientas y sus claves llevan el
    identificador que sale de él (`connectorIdFrom` en `src/shared/connector-id.ts`: «Odoo de
    pruebas» → `odoo-de-pruebas`, y `odoo-de-pruebas-2` si ya existe, decidido por el servidor), y se
    guarda como nombre en pantalla cuando se escribió distinto—, y el botón apagado dice bajo el campo
    que falla qué falta. La clave se pone con su cabecera y su prefijo (`Bearer`, `Token`, ninguno u
    otro), también al añadir; «Cambiar cabecera» los cambia después con la clave pegada otra vez, sin
    perder los permisos ni los proyectos de la misma dirección: la huella de las reglas sigue a la
    definición nueva (`Access.rebind`), y el valor viejo se borra del almacén. «Traer de otros
    asistentes» enseña lo que hay en Claude Code y OpenCode, con los valores tapados y lo que no se
    puede traer dicho, y copia solo lo elegido. El «Reintentar» del aviso de
    arriba repite lo que falló. Sin las herramientas de desarrollo encendidas (Terminal y Control de
    versiones) no se ven órdenes, direcciones ni JSON; entrar con la cuenta y poner una clave son para
    todos. El interruptor por proyecto está en la página del proyecto, no aquí: cada proyecto enciende
    o apaga los conectores de la persona.
    La pantalla y sus estados entran en la pasada de axe (claro, oscuro, móvil, con y sin
    herramientas de desarrollo).
  - **Procesos:** un conector local arranca por el lanzador de la extensión cuando lo hay, con
    `purpose: 'connector'` (contrato 4); sin extensión, directamente. El encierro se pide al lanzador
    (contrato 6) y, sin extensión, lo hace el núcleo. Una extensión anterior a la 4 no
    arranca conectores locales, y la API y la pantalla lo dicen; un conector remoto sí funciona.
    Apagar el módulo «Conectores» quita buscar y usar, sus rutas y su pantalla; lo guardado se queda.
- **Herramientas en neutro:** cada llamada a una herramienta lleva su vista neutra (`toolCall`), con los
  nombres de ACP v1 donde ACP los tiene (`kind`, `title`, `locations`, `content` con `diff`) y los de
  Battuta donde no (`detail`); `src/shared/acp.ts` copia esa parte de ACP y una prueba la compara con el
  esquema oficial fijado. El nombre y la entrada propios del asistente (`name`, `input`, que es el
  `rawInput` de ACP) solo los lee su traductor (`src/engine/claude-tools.ts` para Claude Code).
- **Títulos cortos para las órdenes:** una orden se nombra por su descripción (`detail.description`:
  la de Bash en Claude Code; la de la herramienta bash de OpenCode, que su traductor lee de la entrada) y,
  sin ella, por su primera línea con «…»; una línea de más de 120 caracteres se corta igual. Una sola
  pieza (`shortTitle`, `src/shared/tool-view.ts`) para la fila de la orden en el chat, las fichas de «En
  segundo plano» (la sesión y En marcha), la fila de una tarea de fondo terminada, la frase de lo que se
  está haciendo (En marcha, Te toca, la caja) y las tareas cortadas por un reinicio en Te toca. La orden
  completa sale al desplegar la fila y va en el nombre accesible (tras la descripción, si la hay) y, cortada,
  al pasar por encima. Las tarjetas de permiso no cambian: enseñan la orden entera.
- **Lanzar:** una sesión es una consulta viva del Agent SDK en una carpeta, con su modelo, su
  esfuerzo y su modo de permisos. Se puede crear en `main`, en un worktree que ya existe (arranca con
  su carpeta, como cualquier otra) o en un worktree nuevo, con cualquier asistente: la caja de Nueva
  sesión, la tarjeta de una sesión propuesta, Te toca y las recetas ofrecen el mismo «Dónde» sea cual
  sea el asistente.
- **Worktree nuevo (`src/core/new-worktree.ts`):** lo crea siempre Battuta, antes de arrancar la
  sesión, con cualquier asistente; la sesión arranca ya dentro (su carpeta es la del worktree, o la
  misma subcarpeta si el proyecto es una subcarpeta de su repositorio). A ningún asistente se le pide
  que lo cree ni se le deja moverse a él: Claude Code ya no recibe `--worktree` (solo una sesión
  guardada así antes de este cambio que nunca llegó a arrancar), y OpenCode nunca puede cambiar de
  carpeta. Un gestor de sesiones sin esta pieza (la app siempre la tiene) rechaza un worktree nuevo con
  cualquier asistente. Es la misma pieza que hace el worktree de cada
  ejecución de una rutina.
  - **Dónde y en qué rama:** `<repositorio>/.battuta-worktrees/<nombre>`, en la carpeta de arriba del
    repositorio, en la rama `battuta/<nombre>` (carpeta y prefijo son parámetros de la pieza). El
    nombre sale del primer mensaje, como antes. Una sesión nace de la rama por defecto del remoto tal
    como la conoce el repositorio (`refs/remotes/origin/HEAD`, sin `fetch`: ni red ni credenciales);
    sin ella, del HEAD de la carpeta principal. Una rutina nace del HEAD. La rama queda sin rama
    remota a la que seguir (`--no-track`).
  - **Fuera de git sin tocar ficheros de la persona:** `/.battuta-worktrees/` se añade una vez al
    `info/exclude` del repositorio (su fichero privado, que nunca va en un commit), como
    `.battuta-tmp/` (`excludeInRepo`, `src/system/tmp-dir.ts`): nunca a través de un enlace, solo
    añadiendo. Si no se puede escribir, los `status` de Battuta la dejan fuera igualmente
    (`WORKTREE_DIRS`).
  - **Las mismas comprobaciones para todos:** el módulo Worktrees (la ruta responde
    `module_disabled`), un repositorio git (`not-a-repo`), ningún sitio prohibido, ni el proyecto ni su
    repositorio ni la carpeta nueva (`forbidden`), y el repositorio confiado (`repo-untrusted`): al
    crearlo, git ejecuta su hook `post-checkout` y sus filtros. Los hooks son los de la carpeta
    principal, los confiados: un `core.hooksPath` relativo se fija a esa carpeta.
  - **Lo que se dice en la caja** (`web/src/worktree-refusal.ts`, el mismo texto en todas): sin
    confianza, con un botón (o la acción del aviso) que abre el panel Git del proyecto; una rama
    llamada `battuta`, que impide las ramas `battuta/…` (`branch-taken`); la rama de ese nombre ya
    existe, de un intento anterior (`worktree-name-taken`); una carpeta de worktrees en la que esta
    persona no puede escribir, por ejemplo creada por otra en un servidor (`worktree-no-permission`,
    con la carpeta en la respuesta); la carpeta del proyecto, que no existe en el punto del que nace
    (`worktree-no-folder`); y lo que diga git (`worktree-failed`). En todos los casos no queda nada.
  - **Sus `node_modules`, por clonado** (`src/core/worktree-node-modules.ts`,
    `src/system/clone-dir.ts`): antes de arrancar la sesión, Battuta clona los `node_modules` de la
    carpeta principal en el worktree (copia por clonado: casi no ocupa hasta que un fichero cambia y
    no comparte nada con la principal) solo si el `package-lock.json` del worktree es igual byte a
    byte al de la principal, lo instalado en la principal es lo que pide ese lockfile (su
    `node_modules/.package-lock.json`: mismas versiones, origen e integridad; solo puede faltar lo
    opcional, como los paquetes de otro sistema) y git ignora `node_modules/` y `.battuta-tmp/` en el
    worktree (la lista global de ignorados de la persona no se lee: una regla solo allí dice que no).
    No clona con workspaces (una clave del lockfile fuera de `node_modules/`) ni con enlaces
    (`link: true`, como una dependencia `file:`), porque faltarían sus carpetas o apuntarían a otro
    sitio. Nunca encima de unos `node_modules` que ya estén. Clona en `.battuta-tmp/`, quita de la copia
    las cachés que guardan rutas de la principal (`node_modules/.cache` y `node_modules/.vite`) y la
    mueve de un solo paso, así que nunca queda una a medias. Con `cp -c` en macOS sobre APFS y
    `cp --reflink=always` en Linux (btrfs, xfs…, probado antes con un solo fichero), siempre en el
    mismo volumen; en otro volumen, en otro sistema de ficheros, en el overlay de un contenedor o en
    Windows no hace nada. Un clonado cada vez, y si un volumen clona se mira una vez por volumen. Como
    mucho 15 s: si se pasa, primero se para la copia y después se borra lo copiado. Sin clonado, el asistente instala como siempre. Igual con cualquier
    asistente, y también para el worktree de una rutina.
  - **Nada a medias:** si la sesión se rechaza después de crear el worktree (Battuta parando, el
    asistente apagado, la coordinadora cerrada), el worktree se deshace: su carpeta sin `--force`,
    solo si no hay nada en ella, y su rama solo si sigue en el commit con que nació. Lo que no se puede
    deshacer queda como worktree de Battuta, para el barrido.
  - **De quién es:** queda apuntado en `worktree-owners.json` como de Battuta, así que el barrido, la
    papelera y Worktrees lo tratan como el de una sesión. La confianza de carpeta lo mira como a
    cualquier carpeta desde su primer arranque (5, «Confianza de carpeta»).
  - **Los que ya existen en `.claude/worktrees/`** (de Claude Code o de rutinas anteriores) se siguen
    viendo, eligiendo, barriendo y limpiando igual: una sola lista (`src/shared/worktree-dirs.ts`) dice
    las carpetas de worktrees. No se mueve nada. En pantalla, un worktree se nombra por la rama con que
    nació: `battuta/<nombre>` o `worktree-<nombre>`.
  - **Los que una sesión crea a mitad de camino** (el asistente, un subagente o una orden): pasan a
    ser de Battuta en cuanto una de sus herramientas edita, crea o borra un fichero dentro (al
    acabar sin error: un cambio denegado o fallido no adopta nada), si están
    en una de esas dos carpetas de worktrees de su mismo repositorio y su `.git` apunta a ese
    repositorio. Se lee la vista neutra de cada llamada (`kind` y `locations`), igual con cualquier
    asistente. Uno hecho a mano en otro sitio, o el de otro repositorio, sigue como estaba.
  - **La regla al cerrar mira de quién es:** al cerrar una sesión, su worktree limpio y juntado va a
    la papelera de worktrees solo si es de Battuta, la misma condición que el barrido. Antes, uno de
    otra herramienta entraba en la papelera al cerrar y el barrido lo sacaba enseguida, un día tras
    otro, sin borrarlo nunca.
  - **Los 7 días cuentan desde la primera vez:** la regla al cerrar vuelve a pasar por cada sesión
    cerrada en cada arranque y en el barrido; un worktree que ya está en la papelera en el mismo commit
    se queda como estaba. Antes cada pasada volvía a poner los 7 días, y con los reinicios de cada
    actualización ninguno llegaba a quitarse.
  - **Uno sin usar se quita al cerrar:** si su rama sigue en el commit con que nació (una sola entrada
    en su reflog) y no hay ningún stash hecho en ella, no hay nada que deshacer y se quita ya, con las
    mismas comprobaciones que el barrido (sin sesión ni proceso dentro, sin bloqueo, limpio, juntado,
    sin otro repositorio dentro, repositorio confiado) y sus ficheros ignorados a la papelera de
    Battuta. Sin reflog se toma por usado. Si una comprobación falla, va a la papelera de worktrees
    como cualquier otro, y si ya estaba en ella sus 7 días siguen desde donde iban. Si su sesión dejó
    algún fichero en su `.battuta-tmp/` (en la raíz del worktree o en la carpeta de la sesión; las
    carpetas vacías no cuentan), no se quita ya: va a la papelera de worktrees 7 días, sin aviso
    (`scratch`), porque esa carpeta no se copia a la papelera y con ella se iría lo que la sesión dejó
    para leer (un informe enseñado con show_file, un borrador).
  - **Juntado también con squash** (`src/system/git-squash.ts`): un worktree cuenta como juntado si
    su HEAD está en main, si cada commit suyo tiene su igual en main (rebase o cherry-pick), si
    juntarlo dejaría main igual, o si todo su cambio desde que salió de main es un solo commit de main
    (un squash), también cuando main cambió después las mismas líneas. Se compara con
    `git patch-id --verbatim`, que no mira los números de línea pero sí los espacios (la sangría
    importa en Python, YAML o un Makefile), con el commit de main entero (si el squash cambió además
    otro fichero, no es el cambio de la rama). Primero se listan, solo por nombre, los commits de main
    que tocan los ficheros de la rama, y solo los que cambian exactamente esos ficheros se leen
    enteros (casi siempre ninguno o uno); la respuesta se guarda en memoria según el commit de la rama
    y el de main. Si main revierte después el squash, cuenta igual; la rama se queda. No cuenta
    nunca un cambio vacío, una rama con commits después del squash, más de 500 commits de main que
    tocan sus ficheros, más de 1000 ficheros, un cambio que no es UTF-8 ni un git sin `--verbatim`: lo
    que no se sabe no está juntado. Al quitar su worktree, la rama de un squash se queda, porque para
    git no está en main y `branch -d` la rechaza.
  - **Nada anidado se borra:** antes de quitar un worktree, Battuta mira si dentro hay otro worktree
    del repositorio u otro repositorio (una carpeta o fichero `.git`, o uno bare) entre lo ignorado,
    también en lo regenerable (`build`, `.cache`…, que la papelera no copia), salvo `node_modules`, y
    sin seguir enlaces. Lo hay, o pasa de 200 000 entradas, o git no puede listar lo ignorado: el
    worktree se queda y pasa a «dudoso», con el motivo en el registro de limpieza y en la vista del
    worktree (`doubt`); un worktree de Battuta anidado dentro sigue siendo de Battuta. Mientras tenga
    algo dentro no vuelve a la papelera, ni al cerrar una sesión en él ni en el barrido, que lo mira
    otra vez; cuando ya no lo tiene, vuelve a ser uno más.
  - **Lo ignorado que va a la papelera:** al quitar un worktree se copian a la papelera de Battuta sus
    ficheros ignorados (un `.env`, notas), 7 días, salvo lo regenerable y su `.battuta-tmp`
    (temporales por definición: capturas, perfiles de navegador, Battutas de prueba), que se van con
    él. Se pesa antes de copiar: si pasa de 500 MB no se copia nada, el worktree no se quita y queda
    como dudoso con el motivo («ignored files weigh N MB…»); el barrido lo vuelve a pesar.
  - **El modo de la limpieza:** una instalación nueva empieza en `real` (`cleanupMode`, con
    `cleanupChosen`); una que ya existía en `test` sigue en `test`, porque el fichero lo guardaba
    también cuando nadie lo eligió. Estado le ofrece una vez pasarla a real («Limpieza de worktrees · En
    prueba: no borra nada», con Ajustes › Avanzado › Limpieza), solo con el módulo Worktrees; elegir el modo, o
    abrir Ajustes › Avanzado › Limpieza, contesta la oferta. El modo real solo quita lo que es de Battuta.
- **Carpeta de la sesión:** la que el asistente dice se guarda solo si es la carpeta del
  proyecto o la raíz de un worktree del mismo repositorio (esté donde esté, también si el proyecto es
  una subcarpeta del repositorio), comparando las rutas reales
  (un enlace, `/tmp` y `/private/tmp`, las mayúsculas de un disco que no las distingue), y no en un
  sitio prohibido, que se mira antes de preguntar nada a git. Una carpeta dentro del proyecto o de un
  worktree (una subcarpeta, `.battuta-tmp/` o una carpeta suya) es adonde fue una orden con `cd`, no
  donde vive la sesión: no se guarda, y las rutas relativas del chat y de `show_file` siguen
  resolviéndose desde la carpeta de la sesión. Sin git no hay worktrees: solo vale la del proyecto.
  Otra fuera de todo eso (la carpeta de memoria de Claude Code, por ejemplo) no se guarda. Una sesión
  que una versión anterior dejó guardada en una subcarpeta sigue en ella. Al retomar, una carpeta guardada que ya no existe, o que está en un sitio prohibido
  mientras el proyecto no lo está, vuelve a la del proyecto y el chat lo dice; si el proyecto
  también es prohibido, la sesión se cierra y dice por qué.
- **Escribir:** el mensaje va a la consulta viva; si la sesión está ocupada, espera en la cola. Hay
  mensajes programados y borradores.
- **Eventos:** turnos, texto, tarjetas de herramienta, errores, límites, tareas de fondo y
  subagentes se traducen a un vocabulario propio. La página los pinta igual en vivo y al releer el
  historial.
- **Lo que espera:** permisos, preguntas y planes salen en «Te toca» y paran la sesión hasta que la
  persona contesta. Donde se contesta un permiso (chat, ficha de Te toca, sala de Sesiones y campana)
  se ve lo que pide de verdad, de su entrada y de la vista neutra (`src/shared/ask-fields.ts` y `web/src/ask-shown.ts`), nunca la
  descripción del asistente en su lugar: la descripción de una orden o de un subagente sale aparte,
  como dicha por él; en otra herramienta es un campo más. Lo enseñan entero la
  tarjeta (`AskCard`) y el sitio corto (`AskShort`: sala y campana), donde una orden larga se desplaza
  en su caja; los caracteres que no se ven salen marcados como `⟨U+202E⟩`
  (`src/shared/hidden-text.ts`). Solo si el asistente no dice qué orden es, el sitio corto no la
  permite: abre la sesión. La regla de «Permitir siempre» va escrita bajo su botón. «Permitir siempre» se guarda por regla, con el asistente que la pidió
  (`permissions.json`, campo `assistant`; sin él, Claude Code). La regla de un asistente nunca vale
  para otro; la de un asistente que esta versión no conoce se guarda tal cual y no se aplica ni se
  enseña. Las de un asistente por ACP solo cubren órdenes (exactas o con otros argumentos) en la
  carpeta de la sesión (`Shell(…)`). Una respuesta que la tarjeta no ofrece no consume la petición: se rechaza y sigue
  esperando, para contestarla con una de las que sí ofrece. Además de «Permitir siempre» exacta, una
  orden simple puede guardarse «con otros argumentos» (`match: 'args'` en su registro, el texto de la
  regla es la orden aprobada entera, opciones incluidas): solo si es una sola orden, sin `;`, `&`,
  `|`, comillas invertidas, `$`, `>` ni `<`, ni saltos de línea, y sus opciones (lo que empieza por
  `-`, con `--` incluido) son exactamente las de la orden aprobada; solo cambian los argumentos
  sueltos, que no pueden ser una ruta absoluta, `~`, `..` ni llevar `=` (`SHELL=/tmp/evil`). Es una
  heurística, no un intérprete de shell: una opción nueva nunca se cuela por una regla vieja. Lo que
  se aprueba es el prefijo, no cada variante: otro argumento suelto puede cambiar el objetivo
  (`make test` → `make deploy`) o lo que se publica (`git push origin :rama` borra la rama), y por eso
  el prefijo aprobado va escrito bajo el botón. Se vuelve a comprobar al casar, nunca
  se pasa a Claude Code como regla nativa, y no se ofrece para una sola palabra, una segunda palabra
  que es una opción o una suborden que lanza o configura (`run`, `exec`, `config`, `rebase`,
  `bisect`, `docker run`…), para un lanzador de paquetes (`npx`, `pnpx`, `bunx`, `pnpm dlx`,
  `yarn dlx`), ni con `compose`, `tsx` o `ts-node` como segunda palabra, ni para `install`, `i` o
  `add` de un instalador (`npm`, `pnpm`, `yarn`, `bun`, `pip`, `uv`, `cargo`, `go`, `gem`, `brew`…).
  Un intérprete (`node`, `python*`, `bun`, `deno`) solo se ofrece con un fichero relativo, nunca con
  `-e` ni una ruta que sale de la carpeta.
- **Ciclo de vida:** abierta, cerrada, archivada; hibernar a los 30 minutos de inactividad (las de
  OpenCode, a los 5); al
  cerrar, una sesión con algo en marcha pregunta antes de pararla.
- **Señales de atasco:** `SessionSummary.quietSince` (la hora del último suceso, en ms) está solo
  mientras la sesión está en un turno (`inTurn`), nada espera a la persona (`pending` vacío) y no
  llega ningún suceso desde hace `QUIET_MS` (10 minutos) o, si queda alguna herramienta en marcha
  (alguna `running` en `items`), `QUIET_TOOL_MS` (30 minutos); cualquier suceso nuevo, el fin del
  turno o el cierre la quitan. `SessionSummary.failStreak` es la cuenta de resultados de herramienta
  seguidos con error de tipo `tool` en el turno actual (no `benign` ni `blocked`, y tampoco los
  `toolUseId` que Battuta negó al resolver un permiso o un plan), presente solo desde `FAIL_STREAK`
  (3); sube con cada error `tool`, vuelve a 0 con cualquier resultado sin error y al empezar y al
  acabar un turno. Las tres constantes están en
  `src/core/session-runtime/summary.ts`, y la clasificación de errores de herramienta vive en
  `src/core/tool-error-kind.ts`, compartida con Actividad. El resumen de las sesiones en turno se
  recalcula cada minuto con el temporizador de la hibernación (`hibernateIdle`), y como solo se
  publica cuando su JSON cambia, la señal solo sale al aparecer y al desaparecer. La página las
  enseña como estado `stuck` («Sin novedades · N min» o «Falla una y otra vez · N errores», esta
  última manda si hay las dos, y una pregunta o permiso pendiente manda sobre `stuck`), y
  `send_to_session` añade a cada hija con señal `no news for N min` o `failing: N tool errors in a
  row`.
- **Límite del plan:** Battuta guarda el último aviso de cada límite de la cuenta de Claude en
  `limits.json`. Retiene un límite principal rechazado (`five_hour`, `seven_day`,
  `seven_day_opus`, `seven_day_sonnet`, `overage`, o un aviso sin tipo) y uno
  `*_overage_included` rechazado, salvo si la petición iba con el uso extra (`isUsingOverage`);
  otro tipo solo se muestra. Mientras retiene, en las sesiones de Claude (las de un asistente con los
  límites del plan, `rateLimits`, sobre la cuenta de Claude) esperan lo que mandan otras sesiones y
  Battuta («Retenido por límite»), los mensajes programados y las rutinas de IA que gastan
  el plan: las que arranca Claude Code con un modelo de Claude (sin modelo, el de Claude por defecto;
  una de plantilla, con el modelo por defecto de ese momento). Una de OpenCode, aunque no tenga modelo,
  o de un modelo de otro proveedor, no espera. Lo que
  escribe la persona nunca espera: se intenta, y si el límite es real el turno falla enseguida (sin
  tokens), el aviso nuevo vuelve a retener con su fecha y el chat dice que lo demás de la cola sigue
  esperando; ese mensaje no se reenvía solo. Con el uso extra activo, el chat avisa antes de que el
  mensaje de la persona lo gaste. Un rechazo se da por levantado al llegar a su fecha, con un aviso
  «bien» de su mismo tipo (también levanta los de overage y los sin tipo; nunca un límite principal
  a otro), o con un turno de Claude que termina bien después del rechazo y no usó el uso extra (el
  último aviso del turno lo dice, o el uso extra está deshabilitado); los semanales de Opus y de
  Sonnet, solo con un turno de ese modelo. Un aviso «bien» con el uso extra en marcha no levanta
  nada. `limits.json` se vuelve a leer cada 30 s si cambió en disco, así que editarlo con Battuta en
  marcha se aplica sin reiniciar (borrarlo deja los límites vacíos; un fichero roto no suelta
  nada y el siguiente aviso lo reescribe). Con una clave de API o un proveedor compatible no hay límite del
  plan.
- **Reinicio:** un reinicio ordenado de Battuta corta el turno en curso y lo deja en «Te toca» con
  «Seguir», en vez de dejarlo huérfano. La relación «responde a» se guarda; un mensaje de la
  coordinadora arranca la sesión sin proceso y su respuesta vuelve a ella. Lo que esperaba en una
  cola queda retenido por el reinicio (`heldBy: "restart"`, también tras una caída) y nada arranca
  solo: lo que venía de otra sesión sale, por antigüedad y delante, con el siguiente mensaje que
  reciba esa sesión (de otra sesión, de la persona o «Seguir»), y pasa por el límite del plan como
  cualquier cola; lo que escribió la persona espera a que lo envíe. `send_to_session` dice a la
  coordinadora el estado de cada sesión que le responde y lo que el reinicio retuvo. La respuesta
  para una coordinadora que acaba fuera de Battuta o está abierta también fuera espera en su cola
  (`heldBy: "outside"`, con las copias de lo que la persona escribió a sus ayudantes y contada en el
  tope) y sale sola cuando vuelve a ser solo de Battuta, detrás de lo que el reinicio retuvo de
  otras sesiones; un reinicio la deja retenida por el reinicio, como lo demás. Una coordinadora que
  se está soltando no la recibe: queda en la sesión que respondió, como con una ya soltada. En su
  cola, la tarjeta dice por qué espera.
- **Reinicio preparado:** «Reiniciar Battuta» en escritorio y «Reiniciar ahora» en el servidor, con
  algo en marcha, ofrecen «Preparar y reiniciar». Battuta cierra la puerta a lo nuevo y manda a cada
  sesión que trabaja un mensaje propio («Mensaje de Battuta»; no cuenta para el tope ni suelta lo
  retenido): que termine el paso, guarde su trabajo (un commit solo si la carpeta tiene git) y se
  detenga. A la que espera a la persona no se le avisa ni se le contesta; las ejecuciones de rutinas
  se esperan, sin aviso y sin retomarlas; las tareas programadas no se esperan. La barra dice a
  cuántas espera, con «Reiniciar ya» y «Cancelar». A los 5 minutos, en escritorio pregunta y, si nadie
  contesta en 2 minutos, reinicia sola; en el servidor reinicia al acabar la espera. Cancelar abre la
  puerta y dice a las avisadas que sigan. Al reiniciar, las que se detuvieron limpias quedan con
  «Parada por un reinicio · Seguir» (`stoppedForRestart`) y se guarda el reinicio con su hora
  (`restartDone`). Al volver, si tiene menos de 12 horas, Battuta retoma solas las marcadas
  (`resumeAfterRestart`): como mucho 8 por persona, 2 arrancando a la vez para todo el proceso y por
  turnos entre personas, primero las que responden a otra; la que esperaba a la persona vuelve a
  pedir lo suyo, y lo que la persona dejó «Al acabar» sale detrás. Las marcas se borran antes de
  enviar nada, así que un arranque que falla no vuelve a retomar; la tarjeta se queda hasta que el
  mensaje entra. Con una extensión multiusuario, solo la persona de esa Battuta actúa sobre su
  reinicio (las demás reciben 404). Una caída, Ctrl+C o «Reiniciar ya» sin preparar dejan la tarjeta
  manual de siempre. «Ver» abre la espera: cada sesión y ejecución con su estado (trabajando, te
  espera, tareas en segundo plano, parada, no se espera), «No esperar» en cada una que aún la
  retiene, el tiempo que queda, «Esperar más», «Reiniciar ya» y «Cancelar»; cerrarla no cancela
  nada. Ajustes la abre también mientras dura. Una actualización que espera a que Battuta esté libre
  ofrece «Preparar y reiniciar». Un despliegue (SIGTERM con `BATTUTA_DRAIN_SECONDS`) es un reinicio
  preparado sin vista, que corta al acabar esa espera y retoma al volver, salvo la sesión que esperaba
  a la persona, que queda con su tarjeta; quien administra el servidor lo apaga con
  `BATTUTA_RESUME_AFTER_DEPLOY=0` y entonces se vacía como antes. Tras retomar, cada persona ve una
  vez «Battuta se reinició y retomó N sesiones» con las suyas, hasta que pulsa «Entendido» (en
  memoria: otro reinicio antes de verlo lo pierde). Un despliegue que llega mientras se prepara un
  reinicio se queda con esa preparación; su espera no se cancela ni se acorta desde la página.
- **Propuestas y reinicios:** las propuestas de sesión, de skill y de receta que
  esperan respuesta se guardan en `proposals.json` (sección 4) en cuanto cambia la lista, y vuelven
  al arrancar con su tarjeta (sección 6), así que un reinicio ordenado, un cierre, un despliegue o
  una caída no pierden ninguna. Mientras ese fichero no se puede escribir (disco lleno, permisos),
  vuelve el aviso: la vista de la espera, la de un reinicio y la de un cierre, dice «Se
  perderán N propuestas sin responder» y las nombra como su tarjeta, con la sesión que las hizo; cada
  una es un botón que lleva a su tarjeta para responderla antes. Solo las de los módulos encendidos.
  `GET /api/restart` las trae (`proposals`) también sin reinicio en marcha, para que las
  confirmaciones que ya existen («Reiniciar Battuta», «Reiniciar ya», «Cerrar Battuta», «Actualizar a
  la X») digan cuántas se perderán; a otra persona, 404, como toda ruta del núcleo. En ese mismo caso, a una sesión marcada
  para retomar o cortada por la parada se le guardan los nombres de las suyas (`lostProposals`, como
  mucho 50), y el mensaje que la retoma añade un párrafo que dice cuáles se perdieron y le pide que
  las proponga otra vez si siguen haciendo falta: el mismo turno, ninguno más. Se borran con el
  primer mensaje que entra en la sesión y al cancelar el reinicio.
- **Cerrar Battuta:** el reinicio preparado (`kind: 'close'`) sin el arranque final: sale con
  la parada ordenada y código 0, así que ni launchd (`SuccessfulExit=false`) ni systemd
  (`Restart=on-failure`) la relanzan. Una sola regla para el botón (`capabilities.close`), para
  `close` en `/api/restart/prepare` y para `/api/shutdown`: el navegador está en el mismo equipo
  (`isSameMachine`, la de «Mostrar en el Finder») y nunca en un contenedor, con dirección pública ni
  con una extensión; fuera de ella, 403 `not-local`, y `/api/shutdown` solo con el token maestro
  (`battuta stop`, que para en el acto como siempre). Se guarda `restartDone` con `kind: 'close'`.
  Al arrancar tras un cierre no se retoma nada solo: el estado lleva `closeResume` (cuándo y qué
  sesiones, con el tope de 8) y la página ofrece «Retomar N sesiones» o «Dejarlas»
  (`/api/restart/after-close`, una vez). A más de 12 horas del cierre no se ofrece y las marcas se
  borran como tras un reinicio viejo: quedan las tarjetas «Seguir». La página «cerrada» dice cómo
  abrirla y, con la pestaña visible, mira cada pocos segundos si responde; recarga solo si
  `/api/whoami` devuelve la prueba hecha con la firma de su sesión (`pageProof`), que la página no
  envía, así que otro programa en ese puerto no la engaña; cerrada, la página no reconecta el flujo
  de eventos ni manda nada con la sesión. No se cierra con una actualización en curso o esperando a
  que Battuta esté libre, ni con otro reinicio en preparación (409). «Retomar» no se ofrece mientras
  se prepara un reinicio, y otro reinicio o cierre que sigue adelante con la barra pendiente la
  sustituye: esas sesiones quedan con su «Seguir». Los mensajes a las sesiones y su tarjeta hablan de
  cerrar: «Battuta va a cerrarse», «Battuta se cerró y ha vuelto a abrirse», «Parada por un cierre
  de Battuta» (`stoppedBy: 'close'` en la sesión). Mientras se prepara un cierre, una actualización o
  «Reiniciar Battuta» se rechazan (409 `closing`). La barra «Retomar» se pone al día sola: una sesión
  seguida a mano, cerrada o borrada sale de ella. Un reenvío
  `ssh -L` al mismo puerto no se distingue del propio equipo (como en «Mostrar en el Finder»): quien
  lo usa tiene ssh y puede volver a arrancarla.
- **Un arranque que falla:** el chat dice el motivo con la misma frase que Estado. Bajo «Detalle»
  van el mensaje del error y las últimas líneas de la salida de error del proceso, recortados y sin
  correos ni claves, con «Copiar detalle». Si no hay detalle, el aviso genérico lo dice y remite a
  Estado. El siguiente arranque de una sesión cuyo arranque falló o llevó un aviso sobre
  Claude Code (antiguo, roto o la copia instalada junto a Battuta) vuelve a comprobar Claude Code antes, salvo que
  una comprobación posterior (Estado, «Reintentar» u otra sesión) lo haya dejado sin ese aviso. Solo
  pregunta las versiones; la comprobación entera de Estado corre solo si la respuesta cambió, y las
  sesiones que arrancan a la vez comparten una. Una actualización hecha con Battuta en marcha se
  nota sin reiniciar.
- **Cómo acaba un turno:** el traductor de cada asistente dice, con palabras neutras, por qué no
  acabó un turno que no es un fallo, y el núcleo decide solo con eso. Un turno que el mensaje
  siguiente sustituye (Claude Code corta el turno en curso para un mensaje enviado «Ahora»; en
  OpenCode, escribir con una pregunta abierta la cierra y su turno acaba) se ve como «Se
  sustituyó por el mensaje siguiente», sin error ni aviso de «Ha fallado»; el mensaje sale después,
  una sola vez, como turno propio. Solo es sustituido si de verdad hay un mensaje detrás: el
  asistente lo sabe (Claude Code cuenta mensajes en cola; OpenCode tiene el mensaje esperando) o
  Battuta escribió uno con «Ahora» en ese turno. Un turno cortado sin mensaje detrás, o que la persona
  paró, se ve como «Se paró» y cuenta como no hecho (una ejecución de rutina acaba). Un modelo que
  no quiso responder cuenta como turno no hecho (una rutina falla y la sesión espera en «Te toca»),
  dicho con sus palabras: «El modelo no quiso responder», en el chat, en la tarjeta, en la prueba de una receta o skill y en el aviso del
  sistema, nunca «Ha fallado» a secas. Un turno que falla de
  verdad dice su causa con la misma frase que Estado y, bajo «Detalle», las palabras del error del
  asistente, nunca su respuesta; si el turno ya la dijo con un error, su final no la repite ni la
  cambia por otra más vaga. Una sesión que arrancó y luego falla un turno sin causa conocida dice
  «No pudo terminar.», no «La sesión no pudo arrancar.». El límite de uso de un proveedor
  que no es Claude se dice con su nombre («OpenCode ha llegado a su límite de uso.»), según quién
  sirve de verdad la sesión, nunca como el plan de Claude.
- **«Reintentar»:** sale en el aviso de una sesión solo donde hace algo: una sesión cuyo arranque
  falló, o cuyo último turno falló (no uno denegado, ni con otro turno ya en marcha: mientras un turno
  corre, el resumen no tiene resultado). Si el arranque falló, la abre y la arranca otra vez; si
  vuelve a fallar, el chat lo dice, y un arranque rechazado antes de intentarlo (el asistente
  apagado, Battuta cerrándose, la sesión llevada fuera) se dice en el chat con su causa y al clic. Si
  falló un turno, Battuta le manda una vez un mensaje propio («el turno anterior se cortó por un
  error; sigue donde lo dejaste»), «Al acabar», la misma pieza que «Seguir» tras un reinicio, en vez
  de reenviar el mensaje de la persona, que podría repetir lo ya hecho; una sesión cerrada o
  archivada desde entonces se abre primero. Se reclama antes de cualquier espera: un doble clic u
  otra pestaña no mandan nada más, y si el envío falla el aviso sigue ofreciéndolo. Justo antes de
  escribirlo vuelve a mirar: si mientras tanto empezó otro turno (la persona escribió, salió un
  mensaje de la cola), no se manda nada; «Seguir» hace la misma comprobación. Un reinicio entre el
  reclamo y el envío se acepta como en «Seguir»: el aviso queda reclamado y no se manda. Antes vuelve
  a comprobar Estado. El servidor nunca contesta que lo hizo sin hacerlo: sin nada que reintentar
  responde 409 `nothing-to-retry`, y si otro turno se adelantó, 409 `overtaken`. Es igual para
  cualquier asistente (`POST /api/sessions/:id/retry`).
- **Lo que espera al turno no lo corta:** lo que manda otra sesión (su respuesta, `send_to_session`),
  lo que esperaba «Al acabar» y lo que Battuta manda a una sesión (el resultado de una prueba de
  «Automatizar», «Pedir un cambio» de un entregable, «Convertir en rutina», «Pedir PR» y lo que se pregunta a la
  sesión de un worktree, los mensajes de las rutinas) va siempre «Al acabar»: con la sesión parada
  sale en el acto, y si un turno está en marcha, o empieza un instante antes, sale cuando acaba; nunca
  lo corta ni se mete en él. Tras un turno sustituido, la cola espera al resultado del turno que lo
  sustituyó: sigue guardada, «Parar» la retiene y un reinicio no la pierde. El mensaje de la persona
  con «Ahora» y el aviso de un reinicio preparado sí entran en el turno en curso.
- **«Ahora» de otra sesión:** para lo urgente (parar en un punto seguro, corregir antes de seguir),
  `send_to_session` acepta `when: "now"` (por defecto `"after"`, lo de arriba). Entra en el turno en
  curso de la sesión que lo recibe como el «Ahora» de la persona, por el mismo camino del motor
  (Claude Code puede cortar ese turno y queda «Se sustituyó por el mensaje siguiente»; OpenCode
  lo une a su turno), igual para cualquier asistente. Con la sesión parada sale en el acto, como «Al
  acabar». Va «Al acabar», y la herramienta dice a la coordinadora por qué, cuando la sesión espera
  a la persona (un permiso, una pregunta o un plan: nunca los contesta, son de la persona), la
  persona la acaba de parar (queda retenido con lo demás), el límite del plan la retiene, Battuta
  prepara un reinicio o se para, o ya entró otro «ahora» de otra sesión en ese tramo de trabajo: uno
  solo hasta que la sesión queda quieta, así que una coordinadora no puede cortar a una ayudante una y
  otra vez. No hay bucle entre sesiones: `send_to_session` solo escribe a las que responden a quien
  lo usa, las respuestas suben siempre «Al acabar» y un ciclo de «Responde a» se rechaza. La sesión
  que responde a otra recibe al empezar una nota con el nombre de su coordinadora (o su id si no
  tiene nombre) que le dice que lo que escribe al acabar un turno le llega como mensaje, que sus
  respuestas vuelven ahí y que para preguntarle algo acaba el turno con la pregunta, porque no hay
  herramienta para escribirle a mitad de turno. Cuenta
  para el tope como cualquier mensaje; una sesión de fuera o una coordinadora en el tope lo rechazan
  sin mandar nada, como siempre. En el chat de quien lo recibe, la tarjeta del mensaje lleva «Entró
  en su turno», también tras un reinicio (su resumen en el registro lo apunta, `n: 1`). «Enviar
  ahora» de la persona sobre un mensaje de otra sesión que espera en la cola es de la persona: sale
  como su «Ahora», sin esos frenos, sin la marca y sin gastar el «ahora» de ese tramo.
- **Sesiones de fuera:** las del IDE y la terminal se ven en solo lectura; «Seguir en Battuta» las
  adopta y «Devolver al IDE» o «Llevar a la terminal» las sueltan.
- **Remote Control:** «Abrir en el móvil» usa el Remote Control de Claude Code.
- **Trazas** (`src/core/tracing/`, su puerta `index.ts`): con Ajustes › Avanzado › Trazas encendido,
  cada turno de cada sesión de Battuta (de la persona, de rutinas, de tareas y las ayudantes de una
  coordinación) sale como una traza de OpenTelemetry con los nombres de las convenciones GenAI, desde los
  sucesos propios de Battuta y nunca desde la telemetría de un asistente: igual para todos. Se engancha
  en `onEngineEvent` (`src/wiring/sessions.ts`), que recibe el registro de la sesión. Cada suceso le
  llega una vez que la sesión lo tomó: el `result`, con el coste que guarda Uso y cómo acabó (un
  turno que la persona paró es `stopped`, no un fallo). Un fallo de las trazas no corta el observador.
  - **Forma** (`spans.ts`, el único fichero con los nombres `gen_ai.*`): un `invoke_agent
    <asistente>` por turno, del primer suceso al `result`, con `gen_ai.conversation.id` = id de la
    sesión, proveedor y modelo (los del registro; sin ellos, los que dijo el agente), los tokens del
    turno (`input_tokens` cuenta también los de caché) y el coste de Battuta en `battuta.cost_usd`
    (con `battuta.cost_source`): el mismo que guarda Uso, y solo en dólares. Una tarifa plana
    (`plan`), un precio que no se conoce (`none`) o un coste en otra moneda (`battuta.cost_currency`)
    no dan cifra, nunca un 0. Dentro, un `chat <modelo>`
    por cada respuesta del modelo, de la entrada que tuvo (el inicio del turno o el último resultado
    de herramienta) a su último mensaje, y un `execute_tool <nombre>` por cada llamada, de su tarjeta
    a su resultado; una fallida lleva estado de error y `error.type = tool_error`, salvo una medida por
    la pasarela, que lleva el error real de MCP (`_OTHER` cuando contesta `isError`; ver «Trazas de la
    pasarela», abajo). Un nombre de herramienta o un código de error solo van si son un nombre (letras,
    cifras, `_.:-`): uno con palabras o una ruta va como su tipo (`read`, `execute`…) o `tool`, y un
    código así, como `error`. Lo de un subagente
    cuelga de la llamada que lo lanzó. Un turno fallido lleva estado de error y `error.type` (el
    subtipo del resultado; `closed` si el proceso se fue a medias); uno sustituido, parado o
    rechazado no es un fallo (`battuta.turn.end`). Una traza tiene como mucho 1.000 tramos
    (`battuta.spans_dropped` dice los que no caben).
  - **Coordinación y rutinas:** una coordinación sale como **una sesión** del destino (el `session.id` de
    cada traza es la sesión de la coordinadora, la de arriba del todo; `gen_ai.conversation.id` sigue
    siendo la de cada sesión, que se ve en la traza), y la primera traza de una ayudante lleva un **enlace
    de tramo** (`links`, con `battuta.link.kind = spawned`) al turno de la sesión que la creó, que se
    escribe en `spawnedIn` del registro. Nunca es la raíz: un tramo no puede colgar de otra traza,
    el destino lo dejaría huérfano. Cada ejecución de una rutina es un árbol propio: el primer turno
    de la sesión de la rutina cuelga de su raíz (`invoke_agent routine <nombre>`, con
    `battuta.routine.run`), con la traza y el tramo sacados del id del run (`routineRunId` en el
    registro) para que sean los mismos tras un reinicio; un mensaje posterior de esa sesión es una
    traza aparte.
  - **Esperas:** el tiempo en que una tarjeta de permiso, pregunta o plan espera a la persona (o a la
    coordinadora) es un tramo `wait answer` dentro del turno, con `battuta.wait = answer` y
    `battuta.wait.ms`; se mide desde que Battuta muestra la tarjeta hasta que se contesta, en el
    camino propio de Battuta y no en un estado del motor, así que es igual con cualquier asistente.
    Cortado por el cierre, lo dice (`battuta.wait.unfinished`).
  - **Lo que se filtra va en la traza entera:** el recurso OTLP de cada traza lleva el asistente, el
    proyecto (el nombre de su carpeta, nunca la ruta), el origen de la sesión, la rutina, la sesión
    sesión que la creó, el origen del mensaje y si falló alguna herramienta (`battuta.*`). Un destino lo guarda
    para toda la traza (MLflow lo hace etiquetas, donde buscar es rápido; buscar por un atributo de un
    tramo recorre todos). El coste va además en `mlflow.llm.cost` del tramo raíz: las convenciones no
    tienen coste y es la única forma de que MLflow enseñe el de Battuta en su columna.
  - **Texto:** solo con «Incluir el texto de los mensajes»: el mensaje de la persona y las
    respuestas del asistente de la conversación principal, recortados a 4.000 caracteres, en
    `gen_ai.input.messages` y `gen_ai.output.messages` de cada `chat` y, en el raíz, en `input.value`
    y `output.value` (`{"messages": […]}`, la forma que una lista de trazas lee limpia). Nunca la
    entrada ni la salida de una herramienta, lo de un subagente, el razonamiento, una ruta ni las
    palabras del motor en un fallo.
  - **Envío** (`otlp.ts`, propio, sin paquetes `@opentelemetry/*`): OTLP/HTTP en JSON, por lotes a
    los 5 s del primero, un envío a la vez, con 10 s como mucho por envío y 5.000 tramos esperando
    como mucho (lo que no cabe se tira). Un lote que el destino no toma se pierde y no se reintenta;
    nada va a disco, así que un reinicio pierde lo que esperaba. No sigue redirecciones, para que las
    cabeceras no lleguen a otra dirección. El ajuste se lee en cada suceso: se enciende y se apaga sin
    reiniciar, y apagado no se guarda nada. Lo que se guarda de una sesión (su turno abierto, su
    mensaje, su modelo) se va cuando su proceso acaba o la sesión se quita. Un mensaje contado otra
    vez al reanudar (con su respuesta) no es el de ningún turno de ahora.
  - **Flujos** (`flows.ts`): una vuelta de una rutina con pasos es un árbol, una traza por vuelta. El
    raíz es `invoke_agent flow <nombre>`, con el id del flujo (`battuta.flow.id`, el de la rutina),
    el de la vuelta (`battuta.flow.run`), la versión, qué la lanzó, el estado y el coste; debajo, un
    tramo por caso y, dentro de cada caso, uno por paso (`step <id>`), sea de código, de IA, de
    `dejar`, de conector o la decisión. Cada paso de IA lleva dentro su `chat <modelo>`, con los
    tokens y el coste de ese paso (el `chat` de una pregunta corta, `questions.ts`, cuelga del paso).
    El paso de la decisión termina al dejar la tarjeta y se marca `battuta.wait = person`; cuando la
    persona decide, la vuelta del clic abre el caso otra vez con un tramo `wait person <paso>` de la
    espera real (de la tarjeta a la decisión), así que el tiempo esperando no se mezcla con el de
    trabajo, y lleva `battuta.flow.card_run` con la vuelta que dejó la tarjeta. Un paso ya hecho
    antes de un reinicio se marca `battuta.step.resumed` y no se repite. Lo que se filtra (flujo,
    vuelta, rutina, proyecto, estado, casos, coste y si espera a la persona) va también en el recurso
    de la traza. El nombre del caso solo sale con el texto de los mensajes; sin él, el caso va por el
    principio de su clave. Ni una ruta ni el texto de un documento salen nunca de aquí.
    - El ajuste del texto se fija al empezar la vuelta: cambiarlo no cambia la traza que ya corre.
    - Una vuelta cortada por un reinicio no deja traza: el proceso se va y lo que esperaba en la
      cola se pierde, como en la pieza 1. Una vuelta enorme guarda sus primeros 4.000 tramos
      (`battuta.spans_dropped` dice los que no caben) y sale en trozos de 1.500 con el mismo id de
      traza; si la cola del exportador está llena, los trozos que no caben se pierden.
  - **Preguntas cortas** (`questions.ts`): cada llamada al modelo fuera de una sesión (un correo, el
    paso de IA de un flujo, una nota) deja un `chat <modelo>` con `battuta.caller` (el mismo de su
    línea en Uso), los tokens, el coste real y `error.type` si falla; una respuesta que no sigue el
    esquema se cierra como `bad-answer`. Fuera de un flujo es una traza propia; dentro, cuelga del
    tramo del paso. **No lleva texto en esta pieza**, ni la entrada ni la salida, ni con el ajuste de
    texto encendido: esa entrada es el contenido de un fichero o de un correo, y Ajustes promete que
    ese contenido no sale.

## 6. La interfaz, área por área

- **Pantalla y navegación:** barra lateral (`web/src/shell/NavRail.tsx`) con «Nueva sesión», los
  destinos Te toca (con el número de lo que te espera; plegada, o con solo cosas para ver, un punto),
  **Sesiones** (con el número de las que trabajan, el mismo que «N trabajando» de Sesiones, sin los procesos propios de Battuta;
  sale siempre, con cualquier perfil y módulo), Tareas (con su módulo), Entregables (con su
  módulo) y Automatizar (Rutinas, Flujos, Recetas y Skills, cada una con su módulo; sin ninguna no
  sale, y abre Rutinas cuando está encendida, o la primera que lo esté), y después una fila por proyecto (Mi
  Espacio y los cinco últimos),
  «Todos los proyectos» y «Añadir proyecto». Plegada, los mismos destinos en iconos, cada uno con su
  nombre al pasar el ratón y para el lector de pantalla, y el punto de Sesiones mientras algo trabaja.
  Una página por área. «Nueva sesión» lleva el proyecto que se tiene delante; sin ninguno, propone el
  último en el que la persona empezó una sesión (ni una rutina ni una ayudante) o, si no hay, Mi Espacio
  (`openNewSession` y `proposedProject`, `web/src/new-session.ts`), dicho en el botón («Empezar en …») y
  cambiable sin perder lo escrito. En el móvil, la barra de abajo (`web/src/shell/MobileBar.tsx`): Te toca ·
  Sesiones · «+» (Nueva sesión o la Guía) · Entregables · Más (Tareas, Buscar, Proyectos, Automatizar,
  Uso, Ajustes, Estado…). Rutinas, Flujos, Recetas y Skills son las pestañas de Automatizar (ver
  «Automatizar», más abajo). Los atajos J/K/A/D y 1–9 mueven y contestan.
  En Correo, con la lista delante, J y K eligen una fila; A la archiva, D la lleva a la Papelera, 1–4 la mueven
  a Importante, Normal, Boletín o Spam, X marca o desmarca la fila elegida y Esc cierra la selección;
  ⌘Z/Ctrl+Z deshace el movimiento que se ve. Son los mismos atajos de una letra y el mismo
  interruptor de Ajustes › Avanzado › Atajos, que apaga también ⌘Z/Ctrl+Z; Esc no depende de él.
  Cada persona puede apagar los atajos de una letra en Ajustes › Avanzado › Atajos (`ui.json`, bloque `keys`);
  apagados, ninguna tarjeta queda elegida y no se ven sus pistas. «Saltar al contenido» es lo primero
  al pulsar Tab.
  ⌥J/Alt+J, en la misma lista, lleva desde cualquier pantalla a la siguiente sesión que espera, en el
  orden de Te toca (esperan y «para ver»), una y otra vez, y avisa si no hay ninguna o si la única es
  la que ya tienes delante; no es de una letra, así que no lo apaga ese interruptor, y usa `e.code`
  para valer en Mac y en teclados españoles.
  Un diálogo abierto guarda el foco: Tab da la vuelta dentro de él y, al cerrarse, el foco vuelve a
  lo que lo abrió (o a la pantalla, si eso ya no está).
  Un menú abierto pone el foco en su primera opción; ↓ y ↑ lo recorren, Inicio y Fin van a los
  extremos, Esc lo cierra y devuelve el foco a su botón, y salir de él con Tab lo cierra.
  Tooltips y menús flotan en una capa propia por encima de todo (`web/src/design/floating.ts`: la
  capa superior del navegador, `popover="manual"`; sin la Popover API, `position: fixed` encima de
  la página), así que una barra estrecha no los corta ni crea scroll por ellos. Se abren hacia el
  lado pedido si cabe, si no hacia el otro, siempre dentro de la ventana, y un menú nunca tapa la
  cabecera (salvo uno que sale de ella). El elemento sigue junto a su botón en la página: teclado,
  foco y lector de pantalla no cambian, y el botón dice qué panel abre (`aria-controls`). Si su
  botón desaparece o deja de verse al desplazar, el menú se cierra. Un solo `TooltipLayer` pinta el
  `data-tip` de lo que tiene el puntero o el foco del teclado: mismo retardo y estilo en toda la
  app, al lado del elemento, nunca encima de él; no sale al tacto ni con un menú abierto. Esc lo
  esconde (y, si lo abrió el teclado, ese Esc no hace nada más). Un tooltip que dice más que el
  nombre del botón es también su descripción, siempre presente para el lector de pantalla.
  En el móvil, «Pedir un cambio» y otras acciones que en el escritorio son iconos con tooltip van
  con su nombre en «···».
  La línea de teclas bajo la caja de una sesión y la de Nueva sesión dicen solo «Enter envía ·
  Mayús+Enter, línea nueva» (`session.footIdle`, `launch.keys`), «· Esc para» mientras trabaja y
  «Enter envía y la retoma» cerrada; el resto está en Ajustes › Avanzado › Atajos, y el tope de adjuntos
  (`session.attachLimit`) sale junto a los ficheros adjuntos (`AttachList`). Tiene siempre una línea de
  alto (recortada con «…», entera en su tooltip): lo que cambia con el estado («entra en la siguiente pausa» mientras
  trabaja) va en el texto de ayuda de la caja, así que enviar no mueve la caja. En una pantalla
  táctil (`pointer: coarse`) no sale: un dedo no tiene teclas que leer. En una pantalla táctil
  estrecha (menos de 900 px) la barra se queda en el texto, «Enviar» y un «+»; el «+» abre una hoja
  desde abajo (`ComposerMoreMenu`, con `PopoverMenu` y su `sheet`) con adjuntar, `@`, `/`, el modelo
  con su esfuerzo, los permisos, el contexto y «Cuándo», y «Parar» mientras trabaja, cada
  acción con su nombre. Al abrirse el teclado, el armazón sigue a `visualViewport`
  (`useKeyboardViewport`): el chat se encoge y su último mensaje queda por encima de la caja.
- **Esquema de diseño:** cada pantalla es de uno de tres tipos: lista con detalle (`MasterDetail`,
  columna de 320 px y el detalle sobre la mesa), página u hoja de lectura (`PaperSheet`). La pieza
  de la página, `Page` (título de 22 px, ancho de 1120 o 760 px centrado, el contenido en hojas
  sobre la mesa), está en camino: hasta que llegue y cada página se pase a ella, cada página pone su
  título, su ancho y su fondo (el inventario de `docs/design/` dice cuáles faltan). Tamaños de
  letra, radios y anchos salen de una escala cerrada en `web/src/design/tokens.css`; un estilo
  (Warm, Corp, Terra) cambia solo color, letra y radio base. Las piezas viven en `web/src/design/`
  detrás de `primitives.tsx` y se ven todas en `#/design`. `scripts/check-design.ts` impide añadir
  valores escritos a mano o clases viejas (CONTRIBUTING, «Design scheme»). Principios,
  especificación de cada pieza e inventario de la migración: `docs/design/`.
- **Sesiones:** `#/sessions` (`web/src/screens/SessionsWorkspace.tsx`). A la izquierda, la
  columna (`web/src/components/SessionsColumn.tsx`, reglas en `web/src/session-column.ts`, las de la
  barra anterior al rediseño): los proyectos de la barra (Mi Espacio, favoritos, activos esta semana, con
  algo abierto o con una sesión de fuera viva), todos y en su orden, sin reordenarse al cambiar de
  estado; en cada uno, lo que te espera (también una ayudante, a cualquier nivel, lo delegado por `attention` y lo
  que espera por el tope de su coordinadora), las fijadas en el orden en que se fijaron, lo que
  trabaja y las recientes (raíces paradas con actividad en `ui.recents.hours`), 5 como mucho, y
  «N más» a `#/project/<id>/sessions?list=sessions`. Las que responden a otra cuelgan siempre
  debajo, un nivel por generación (una lista anidada con nombre, «Responden a X», con línea guía),
  con las mismas reglas, también la que te espera o está fijada: su raíz sube al grupo de lo que
  espera (una raíz con algo que espera debajo, por `dependsOn`) o al de las fijadas, aunque esté
  parada, plegada o fuera de las horas de recientes; una coordinadora parada con una viva debajo
  vuelve como cabeza; un ciclo se corta. Una ayudante cuya coordinadora está en otro proyecto queda en el
  suyo como raíz, con «responde a X · proyecto». Las ejecuciones de una rutina salen mientras trabajan o te
  esperan, y solo con Rutinas; las sesiones de fuera vivas del proyecto, nunca los procesos `sdk-`;
  la sesión abierta, siempre (cerrada o archivada, con su proyecto aunque no esté en la lista). Cada
  fila: punto, nombre (negrita si te espera), marcas (borrador, lo automatizado de los módulos
  encendidos, chincheta), una segunda línea con el estado (trabajando, lo que hace y cuánto lleva,
  `doingText`), «responde a X» (más adentro, o en una raíz cuya coordinadora sigue abierta),
  «N le responden» y, con Worktrees, el worktree, y la hora; el nombre accesible lo dice todo y empieza por lo que se ve, en su orden (nombre, segunda
  línea, hora), con lo que solo se dibuja detrás (fijada, lo automatizado, el borrador; el número de
  las marcas se pinta por CSS), así que cumple WCAG 2.5.3 (`label-content-name-mismatch` de axe); las
  partes de `ListRow` llevan espacios entre sí, que no se ven. Cada proyecto se pliega desde la flecha de su
  cabecera (`aria-expanded`), y la cabecera lo elige para la sala (`aria-pressed`; otra vez, todos;
  su nombre sale de lo que enseña, el proyecto primero y la cuenta, con «en Sesiones» solo
  para el lector);
  sin nada vivo sale plegado; plegado con la sesión abierta dentro, queda a la vista solo su fila; lo
  plegado o desplegado a mano se guarda por persona
  en `ui.json` (`sessionFolds`, `{ <id de proyecto>: true|false }`, 500 como mucho, tolerante a un
  bloque roto). La cabecera dice siempre cuántas te esperan, plegada o no. «Filtrar sesiones» busca por nombre
  (sin mayúsculas ni acentos) en todas las sesiones (abiertas, cerradas, archivadas y ayudantes) y en las
  de fuera vivas, agrupadas por proyecto, 30 como mucho; Esc vacía y nunca llega a la sesión; ↓/↑
  recorren; Intro abre la primera; una región viva dice cuántas.
  **Archivar en bloque las inactivas (issue 282):** en la cabecera de la columna, «Archivar inactivas
  (N)» y, en la tarjeta de una coordinadora y arriba en la sala, «Archivar ayudantes inactivas (N)», abren
  el plan antes de cerrar nada: las sesiones, los worktrees que tocan y el tiempo sin actividad (7,
  14 o 30 días; `INACTIVE_DAYS_CHOICES`). La regla es una sola, en `src/shared/session-archive.ts`
  (`isInactive`): ni archivada, ni ensayo de un borrador, ni con petición pendiente, turno en marcha o
  empezando, mensaje en cola, resultado sin ver o en «Para luego» (sale en «Te toca»), tarea de fondo,
  tarea programada, proceso fuera de Battuta, turno cortado esperando «Seguir», control remoto o
  abierta también fuera; y sin actividad (`lastActivityOf`: el
  turno en marcha, el último o su nacimiento) desde hace esos días. Cada una se archiva con
  `sessions.archive`, el mismo cierre y la misma regla de worktree de una sola: un worktree con cambios
  sin guardar o una rama sin juntar se queda, y el plan lo dice antes. Las rutas
  `POST /api/sessions/inactive/plan`, `/archive` y `/undo` (acceso `session`) listan y archivan solo
  lo de esa persona; cada una se vuelve a mirar antes de cerrarla y las que ya no están inactivas se
  saltan. Un diario (`session-archive.json`, `ArchiveJournalFile`) se escribe antes del primer cierre
  y se recorta tras cada uno; al arrancar, `resume()` acaba lo que quedó, sin dejar una sesión a
  medias. «Deshacer» es `unarchive`, el de archivar una sola. En «Todas las sesiones» de un proyecto,
  la pestaña «Inactivas» filtra las suyas y ofrece la misma acción (`projectPath`).
  **Todas las sesiones** (`#/sessions/all`, `web/src/screens/AllSessionsScreen.tsx`): se llega desde
  una línea de la columna, bajo el filtro, y desde la paleta. El proyecto, el filtro, los días y la
  búsqueda van en la dirección (`?project=&only=&days=&q=`); lo que se veía y cuántas filas había
  dibujadas, en `history.state.allSessions`. Una sesión abierta desde ella lleva el origen `sessions` y
  vuelve con `history.go(-n)`, con el foco en su fila. La lista es `SessionList`
  (`web/src/components/session-list/`), la misma en «Todas las sesiones» de un proyecto, que no lleva
  selector de proyecto; dibuja 100 filas y «Ver más», con la búsqueda, los filtros y sus cuentas sobre
  todas. Los botones de cada fila salen de una sola regla (`actionsOf`) y cada acción, de
  `web/src/session-life.ts`, también la del menú de la sesión; una que acaba fuera de Battuta no tiene
  ninguna. «Con cambios sin juntar» sale de los worktrees que la página ya tiene (los de sesiones
  cerradas con trabajo pendiente y, en un proyecto, los suyos): nunca pide git por sesión. La selección
  es de lo que se ve: cambiar el filtro, el proyecto o la búsqueda quita lo que deja de verse, y la
  acción vuelve a mirar cada una antes de tocarla. El lote va de una en una por las mismas rutas.
  **Borrar una abierta:** `POST /api/sessions/:id/remove` con `{ "close": true }` la cierra por el
  camino de siempre (su regla de worktree, su cola a su borrador) y la manda a la papelera cuando su
  proceso ha acabado de verdad, en una sola operación del servidor (`closeAndRemove`): dos peticiones
  a la vez son la misma, y cerrar la pestaña no la deja a medias. Sin `close`, una abierta sigue dando
  `409 still-open`. Espera 30 s como mucho; pasado ese tiempo, `409` con `closed: true`: está cerrada,
  no borrada. Abierta también fuera de Battuta, o sin poder saberlo, no se cierra ni se borra.
  **La lista de sesiones** (`web/src/control-room.ts`, `web/src/components/ControlRoom.tsx`), a la
  derecha sin sesión: un tablero por proyecto, una tesela por sesión activa, de Battuta (también los
  ensayos de un borrador) y de fuera. Te espera: las tarjetas de «Te esperan» de Te toca (`cardBlock` = `waiting`: una pregunta,
  un permiso, un plan, un turno que falló o se cortó, uno bien acabado que su coordinadora no recogió
  a tiempo), una coordinadora en su tope (`waitingForSeguir`) y una sesión de fuera que espera en su
  IDE o su terminal; **acabó y es tuyo** («Para ver»): un turno que terminó bien y no has leído, en
  gris y sin contar como lo que espera, hasta que lo mires (una ayudante cuyo trabajo recoge su coordinadora
  no llega aquí); trabaja: el conjunto del número de la barra (`runningSessions` y las de fuera
  ocupadas, sin los procesos `sdk-` de Battuta), salvo lo que ya espera, que no se cuenta dos veces.
  Primero lo que espera, la más antigua delante; después lo que acabó y es tuyo, lo más nuevo
  delante; y después lo que trabaja, la que más lleva delante. Arriba, «N te esperan», «N para ver»
  (las palabras de Te toca) y «N trabajando» (`workingNow`). **El tablero** (`roomProjects`): una columna por
  proyecto, en el orden de su primera tesela, así que el proyecto donde algo espera va delante; cada
  columna con su nombre (h3) y sus propias cifras, y cada tesela en la columna de su proyecto, una
  sola vez. Dentro de la columna, por coordinaciones (`roomTeams`): cada tesela sube por sus padres abiertos
  (de cualquier proyecto) hasta su raíz; una coordinación es la raíz y lo suyo en orden de árbol, cada nivel
  en el orden de la sala, con su profundidad; una sesión sola es una coordinación de una. Una coordinación que
  cruza proyectos se titula en la columna donde están sus teselas, aunque su coordinadora esté en
  otra. Toda sesión abierta por encima de una tesela
  activa (la coordinadora, de cualquier proyecto, y las de en medio) tiene también su tesela, `idle`:
  punto gris sin anillo, «espera a N» (`rail.state.waitingBelow`) en lugar del tiempo, sus líneas si
  las hay y fuera de «N trabajan»; con un proyecto elegido, también si es de otro (y si esa de otro
  proyecto trabaja o espera, sale con su propio estado, sin contar en las cifras del elegido); un
  ciclo en los datos no añade ninguna. Las coordinaciones van en
  el orden de su primera tesela,
  así que el que tiene algo que espera va delante. Una coordinación es la tesela de su coordinadora y, bajo
  ella y sangradas con una línea guía, las que le responden, un nivel por generación; su título («X ·
  coordinadora y las que le responden», con el nombre como botón que abre su sesión) sale solo cuando
  su tesela no está en esa columna, porque la coordinadora es de otro proyecto. Una suelta, una tesela
  sin más. Los títulos van en orden: la sala h2, la columna h3 y la tesela h4 (h5 cuando la coordinación
  lleva título); con un proyecto elegido, la columna no lleva cabecera propia y la tesela es h3 (h4
  con título).
  Cada tesela: punto (un anillo que late si trabaja, solo con `prefers-reduced-motion: no-preference`), «↳» si está
  más adentro (en la tira del móvil; en el tablero lo dice la sangría), nombre (abre la sesión; un ensayo abre la sesión de su borrador), cuánto lleva o «te
  espera N», «responde a X» (suelta, o a más de un nivel), «N le responden», sus líneas y el coste
  (`totalCostUsd`); el proyecto no se repite en la tesela: lo dice su columna.
  **Las líneas** (`web/src/room-tails.ts`, `web/src/room-lines.ts`): las 6 últimas cosas de la sesión
  (en el móvil, 3), lo más nuevo abajo, desde los elementos del chat de Battuta, así que igual para
  todos los asistentes: una llamada por su vista neutral (`toolTag`, con su fichero relativo, su orden
  corta, su patrón, su dirección o la tarea de un subagente; un error en rojo con su primera línea), lo
  que dice o piensa, un mensaje de otra sesión («← X»), lo que escribiste, el final del turno y lo que
  espera; sin las llamadas de un subagente. Mientras la sala o la tira está en pantalla, la página
  pide una vez `GET /api/session-tails?ids=` (hasta 40 sesiones de Battuta; para cada una, la cola de
  su chat recortada por `chatTail` en `src/shared/chat-tail.ts`: 12 elementos, textos de 200
  caracteres, entradas recortadas, de un resultado solo su primera línea, con el `seq` del hub leído
  al tomar cada una, ya que su historial carga en una espera durante la que entran eventos) y después
  sigue los eventos `chat` que cada pestaña ya recibe, aplicando solo los que pasan del `seq` de su
  sesión (uno repetido tras un refresco no entra dos veces); guarda 40 elementos por sesión. Cuando la
  página pide otra vez su estado entero (una reconexión, eventos perdidos, otro servidor), pide
  también las colas; de dos peticiones de la misma sesión vale la última. Las de fuera no mandan eventos: `GET /api/external-tails?ids=` (hasta
  10, solo las vivas; los últimos 64 KB de su transcripción) se repite cada 5 s mientras se ven. Al
  salir de la sala no se guarda ni se pide nada; la lista de sesiones y su evento no cambian.
  Sin cola todavía, una línea con lo que hace ahora (`toolTitle`, `doingText`; una huérfana,
  «acabando fuera»). La que espera una pregunta, un permiso o un plan lo contesta ahí, corto
  (`answerAsk` de `AskCard.tsx`, el mismo envío con su aviso de fallo y el «Deshacer» de «Permitir
  siempre»): un permiso con su frase, en qué trabaja, «Permitir una vez», «Denegar», «Ver el chat» y,
  con regla, «Permitir siempre» como enlace pequeño; una sola pregunta de una respuesta con 1 a 6
  opciones, sus opciones como botones (la descripción al pasar el ratón); un plan, sus 3 primeras
  líneas con «Adelante con el plan»; lo demás, «Ver el chat». **La caja corta** es una línea, siempre visible: el
  campo (un filete inferior, sin recuadro) con el nombre de la sesión en su `aria-label`
  (`sessions.room.writeTo`, «Mensaje para X») y el marcador `sessions.room.write` («Escribe…»), y el
  botón de enviar de 28 × 28 con la flecha, su nombre accesible y el foco visible (WCAG 2.2: objetivo
  2.5.8, contraste del filete 1.4.11 y del texto 1.4.3, foco 2.4.13; en el móvil, 44 × 44). Manda
  `api.sendMessage(id, texto, 'now')`, lo mismo que la caja de la sesión con su modo de serie;
  con algo pendiente, eso contesta otra cosa con palabras. Un fallo lo dice con las palabras de esa
  caja («No se ha podido enviar»; con Battuta a punto de reiniciarse, que no empieza nada nuevo) y
  deja lo escrito; un mensaje en la cola que no se pudo guardar lo avisa. Las de fuera, los ensayos,
  las que acaban fuera de Battuta y las abiertas también fuera no tienen caja. Contestada la
  pregunta, el foco va al nombre de la tesela.
  Con un proyecto elegido (`#/sessions?project=<id>`, solo un proyecto visible), solo su columna, sin
  cabecera propia (el nombre ya está en su «× proyecto»), por coordinaciones como siempre, con «× proyecto» a
  `#/sessions` y «Abrir el proyecto ↗». En el móvil, las
  teselas van en una tira horizontal (`scroll-snap`) encima de la columna, también con el proyecto
  elegido, su «×» y su enlace; objetivos de 44 px. Parar un turno o una tarea de fondo sigue en «En
  marcha» de la cabecera.
  Una sesión sin origen se abre aquí: la columna marca su fila, el chat a la derecha y «‹ Sesiones»
  (`OriginBack.beside`: abrirla no mueve el foco). Abierta desde
  la sala de un proyecto, la dirección lleva `?room=<id>`, que `go()` conserva al cambiar de pestaña
  de la misma sesión, y la vuelta es a `#/sessions?project=<id>`. La vuelta usa `history.go(-n)` si se
  abrió desde la sección (cada entrada del historial guarda en `history.state.sessionsDepth` cuántos
  pasos lleva desde `#/sessions`) y reemplaza la dirección si se llegó de otro sitio. J y K (con las
  letras encendidas, sin escribir, sin nada encima y sin lienzo abierto) siguen el orden de la columna
  y llevan el foco a la fila; «Siguiente» deja su J a la columna. En el móvil, objetivos de 44 px.
  `#/running` (enlaces antiguos) se reescribe a `#/sessions` antes de leerse.
- **Abrir una sesión y volver (4C):** la dirección de una sesión es
  `#/session/<id>[/<pestaña>]` (y `#/outside/<id>`), y **todas se dibujan en Sesiones**; Te toca
  no monta chats. Sin origen, o con `inbox`, Sesiones dibuja su columna; con los demás orígenes no
  la dibuja y el chat ocupa el ancho (4C). `sessionHome` (`web/src/session-origin.ts`) solo
  distingue si hay una sección de vuelta o no: Sesiones con «‹ Sesiones», o con el
  origen que la dirección nombre. Abrirla desde fuera deja `?from=<origen>`: `routines:<clave de fila>`,
  `recipes:<nombre>`, `library:<nombre>`, `deliverables:<id de entregable>`, `project:<id>` o
  `inbox` / `inbox:<id de proyecto>` (lo que se abre desde Te toca: una fila, su ficha o «Siguiente»,
  y la lista de Te toca de la cabecera, con el proyecto por el que estaba filtrada). `library` a secas
  (sin nombre) es la sección Skills, para la caja de una skill nueva.
  La clave de una rutina es `r-<id>`, `n-<id>` (nube), `s-<id>` (mensaje programado) o
  `c-<sesión>-<cron>`; el nombre sale de la rutina, el mensaje o la tarea, y si la pieza ya no está
  la vuelta es su sección («‹ Rutinas»). Un valor desconocido, vacío o de más de 512 caracteres es
  como no tener origen.
  La cabecera lleva «‹ <nombre>» (o la sección), un enlace con su nombre accesible «Volver a …», y
  en el móvil la flecha de volver hace lo mismo; `from=inbox` dice «‹ Te toca» y `from=inbox:<proyecto>`
  vuelve a Te toca filtrada por ese proyecto. El raíl y la barra
  del móvil iluminan la sección de origen (Automatizar, Entregables o el proyecto en el raíl); con
  `from=inbox` iluminan Sesiones, y Te toca solo en `#/your-turn`; Automatizar y Proyectos no
  tienen botón en la barra del móvil, así que iluminan «Más». Al abrir con origen el foco va al
  título de la sesión; al volver, al título de la pieza o de su pantalla.
  `openSession(id, { tab, from, outside, replace })` (`web/src/store.ts`) es la única puerta: cada
  sitio dice su origen una vez. Cambiar de pestaña del lienzo o abrir un fichero (`openInFiles`)
  reescribe la dirección conservando `from` (también `inbox`); abrir otra sesión va sin origen, a
  Sesiones (una ayudante, la coordinadora, una sesión que crea la Guía), salvo «Siguiente» de Te
  toca, que sigue con `from=inbox`.
  **Proyecto › Sesiones:** una sola lista de las sesiones del proyecto, con las cerradas y
  «Automáticas · N» (las ejecuciones de rutina y las sesiones de fuera automáticas), filtrable por
  nombre. Lo que espera a la persona sale primero y con la marca de Sesiones; las archivadas no
  salen aquí, siguen en «Todas las sesiones». Cada fila abre
  `openSession(id, { from: { kind: 'project', id } })`, en Sesiones y con «‹ <proyecto>» para volver;
  una sesión de fuera añade `outside`. Las de fuera vivas de la carpeta salen con las abiertas,
  también las que esperan. La pestaña es `#/project/<id>/sessions`; los enlaces viejos
  `?session=<sid>` y `?outside=<id>` se traducen en `legacyHash()` a la sesión con
  `from=project:<id>`. Los demás enlaces de la portada abren con `from=project:<id>`.
  **Proyecto › Entregables:** el documento abierto va en la dirección
  (`#/project/<id>/document?doc=<id>`) y la pestaña reabre el último elegido en ese proyecto, en
  memoria y sin guardarlo. Elegir otra fila reescribe la dirección con `replace`, así que cambiar de
  documento no apila pasos y «Atrás» sale de la pestaña; una fila de «Últimos entregables» abre la
  pestaña con su documento en un paso nuevo, y la cifra de entregables la abre con el último elegido.
  Sin `?doc=` se abre el primero, y uno que ya no está se quita de la dirección con `replace` y deja
  el primero.
  **Entregables:** el documento abierto va en la dirección (`#/deliverables?doc=<id>`) con `replace`
  al cambiar de fila; los filtros lo conservan y una versión de «Superados» tiene su propia
  dirección y se abre al recargar. «Abrir chat» y el enlace a la sesión de origen usan
  `from=deliverables:<id>`; la vuelta lleva siempre `?doc=<id>`, con el nombre del documento como
  etiqueta cuando se conoce y «‹ Entregables» cuando no.
  Con el módulo de la sección apagado, el proyecto oculto o el origen desconocido, se abre en
  Sesiones. Una sesión que ya no existe conserva «‹ <origen>» y la flecha del móvil.
- **Las sesiones de cada proyecto en la columna de Sesiones:** en este orden:
  1. lo que espera a la persona;
  2. las fijadas, en el orden en que se fijaron, también una ayudante, con su chincheta y «fijada» en
     su nombre accesible;
  3. lo que trabaja, con su coordinadora como cabeza;
  4. las recientes: raíces paradas con actividad en las últimas N horas (20 por defecto;
     Ajustes › Avanzado › Recientes y diseño, de 1 a 168), como mucho 5, y el resto en «N más», que abre
     la pestaña Sesiones del proyecto.

  Una sesión sale una vez, en el primer grupo que le toca. El tope solo corta las recientes. Las
  cerradas, las archivadas y las ejecuciones de rutina no se fijan. La cabecera del proyecto dice «N
  trabajando» (`workingNow(path)`) y «N sesiones te esperan» (`sessionsWaiting`); las libres de un
  equipo abierto, las fijadas libres y las que solo están «para ver» no suman.

  **Trabajando, una sola fuente** (`workingNow` en `web/src/sessions.ts`): las sesiones de Battuta que
  trabajan y las de fuera ocupadas, sin los procesos `sdk-` ni repetir la que también está abierta
  fuera, para todo o para un proyecto. De ahí salen la barra de arriba, el menú, Te toca y Hoy, la
  columna, la sala y la portada de un proyecto. Las tareas de fondo no suman: `backgroundOnly` y «En
  segundo plano». El menú lleva el número de Te toca; donde solo se cuentan sesiones, lo dice.

  **Una fila por sesión** (pestaña Sesiones de un proyecto, `ProjectSessionsList`; la columna de
  Sesiones tiene la suya, arriba): el punto de estado (ámbar si espera a la persona; gris con «para ver» si acabó bien y no la has mirado; del acento y latiendo si
  trabaja o arranca, quieto si espera a lo que cuelga de ella; neutro si no), el nombre y, debajo,
  el estado («Cerrada» si lo está); a la
  derecha, cuánto hace de su última actividad, y una fijada lleva su chincheta, con «fijada» para
  un lector. Lo que espera a la persona va marcado como sin leer. El estado va escrito en la fila,
  así que nunca depende solo del color.

  **Una sola regla para lo que espera** (`turnBlockOf` en `web/src/session-order.ts`, la de Te
  toca): `waiting` («Te esperan») si la sesión pide algo (permiso, pregunta, plan), su turno se cortó,
  o su turno acabado falló o su coordinadora no lo recogió en diez minutos; `see` («Para ver») si
  acabó bien y nadie lo ha mirado; nada en otro caso. De ella salen `cardBlock` (Te toca),
  `waitsForUser`, `rank` y `stateDot` (`dot-yours`, ámbar, «te toca»; `dot-see`, gris, «para ver»).
  Con los hechos de la fila (`stateFacts`), una respuesta sin recoger (`expired`) y una coordinadora en
  su tope (`held`, `capWaitOf`) también esperan y van primero, en todas las listas y en la cabecera de
  la sesión. La columna de Sesiones, la sala, la página de un proyecto (su cifra «N te espera», «Lo
  que espera» y sus tarjetas) y Te toca cuentan con la misma regla (Te toca cuenta tarjetas; las
  demás, sesiones); la campana y el título de la pestaña siguen contando solo lo que pide actuar.

  **Ayudantes bajo su coordinadora (columna de Sesiones):** las ayudantes del mismo proyecto cuelgan de su
  coordinadora un nivel más adentro, con una línea guía, en una lista anidada con nombre («Responden
  a X»); las de segundo nivel, bajo su ayudante. Salen con las mismas reglas que el resto: lo que trabaja o espera
  a las suyas, lo que acabó en las últimas N horas, la sesión en pantalla y su cadena; no hay línea de
  resumen. Cada ayudante dice «responde a X» en su segunda línea y en su nombre accesible. Una ayudante que
  ya sale arriba (porque espera a la persona o está fijada) no se repite bajo su coordinadora; arriba
  lleva «responde a X» si su coordinadora está en otro proyecto o también arriba. La ayudante de otro
  proyecto sale en el suyo. Un ciclo en los datos se corta.

  **El filtro rápido:** «Filtrar sesiones», arriba de la columna de Sesiones.
  - Mientras tiene texto, en lugar de los proyectos salen las sesiones de Battuta (abiertas,
    cerradas, archivadas y ayudantes) y las de fuera vivas cuyo nombre lo contiene, sin importar
    mayúsculas ni acentos (`web/src/text-match.ts`, el mismo que usa la paleta).
  - Las de Battuta van por actividad, las más nuevas primero, y después las de fuera vivas (nunca
    los procesos propios de Battuta); como mucho 30 (más allá, «escribe más para afinar»),
    agrupadas por su proyecto: el más profundo que las contiene, y uno que ya no está en la lista,
    con el nombre de su carpeta. Cada fila lleva el mismo estado que la columna, la chincheta y la
    marca de la sesión en pantalla.
  - Sin coincidencias, «Buscar en las conversaciones» lleva a Buscar con el texto (con 2 letras o
    más).
  - Esc, desde el campo o desde una fila, vacía el filtro y nunca llega a la sesión en pantalla;
    Intro abre la primera coincidencia; las flechas van de una fila a otra y vuelven al campo.
  - El número de resultados se anuncia en una región que está siempre en la página.
  - Lo escrito dura la visita y no se guarda.

  Fijar se hace desde el menú «⋯» de la sesión («Fijar arriba» / «Quitar de arriba») o con
  Alt+Mayús+P, también desde la caja, nunca con un diálogo o menú abierto. Como mucho 50.

  Lo fijado y las horas son de cada persona, en su `ui.json` (`pins`, `recents`). Las chinchetas
  cambian una a una con `POST /api/ui/pins { op, id }`: el servidor comprueba que la sesión exista,
  esté abierta y no sea de rutina, y nunca acepta una lista entera. Cualquier vía que saque una
  sesión de «abierta» (cerrar, archivar, borrar, el cierre automático) la quita de `pins` desde un
  solo punto, y un repaso al arrancar quita lo que cambió con Battuta parada; con el índice de
  sesiones apartado no se toca. Una versión anterior de Battuta que reescriba `ui.json` pierde las
  chinchetas.
- **Te toca y En marcha:** lo que espera a la persona y lo que trabaja, de todos los proyectos, con
  sus contadores. Te toca va en tres bloques por urgencia, uno debajo de otro (también en el móvil),
  cada uno con su encabezado y cada tarjeta con su icono, su tipo en palabras y su proyecto; sin
  pestañas. Toda fila abre una **ficha** (`<Sheet>`) a la derecha, la misma en escritorio y móvil: la
  de una sesión (`web/src/inbox/SessionTurnDetail.tsx`) trae la acción de su tarjeta (`AskActions`
  de `AskCard.tsx`), el resumen de su último turno, sus entregables, «Listo»/«Para luego» y «Ver en
  el chat →», que la abre en Sesiones con «‹ Te toca»; la de una de fuera (el IDE) trae su petición
  en lectura y la misma salida. La columna usa la cabecera común (`ColumnHead`): «Te toca», sin
  número (sale una vez, en «Te esperan») y sin pestañas y, con `?project=<id>`, un chip con el nombre del proyecto que quita el
  filtro. Las sesiones de todos los proyectos están en Sesiones, su propia sección; en la página de
  un proyecto, `?list=sessions` elige su pestaña Sesiones (`ProjectHome`) y su cabecera lleva «N te
  esperan» cuando algo espera allí, que abre Te toca ya filtrado. Correo es una sección propia
  (`#/mail` y `#/mail/:id`, `openMail`). La Guía está en la cabecera de la app (⌘J; en el
  móvil, en el «+» de la barra de abajo, con «Nueva sesión»). **Hoy, con nada abierto**
  (`web/src/inbox/today/`): el panel derecho deja de ser un aviso vacío. Arriba, la fecha en el
  formato del idioma y una línea de resumen (lo que espera, lo que hay para ver, los correos
  importantes sin leer —solo los de la pestaña «Importantes», no los de «Por revisar»— y las
  sesiones que trabajan). Debajo, lo primero de «Te esperan», destacado,
  con «Abrir», que hace lo mismo que su fila; un fichero va por su ruta relativa a la carpeta de la
  sesión o, fuera de ella, por su nombre con la marca «(fuera de la carpeta de la sesión)»
  (`askPhrase(…, { fileName: true })`, también en la fila de una sesión del IDE en Te toca), y debajo
  la nota de la tarjeta de permiso (`OutsideNote` con `fileName`: los demás ficheros de fuera, por su
  nombre): la ficha lo dice entero; y hasta cuatro bloques de tres líneas como mucho, cada
  uno con su «ver más»: **Correo importante** (los importantes sin leer, con remitente, asunto y
  hora; nunca el cuerpo, y mirarlo aquí no lo marca como leído), **Trabajando ahora** (qué hace cada
  sesión y cuánto lleva), **Lo próximo** (rutinas y mensajes programados de hoy y mañana) y
  **Entregado desde ayer** (los últimos documentos). Un bloque vacío no sale, ni el de un módulo
  apagado (Correo, Rutinas, Entregables); de Correo solo se lee la lista con alguna cuenta. Mientras
  esta persona los tenga abiertos, debajo van **Primeros pasos · n de 5** (`FirstSteps`, más abajo). Con
  el acta, van debajo de «Ahora, con tus cosas:». Abajo, la
  caja de la Guía (⌘J), la misma. Sin nada que esperar ni trabajar dice **Todo al día**, sin
  alarma, y solo enseña los bloques con algo; cuando lo único que hay es la sesión del acta del
  ejemplo, ya terminada (también si ya se ha visto), dice **Tu primera acta está lista** y lleva a
  su documento en Entregables.
  Se pone al día con los avisos que ya llegan (`mail`, `deliverables`, las sesiones y las rutinas),
  sin sondeo y sin mover la página. Sin ningún asistente
  listo (`ready` vacío) dice **Falta tu asistente** con `NoAssistant`, los botones de Nueva sesión, y no
  salen la caja ni los primeros pasos. En el móvil la lista sigue primero: con tres filas o menos
  (`PHONE_COVER_ROWS`) la portada va debajo, sin repetir lo que espera; con más, una sola línea de resumen
  encima cuyas partes llevan a su bloque o a su sección, y «Primeros pasos n/5» cuando quedan;
  encima cuyas partes llevan a su bloque o a su sección, y «Primeros pasos n/4» cuando quedan;
  con `?project=<id>`, la portada sigue siendo
  la del día entero y el filtro es de la lista. Al entrar no hay fila elegida; J y K eligen la
  primera, y A, D, Intro y los números no hacen nada hasta que hay una elegida (la leyenda de teclas
  solo ofrece J y K hasta entonces):
  - **Te esperan:** algo está parado y solo la persona lo desbloquea: permisos, preguntas, planes,
    turnos que fallaron o se cortaron, respuestas que su coordinadora no recogió en diez minutos
    (lo recogido sigue recogido tras un reinicio: cada sesión guarda en `sessions.json` el texto de su
    última respuesta, hasta 2000 caracteres, y si su último turno fue bien),
    rutinas que fallaron, preguntan o se saltaron, recetas que no arrancaron, propuestas de sesión,
    el tope de una coordinadora, mensajes programados que se rindieron y, solo para leer, las
    sesiones del IDE que piden permiso. No se puede dejar para luego. Toda propuesta que espera
    respuesta (de sesión, rutina, skill o receta, de los módulos encendidos; una receta pide también
    Recetas) está aquí y en el número hasta que se acepta o se descarta, haga lo que haga la sesión
    que la propuso. La de sesión se lanza desde su tarjeta; las demás tienen «Ver la propuesta»,
    que lleva a su tarjeta en el chat, y «Descartar». Las de skill y receta se leen al abrir la página
    (`GET /api/library/proposals`, solo las de esta persona), sin la vista entera de Skills.
  - **Para ver:** resultados listos que no bloquean nada, lo más nuevo arriba: un turno que terminó
    bien («Terminó») y lo que dejó una rutina («Informe diario · 07:00 · dejó informe.md · Abrir»).
    Lo nuevo de Entregables también: una sola tarjeta por sesión, con lo que enseñó dentro de
    la tarjeta de su turno o, si el turno no tiene tarjeta, en una tarjeta «Entregó» con el nombre
    de la sesión. La fila de un turno nombra lo que dejó («Terminó · dejó informe.md y 2 más»), y
    al salir de su chat sus ficheros nuevos van con el turno: a «Para luego» si el turno va allí, y
    si no, vistos (siguen «Nuevo» en Entregables); nunca vuelven como una segunda fila de la misma
    sesión. Una rutina es una sola fila aunque haya corrido muchas veces: su última ejecución, con
    «×N» (`byRoutine`), y «Listo», «Para luego» y abrir valen para todas; lo mismo con los fallos de
    una rutina en «Te esperan». «Listo con todas», en la cabecera, vacía el bloque de una vez (los
    turnos vistos, las ejecuciones vistas, los ficheros terminados), con «Deshacer». Cada fichero se abre en su copia,
    y abrirlo lo da por visto; lleva «Descartar», opcional, que lo quita de todas las sesiones que
    lo enseñaron, con las copias del mismo contenido aunque tengan otro nombre o estén en otro
    proyecto, y lo deja 7 días en la papelera, con «Deshacer». «Listo» y «Para luego» de una tarjeta
    valen para el turno y sus ficheros, a la vez, y no se pulsan dos veces. Lo de «Para ver» no hace
    avisos nativos.
    Abrirla la saca del bloque; «Para luego» la aparta; «Listo» la quita sin abrirla.
  - **La siguiente** (`useNextWaiting`, `web/src/inbox/next-waiting.ts`): resuelta una fila de «Te
    esperan» desde su ficha, por botón o por tecla, se abre la que espera debajo (o la primera que
    quede), sin volver a ofrecer una ya contestada que aún se dibuja; con ninguna, Hoy. Lo de «Para
    ver» y «Para luego» vuelve a Hoy. La ficha que llega sola empieza por su título (ninguna acción
    toma el foco) y durante 800 ms (`SETTLE_MS`) ni A, D y los números ni un clic contestan; volver a la
    lista funciona siempre, y una fila que la persona abre contesta al momento. Esc, o cerrar sin decidir,
    vuelve a la lista. La ficha de una app se cierra, como dice su contrato.
  - **Para luego:** lo apartado desde «Para ver» y los chats que se abrieron desde Te toca y se
    dejaron sin contestar. Los ficheros apartados van dentro de la tarjeta de su chat cuando está en
    el bloque y, si no, en una tarjeta por sesión; la de un chat de una rutina con IA enseña lo que
    dejó la ejecución. Nada sale solo, ni con el tiempo: sale con «Listo», «Listo con todas»
    o, un chat, al escribir en él. Lo apartado es de cada persona (carpeta de datos, a través de
    `Paths`) y sobrevive a un reinicio.

  «Para ver» y «Para luego» enseñan diez filas y «Ver N más»; J/K recorren las que se ven. Un chat
  solo pasa a «Para luego» al dejarlo sin contestar si se abrió desde una fila de Te toca: mirarlo
  desde Sesiones o un proyecto es verlo. Las filas y los números salen de un solo cálculo
  (`turnModel`, `web/src/turn-blocks.ts`; `turnOf` en `web/src/sessions.ts`, para todos los proyectos
  o para uno), así que dicen lo mismo en todas partes. **El número de Te toca es lo que te pide
  actuar**: las filas de «Te esperan», con la confianza de un repositorio y sin las sesiones del IDE
  (se leen aquí y se contestan allí; la cabecera lo dice aparte, «+N solo para leer»). Es el mismo en
  la campana, el título de la pestaña del navegador, la cabecera de «Te esperan», la página de un proyecto y Proyectos. «Para ver» lleva su propio número
  en su cabecera y no suma en la campana: en la barra lateral, el punto de Te toca es ámbar con algo
  que actuar y azul con solo cosas para ver; el de un proyecto, ámbar solo con algo que actuar, y en
  Proyectos lo para ver sale en gris («N para ver»). La versión nueva de Battuta no cuenta en ninguno.
  «Para luego» nunca cuenta. El popup de la campana nombra las sesiones que esperan (hasta seis) y
  dice cuántas cosas más esperan en Te toca. El resumen solo nombra las partes con algo.
  **Cada fila, un dato por sitio:** el subtítulo dice qué pasó («Terminó», «Falló», «Rutina que
  pregunta», «Receta que no arrancó», «Propone una rutina»…); la etiqueta de la derecha, qué haces
  tú: **Contestar** (una sesión parada ahora: permiso, pregunta, plan, turno cortado, tope de su
  coordinadora; una rutina que pregunta), **Arreglar** (un turno o una rutina que fallaron, una respuesta que su coordinadora
  no recogió, una receta que no arrancó, un mensaje programado que se rindió), **Decidir** (una
  propuesta, confiar en un repositorio) y **Ver** (una sesión del IDE, que se lee aquí y se contesta
  allí, «Para ver» y «Para luego»); el punto, el estado (rojo, lo que falló). «Te esperan» va en ese
  orden (Contestar, Arreglar, Decidir y, al final, lo de solo leer) y, dentro de cada uno, lo más antiguo arriba (`TurnAction`,
  `turnModel`). Solo va en negrita lo que pide Contestar. La hora va siempre junto a la etiqueta.
  Lo que no es trabajo (una versión nueva de Battuta, los worktrees parados, la oferta de avisos) va
  aparte, al pie, en su propio grupo **Avisos**, con su cabecera, sin número y fuera de J/K; cada
  fila dice lo que es. J/K recorren los tres bloques en orden y abren la ficha de cada fila; A/D y
  1–9 contestan la petición de la ficha elegida; Intro abre la fila. Con `?project=<id>` todo se
  limita a ese proyecto y los avisos globales no salen; recargar, un enlace o «Atrás» conservan el
  filtro. Un chat de «Te esperan» que se abre y se deja sin contestar sigue en «Te esperan»; solo
  los de «Para ver» pasan a «Para luego».
- **Lo programado, en un solo sitio:** Te toca no tiene lista de lo programado. Las rutinas
  locales y las de la nube, los mensajes programados y las tareas programadas de las sesiones están
  en Automatizar › Rutinas (ver «Rutinas»), que los agrupa en Hoy, Próximos días, Más adelante y En
  pausa. Te toca vacío dice lo siguiente que va a pasar (`nextUp`) y, con Rutinas encendido, «Ver
  todas las rutinas». Con Rutinas apagado, los mensajes programados y las tareas de una sesión se ven
  en su panel («Programado») y un mensaje que se rinde llega a Te toca.
- **Tipos de sesión:** de Battuta, ayudantes, de rutina y adoptadas. Cada una con su origen y su dueño.
- **Chat:** mensajes, tarjetas de herramienta, diffs, imágenes, adjuntos, coste por turno y el
  estado del proceso. Cada mensaje admite hasta 10 adjuntos de 50 MB.
  La fila plegada de una herramienta nunca monta su nombre sobre su detalle: el nombre ocupa como
  mucho una parte de la fila y los dos se cortan con puntos suspensivos; el nombre técnico sale al
  pasar el ratón y, desplegada (la única vía en el móvil), entero. «En marcha», la tarjeta de
  permiso y el aviso usan el mismo nombre legible. Las herramientas de Battuta se nombran por lo que hacen
  («Mensaje a una sesión», «Propone una rutina»…), reconocidas por su nombre en Claude Code
  (`mcp__battuta__…`) y en OpenCode (`battuta_…`, solo las que tiene Battuta); las de otro servidor
  de MCP, sin su prefijo y con el servidor delante (`src/shared/mcp-tools.ts`). «Mensaje a una
  sesión» enseña el nombre de la sesión cuando su detalle es exactamente el id de una de las de la
  persona.
  **Una línea por orden** (`web/src/command-tasks.ts`): cada orden lleva en su fila cómo va («En
  marcha», «Acabada», «Falló», «Parada»). Una tarea que el asistente avisa aparte (una orden en
  segundo plano, un subagente: `task_started`/`task_notification` de Claude Code) trae el id de la
  llamada que la lanzó (`tool_use_id`, guardado como `toolUseId` en el evento y en el chat) y se
  dibuja en la fila de esa llamada: su estado en la fila y sus palabras finales (el resumen con el
  que acabó) en la ayuda del estado y al desplegar; no saca otra línea. Sin id (un CLI más viejo),
  se enlaza por la descripción con la que empezó (`startedAs`) solo si encaja con una única llamada
  del mismo turno, anterior y sin tarea; con duda, o si la llamada no tiene fila propia (un paso de
  un subagente, una edición, un fichero enseñado), la tarea conserva su línea de siempre. El error de
  la propia llamada cuenta aunque su tarea diga que acabó. Una tarea en marcha cuando el proceso se
  cierra queda «Parada». Las llamadas seguidas se pliegan en una fila con la suma («5 órdenes»),
  que una tarea enlazada no parte y que cuenta los fallos («1 falló», «2 fallaron»); nunca se abre
  sola: una llamada que llega y corre solo cambia su cabecera (la cuenta, «En marcha»), y queda
  abierta o plegada como la dejó la persona, sin volver a pintarse. Es la pieza común del chat: igual con cualquier asistente
  (OpenCode no avisa tareas aparte; sus órdenes llevan su estado igual).
  **Sin herramientas de desarrollo** (Control de versiones apagado, el punto de partida de Oficina)
  el chat pliega lo técnico, igual con cualquier asistente: toda tanda de llamadas se pliega en su
  fila con la suma, también una sola llamada o un cambio de fichero («Buscó una vez y cambió un
  fichero (+1 −1)»; uno aún en marcha, «está cambiando un fichero»; una sola sin palabras, «Una
  herramienta»), y un cambio no abre su código solo aunque sea corto. El pie de cada respuesta
  (asistente, modelo, cifras y el coste del turno) queda tras «Detalles» (`aria-expanded`), con
  «Copiar» a la vista. Con Control de versiones encendido, todo como arriba.
  **El razonamiento** (`thinking` en el chat: los bloques de Claude Code y los `agent_thought_chunk`
  de OpenCode) sale en su sitio del turno como una línea plegada, «Razonamiento ▸»; desplegada, el
  texto entero sin Markdown (sus saltos de línea), dentro del scroll del chat (sin uno propio), y
  «Copiar». Un bloque vacío o que solo trae su firma no saca línea. Entre llamadas
  de una tanda va dentro de su fila plegada, en su orden, sin partirla; antes de la primera o después
  de la última, en su propia línea, y el coste del turno sigue en el pie de la última respuesta
  aunque detrás venga razonamiento. Desplegado sigue abierto si la tanda lo recoge al llegar otra
  orden. En una sesión constructora quita los bloques del formulario, como en sus respuestas.
- **Buscar en el chat y mapa de la conversación** (`web/src/components/chat/`: `ChatFind`,
  `ChatMap`, `find-text.ts`, `map-marks.ts`, `find-dom.ts`): solo en el chat de una sesión (también
  la de fuera de Battuta), no en el de una prueba ni en Actividad; igual con cualquier asistente,
  sobre lo que Battuta pinta. ⌘F/Ctrl+F con el chat a la vista (no con el foco en el editor o el
  terminal, que tienen el suyo, ni con un menú o un diálogo encima) o la lupa de la cabecera (en la
  de fuera, que ya lleva «Seguir en Battuta», una entrada de su «···») abren la barra (`role="search"`). La búsqueda va sobre los datos del chat, no sobre lo dibujado: las
  filas de `rows()` con el texto que enseñan (`norm()`, sin acentos ni mayúsculas), lo plegado
  incluido (razonamiento; de una orden, su línea, la orden entera si el título la acorta y su
  resultado hasta lo que se despliega, o su entrada si aún no tiene) y las páginas anteriores a las
  150 filas que se dibujan; deja de contar en 5000 («de más de 5000»). Empieza por la primera
  coincidencia desde lo que se ve (o la última); al saltar, enseña la página que hace falta,
  despliega la fila y su tanda, y centra la coincidencia. Pinta con la API de resaltado de CSS
  (`CSS.highlights`, sin tocar el DOM de Preact); un navegador sin ella cuenta y salta igual, sin
  pintar. Una coincidencia que cruza dos trozos de texto con formato distinto no se pinta. Esc
  cierra solo la barra (no para el turno) y devuelve el foco. **El mapa**, a la derecha del chat en
  el escritorio (por debajo de 900 px no sale): una marca por fila de la persona, de respuesta, de
  tarjeta (propuestas, preguntas, ficheros enseñados, mensajes de otra sesión) y de error (turno
  fallido o cortado, aviso de error o de límite), en su sitio de la conversación, el tramo a la vista
  y las filas con coincidencias. El puntero resalta la marca más cercana y enseña su mensaje en una
  tarjeta al lado del mapa: quién habla (y cuándo, si es de la persona) y hasta seis líneas del texto,
  sin las marcas de Markdown; ocupa hasta `--s-dialog-w` o lo que deje el chat, y nunca se sale de él.
  Donde las marcas van tan juntas que no se puede apuntar a una, gana el mensaje de la persona que
  haya a 3 px. El clic salta al
  mensaje de la tarjeta abierta (no al que haya bajo el puntero, que puede ser el de al lado) y quita
  la tarjeta, también si el mensaje aún no estaba dibujado y con la sesión trabajando: el chat dibuja
  desde una primera fila fija, y solo quita las más antiguas, por páginas, mientras se lee el final.
  Con más de 150 marcas, las de respuesta van más tenues para que se distingan las demás. Esc cierra la tarjeta esté donde esté el foco, sin
  parar el turno. Con el teclado es un `slider` con las flechas, Inicio, Fin, Re Pág y Av Pág, y la
  misma tarjeta. El texto se lee al enseñarlo, no por cada marca: un chat tiene miles. Con
  menos de dos marcas no sale.
- **El menú de «/»** (`src/core/launch-commands.ts`, `CommandMenu`): una sola lista para la caja de una
  sesión abierta y la de «Nueva sesión», de lo que Battuta ya sabe, así que está también con la sesión
  dormida (tras un reinicio no arranca hasta su primer mensaje):
  - **Recetas** y **Skills**: lo que la sesión recibe de Skills como `/battuta:<nombre>` (con el
    módulo encendido y su paquete ni bloqueado ni roto) y, para el asistente que los lee, `~/.claude`
    y el `.claude` del proyecto (skills y comandos de los dos). Solo lo encendido y que el motor
    aceptaría; los agentes no se llaman con «/».
  - **Órdenes del asistente**: las suyas, de su traductor (`src/engine/claude-commands.ts`, las de
    OpenCode en `src/engine/acp/opencode.ts`), con su frase como texto de la página, en el idioma de la
    persona. OpenCode no lee las carpetas de Claude Code.
  - Con el proceso vivo, lo que dice solo completa la lista: un nombre que ya está no se repite; uno
    `battuta:` es una skill y cualquier otro, del asistente. La caja de «Nueva sesión» pide la lista
    del asistente elegido.
  - Arriba, una línea de ayuda; cada grupo es un `role="group"` con su título. Cada línea es una sola
    línea, también en el móvil, y nunca crece: el nombre y a su lado la descripción en gris, cortada con
    «…»; entera en el nombre accesible y al pasar el ratón. Nada más por línea: el grupo dice el tipo.
  - Cada línea enseña la orden tal como se escribe (`/battuta:kit-meeting-minutes`, `/compact`); el
    título legible de una receta («Acta de una reunión», el de los botones de Recetas) solo sirve para
    encontrarla.
  - El filtro busca en el título, el nombre sin `battuta:` y la descripción (la de una orden de serie,
    en el idioma de la persona), sin distinguir mayúsculas ni acentos: «/reunion» encuentra «Acta de
    una reunión» y nunca hace falta escribir «battuta:». En cada grupo, primero lo que empieza así.
  - Sin filtro, como mucho 5 líneas por grupo y una línea «N más · escribe para filtrar», que se elige
    como las demás y despliega el grupo; con filtro, todo lo que coincide.
  - Se abre hacia el lado de su caja con más sitio en la pantalla (en «Nueva sesión», hacia abajo; en
    la sesión, hacia arriba), sin pasar de ese sitio. ↑/↓ recorren todas las líneas en el orden en que se ven, la caja dice cuál está
    marcada (`aria-activedescendant`) y escribir filtra como antes. Igual para todos; sin
    rutinas, que no se lanzan desde el chat.
- **La cabecera de la sesión** (`SessionHead`, la misma para una sesión de Battuta, una de fuera y
  la que aún carga, en ordenador, servidor y móvil): siempre dos líneas. La primera dice quién es y
  qué pasa: la vuelta, «proyecto /» y el **nombre** (la mayor parte de la línea; uno de 12 caracteres
  o menos no se corta nunca, uno largo conserva siempre unos 12 y se corta con «…», entero en su
  tooltip; el título entero lleva «proyecto / nombre» como tooltip; se renombra en el sitio), sus
  marcas de automatización, el estado al lado del nombre y el control remoto; a la derecha, la acción
  principal si la hay («Parar», «Seguir en Battuta»; «Retomar» está en la franja de encima del chat, y
  aquí solo si la sesión no llegó a arrancar), la lupa (en el móvil, en «···»), ⓘ y «···». La segunda, baja y en gris:
  a la izquierda el asistente · modelo · dónde, «responde a …» y la rutina; a la derecha las pestañas
  y la pastilla de git. Sin pestañas (el lienzo al lado las lleva) la segunda línea tiene solo el
  contexto. **Cede** primero la meta, luego «responde a …» (entero en su tooltip); en la primera
  línea, primero el proyecto, luego el estado (hasta su punto y unas letras) y el nombre lo último.
  Sigue **su propio ancho**, no el
  de la pantalla (`container-type` en la cabecera y un `ResizeObserver` en su segunda línea,
  `useHeadFit`): igual con o sin la lista y el lienzo al lado y en una ventana partida. Cuando ni así
  cabe, la pastilla de git pasa al «···» y después las pestañas se pliegan en un botón con el icono
  del panel abierto y «▾», que abre un menú con todos (el abierto marcado, `menuitemradio`; flechas,
  Inicio y Fin, Intro, Esc). Lo plegado se sigue dibujando oculto e inerte (fuera del foco y de la
  trampa de un diálogo) para medirlo y volver en cuanto cabe. Al cambiar, la capa de git y el menú
  plegado que estuvieran abiertos se cierran, y un foco que estaba en lo que se esconde pasa a lo que
  lo sustituye: de una pestaña al botón plegado, del menú plegado a la pestaña activa, de git a
  «···». Con la cabecera estrecha (560 px o menos), «‹ origen» deja su sitio a la flecha y el proyecto
  se va para dejárselo al nombre; ahí un nombre largo baja a sus 12 caracteres antes de que se corte el
  estado, que ocupa 12em como mucho (en el móvil, lo que pide se dice solo: «Pide permiso»); nunca queda una astilla de proyecto que pulsar (24 px como mínimo). El foco recorre la primera
  línea y luego la segunda, de izquierda a derecha.
- **Las pestañas de la sesión** (`WorkTabs`): las herramientas (Ficheros, Terminal, Versiones,
  Automatizar e Instrucciones) están siempre, cada una con su módulo; las de resultados (Entregables,
  Historial y Actividad) salen solo cuando tienen algo: un entregable de la sesión, una versión de su
  carpeta (o la línea que dice por qué no se guardan, sin git) y un turno o una respuesta (también
  tras un reinicio, por la hora del último turno). Mientras su lista no ha llegado cuentan como
  presentes, y la que está abierta se queda mientras esté abierta, con su estado vacío: una dirección
  directa o un entregable borrado nunca cierran el lienzo. Las versiones se vuelven a mirar con cada
  cambio de la sesión hasta que hay alguna. Con el lienzo de trabajo abierto en un ordenador, el
  menú lateral se pliega (menú, lista, lienzo y chat serían cuatro columnas) y vuelve a lo guardado
  al cerrarlo, sin escribir en `ui.json`; su botón, mientras tanto, lo despliega solo para ese lienzo.
- **Menús «···»:** cada opción en una línea, sin textos de explicación al lado ni debajo. Lo que haga
  falta aclarar (por qué está apagada, qué gasta) es su tooltip y su descripción para el lector de
  pantalla, o va en la confirmación. Una opción apagada lleva `aria-disabled`: se alcanza con las
  flechas, dice por qué y, pulsada, no hace nada salvo decir su motivo en un aviso breve (el móvil no
  tiene tooltips al tacto). Con un menú abierto solo hablan los tooltips de sus propias opciones, al
  lado del menú. La regla está en el sistema de diseño (`#/design`). Un menú en grupos abre cada uno
  con una línea y su título (`ds-menu-heading`, `MenuEntry.heading`): sus opciones van en un
  `role="group"` con `aria-labelledby` a ese título (`MenuGroup`, `menuRuns`), así un lector de
  pantalla dice el grupo al entrar y no lee el título dos veces. El de una sesión abierta
  (`sessionMenuItems`): «Para luego» y «Listo» si está «para ver»; **Esta sesión** (Renombrar, Fijar
  arriba, Programar un mensaje, «Buscar en el chat» en el móvil, Instrucciones en un worktree),
  **Trabajar con otras** (su coordinadora; «Que responda a otra sesión» solo con `coordinatorsFor` no
  vacío; Coordinar solo con `coordinatedFor` no vacío; el interruptor de ayudantes; Convertir en
  tarea), **Automatizar** y **Llevar a otro sitio** (control remoto con `can(s, 'remoteControl')`; IDE o
  terminal con su módulo), todos a la vista. El pie
  (`MenuEntry.foot`, `.menu-foot`) no se desplaza: en una ventana baja solo se desplaza lo de encima.
  En él, Cerrar, Archivar y Borrar dicen debajo lo que hacen de verdad, con ratón y en una pantalla
  táctil («Se puede retomar. A los 7 días pasa a Archivadas.», «Se cierra y pasa ya a Archivadas; se
  puede retomar.», «A la papelera de Battuta 7 días; después se pierde.»; abierta, «Borrar…» está
  apagado y dice «Primero ciérrala o archívala.»): es `MenuEntry.note`, en lugar del tooltip y oculto
  al lector, que lo oye como descripción. Archivar y Borrar de una sesión de fuera, igual.
  Un grupo sin nada que ofrecer no sale.
- **Encima del chat** (`SessionPane`): solo franjas que piden algo o explican un bloqueo (un turno que
  falló o que su coordinadora no recogió, abierta también fuera, respuesta cortada, acabando fuera,
  tope de mensajes, esperando sitio, guardada en Para luego). Un turno que acabó bien (`setAsideOnLeave`)
  no pone ninguna: «Para luego» y «Listo» están en «···». La oferta de git está en la página del proyecto, y las
  skills de Battuta que no se cargaron las dicen Estado y Recetas (`library.bridge.broken`, una
  línea): el puente (`library-bridge.ts`) ya no escribe un aviso en el chat de cada sesión.
- **Detalles de la sesión:** el botón «Detalles» (ⓘ, distinto del icono de Actividad) de la cabecera
  del chat abre un panel de 320 px a la
  derecha (`DetailsDrawer`), también para una sesión de fuera. Bloques tranquilos, cada uno con su
  título pequeño y, a la derecha, su enlace:
  - **Uso:** el contexto con su barra; las columnas de tokens de sus últimos 30 turnos
    (`TokenColumns`, la misma pieza que Uso, con la leyenda que enciende y apaga cada parte); el
    último turno; el coste acumulado (el del plan, si va por plan); y, solo con Control de versiones
    y si escribió algo, las líneas cambiadas (+/−, las mismas que dice el chat; nunca un «+0 −0»).
    «Detalle ›» lleva a Uso. Una sesión de fuera dice que su detalle no se conoce.
  - **Asistente y modelo**, y la copia en la que trabaja si no es la principal.
  - **Árbol de sesión:** su coordinadora, ella misma marcada, las que le responden y sus hermanas;
    cada una abre su sesión. Con tope de coordinadora, cuántos mensajes lleva de cuántos.
  - **Subagentes**, si los tiene: los que trabajan primero, luego los terminados y los que fallaron.
  - **Programado**, si hay algo: sus mensajes programados, que se cancelan desde aquí (y se cambian
    en Automatizar › Rutinas, con Rutinas encendido), y sus tareas programadas.
  - **En segundo plano:** sus tareas, con su tiempo y un botón para pararla.

  Sus entregables no se listan aquí: están en la pestaña de documento de la sesión.
- **La caja y la cola:** lo que se escribe mientras la sesión trabaja; se envía ahora o al acabar;
  «Programar un mensaje». Justo encima de la caja, una sola línea (`SessionStatus`): a la izquierda
  lo que pasa ahora, con su punto que late y su reloj («Trabajando: … · 1:23», «Arrancando…», «En
  cola: sigue a las …» con el límite del plan; «Parada…» sin latir si hay mensajes retenidos
  tras parar); a la derecha, «N esperan al acabar ▾» (`PillToggle`). El resumen de la sesión trae el
  id de la llamada que corre (`activity.id`); mientras su fila se ve en el chat (la mitad o más de su
  línea de cabecera, medida al momento y luego con un `IntersectionObserver`), la línea no repite su
  descripción: «Trabajando · 4:55». Fuera de la vista, o pensando sin orden, la mantiene. Es un
  botón todo el turno (el foco no se pierde cuando la orden acaba), activo solo mientras corre una
  orden: lleva el chat a su fila (dentro de su fila plegada si va en una tanda, que se abre) y la
  despliega. Su nombre no incluye el reloj. La cola va plegada desde el
  primer mensaje y se abre al final del chat, justo encima de la caja (`QueueList`, dentro del scroll
  del chat: en una sesión solo hace scroll el chat, y el chat nunca encoge por ella): cada mensaje en
  una línea cortada con «…» (su botón, o pulsar el texto, lo enseña entero y otra vez lo pliega), los
  tres primeros y «Ver los N» para el resto (que lleva el foco al primero que trae); cada mensaje conserva lo suyo: «Editar» (lo retira y lo deja en la caja; no en los
  de otra sesión ni en los de Battuta), ✕, y en los retenidos su motivo, «Enviar ahora» y
  «Descartar». Con retenidos la pastilla va en color de atención («N retenidos esperan» si lo están
  todos) y al lado dice cuántos y por qué (el límite con su hora, el tope). Vaciada, la lista se
  pliega; si el foco estaba en el mensaje que se va, pasa a la línea o, sin ninguno, a la caja. Sin
  nada que decir, la línea no sale. Con poco ancho, la cola baja a otra línea y en el móvil los
  textos saltan de línea en vez de cortarse.
- **Resumir la conversación al llegar a…** (`src/core/context-limit/`, la lista en
  `src/shared/context-limit.ts`): un ajuste por persona, `defaults.contextLimit` en su
  `settings.json`: sin límite (`null` o ausente, de serie: todo como antes), 128K, 256K o 500K. Un valor
  que esta versión no conoce se lee como sin límite y nunca rompe el fichero; `POST /api/defaults` lo
  guarda y lo quita con `null`. Se lee al acabar cada turno: un cambio vale desde el siguiente.
  - **A quién se aplica:** a las sesiones de un asistente con la capacidad `contextLimit`, que tienen
    los que miden el contexto (`contextUsage`) y tienen una orden para resumir (`summarise` en su ficha
    de `AssistantCommands`, la orden sin su barra; hoy `compact` en Claude Code y en OpenCode). Battuta
    decide por la capacidad, nunca por el nombre del asistente. Igual para todas: coordinadoras,
    ayudantes, constructoras y rutinas.
  - **Cuándo:** al acabar un turno real que fue bien (no fallado, parado, denegado, rechazado ni
    relevado), con la sesión libre: abierta y solo de Battuta, con su proceso vivo, sin nada en camino
    ni pendiente, sin cierre, relevo ni cambio de proveedor esperando, con Battuta abierta a trabajo
    nuevo y fuera del límite del plan. Entonces Battuta mide el contexto (como mucho 10 s) y, si es
    `usado ≥ 80 % del tamaño` (500K → 400K), sea cual sea la ventana del modelo, manda la orden de
    resumir. Un modelo que no da medida (`null`) lo dice una vez por sesión viva en el chat («No se
    puede medir el contexto de esta sesión; el tamaño máximo no se aplica»); una medida que falla o
    no llega a tiempo no dice nada y no resume ese turno.
  - **Lo que espera:** desde el final del turno real hasta el final del resumen, medida incluida, la
    sesión lleva una marca en memoria (`contextHold`): la cola no sale (`flushAfter`), un «Enviar
    ahora» se encola «Al acabar», «Enviar ahora» sobre uno de la cola lo deja en su sitio sin
    retener, y lo programado, la respuesta de una ayudante o el «Seguir» de un reinicio, que pasan por esa
    cola, esperan igual. Al acabar el resumen (bien, mal o parado), o si la medida no lleva a resumir,
    sale todo en su orden, como tras cualquier turno; nunca junto a la orden de resumir. Si el proceso
    se cierra, la marca se va con él.
  - **El turno de resumen:** la orden va directa al proceso, sin pasar por la cola ni salir en el
    chat. La sesión se ve trabajando, como en cualquier turno. Su resultado no es una respuesta: no
    cambia el último texto, «Para ver» (`lastTurnAt`), la fecha de la sesión ni «último turno bien/mal»,
    no se manda a la coordinadora ni gasta su tope, y no da «Te toca», «Ha fallado» ni notificación. Su
    gasto sí cuenta en Uso. En el chat solo se ve el aviso «Battuta resumió la conversación al llegar al
    80 % del tamaño máximo (tenía N tokens)» (`compact` con `by: 'battuta'`), que sale del evento
    `compact` del motor; el eco de la orden y la fila de su turno no salen. Si el asistente resume por
    su cuenta, el aviso es «La conversación se resumió sola al llegar al tamaño máximo (tenía N
    tokens)» (`auto: true`, también con OpenCode cuando su `opencode/compaction` trae `reason: 'auto'` o `'overflow'`);
    si no consta quién lo pidió, «Conversación resumida para seguir (tenía N tokens)». En Claude Code
    el motor deja fuera además el texto del resumen y su «Compacted», en vivo y al releer la
    transcripción, y al releerla también la línea «/compact», la pidiera Battuta o la persona. Su
    transcripción solo guarda si el resumen fue manual o automático, no quién lo pidió: al releerla,
    un resumen manual se ve con el aviso neutro.
  - **Después:** «Parar» lo para y la cola queda retenida, como tras un turno parado. Si falla, el
    chat lo dice («No se pudo resumir la conversación; sigue como estaba») y no se reintenta. Si va
    bien, se mide otra vez: solo si llega un número distinto del de antes y sigue en el 80 % o más, el
    chat lo dice («…sigue por encima del 80 % del tamaño máximo…»). Una medida igual a la de antes (un
    asistente que aún no ha vuelto a medir) o `null` no dicen nada. Nunca hay dos resúmenes seguidos:
    como mucho uno por turno real.
  - **Reinicios:** la marca vive en memoria y el resumen no cuenta como turno en curso (`inFlight`):
    si Battuta reinicia a mitad, al volver no se reintenta ni sale como «Parada»; se mide de
    nuevo al acabar el siguiente turno.
- **Mensajes en camino:** cada mensaje sale hacia Claude Code con un uuid, el mismo que su
  burbuja (`local-<uuid>`). Claude Code junta en un turno los mensajes que esperan en su cola y los
  repite una sola vez, con los textos unidos por un salto de línea y el uuid del último (a veces
  repite antes el primero solo): Battuta da por entregados el del uuid y los anteriores cuyos textos
  cierran el texto unido, en orden, saltándose los de otra sesión que no estén en él; sin uuid que
  coincida, lo mismo desde el último en camino, o el del mismo texto, como antes. Ninguno se queda
  en «Enviando…» ni sale una burbuja con los dos. Los demás que seguían en camino se marcan como
  recogidos. Mientras un mensaje de la persona está en camino y no se ha recogido, su burbuja ofrece
  «Cancelar» y «Editar»: Battuta lo retira (de su propia entrada si el proceso no lo ha leído; si
  no, con `cancel_async_message` de Claude Code, que el objeto `Query` del SDK tiene aunque su tipo
  público aún no lo nombre; una prueba falla si el SDK lo pierde) y la burbuja desaparece; no llega
  al transcript, así que tampoco vuelve tras un reinicio. Retirarlo a tiempo no corta el turno.
  «Editar» lo retira y, solo si se retiró, deja su texto en la caja, detrás de lo que hubiera. Si la
  sesión ya lo recogió, lo dice («para frenarla, usa Parar») y la burbuja deja de ofrecerlo. Nunca
  se ofrece en un mensaje de otra sesión ni en uno de Battuta. En la cola de Battuta («Al acabar»,
  retenidos), los mensajes de la persona ofrecen también «Editar». Lo puede hacer quien puede
  escribir en la sesión: el núcleo no sabe quién escribió cada mensaje. Tras un reinicio, dos
  mensajes que Claude Code juntó se ven como un solo mensaje, como los guarda su transcript.
- **Propuestas pendientes:** mientras la sesión tenga propuestas sin responder (de sesión, de
  rutina o de skill, de los módulos encendidos), una línea encima de la caja dice «1 propuesta
  espera tu respuesta» / «N propuestas esperan tu respuesta». Al pulsarla, el chat va a la tarjeta
  más antigua (carga lo anterior si hace falta), le da el foco y la resalta un momento; la decisión
  se toma en la tarjeta, que no se duplica. Se calcula con las listas de Battuta: desaparece al
  lanzar, descartar o caducar, y nunca cuenta una tarjeta que ya no se puede responder; mientras
  una lista no se ha leído, cuenta las tarjetas que el chat enseña esperando, como hacen ellas. Una
  propuesta de sesión cuya coordinadora está cerrada sigue contando: no se lanza, pero se descarta.
  Con Skills apagado, la tarjeta de skill lo dice y no tiene botones. Todas sobreviven a un
  reinicio: las de rutina en `routines.json`, las demás en `proposals.json`.
- **Propuestas guardadas:** cada cambio de las listas de propuestas de sesión, de skill y de
  receta se escribe en `proposals.json` (sección 4). Al arrancar, tras leer las sesiones, cada una
  vuelve con su id, su sesión y su fecha, por la misma comprobación que pasó al proponerse: una de
  sesión, la de `propose_session`; una de skill o receta, la de Skills, que vuelve a calcular
  si la skill existe y su «antes», así que la tarjeta enseña el cambio sobre la skill tal como está
  ahora. No vuelven las de más de 7 días (la caducidad solo se mira al arrancar; mientras Battuta
  sigue, no caducan), las de una sesión que ya no existe, las que ya no pasan la comprobación ni un id
  repetido; el registro dice cuántas, sin su texto, y su tarjeta sale como perdida. Borrar una sesión
  se lleva también sus propuestas de skill y de receta. «Lanzar» saca la propuesta del fichero y
  espera a que esa escritura acabe antes de crear nada: si no se puede escribir, responde 500
  `store-failed`, no lanza nada y la propuesta sigue esperando, en memoria y en el fichero. Aceptar
  una recuperada pasa por las mismas comprobaciones que antes del reinicio y rechaza sin crear nada:
  un modelo que nadie sirve (OpenCode sin configurar, un proveedor sin su clave) 409, una carpeta
  borrada o prohibida 400, la sesión que propuso cerrada 409, otra persona 404 (con una extensión de
  varias personas, las listas también le dan 404), y una skill o receta con su módulo apagado
  `module_disabled`. Battuta espera a la última escritura antes de cerrarse.
- **Propuestas que ya no valen:** una propuesta de rutina se compara con las rutinas al leer la lista, que
  cambian en marcha; una de skill o receta usa el «antes» guardado al proponerla, que se vuelve a
  calcular al proponerla otra vez y al volver de un reinicio, no con cada cambio que ocurra mientras
  Battuta sigue. Una de
  crear una rutina igual a una que ya está en el mismo proyecto —mismo nombre, o misma orden y
  horario— dice, en la marca de la tarjeta del chat, «Ya tienes una con ese nombre» o «Ya tienes una que
  hace lo mismo» (`routineStaleness` da también cuál, `existing: { id, by: 'name' | 'work' }`; en Te
  toca, la fila y la ficha dicen «Ya tienes una rutina con ese nombre» o «que hace lo mismo»: «ábrela
  para compararla», y la ficha la abre con «Abrir la rutina»); una de cambiar una rutina, una skill o una receta cuyos cambios ya están aplicados
  dice «Ya aplicada», y si solo lo están en parte, «Ya está aplicado en parte» con lo que falta.
  «Descartar» pasa a ser la acción principal y «Crear», «Aplicar» o «Guardar igualmente» queda
  aparte. Te toca descarta de una vez las de su proyecto (o todas) con «Descartar las
  propuestas que ya no valen (n)», que solo toca propuestas; cada persona ve y descarta solo las suyas. Nada se descarta solo, y la
  comparación no se guarda: sale del borrador y de la rutina o la pieza tal como están ahora, también
  al volver de un reinicio (una skill o receta vuelve con su «antes» recalculado).
- **Propuestas tras un reinicio:** cada herramienta `propose_*` responde con una marca fija,
  `[proposal:<id>]`, y Battuta apunta en el registro de la sesión cómo acabó cada propuesta (su id y
  «lanzada», «guardada», «creada» o «descartada»; nunca su texto, como mucho 50, y se borra con la
  sesión). Cuando el chat se lee otra vez del transcript, cada llamada que salió bien se enseña
  como su tarjeta y no en bruto. La tarjeta dice cómo acabó si Battuta lo sabe; tiene sus botones si
  la propuesta sigue en Battuta y es de esa misma sesión (no antes de leer la lista), y si no, dice
  «Se perdió sin respuesta» (de una versión que aún no guardaba propuestas, caducada, de un fichero roto o que ya no
  pasa la comprobación); una que la sesión volvió a proponer después con
  el mismo nombre dice solo «Ya no espera». La marca solo se lee de la respuesta de una herramienta
  `propose_*` de Battuta, y una propuesta rechazada responde como error y se queda como llamada.
  Una llamada de una versión anterior, sin marca, sale como «Ya no espera», sin botones; la de una
  rutina se queda como estaba, porque su propuesta puede seguir esperando al final del chat. En las
  perdidas de sesión, de skill y de receta, «Pedir de nuevo» manda a la sesión un mensaje que
  nombra, una vez cada una, las que se perdieron desde la última vez que se pidió (sin las que ya
  nombró el mensaje que la retomó tras el reinicio), y le pide que las
  proponga otra vez si siguen haciendo falta y no se hicieron ya. No sale mientras la sesión
  trabaja, si no está abierta ni si el módulo está apagado; se pulsa una vez. Junto al botón se lee
  que cuesta un turno y, si la sesión no tiene proceso, que al arrancarla relee todo su contexto.
- **Asistente, modelo, esfuerzo y permisos de una sesión propuesta:** `propose_session` acepta un
  `model` opcional (`claude/<modelo>` o `<proveedor>/<modelo>`, o un nombre suelto como `deepseek`),
  con su motivo en `why`, y un `assistant` opcional (`claude-code` u `opencode`); un texto con otros
  caracteres o de más de 160 se rechaza como error y no se enseña. Un nombre suelto se busca primero
  en los favoritos y los defectos y, solo si no aparece, en el catálogo en caché de los proveedores
  activos; si hay empate, la tarjeta enseña los candidatos y no elige ninguno, y nunca cambia a
  escondidas a una variante distinta de la de los favoritos. `find_model` hace la misma consulta para
  cualquier asistente y dice de dónde sale cada candidato. Acepta también un `permissionMode` sugerido
  (`default`, `acceptEdits`, `plan`, `bypassPermissions`, `auto`): una sesión que no está en «Saltarse
  los permisos» no puede sugerirlo (la misma regla que `bypass-limit` de `create_session`), y la tool
  lo rechaza con el motivo, sin tarjeta; se guarda con la propuesta y vuelve tras reiniciar. La
  tarjeta lleva los menús de asistente, modelo, esfuerzo, permisos y sitio; el asistente empieza con el
  sugerido, o con el que sirve el modelo sugerido, o con el de la sesión que propone, y se puede
  cambiar. Al cambiarlo se filtran los modelos y se reinician modelo y esfuerzo. El modelo viene
  elegido con la sugerencia si ese asistente la sirve y es del mismo proveedor que su defecto; uno de
  otro proveedor (cambia quién cobra) sale marcado «Sugerido», pero la persona lo elige a propósito;
  uno que no existe, de un proveedor sin configurar o cuyo proveedor no respondió, no se ofrece y la
  tarjeta lo explica. El esfuerzo por defecto es el de ese asistente y se recorta a lo que el modelo
  acepta; el esfuerzo elegido en la tarjeta va con el lanzamiento. Los permisos son los cinco modos de
  siempre, con el sugerido elegido (y una línea que lo dice) o, sin sugerencia, el de por defecto de
  la persona; `plan` solo se ofrece si el motor lo tiene. Si sugiere «Saltarse los permisos» y Ajustes
  no lo permite, la tarjeta empieza con el modo por defecto de la persona y lo dice en una línea con
  `role="status"`; si Ajustes lo permite después, lo trae. Lo que la persona elige es lo que va al
  lanzar, y la ruta sigue rechazando «Saltarse los permisos» con 409 `bypass-off` si Ajustes no lo
  permite. Una página anterior que no conoce el campo lo ignora y lanza con el modo por defecto. El sitio
  es automático (main si está libre; si no, worktree nuevo), main, worktree nuevo o un worktree que ya
  existe y Battuta valida contra la lista del proyecto. «Lanzar» desde Te
  toca usa el modelo, el esfuerzo y los permisos por defecto del asistente de la propuesta, y su fila dice qué
  sugiere la sesión si es otro. La ruta de lanzar
  comprueba en el servidor que el modelo existe para esa persona (su modelo por defecto, uno de
  Claude en el catálogo que dio la última sesión, o uno que liste un proveedor configurado) y si no
  responde 409 `model-unavailable`. Battuta no tiene precios de lista de los modelos, así que no
  compara cuál es más caro. Una tarjeta dibujada otra vez del transcript enseña el modelo sugerido
  solo para leer.
- **La coordinación de una sesión:** por sesión hay un interruptor, «Puede crear sus ayudantes y contestar por ellas», apagado de serie; Ajustes › Avanzado › Sesiones coordinadoras puede hacer que las sesiones que cree la persona
  a partir de ese momento nazcan con él encendido, sin que lo herede una ayudante. Encendido, la
  coordinadora crea ayudantes sin tarjeta con `create_session` (nivel, modelo, asistente y esfuerzo como
  en la tarjeta; permisos por defecto de la persona, nunca «Pregunta antes»; sitio automático, main,
  worktree nuevo o uno existente, y si ya no está, automático con aviso), y contesta permisos,
  preguntas y planes de las que creó con `answer_ask`, incluido «Permitir siempre», que queda en
  `permissions.json` atribuido a ella y se revoca en Ajustes › Permisos. También cierra y archiva a sus
  ayudantes directas con `close_session` y `archive_session`, solo con la coordinación encendida: cerrar corta el
  turno y termina el proceso; archivar hace lo mismo y además las saca de las listas. En los dos se
  aplica la regla de worktrees de la persona como al cerrar desde la página: un worktree con cambios sin
  guardar o commits sin fusionar con main se conserva, y la respuesta dice por qué, sin rutas. Cada
  cierre o archivo se guarda acotado en `team.json` y sale en Actividad como un evento propio, «cerrada
  por X» o «archivada por X», con el motivo del worktree si se conservó. Lo que la coordinadora
  lee de un permiso antes de contestar (el aviso y la lista de `answer_ask`) es la orden entera o, si no
  es de terminal, la herramienta y todos sus campos con algo dentro (`src/shared/ask-fields.ts`, el mismo
  criterio que las tarjetas), el fichero o la dirección primero: hasta 20.000 caracteres, con las rutas y
  los dominios a la vista, las claves y los correos tapados y los caracteres que no se ven marcados. Si
  se corta, si algo va tapado o si el asistente no dice la orden, se le dice, y lo que el asistente
  explica sale como sus palabras. El servidor no deja contestar
  por una sesión que no creó, ni cerrar o archivar una que no sea ayudante directa, ni poner a una ayudante en
  bypass si la coordinadora no lo está. Cada respuesta se guarda acotada en `team.json` (id, tipo,
  descripción de hasta 500 caracteres, opción, quién, bypass y hora) y sale en Actividad como un evento
  propio, «contestado por X», con filtro por quién contestó; el chat de la ayudante lo enseña como un mensaje
  entre sesiones. `GET /api/team` marca con `events: true` cada sesión que tiene alguno de estos
  eventos (siempre la ayudante, nunca la coordinadora), y la página mantiene Actividad en ella aunque
  no haya herramientas de desarrollo. Al guardar una respuesta, un cierre o un archivo, el equipo publica
  `team` con su vista: un cierre la escribe cuando ya corrió la regla de worktrees, más tarde que la relectura
  que la página hace 250 ms después del evento `session`, y la pestaña sale igual. Los frenos, en Ajustes ›
  Avanzado › Sesiones coordinadoras: 5 ayudantes activas por coordinadora, 10 activas a la vez por persona (hasta 20),
  «Ayudantes de ayudantes: no» (`depth` 2; «sí» es 3: una ayudante puede crear las suyas) y 30 mensajes entre coordinadora y ayudantes (hasta 100; una respuesta
  de permiso no cuenta). Activa es la que tiene proceso vivo, turno en marcha, petición pendiente o
  mensaje en cola; una dormida, parada o cerrada sin nada pendiente no cuenta. Despertar una dormida
  no se bloquea: vuelve a contar y, si con eso se pasa del tope, solo se impide crear otra. Una petición de una ayudante avisa a su coordinadora y ese aviso sí cuenta; si la
  coordinadora está cerrada, fuera, sin coordinación o en el tope, no se contesta y la petición queda en Te
  toca. «Parar la coordinación», en la lista de sesiones y en la tarjeta, apaga el interruptor e interrumpe el
  turno de sus ayudantes abiertas, sin cerrarlas. Un reinicio no rehace nada a ciegas: el interruptor y
  las ayudantes siguen en `team.json` y en `sessions.json`, la coordinadora retoma su coordinación y lo que
  quedó sin contestar va a Te toca.

- **El asistente de una sesión propuesta:** la tarjeta empieza con el asistente que sugiere la
  propuesta, o con el que sirve el modelo que sugiere, o con el de la sesión que la propone, nunca con
  el de por defecto del momento; la ruta de lanzar admite `assistant` y, si no llega, usa el de quien
  propone. Si el asistente sugerido no está listo, la tarjeta lo dice y deja elegir otro. Con otro
  asistente que Claude Code, la tarjeta enseña sus modelos (con OpenCode, la entrada «lo elige
  OpenCode» y los nombres de sus modelos gratuitos); si no tiene un modelo por defecto, empieza sin
  modelo, así que lo elige el asistente. La sugerencia de modelo de la sesión se ofrece si ese
  asistente la sirve; el modelo por defecto y el ultracode de Claude Code no. El «Dónde» es el mismo
  (automático, main o un worktree nuevo que crea Battuta); con un modelo suyo, lleva el esfuerzo por
  defecto. «Lanzar» desde Te toca hace lo mismo. El servidor rechaza con otro asistente ultracode (400
  `not-for-assistant`) y un modelo que ese asistente no sirve, como uno de Claude que mande una página
  anterior (409 `assistant-model`); la tarjeta lo dice con palabras, y también si ese asistente está
  apagado (409 `assistant-unavailable`).
- **Mensajes de otra sesión:** el encargo de una sesión propuesta, las instrucciones de su
  coordinadora y las respuestas que una sesión ayudante le reenvía se ven con formato, con el mismo
  visor y la misma limpieza de HTML que las respuestas del motor, en una tarjeta propia
  (`PeerMessage`): el color «entre sesiones» del sistema de diseño (`--brand-peer` en cada estilo, en
  claro y oscuro, y `--s-peer`, `--s-peer-soft`, `--s-peer-border`; distinto del acento de la IA, con
  contraste AA del texto y de la franja), una franja a la izquierda y un fondo suave, la cabecera
  «⇄ De «X» · 14:32» (la hora, si se sabe: la del servidor al llegar, la del transcript al leerlo
  otra vez) y, si es largo (más de tres líneas o 280 caracteres), plegado a sus primeras líneas con
  «Ver todo» para leerlo entero y «Plegar» para volver. Igual en las dos direcciones (lo que recibe
  una ayudante de su coordinadora y lo que recibe la coordinadora); los programados y los avisos
  automáticos siguen como estaban. Lo que escribe la persona se ve tal cual. Claude Code los guarda todos como de la persona, así que
  Battuta apunta en el registro de la sesión que los recibe un resumen (hash) de cada uno y el
  nombre de la sesión que lo mandó (nunca su texto, como mucho 500, el más nuevo al final); el chat
  leído otra vez del transcript los reconoce por él, cada resumen una sola vez y en orden. Sin
  resumen se reconocen también la respuesta reenviada de una ayudante, por sus palabras fijas, y el
  primer mensaje de una sesión lanzada desde una propuesta antes de este cambio, por cómo acabó esa
  propuesta (solo si el transcript se leyó entero; las sesiones nuevas llevan en su registro que ya
  tienen resúmenes, y en ellas cuenta solo el suyo). Las
  instrucciones de una coordinadora anteriores a este cambio siguen viéndose como de la persona.
- **Permisos, preguntas y plan:** la tarjeta de «Te toca» con sus opciones, «Permitir siempre» y
  «Aceptar ediciones en esta sesión».
  - **Un cambio fuera de la carpeta de la sesión** (editar, crear, borrar o mover un fichero, con
    los enlaces y `..` resueltos) se sigue pidiendo como siempre, o pasa sin tarjeta en «Saltarse los
    permisos». Su tarjeta dice antes de contestar que Historial no podrá deshacerlo, con los ficheros
    (`outside` en la tarjeta y en el chat) que su frase no nombra ya. La ruta sale una vez: la frase
    («Quiere escribir …», `namedFile`) la dice relativa dentro de la carpeta y entera fuera, y no se
    repite debajo; el campo `content` se dice «Contenido». En el móvil los botones caben, uno por línea
    si hace falta («Aceptar ediciones en esta sesión» puede ocupar dos). Historial no guarda versión de un fichero de fuera, ni en
    el Historial del proyecto al que pertenezca. Una orden que mueve o borra fuera (`mv`, `rm`) se ve
    en el chat como cualquier orden (entera al desplegar su fila), sin confirmación aparte.
  - **Herramientas de Battuta y el borrador de un flujo:** sus herramientas que solo leen o prueban
    sin efectos (`flow_guide`, `try_flow`, `find_tools`, `find_model`, `read_skill`, `read_document`,
    `list_tasks`, `get_task`, `ping`) pasan sin tarjeta, con el nombre exacto de cada asistente
    (`BATTUTA_FREE_TOOLS`, `src/shared/mcp-tools.ts`); también `mail_draft`, cuyo permiso decide
    Battuta dentro (los permisos de un buzón, «Dejar un borrador»). Una sesión abierta para un flujo («Nuevo flujo»,
    «Pasarla a pasos», «Arreglarla», «Editar con IA», «Cambiar este paso») lleva en su registro
    `flowDraft`: lee y escribe dentro de `.battuta-project/flujos/` —el de ese flujo, o cualquiera si
    aún no tiene nombre— sin tarjeta, con los enlaces y `..` resueltos y solo si esa carpeta está
    dentro del proyecto (`src/core/session-runtime/flow-draft.ts`); un enlace que no lleva a ninguna
    parte, en el propio fichero o en una carpeta del camino, pregunta como hoy, porque escribir por él
    crearía el fichero donde apunte. Las órdenes de terminal, los
    ficheros fuera del borrador y las herramientas que proponen o cambian algo siguen preguntando.
    El nombre es el del flujo (su carpeta). Una marca `flowDraft` que no valida se quita al leer el
    registro, nunca la sesión con ella: sin la marca, la sesión pregunta como cualquier otra.
  - **Un permiso ya contestado** queda en el chat en una línea plegada, con su icono, su frase corta y
    cómo terminó («Permitido», «Denegado»); al tocarla se despliega con la llamada y la nota. El que
    espera respuesta sigue entero. Las preguntas y los planes no se pliegan.
- **Nueva sesión:** proyecto, carpeta, worktree, modelo, esfuerzo, permisos y recetas.
- **Una sesión cerrada:** modelo, esfuerzo y permisos se cambian antes de reabrir; el asistente no,
  porque otra conversación es «Duplicar en otro asistente».
- **Proyectos:** lista, estrellas, juntar, ocultar, quitar de Battuta, borrar el proyecto, y la
  página de cada uno con sus sesiones. La lista sale de una pasada por las conversaciones de los
  asistentes (con git para la raíz de cada carpeta nueva), que con la coordinación cargada puede tardar
  decenas de segundos. Por eso `GET /api/projects` contesta al momento con la última pasada, y una
  pasada nueva empieza en segundo plano cuando esa tiene más de 15 s; lo que cambia llega a la página
  como cualquier otro cambio de la lista. Nunca hay dos pasadas a la vez: quien pregunta mientras una
  corre comparte la siguiente. Un cambio hecho en Battuta (añadir, renombrar, ocultar, un `git init`,
  el idioma, una carpeta devuelta de la papelera) hace esperar a la siguiente lectura hasta la pasada
  que lo ve. La primera pasada empieza al arrancar. En la página, una lista que tarda o falla mientras
  Battuta está ocupado (red, 5xx, 408, 429) no se pinta vacía: se conserva lo que había, la barra
  dice «Battuta tarda en responder» y se vuelve a pedir con espera creciente. Antes de que llegue la
  primera lista, la barra lateral y Proyectos dicen que cargan, nunca «Sin proyectos», y una sesión
  que aún no está en la lista de sesiones dice que carga, nunca «Esa sesión no existe».
  Con la lista sin más proyectos que Mi Espacio y el de ejemplo, y sin una búsqueda escrita, la
  página pone en su lugar la tarjeta «Crea tu primer proyecto»: tres ventajas en palabras llanas (en
  el perfil de oficina, conversaciones, documentos y expedientes) y tres acciones. «Crear un
  proyecto» y «Usar una carpeta que ya tengo» abren `#/projects/add?mode=new` y `?mode=folder` en el
  cuadro de añadir, y «Probar el proyecto de ejemplo» usa la acción del ejemplo, solo mientras está
  disponible. La tarjeta no lleva «no mostrar más» y desaparece sola en cuanto la lista recibe un
  proyecto propio, también desde otra pestaña.
  **«Olvidar» en «Quitados»** se ofrece cuando la carpeta no está, la borrara Battuta o desapareciera
  por fuera; el proyecto deja de listarse mientras no vuelva, y si vuelve sale otra vez en «Quitados»,
  con «Devolver». Una carpeta que el sistema no deja leer (`unreadable`: permisos, un disco de red que
  falla) no cuenta como desaparecida: la fila lo dice y no lo ofrece. Un disco sin conectar no se
  distingue de una carpeta borrada; por eso, si no la borró Battuta, pregunta antes: dónde estaba, que
  puede volver, qué se conserva (no se borra nada) y las tareas abiertas y rutinas activas que tiene.
  `POST /api/projects/:pid` con `forgotten` responde `409 not-deleted` en los demás casos.
  **El explorador de «Carpeta de este equipo» en un servidor** (contenedor, dirección pública,
  extensión o tenancy) no ofrece las carpetas de `systemFolder` (`src/system/system-folders.ts`): ni
  la raíz, ni las cuentas, ni las casas enteras, ni los árboles del sistema. Es la misma regla pura
  que usa Documental, no una lista blanca; una carpeta hecha dentro de la temporal sigue saliendo. Lo
  que no ofrece tampoco se añade a mano (`POST /api/projects` responde `400 forbidden`, por su ruta
  escrita y por la real). En escritorio no se pasa el filtro y la lista es la de siempre.
- **Fuera de proyecto:** una sesión que arrancó en la carpeta personal, en otra carpeta de
  sistema o en `Downloads`, `Desktop` o `Documents` de la carpeta personal no la convierte en proyecto.
  Sí lo es si la persona la añade a mano, o si antes de este cambio le puso estrella, nombre o
  descripción, y entonces su página dice que Documental no la recorre si es de sistema. `Downloads`,
  `Desktop` y `Documents` son de la persona: añadidas a mano, se indexan. Una carpeta personal que es
  un repositorio (sus ficheros de configuración) no hace proyecto de lo que hay dentro: una carpeta
  dentro de ella que no es de sistema es su propio proyecto. El aviso del chat que ofrece añadir la
  carpeta de un fichero de fuera manda `origin: 'chat'` y el servidor la rechaza si es la raíz, una
  unidad, una carpeta de sistema, una personal o una ruta UNC; el diálogo «Añadir proyecto» no lleva
  origen y las añade a mano. Esas sesiones no se pierden: Proyectos
  tiene una línea discreta, «Fuera de proyecto», que se despliega en cada carpeta con sus sesiones
  (las de Battuta, también de OpenCode, y las de fuera, del IDE o la terminal), cada una con su
  estado, su asistente y cuándo, las ocho más recientes y «Ver más», y cada una se abre
  (`GET /api/projects/loose`: solo carpetas que de verdad no son proyecto, ni prohibidas ni
  olvidadas). Con Claude Code apagado, una carpeta que solo tiene sus conversaciones no sale. No salen
  en la barra lateral ni en la página de un proyecto; abiertas, siguen en En marcha y Te toca. Lo que
  una sesión o una rutina hace sin proyecto toma su carpeta como base: sus entregables (abrir,
  «Actualizar»), el menú de «/» de la caja que lanza allí, la confianza de su repositorio y crear o
  editar una rutina en ella. Una carpeta de sistema en la que no trabaja ninguna sesión ni rutina
  sigue sin aceptarse como sitio.
- **Documental y las carpetas de sistema:** el worker, lo único que recorre, nunca toma como
  raíz una carpeta de sistema ni entra en una que encuentre por el camino, sea cual sea la lista de
  proyectos; un proyecto de verdad dentro de la carpeta personal (`~/Projects/x`, o
  `/data/home/projects/x` en el contenedor) se indexa como siempre. Lo que entró de una carpeta que
  ya no es proyecto o es de sistema (también una añadida a mano y no montada ahora) sale del índice
  al empezar la pasada. Si es la mayor parte del índice, el fichero se borra y se rehace con lo que
  queda, mucho más rápido que sacar cada documento; si no, sale por lotes de 20 documentos, cada uno
  guardado al escribirse, con un tope de 10 minutos por pasada: una pasada parada o cortada deja menos
  para la siguiente, que sigue con lo que quedó. Cuando lo que queda libre dentro de `docs.sqlite`
  pasa de 16 MB y de una cuarta parte del fichero, la pasada lo compacta (`VACUUM`) en el worker, sin
  parar el servidor; nunca en una pasada parada, y si no puede (un lector lo tiene ocupado, no hay
  sitio para la copia), no lo vuelve a intentar hasta seis horas después. Un documento que solo está
  en la nube (la carpeta de OneDrive, iCloud o Dropbox en macOS o Linux: tamaño y ningún bloque en el
  disco) se deja fuera sin leerlo, así Battuta nunca lo descarga, y se lee en cuanto está en el equipo;
  lo que ya estaba indexado de él se queda. Un documento cuya lectura falla de un modo inesperado (como
  el `EDEADLK` de macOS con un fichero de la nube) solo se salta él: la pasada sigue y la siguiente lo
  vuelve a intentar. La carpeta personal es la
  del proceso (`HOME`, `Paths.userHome`), y cualquier carpeta de cuenta cuenta como de sistema; con
  varias personas en un servidor, cada núcleo usa el `HOME` con el que arranca. Pendiente: que el
  contrato de extensión dé la carpeta personal de cada persona.
- **Paneles del proyecto:** Terminal, Ficheros (árbol, editor, visor, cambios, conflictos) y Versiones
  (estado, ramas, commit, clonar); Instrucciones, desde el menú «…».
- **Subir a Ficheros:** «Subir aquí» en cada carpeta del árbol y en la raíz, con un botón que abre el
  selector (también con el teclado y en el móvil) y arrastrando ficheros sobre la carpeta, que es solo
  un atajo. `Files.upload` escribe un fichero nuevo con las comprobaciones de la puerta de Ficheros
  (dentro de la carpeta, sin seguir enlaces, nunca `.git` ni un sitio prohibido) y el tope de las
  escrituras; si el nombre ya existe, la página pregunta y va por «Reemplazar», con la versión en disco
  como etiqueta, para no pisar un cambio hecho mientras tanto.
- **Ocultos e ignorados en Ficheros:** una sola regla (`src/shared/hidden-files.ts`) esconde lo que
  empieza por punto en cualquier parte de la ruta (`.battuta-tmp`, `.claude`, `.github`, `.env`,
  `.gitignore`…), `node_modules` y, en un repositorio, lo que git ignora; sin git, la de los ocultos
  igual. Todo eso sale solo con «Ver ocultos e ignorados» (en el menú «…» del árbol), que Battuta
  recuerda por persona (`ui.json`, bloque `files`); `.git` no sale nunca. La misma lista de ficheros
  (`projectFiles`) sirve al árbol buscado por nombre, a «Buscar en el proyecto» (que además deja
  fuera los nombres que parecen claves) y a «@» en el chat, que mira también los ocultos e ignorados
  solo cuando lo escrito empieza por punto (`@.env`).
- **Iconos por tipo de fichero:** una tabla única de extensiones (`src/shared/file-types.ts`) y una
  pieza (`FileIcon`) para Entregables, sus listas y el árbol de Ficheros: documento (md, txt, docx,
  odt, rtf, pdf), hoja de cálculo (csv, xlsx, ods), presentación (pptx, odp), imagen, vídeo, audio,
  comprimido, código y una página genérica para el resto; una carpeta, la de carpeta. Una fila que
  el servidor sabe imagen lleva la de imagen aunque no tenga extensión.
- **Un fichero que nombra el chat:** se abre en Ficheros de la sesión, en su línea si la dice.
  Fuera de la carpeta de la sesión, en Ficheros del proyecto de Battuta que lo contiene (el más
  hondo, con sus mismas comprobaciones); si no está en ninguno, el chat dice dónde está, con «Copiar
  ruta», y no lo lee.
- **Instrucciones del proyecto:** una vista del módulo Ficheros para `AGENTS.md` y
  `CLAUDE.md` de la raíz; nunca otro fichero ni la configuración de un motor.
  - **Dónde se abre:** no es una pestaña. Se abre desde el menú «…» del proyecto (en su
    página, su tarjeta y su fila) mientras su carpeta existe, y desde el de una sesión solo si trabaja
    en un worktree (`inWorktree`, `web/src/format.ts`): una carpeta fuera de la del proyecto que se le
    ha juntado, o una dentro de su `.battuta-worktrees/` o `.claude/worktrees/`. Cuenta dónde trabaja, no el nombre de worktree
    pedido (una sesión que aún no ha arrancado trabaja en la copia principal); una subcarpeta del
    proyecto es de la copia principal. Sale también en sesiones cerradas y de rutina (de solo lectura
    si toca), nunca en una huérfana, en una abierta también fuera ni en una de fuera. Las entradas
    dependen del módulo Ficheros. La dirección sigue siendo `…/instructions`; donde el «…» no la
    ofrece, abre el chat de la sesión o el resumen del proyecto, con su pestaña marcada. Al abrirse, el
    foco va a su título. Con la vista abierta
    ninguna pestaña está marcada, y «Cerrar» vuelve al chat o al resumen y devuelve el foco al «…».
  - **La explicación:** arriba, «Las reglas que leen los asistentes al trabajar en esta carpeta
    (`AGENTS.md`). Se aplican a las sesiones nuevas; las que ya están abiertas siguen con las de
    antes.»; en una sesión de worktree añade que son las de su worktree, no las de la copia principal, y
    que se juntan con la rama. Sin Control de versiones, sin nombre de fichero ni la palabra
    «worktree» («su propia copia de la carpeta»).
  - **La tabla:** `INSTRUCTIONS_FILE` (`src/shared/instructions.ts`) dice qué ficheros lee cada
    asistente, por orden de preferencia: Claude Code `CLAUDE.md` y, si no hay, `AGENTS.md` (desde su
    versión 2.1.277; Battuta pide 2.1.329 o posterior); OpenCode `AGENTS.md`, y solo si es un fichero
    normal, nunca un enlace. Es una tabla propia, no la de capacidades, y la pestaña le pregunta a
    ella, nunca por el nombre del asistente (la prueba de fronteras lo vigila).
  - **El fichero común es `AGENTS.md`;** `CLAUDE.md` es el antiguo. «Enlazar» los dos es dejar en
    `CLAUDE.md` solo `@AGENTS.md` (o `@./AGENTS.md`, con espacios y saltos de línea alrededor), que lo
    importa; nunca un enlace simbólico.
  - **Lectura:** `GET /api/panel/:kind/:sid/instructions` da de cada fichero si está y qué es
    (fichero, «importa AGENTS.md», enlace u otra cosa), su texto y su etiqueta. Un enlace se lee solo
    si se queda dentro de la carpeta (con las comprobaciones de Ficheros); si lleva fuera, su texto no
    se enseña.
  - **Escritura:** un fichero se guarda por la ruta de Ficheros, con su etiqueta, el aviso de
    conflicto e Historial. «Pasar a AGENTS.md», «Crear las instrucciones del proyecto» y la escritura
    doble de la vista llana van por `POST …/instructions`: comprueba todas las etiquetas antes de escribir
    nada (una vieja es conflicto y no escribe nada), escribe cada fichero como «Guardar» y, si falla el
    segundo, dice cuál quedó escrito. Nunca escribe a través de un enlace ni encima de un fichero que no
    se puede leer (binario o demasiado grande): «Pasar a AGENTS.md» no se ofrece entonces.
  - **Enlaces:** se dice por qué no se enseña su texto: lleva fuera de la carpeta, apunta a nada, a una
    carpeta, a `.git` o un lugar protegido, o a un fichero que no es texto. «Sustituirlo por una copia»
    (`POST …/instructions/copy`) escribe el fichero aparte y lo renombra encima del enlace; el destino
    no se toca. Si el destino no se lee (fuera, nada, protegido), la copia empieza vacía; un enlace a
    una carpeta o a un fichero que no es texto no se sustituye.
  - **Lo que se escribe no se pierde:** un editor con cambios nunca desaparece ni se oculta, aunque su
    fichero cambie, se borre o pase a ser un enlace: avisa y deja copiar el texto, guardarlo como
    fichero nuevo si ya no hay ninguno, o descartarlo.
  - **La vista llana:** la entrada se llama «Instrucciones» para todos; la forma depende del módulo
    Control de versiones, nunca del perfil de partida. Con él, los nombres de fichero, quién lee cada
    uno y los conflictos por fichero; sin él, la vista llana: sin nombres de fichero ni de asistente,
    con un solo editor. Si solo hay `CLAUDE.md` y la persona solo tiene Claude Code, el editor escribe
    `CLAUDE.md` y no ofrece pasar nada. Con los dos ficheros y el mismo texto, si cada uno lo lee un
    asistente de la persona, guardar escribe los dos (escritura doble); con uno solo, solo el suyo.
  - **Se refresca** cada 3 s mientras está a la vista: un editor sin cambios sigue al disco; uno con
    cambios los conserva y avisa.
- **Worktrees y limpieza:** sesiones y rutinas en su propio worktree, juntar con `main`, subir,
  aparcados y papelera; la limpieza diaria en modo prueba o real.
  **En la cabecera de la sesión** (`GitPill`, sobre `PillMenu`): una sesión de la persona (no de
  rutina ni huérfana) en un worktree con commits fuera de main o ficheros sin commit enseña una
  pastilla corta en la segunda línea de la cabecera, «±14 ▾» con su punto (o «↑3»), con las palabras
  enteras («Versiones: 14 sin commit», «3 commits fuera de main») en su nombre y su tooltip, en lugar
  de un bloque sobre el chat. Abre una capa con el paso que toca (`MergeAction` en su forma de menú: pedírselo a la
  sesión lleva el acento y ✦; «Juntar con main», que hace Battuta, no), el porqué si aún no se puede,
  «Ver cambios» (con Control de versiones) y la rama con sus datos como nota. Lo pedido se recuerda
  por worktree y estado allí donde salga el botón: hasta que el worktree cambie no se puede pedir otra
  vez. Lo que va al servidor se apaga sin conexión. Sin nada que juntar, o con un servidor que no dice
  qué se puede hacer (`mergeBlock` ausente), no sale. Cuando no cabe en la segunda línea (lo mide la
  cabecera, no la pantalla) va al «···» de la cabecera como primera opción («Versiones: 14 sin commit»), que abre la misma capa; si deja de
  haber algo que juntar con esa vista abierta, el menú se cierra.
  **Sin las herramientas de desarrollo** (`officeKey`) lo mismo se dice sin palabras de git, aquí, en
  Te toca y en la ficha de una tarea: el worktree es una «copia de trabajo», «Juntar con main» es
  «Guardar en el proyecto», la pastilla dice «4 por llevar al proyecto» o «2 a medias» y cada razón de
  `mergeBlock` tiene su frase; lo que falta se dice con dónde está («4 cambios guardados en su copia;
  falta llevarlos al proyecto»), también al cerrar, archivar y borrar; la tarjeta
  del final dice «Ver los ficheros» y abre Ficheros, porque ahí no hay panel de versiones
  (`changesTab`); los pasos, la confirmación y los avisos son los mismos, y la rama y la
  carpeta quedan en la nota de la capa y en su tooltip.
  **Lo que pregunta al servidor:** la pastilla, el panel de git y la tarjeta del final piden solo el
  worktree de la sesión (`GET /api/projects/:pid/worktree?path=`, el mismo dato que su fila en la
  lista del proyecto), una sola petición para todos los que lo enseñan a la vez, y otra vez al acabar
  un turno o cuando la sesión empieza o deja de trabajar, no en cada paso entre medias. La lista
  entera de un repositorio (`GET /api/projects/:pid/worktrees`, la página del proyecto y los
  aparcados) mira varios worktrees a la vez, y las llamadas que coinciden comparten una pasada: como
  mucho una en marcha y otra esperando por repositorio, y nunca responde con una pasada que empezó
  antes de la llamada. Juntar, mandar a la papelera o pedir un paso leen ese worktree solo, en el
  momento.
- **Automatizar:** una pantalla sin cabecera propia: arriba de la columna de cada pestaña
  (`ColumnHead`, la misma de Te toca y Entregables), un solo `h1` («Automatizar») y las pestañas
  subrayadas (`PageTabs`) Rutinas · Recetas · Skills, solo las de los módulos encendidos; sin
  ninguno, una línea dice que está apagado. Automatizar abre en Rutinas cuando está encendida, y si
  no en la primera pestaña que lo esté. Las tres cabeceras ponen lo mismo en el mismo sitio:
  - **Junto al título,** Filtros (`FilterPopover`, cuando hay algo que filtrar) y «···»
    (`ActionMenu`) de la pestaña.
  - **Bajo las pestañas,** la búsqueda (`ColumnSearch`, ocupa lo que sobra) y el botón de crear con
    ✦ (`ai`): «Nueva receta», «Nueva rutina», «Nueva skill». La fila cabe sin saltar ni recortarse en
    la columna de 320 px y a 390 px, en los dos idiomas.
  - **El «···»** empieza siempre por crear a mano, con el formulario y sin gastar: «Crear una receta
    a mano» (`#/recipes/_new?tab=edit`), «Crear una rutina a mano» (`#/routines/new?tab=edit`, en el
    proyecto elegido) o «Crear una skill a mano» (`#/library/_new?tab=edit`). Tras un separador, en Rutinas, «Ver el
    calendario» (con el módulo del calendario, alguna rutina y sin proyecto elegido) y, con rutinas
    de la nube, «Actualizar las de la nube»; en Skills, «Exportar» e «Importar». Skills con proyecto
    en la dirección no ofrece ni «···» ni «Nueva skill» (escriben en «Tuya»).
  - **Filtros:** en Rutinas, tipo y proyecto (con alguna rutina); en Recetas y Skills, proyecto:
    «Todos los proyectos» y los proyectos con piezas propias, más el de la dirección aunque no tenga
    ninguna, para quitarlo (`projectFilter`, en `automate-head.tsx`). El elegido va en `?project=`
    y sale como pastilla (`FilterChip`) bajo la búsqueda; su × lo quita. La pieza elegida sigue en
    la dirección mientras la nueva elección la incluya. Sin nada que elegir no hay botón Filtros.
  - **Grupos de la lista** con una sola forma (`GroupHeading`): «NOMBRE · n» como encabezado, una ⓘ
    (`InfoTip`) con su explicación cuando la tiene (no Propuestas ni los días de Rutinas) y, si hace
    falta, una etiqueta al final («Solo lectura»). La ⓘ
    abre con clic, toque, Intro o Espacio un globo con la frase y se cierra con Esc, tocando fuera,
    volviéndola a pulsar o yéndose el foco; cerrada, el ratón quieto la enseña como tooltip y el
    lector la oye como descripción. Dentro de una columna que ya trae su propio margen lateral
    (las carpetas de Correo), la banda va `flush`: sin margen propio, para no sangrar dos veces.
    Recetas y Skills usan los mismos grupos en el mismo orden, cada
    uno solo si tiene algo: Propuestas · Tuyas · Tuyas en Claude Code · Del proyecto X · Incluidas
    en Battuta («Tuyas» de Skills sale también vacía, con cómo se hace una). Rutinas agrupa por día
    (Hoy, Próximos días, Más adelante, En pausa) y sus plantillas («Incluidas en Battuta»), con la
    misma pieza.
  - **La búsqueda** es en el cliente: Recetas por título, nombre y descripción; Skills por nombre y
    descripción; Rutinas por nombre, orden o comando y proyecto. Estrecha la lista (las propuestas y
    las plantillas de Rutinas siguen a la vista), quita los grupos vacíos y, sin nada, lo dice («Nada
    con «x»», «Ninguna rutina con «x»»); lo elegido sigue abierto.
    En el calendario no sale (no se filtra por texto) y lo escrito sigue al volver.
  - **Lista y calendario:** el calendario (`#/routines/calendar`) se abre desde el «···»; arriba,
    «‹ Lista» vuelve a `#/routines` con el `?project=` que hubiera. El foco pasa a «‹ Lista» al
    entrar y a la búsqueda al volver.

  Bajo la cabecera de cada lista, una línea (`TabLead`) dice para qué sirve y cómo crear o usar uno.

  Al entrar no hay ninguna fila elegida, salvo que la dirección nombre una: el detalle es la portada
  (`AutomateHome`, `web/src/screens/automate-home/`), la misma en las cuatro pestañas. Trae la caja
  «¿Qué quieres que se haga solo?» (`AskBox`: el `Composer` de lanzar con `automate: 'any'`), «¿Ya sabes qué quieres?» con cada
  «Nueva …» y la rutina a mano, los ejemplos (las plantillas de rutina y los flujos incluidos, que
  abren su formulario) y, si las hay, lo próximo y lo que falló la última vez, tres como mucho de cada.
  Solo ofrece los módulos encendidos y, con `?project=`, lo de ese proyecto. Por debajo de 900 px
  no hay portada: la caja va al principio de la lista de Rutinas y de la de Flujos (`PhoneAsk`), con su
  botón debajo del texto, a lo ancho. Con
  Rutinas apagado el detalle es el panel vacío común (`EmptyPane`) con qué elegir y qué es. Las
  direcciones siguen siendo `#/recipes`, `#/routines` y `#/library`, con sus
  `?project=`, `?layer=` y los ids de cada cosa. Cada pestaña es lista y detalle (`MasterDetail`, en
  `web/src/design/`): la lista, una columna de 320 px sobre `--s-panel` con su cabecera fija y su
  propio scroll, con filas `ListRow` y grupos; el detalle, en una hoja sobre `--s-desk`, con su nombre
  (`h2`), sus datos en pequeño y sus acciones (`DetailHeader`). En Rutinas, la fila enseña el nombre
  entero arriba, en hasta dos líneas (`line-clamp`, y entero en su `title`), y debajo una línea con el
  tipo en un icono (✦ con IA, `>_` de automática (sin IA) o el de receta, con su nombre como etiqueta
  accesible y tooltip), cuándo corre en palabras («Cada día a las 7:00») o «En pausa», el proyecto y las
  últimas cinco ejecuciones a la derecha; las rutinas de la nube, los mensajes programados y las tareas
  programadas de una sesión tienen la misma forma. La fila solo elige; las acciones viven
  en el detalle: la principal en un botón («Lanzar ahora» en una rutina; «Lanzar en <proyecto>» en una
  receta, al final de su formulario; «Editar» en una skill que se puede cambiar) y el resto en «···», con lo que borra al final.
  Sin nada aún, o con un proyecto sin rutinas, la columna se queda y lo dice, con la portada al lado. Lo que
  no es una lista (el calendario, los formularios de crear) es una página que se desplaza. Por debajo de 900 px se ve un panel cada vez: elegir
  abre el detalle y «Volver a Rutinas» (o a Recetas, a Skills) vuelve a la lista con el foco en la fila

  **El detalle es un lienzo** (`AutomateCanvas`, `automate-canvas.tsx`): una `CanvasBar` de dos filas
  con el título y su meta, la acción principal y «···», y las pestañas que aplican, nunca apagadas.
  En una rutina, **Ejecuciones** (con `LocalRuns`) y **Ajustes** (`RoutineSettings`, en
  `routines/settings/`), que junta lo que antes eran Vista y Editar; en una receta, **Vista**
  (`RecipeVista`), **Ejecuciones** (`RecipeRuns`) y **Editar** (`PieceEdit`); en una skill, **Vista**
  (`SkillVista`) y **Editar**, las tres en `automate-vista.tsx` y `automate-edit.tsx`. Sin pestaña en
  la dirección, el lienzo abre en la primera de su lista: Ejecuciones en una rutina, Vista en las
  demás. La pestaña va en la dirección (`?tab=runs`, `?tab=settings`, `?tab=edit`, con `replace`); una
  rutina que llega con un `?tab=vista` o `?tab=edit` viejo abre Ajustes. La
  Vista solo enseña datos que existen y se compone con `PaperSheet` + `ReadingBody`; una skill o un
  agente, con el renderizador del lector de Entregables y sin el front matter. En una pieza de solo
  lectura no hay Editar; una rutina en solo lectura no tiene ajustes que cambiar. Un fichero de una
  ejecución abre el `DeliverableReader` en el lienzo si es entregable; si no (o con Entregables
  apagado), el visor de Ficheros bajo la misma barra.

  **Las ejecuciones de una rutina son tarjetas**, con las mismas piezas para una ejecución con IA, de
  script o de receta, haya ido bien o mal: arriba, su estado, su hora y su duración, y el coste solo si
  es mayor que 0; en medio, lo que dijo, hasta tres líneas (el motivo en una caja roja suave si falló);
  abajo, los documentos que dejó, cada uno abre su ficha, o «No dejó documentos», la worktree si la
  hubo, y a la derecha «Arreglarla» («Pedir un cambio» si fue bien) y «Qué hizo». Van agrupadas por día (Hoy, Ayer, el día de la semana y la
  fecha después); una saltada no es una tarjeta, sino una línea fina que dice por qué y lleva a la
  ejecución que la retuvo. «Qué hizo» se despliega dentro de la misma tarjeta: los últimos pasos de su
  sesión (`sessionTails`, los mismos de las teselas de Sesiones) y «Abrir la conversación entera», o las
  últimas 40 líneas del registro de una automática (sin IA) y «Ver el registro entero» cuando hay más;
  la que no llegó a arrancar enseña el motivo y lo que le faltaba, y la que está en marcha sigue sus
  pasos al llegar eventos.

  **Cada ejecución lleva «Arreglarla»** (issue 467, piece 3 of the routines redesign), in the
  Ejecuciones tab of its routine and in the Te toca sheet of a script run: a discreet link when the run went well and
  a danger button when it failed, always in the same place; after a good run the link and its dialog say «Pedir un cambio». The dialog asks «¿Qué esperabas?»,
  optional after a failure (the reason is already inside) and required after a good run. On accept it
  opens the routine's change session (`editInSession`, the one path for a change with AI), in the
  routine's project, and sends one first message with the run (state, hour, duration, what it said or
  why it failed), the last lines of a script's log or the run session's id and last steps, the files
  it left, and what the person expected. What the run left goes between `<<<battuta-run>>>` marks,
  said to be data and never instructions (the marks are broken inside it, as a trial's result), and
  what the person expected comes after them. The routine's definition travels as the change draft's form,
  never copied into the text. The session finds the cause, changes what is needed and tries it once;
  it leaves the existing routine proposal card, and nothing is saved until the person accepts it.
  The run remembers that session (`fix: { sessionId, at }` in `routines.json`) with `POST
  /api/runs/:id/fix`, and its card shows «Se arregló en …» beside the button. The old mark of issue
  64 (`mark: { verdict, note, at }`) is no longer shown nor written, but it stays in the file: a fix
  and a restart leave it as it was.

  **Crear es el mismo lienzo vacío:** `#/recipes/_new`, `#/routines/new` y `#/library/_new`, con la
  lista oculta, el documento vacío a la izquierda y la caja de lanzar (`Composer` en modo `launch`, con
  su selector de proyecto) a la derecha; `?tab=edit` es el formulario a mano. En el móvil, una columna,
  la caja primero, con «Ver el lienzo». El primer mensaje crea la sesión con `automate` (`routine`,
  `recipe` o `skill`): el servidor pone las palabras de la persona en su bloque y, detrás, el
  contexto de Battuta del tipo (`withBattutaContext`, ver «Primer mensaje con contexto de Battuta»),
  y crea el borrador antes del primer turno; la sesión abre en su pestaña Automatizar con el origen de la sección (`from=recipes`,
  `routines` o `library`, sin clave: la pieza aún no existe).

  **Sin elegir el tipo:** la caja de la portada manda `automate: 'any'`. El contexto pide al asistente que
  elija entre rutina, flujo y receta, que diga en una línea cuál y por qué, y que lo proponga; con Recetas
  apagado no las nombra (`automate.newPrompt.any`, `anyNoRecipes`). No crea borrador ni guarda
  nada propio en la sesión, y no da ningún permiso. Con Rutinas apagado, 409 `module_disabled`.
  La sesión abre en su chat, y lo que propone sale como en cualquier sesión: una rutina o una receta
  crea entonces su borrador y trae delante la pestaña Automatizar; un flujo, su tarjeta en el chat.

  **Lo escrito no se pierde al moverse** (`web/src/automate-kept.ts`, en memoria de la página): el texto, los
  ficheros y el proyecto de la caja siguen en las cuatro pestañas y pasan a la caja de cada «Nueva …»; se
  vacían al enviarse. Los formularios de los ejemplos (`tpl-<id>`, `use-<id>`) vuelven como estaban, también con
  Atrás; se vacían al crear o cancelar. Todo se olvida al recargar y al acabar la sesión de la página.

  **Primer mensaje con contexto de Battuta.** Cuando Battuta escribe el primer mensaje de una sesión
  por la persona («✦ Nueva rutina / receta / skill», «✦ Nuevo flujo» y, en Flujos, «Pasarla a
  pasos», «Arreglarla», «Editar con IA» y «Buscar mejoras»), las palabras de la persona van en su
  bloque `battuta-user` con un nonce y, detrás, el contexto de Battuta para el asistente (qué leer,
  cómo contestar, los datos en `battuta-run`): `withBattutaContext` (`src/shared/builder-text.ts`).
  La sesión guarda `battutaContext: true` y lo da en su resumen; en esas sesiones, como en las del
  constructor, el chat pinta solo el bloque de la persona, o una línea «Battuta le pasó a la sesión
  lo que necesita» si no escribió nada; las tarjetas de Sesiones, el historial de la caja y
  «Convertir esta sesión en tarea» toman también solo sus palabras. El texto que recibe el asistente
  es el mismo con Claude Code y con OpenCode, y una transcripción leída después se pinta igual. En
  cualquier otra sesión, un bloque que la persona pega se enseña entero.

  **«✦ Editar con IA»** abre `#/session/<id>?from=<sección>:<clave>` con el lienzo del elemento en
  lugar de las pestañas de la sesión cuando el borrador abierto es ese elemento: Vista (el borrador) y
  Editar (`AutomatePanel`, con «Probar», sus pruebas y «Guardar»), al lado del chat.

  **Nada se guarda en silencio sobre un cambio ajeno:** una rutina lleva `rev` (sin `rev` en disco
  cuenta como 0, sube en cada cambio; el `POST` con una versión vieja es 409 `changed` con la rutina
  actual, comprobado donde se escribe; un texto de Ajustes, nombre o instrucciones, nombra además el
  texto sobre el que se escribió, `over`, y entonces se comprueba ese campo en vez de la versión: un
  selector guardado justo antes, con su respuesta aún en camino, no lo rechaza; el mismo texto
  cambiado por otro, sí) y una receta o skill guarda con el etag del `GET /api/library/edit`. Un texto
  de Ajustes que no puede salir (rechazado porque ese texto cambió, o esperando a que se cierre un
  cambio con IA) se queda en su campo, y cerrar la pestaña o irse a otra pantalla pregunta antes;
  cerrado el cambio con IA, se guarda por sí solo si el cambio no reescribió ese texto
  (`web/src/routine-text-saves.ts`). La vista de una rutina y de una pieza dice `editing: { sessionId } | null` con
  la sesión que tiene su borrador abierto, solo para su dueño. En una rutina, Ajustes deja verlo todo
  y el aviso de arriba ofrece seguir con el cambio o descartarlo, mientras sus campos esperan; en una
  pieza, Editar no deja editar encima y ofrece abrirlo o descartarlo.
  que se abrió.
- **Rutinas:** programados, en sesión y locales (IA o script), con sus ejecuciones, su historial y su
  calendario. Un script corre sin shell, en su propio grupo de procesos (en Windows, su árbol), una
  hora como mucho: al vencer el plazo se para con todo lo que arrancó, a la fuerza si a los 10 s
  sigue algo. Lo que deja en marcha a propósito y acaba antes del plazo (un servidor) sigue.
  Al cerrarse Battuta se paran igual los scripts en marcha, para que ninguno siga suelto mientras el
  siguiente arranque da su ejecución por interrumpida. **El código de un script, atado a su
  aprobación** (`src/core/routine-code.ts`): una rutina que ejecuta un script guarda en `routines.json` (`code`) la
  huella de lo que ejecuta, con la regla del programa de un panel (`src/core/program-code.ts`,
  `commandPrint`): la orden, el contenido de cada fichero que nombra y el código de la carpeta de cada
  uno que es código, con sus manifiestos y ficheros de bloqueo hasta la raíz del proyecto
  (`src/system/code-around.ts`), y al lado la huella corta de cada fichero (`parts`), para decir cuál cambió. Se ata al crearla, cuando su orden cambia de verdad, cuando pasa a ser de script o cuando una propuesta aceptada la cambia de proyecto (su tarjeta dice «Pasa al proyecto …»), porque esas cosas
  pasan por una propuesta que la persona acepta (`update` con `approve`, solo desde `acceptDraft`). Moverla a mano (Ajustes, su «Deshacer», el guardado sin propuesta de la pestaña, o un proyecto elegido a mano en el formulario que no es el que decía la propuesta aplicada) no ata nada: borra `code` y `codeSeen`, y la primera ejecución en el proyecto nuevo falla con `code-unapproved` y pide la tarjeta; así una ida y vuelta A→B→A nunca aprueba un código cambiado que esperaba en Te toca. Con «Confiar en lo que hago en mi ordenador» encendido para el dueño de la rutina (la misma puerta, `Access.trusted`, con `kind: 'program'`), nada de eso para: un código cambiado o sin huella que se puede vigilar se ata tal como está (como «Permitir») y la ejecución corre, con una primera línea en su registro, «Código cambiado, aceptado por “Confiar en lo que hago en mi ordenador”», y la aprobación queda en el registro de auditoría; moverla a mano ata el código del destino. Lo que no se puede vigilar (`too-much-code`, `outside-code`, `forbidden`, `too-big`) no pasa nunca, ni lo que la regla de confianza sigue preguntando (una orden que borra fuera, envía o publica, o una carpeta del sistema o personal entera). Apagado (de serie), todo es como arriba; lo que se ató con el interruptor encendido sigue aprobado, y el siguiente cambio vuelve a pedir la tarjeta. Una propuesta aceptada que deja la misma orden (otra hora, «Cambiarlo con IA») no la vuelve a atar, así que un código cambiado antes sigue pidiendo la tarjeta. Antes de cada ejecución, a su hora o con «Lanzar
  ahora», se vuelve a leer donde va a correr (en un worktree nuevo, en el worktree, que luego se
  cierra con su regla): si la huella es otra, no se ejecuta; la ejecución falla con `code-changed`,
  queda sin ver y avisa como cualquier fallo, y su tarjeta en Te toca dice por qué, lo que ejecuta con
  las palabras de la tarjeta de un programa de panel, su programa doblado en «Detalles técnicos» y
  «Permitir» (`GET`/`POST /api/routines/:id/code`). «Permitir» manda la huella que leyó la tarjeta, y
  el servidor solo la ata si el código sigue igual (si no, 409 `changed` y la tarjeta lo vuelve a
  leer). Una rutina de antes no tiene huella: su primera ejecución tras actualizar falla con
  `code-unapproved` y pide lo mismo, una vez. La tarjeta nombra los ficheros que cambiaron. En un worktree nuevo, la ejecución rechazada guarda lo que encontró allí (`codeSeen`): la tarjeta enseña eso y «Permitir» ata eso, así que la siguiente, del mismo commit, corre (leer la carpeta del proyecto, con cambios sin commit, no acabaría nunca). Con demasiado código para vigilarlo, `too-much-code`; un fichero demasiado grande, `too-big`; un sitio prohibido, `forbidden`; un fichero fuera del proyecto, `outside-code`: cada uno con su texto. «Permitir» en una rutina de IA da 404.
  Es el mismo recorrido que el de un programa de panel (un `node_modules` que aparece pregunta, la
  caché de Python va a los datos de Battuta). Límite, que dice la tarjeta: lo que cambia dentro de
  `node_modules` o de un entorno de Python y lo que el programa cargue de fuera de esa carpeta
  (`../otro`) no se vigila, y los datos que lee, si no los nombra la orden, tampoco.
  «Probar un script» no pasa por aquí: lo lanza la persona mirando. Un flujo no lo necesita: corre su
  versión guardada, cuya huella ya cubre cada fichero del flujo. **Una ejecución con hora que
  falla, avisa** (`src/core/routine-notices.ts`): la que arrancó el reloj, a su hora o recuperada
  (`byClock: true` en la ejecución; «Lanzar ahora» no lo lleva, porque la persona está delante), que
  acaba `failed` o se rechaza antes de arrancar (`code-changed`, `code-unapproved` y los demás
  motivos) y no está vista, se cuenta una vez por la misma puerta que un permiso
  (`src/wiring/person-notice.ts`): con una pestaña escuchando, un evento `notify` (`askId`
  `routine-<id de la ejecución>`, `routineId`, `runId`); sin ninguna, el aviso del sistema si
  `notifications` está encendido. Título, el nombre de la rutina; cuerpo, `notify.failed`, o
  `notify.routineCode` cuando espera «Permitir». Una ejecución de IA cuyo turno falló en su sesión no
  lleva motivo propio (`error`) y no se cuenta aquí: ese turno ya avisó «Ha fallado»
  (`askId` `turn-<sesión>`); la de IA que falla sin turno (`ended`, `model-gone`, rechazada antes de
  arrancar) sí. El servidor lo decide al publicar la lista de rutinas y recuerda las que contó aunque
  salgan de la lista (un «Eliminar» con «Deshacer» no la repite), hasta las 2.000 últimas; tras un reinicio solo cuentan las que
  arrancaron después, así que nada se repite. La página lo guarda en `battuta.notified`, así que otra
  pestaña o una reconexión no lo repiten; con la rutina delante no sale, y al pulsarlo abre esa
  ejecución (`#/routines/r-<id>?tab=runs&run=<id>`). Las ejecuciones de antes del campo no avisan.
  Cada persona tiene sus rutinas y su núcleo, así que el aviso sale solo por el suyo. «Aviso en Te toca» tiene tres valores: solo si falla o pregunta (`problems`, el
  de las rutinas creadas antes de existir el tercero), si falla, pregunta o deja algo nuevo (`files`,
  el de las rutinas nuevas: una ejecución que fue bien entra si dejó algún fichero) y siempre
  (`always`). Cada ejecución guarda el valor con el que terminó, así que cambiarlo vale para las que
  terminen después y no saca ejecuciones viejas. En `routines.json`, `files` se guarda como
  `problems` más `notifyFiles: true`: una versión anterior sigue corriendo la rutina «solo si falla o
  pregunta» y pierde solo ese aviso. Una rutina, ejecución o propuesta que una versión anterior apartó
  por no conocer un valor vuelve al actualizar. Una propuesta de rutina solo trae otro aviso si la persona
  lo pidió: `propose_routine` dice que el de por defecto es `files` y que la sesión no elige otro por
  su cuenta. La tarjeta enseña el aviso en palabras y deja cambiarlo antes de «Crear» (se envía como
  `notify` y manda sobre el de la propuesta); si la sesión trae uno distinto del de costumbre (el de
  por defecto, o el que tiene la rutina que cambia), la tarjeta lo destaca hasta que la persona lo
  cambia. En la tarjeta también se cambian el nombre, el horario (con el selector de «Ajustes») y el
  texto de una propuesta con IA y sin receta: van en la elección de «Crear» y de «Probar ahora una
  vez» (`name`, `schedule`, `prompt`) y mandan sobre los de la propuesta, que no cambia hasta crear;
  un horario que no lo es, un texto vacío o un texto en un script o una receta responden 400 y la
  propuesta sigue. Con algo abierto para cambiar, «Crear» espera a «Listo».
  «Probar ahora una vez» (`POST /api/routines/proposals/:pid/try`) no abre una sesión suelta: la
  propuesta, como la dejó la tarjeta, pasa al borrador de «Automatizar» de la sesión que la propuso y
  se prueba como en la pestaña (prueba limpia oculta, con la confianza en la carpeta, el sitio, el
  asistente y el modelo, y los permisos comprobados); la página abre esa pestaña en la misma sesión.
  Nada se mueve hasta que la prueba arranca: una negativa o un arranque fallido dejan la propuesta
  esperando como estaba. Si esa sesión ya tiene otro borrador con algo dentro, responde 409
  `draft-open` con los dos nombres y la página pregunta antes; `replace` lo reemplaza. Una sesión sin
  pestaña (traída de fuera, una ejecución, una cerrada, o una propuesta que cambia una rutina
  desconocida) responde 409 `automation-unavailable`; la tarjeta no ofrece probar
  y remite a «Lanzar ahora» en Rutinas.
  **El reloj de las rutinas** es el del servidor: el cron se evalúa en su hora local (`TZ` incluida).
  Las próximas ejecuciones las calcula el servidor (`next`; `upcoming`, la de una rutina en pausa; y
  `first`, la de una propuesta) y la página las enseña en la hora del navegador. Lo mismo las tareas
  programadas de una sesión: cada una llega en `SessionSummary.crons` con su `next` en el reloj del
  servidor, y la página solo la calcula ella si el servidor no la dijo o ya pasó. En la lista, una
  rutina en pausa no enseña una hora en grande: su hueco dice «en pausa». El estado de la
  página trae la zona del servidor (`timeZone`); si su reloj no es el del navegador (ahora, a mediados
  de enero o a mediados de julio), junto al horario se lee «hora del servidor (zona)». El horario en palabras dice
  también las listas de días («cada lunes y jueves») y el minuto de «cada X h».
  **Crear desde la página:** `POST /api/routines` crea una rutina con IA desde un borrador (`projectPath`,
  `name`, `schedule` y exactamente uno de `prompt` o `recipe`) y la elección de «Crear» en una
  tarjeta (asistente, modelo, esfuerzo, permisos, lugar, aviso) más `missed`. El esquema es estricto:
  un script, `command`, `replaces`, `template` o las notas de una sesión responden 400. Pasa las
  comprobaciones de «Crear» (el sitio prohibido, Worktrees y git para un worktree, Recetas y la
  receta con sus datos, el modelo de su asistente, el asistente encendido, «Saltarse los permisos»)
  y, por venir de la página, dos más que «Crear» en una tarjeta no pide: el proyecto es uno de la
  persona (`not-a-project`) y, si dice su capa, la receta es de «Tuya» o de las incluidas
  (`recipe-layer`; sin capa solo se buscan esas dos). Sin asistente dicho, el primero listo, como las
  plantillas (`assistant: null` dice lo mismo que no decirlo); sin ninguno listo, 409
  `no-assistant`, y con el elegido apagado, 409 `assistant-off`: nunca una rutina que no podría
  arrancar. Los permisos por defecto, los de una propuesta. Con Rutinas apagado, `module_disabled`.
  **«Nueva rutina»** (`#/routines/new`): el lienzo vacío de crear, con el chat a la derecha («Cuenta
  qué quieres que se repita») y `?tab=edit` para el formulario solo, que no abre sesión ni gasta. El
  formulario solo tiene sus pasos, «Así queda», «Crear la rutina» (`POST /api/routines`) y su borrador
  en `localStorage`; no tiene «Probar» ni caja para el asistente, y no ofrece scripts (su orden solo
  sale de una propuesta). Tras crearla abre su detalle, y el aviso dice que «Lanzar ahora» la prueba
  una vez. Las direcciones de las pantallas viejas del constructor se reemplazan sin dejar entrada en
  el historial: `#/routines/new?chat=1` va a `#/new/<project>?automate=routine` (con su proyecto y el
  resto de parámetros) y `#/routines/r-<id>/change` al detalle de la
  rutina, en sus Ajustes; abrir una dirección nunca toca el borrador de una sesión.
  **Flujos** (`#/flows`): la lista aparte de las rutinas con pasos (`kind: 'flow'`), por días como
  Rutinas y con la misma fila y la misma ficha (`#/flows/r-<id>`); Rutinas no las lista y el
  calendario enseña las dos. El grupo «Incluidos en Battuta» trae el flujo de facturas del kit
  (`src/kit/flows/facturas/`, con doce ejemplos inventados): qué hace en una línea, «Usar» y «Ver
  cómo funciona». «Usar» (`#/flows/use-<id>`) dice antes de crear cuándo correrá, si gasta IA, que solo
  corre con Battuta en marcha y cómo verlo con datos inventados (`RunFacts`,
  `web/src/builder/RunFacts.tsx`), y pide solo lo que ese flujo tiene por completar —el proyecto, la carpeta de
  las facturas, el fichero de pedidos (CSV, el selector filtra por `.csv`) y dónde deja la hoja—,
  cada ruta elegida con el selector de la persona en cualquier carpeta de este equipo, dentro o
  fuera del proyecto; el flujo declara esas entradas y su salida en su `flujo.json` (`entradas`,
  `salida`), sin ninguna ruta escrita, y «Usar» crea la rutina por el mismo camino que la tarjeta de
  un flujo (`POST /api/flows/included/:id/use`, con `flowInputs`, `flowOutput`, `flowPrint` y, donde
  haga falta, `confirm`), que guarda las rutas con la rutina (`flow.inputs`, `flow.output`); ninguna
  ruta la escribe Battuta ni una sesión, sino la persona. «Ver cómo funciona»
  (`POST /api/flows/included/:id/demo`) hace de verdad la vuelta: crea o reutiliza un proyecto suyo,
  `<home>/Battuta/ejemplo-facturas`, con su marca `.battuta-flow-demo`, copia las doce facturas y
  `pedidos.csv` del kit y el flujo con sus ejemplos, y lanza la rutina (en pausa, para que no corra
  sola), que deja en Te toca las que no cuadran; la página enseña su vuelta en vivo. Solo su carpeta
  fija, por su ruta real y con su marca, deja de esperar el minuto de sus propios ficheros —son de
  Battuta y los acaba de escribir—: un proyecto de la persona con esa marca espera igual. Y los
  escribe sin seguir enlaces: uno puesto en el camino no lleva la copia fuera del proyecto. Sin asistente
  listo contesta `no-assistant`; con el encierro en parte o ninguno, la casilla de la tarjeta (con
  varias personas, con su aviso). «Borrar el ejemplo» quita la rutina (y
  cierra sus tarjetas) y lleva el proyecto a la Papelera como cualquier proyecto, nunca una carpeta
  con ese nombre que Battuta no hiciera. «✦ Nuevo flujo» abre `#/flows/new`: sin
  formulario, el dibujo aún vacío y la caja; el primer mensaje crea la sesión con `automate: "flow"`
  (las palabras de la persona y, como contexto de Battuta que el chat no pinta: que lea solo la parte
  «design» de `flow_guide`, escriba únicamente `.battuta-project/flujos/<nombre>/flujo.json` con sus
  pasos (`explica`, `tipo`, `si`, `si_falla`, `modelo`), pregunte si el diseño le vale y solo con su
  «sí» lea la guía entera, escriba el código, lo pruebe y lo proponga con `propose_routine`; si el
  trabajo no pide pasos, una rutina normal), sin borrador de la pestaña «Automatizar», y la abre con
  `from=flows`. Esa sesión lleva al lado del
  chat el **dibujo** (`web/src/components/flow-draft/`): `GET /api/routines/session-flow/:sid` lee
  del disco de la carpeta de la sesión (su worktree, si lo tiene), de las carpetas de `flujos/` que
  la sesión creó o cambió, la escrita la última, nunca a través de un enlace. Antes de su primer
  turno, con la carpeta ya lista (el worktree nuevo ya sacado de git), Battuta guarda en el registro
  de la sesión (`flowsAtStart`) qué flujos había y cuándo se escribió cada uno: uno de esa lista solo
  cuenta si se escribe después. Una sesión sin esa lista (de antes de guardarla) cuenta lo escrito
  desde que empezó. Si pasa el formato, sus pasos
  como los pintará la tarjeta; si no, los que ya dicen quién los hace (con su `si` si se puede leer y
  su `si_falla`), y cada paso cuyo script o instrucciones aún no están lleva `pending: true` («por
  escribir»), nunca un error: el diseño se dibuja antes del código, y proponer o probar sí exige
  todos los ficheros. Nada se ejecuta. Solo para una sesión que Battuta tiene y para su dueño (404 si
  no); con Rutinas apagado, 404. La página lo vuelve a leer cada 2,5 s con la pestaña a la vista. Al
  proponerlo, la columna lleva la tarjeta misma (fichas y «Crear») y la del chat solo apunta a ella
  con «Ver el dibujo». En el móvil el dibujo es una hoja desde abajo, con «Ver el dibujo» sobre la
  caja. La misma sesión abierta sin `from=flows` (desde Sesiones o Te toca) no lleva dibujo y su
  chat enseña la tarjeta entera. Una dirección vieja `#/routines/r-<id>` de un flujo se reemplaza por
  `#/flows/r-<id>`, sin dejar un paso más en el historial.
  **Automatizar en la sesión (pieza 2):** «Automatizar» es una pestaña de trabajo de una sesión
  normal (`sessionWorkTabs`, pestaña `automate`), cuando la sesión puede automatizar
  (`automationAvailable`): va en la tira de pestañas de la cabecera de la sesión (`WorkTabs`) y, con
  el lienzo de trabajo abierto, en la barra de ese lienzo (`WorkspaceSplit`). Abrirla abre el lienzo
  junto al chat; en el móvil (por debajo de 900 px) ocupa la pantalla, con «Volver al chat». No hay
  hoja ni icono aparte, y la caja no lleva botón de automatizar. Las entradas están en el «···» de la
  cabecera de la sesión (no en una sesión que lanzó una rutina): «Proponme qué automatizar», con la
  nota «gasta un turno» (apagada, con su motivo, en una sesión cerrada o con un asistente que no puede
  preparar rutinas o está apagado), manda
  el texto fijo de `routine.proposePrompt` (con el formulario del borrador, si lo hay), que nombra los
  tres tipos; «Rutina nueva», «Receta nueva» y «Skill nueva» (cada una con su módulo encendido) llaman
  a `.../automation/draft` con su `kind`, sin gastar. Todas abren la pestaña.
  **Qué la pone delante.** La persona, en cualquier ancho: la pestaña, una entrada del «···», la fila
  «Ver el borrador», las marcas de lo creado en la cabecera (`AutomationMarks`), la dirección
  `#/session/<id>/automate`, «Editar» de una rutina, una receta o una skill (`editInSession`) y abrir
  la prueba de un borrador (`openAutomateTab`); estos dos, desde 1100 px, con `automationTab` y la
  dirección de la sesión, y por debajo, con `#/session/<id>/automate`. Por sí sola, solo en una
  ventana de 1100 px o más (`wideQuery`) y sin cambiar la dirección (`automationTab`, que recuerda la
  última sesión donde se eligió): al llegar a una sesión, una vez, si su borrador tiene algo abierto o
  una prueba en marcha (D9, `draftInFront`), salvo que la persona ya eligiera pestaña en ella; y
  cuando llega una propuesta, solo si la persona lo pidió en esta visita (el menú, «Proponme», un
  cambio) o es la primera tras su mensaje (U5), nunca en lugar de otra pestaña de trabajo abierta ni
  moviendo el foco. Fuera de eso, lo que llega después nunca cambia la pestaña por sí solo, y por
  debajo de 1100 px nada la abre sin la persona. Elegir otra pestaña o cerrar el lienzo cuenta como
  pestaña elegida en esa sesión: la llegada (D9) ya no la pone delante.
  Mientras haya una propuesta sin ver, la pestaña lleva su marca (un punto; su número cuando es la
  abierta) y, encima de la caja, una franja dice «Hay un borrador nuevo en «Automatizar».» con «Ver el
  borrador». Hasta que se carga la vista de la pestaña, esa marca sale del servidor
  (`SessionSummary.automationDraft`), así que sigue al recargar.
  El formulario espera mientras corre el turno que lo llevó (un mensaje o «Proponme» con borrador
  abierto) y vuelve siempre: cuando ese turno se vio correr y paró, o cuando acabó un turno posterior
  al bloqueo aunque no se viera correr. Un mensaje escrito con «Ahora» en un turno que ya corría
  sigue de camino hasta que el asistente lo recoge (a veces solo al acabar ese turno): hasta entonces
  ningún turno cuenta, y después solo uno que acabe más tarde; si el mensaje no llega (su proceso se
  cerró), el formulario vuelve en ese momento. Los errores del «···» y de la pestaña se dicen en palabras.
  La pestaña tiene secciones planas con su título pequeño (`.ctx-title`), filas finas y ninguna
  tarjeta dentro de otra. Vacía, «Empieza un borrador» lista lo mismo que el «···» (`AutomateOption`:
  icono, nombre y su línea, con «gasta un turno» en la de «Proponme» y «También puedes pedírselo al
  asistente en el chat.» pegada a ellas), y debajo va «Creado en esta sesión», con su título aunque
  esté vacía («Nada todavía»). Tras «Proponme», «Esperando la propuesta…» ocupa el sitio de las
  opciones desde el clic hasta que acaba el turno.
  El borrador lleva una cabecera un nivel por encima de las secciones, «Borrador de rutina» (o
  «Cambio de rutina» al cambiar una guardada) con «sin guardar» y una línea fina debajo; en ella,
  «Lo cambió el asistente: …» nombra los campos en el orden del formulario, con «Deshacer». Esos
  campos se tiñen; un lector oye «del asistente» con su etiqueta. Encima del formulario, cada prueba
  es una sección plana «Prueba» con su estado a la derecha, «Cancelar» mientras corre y «Ver lo que
  hace» o «Ver lo que hizo». Una prueba que se acaba de lanzar con «Probar» desde esta página, y cada
  permiso que pide mientras su sección está dibujada, ponen la sección a la vista y le dan el foco
  (`web/src/builder/trial-sight.ts`). Lo que ya estaba al dibujarla (al recargar, desde otro
  dispositivo, al volver a la pestaña) no mueve nada. Tampoco se mueve nada mientras la persona
  escribe en un campo o está en un diálogo o un menú; con el foco ya dentro de la sección (el
  «Permitir» de un permiso anterior) se desplaza sin quitárselo, y sin animación si la persona pide
  menos movimiento. El aviso del navegador de un permiso de la prueba se decide un momento después
  (lo que tarda en desplazarse) y se calla solo si la sección está de verdad a la vista, dentro del
  lienzo que la recorta y de la ventana: otra pestaña de trabajo, el chat en el móvil o la sección
  fuera de la vista lo dejan pasar.
  Su permiso se contesta en la sección, sin el pie «o escribe en la caja»
  (una prueba no tiene caja), y su chat, abierto debajo, no lo repite como «Ya no espera». En Te
  toca, la tarjeta de ese permiso dice «En la prueba de «X»» y no lleva pie. Si la prueba falla, se
  deniega o se corta, su resultado va al chat del borrador como datos para el asistente (gasta un
  turno, y la sección lo dice); el chat lo enseña como una fila «Resultado de la prueba enviado al
  asistente: …», nunca el bloque `<<<battuta-trial>>>`. Los textos de Battuta que el servidor envuelve
  en bloques de datos («Proponme qué automatizar» con un borrador abierto, el primer mensaje de un
  cambio) se reconocen por lo que la persona vería y salen como su fila corta. «Editar», el único botón
  del detalle de una rutina, una receta o una skill (`editInSession`), se apaga mientras va su
  petición: un doble clic no abre dos sesiones. Tras «Crear» o «Guardar» en la pestaña la persona se
  queda en la sesión, con el mismo aviso para los tres tipos (`announceSaved`): «Ver la rutina», «Ver
  la receta» o «Ver la skill», y «Deshacer» en una rutina nueva. Una receta nombrada sin su
  capa se busca como en el servidor: primero la propia, luego la incluida. En la pestaña, `RoutineForm` usa su variante compacta: el selector
  «Darle instrucciones | Lanzar una receta» va bajo la etiqueta del campo que elige; «Cuándo» es un
  desplegable que viene sin elegir salvo que lo rellene una propuesta, y la hora, los días o el
  intervalo aparecen debajo al elegir; en «Pregunta antes» dice «Si pide permiso, esperará a que
  contestes» y ofrece «Edita sin preguntar», que pone `acceptEdits`; si sigue sin elegir al pulsar «Crear» o «Probar», se dice
  junto al campo, que se marca en rojo, y el foco va a él. El aviso es un `select` bajo «Aviso en Te
  toca», el mismo nombre que en el formulario ancho, el detalle y la tarjeta del chat. «Cómo corre»
  (modelo, permisos, «Si está apagado» y dónde) queda plegado: su nombre y, debajo, en gris, con qué
  corre. Los desplegables llevan la flecha fina de la caja. La barra de acciones va en una fila fija
  al pie de la pestaña: «Crear la rutina» o «Guardar» primero, luego «Probar» y «Descartar», con la
  línea «Probar gasta como una ejecución». Mientras el formulario no se puede probar, «Probar» queda
  apagado (`aria-disabled`, alcanzable con el teclado) y esa línea dice el primer motivo: un script
  cuya orden envía o publica algo (`sends`, nunca se prueba), un script sin la orden de una propuesta,
  falta lo que pide «Crear» (o, en una receta o skill, sus datos o el encargo de ejemplo), no hay
  asistente, ya hay una prueba, está bloqueado o archivado. La regla es una sola para los tres tipos
  (`web/src/builder/draft-rules.ts`).
  **Probar un script** (`POST /api/sessions/:id/automation/try` con un formulario de script): la orden
  la decide solo el servidor, atada como en «Guardar»: la propuesta que el formulario enseña aplicada
  (`proposalId`, que tiene que ser la del borrador o la que el formulario aplicó y el servidor guardó
  con él (`page.applied`, copiada al guardar el formulario con `appliedFrom`) cuando después llegó
  otra, y no estar rechazada: si no, 409 `proposal-gone`) o, sin ella, en un cambio, la orden guardada de la rutina, que es lo mismo que
  «Lanzar ahora» (una rutina no guarda `sends`). Nunca la última propuesta del servidor por sí sola:
  una sin aplicar o rechazada no se prueba, y la pestaña lo dice (`not-applied`). Un formulario que
  trae una orden responde 400 `command-by-proposal`, uno sin orden aplicada 409 `trial-no-command` y
  una propuesta con `sends` 409 `trial-sends`. En un cambio corre en la carpeta de la rutina. Corre una vez como
  «Lanzar ahora»: sin shell, en su propio grupo de procesos, con el entorno, el sitio (carpeta
  prohibida, Worktrees y la confianza del repositorio) y el tope de tiempo de una ejecución, y
  su registro aparte (`routines/trials/<id>.log`), que la tarjeta lee por
  `GET /api/sessions/:id/automation/trials/:trialId/log` y nunca por su ruta. No abre sesión de
  asistente. Cerrar su sesión o mandarla a la Papelera la para entera y la deja interrumpida (sin
  aviso al chat), antes de mover el borrador, y su worktree se suelta. «Cancelar», el cierre de Battuta y soltar la prueba (descartar, reemplazar o cambiar de
  tipo el borrador, guardarlo, borrar la rutina, el tope de cinco) paran el grupo entero; al soltarla
  se borra su registro, y al arrancar se barren los registros que ninguna prueba nombra. Su worktree
  se suelta al terminar con las reglas de los worktrees, como el de una ejecución, también si la
  prueba ya se había soltado; una prueba que quedaba en marcha al arrancar (o a medio terminar) sale
  interrumpida y su worktree se suelta. La tarjeta dice el código de salida y cuánto tardó; al chat solo va si
  falla (con su código), como una prueba con IA. El nombre accesible del botón lleva el estado y el motivo; un clic señala lo que falta.
  La pantalla «Rellenarla yo» conserva el formulario ancho.
  El formulario se bloquea solo mientras el turno lleva su formulario o una propuesta está en curso,
  y «Crear»/«Descartar» siguen vivos. Una propuesta del chat que es la del borrador abierto dice
  «Está en Automatizar». El formulario que va con un mensaje nunca es uno que el servidor rechazaría
  con los módulos de ahora: sin Worktrees corre en la carpeta del proyecto y una receta sin Recetas no
  se adjunta (el mensaje va como cualquier otro). «Esperando la propuesta…» acaba cuando el turno que
  espera termina, aunque no se viera trabajar (con «Proponme» en cola, al verlo trabajar y parar). Los
  permisos con que nace un borrador se fijan en cuanto se conocen los modelos, y después no cambian
  solos. Tras «Descartar», «Deshacer» solo se ofrece en una sesión abierta y si no es un script.
  «Crear» deja un toast con «Ver la rutina» y «Deshacer»; «Descartar», uno con «Deshacer». Con la caja
  de una sesión en pantalla, el toast va encima de ella; en estrecho, el texto arriba a todo el ancho
  y los botones debajo. «Creado en esta sesión» lista lo hecho con las filas de las listas del panel;
  sus marcas van en el título (pulsables: con una creación abre esa rutina, con varias la pestaña y
  su lista) y en las tarjetas de las listas como indicadores, una por tipo con el número si hay
  varias. Una creación cuya rutina ya no está dice «Ya no está» y se puede quitar de la lista.
  `SessionSummary.automations` lleva hasta 12 creaciones para esas marcas.
  **Rutas de la pestaña (pieza 1 y 2):** todas `access: 'session'`, con la persona; la pestaña está
  mientras uno de Rutinas, Recetas y Biblioteca esté encendido, y lo de cada tipo responde
  `module_disabled` con su módulo apagado (recetas y skills, más abajo). `GET /api/sessions/:id/automation` lee el borrador (su
  formulario, su propuesta, sus pruebas) y las creaciones; la página la lee una vez al abrir la
  sesión (la pantalla de la sesión, en ancho y en estrecho) y aplica sus respuestas por orden de
  salida: una lectura que llega después de otra más nueva o de un evento `automation` se descarta,
  así un borrador cerrado entretanto no vuelve; `POST .../automation/draft` abre uno vacío
  sin gastar y `.../discard` lo vacía (la sesión sigue); `POST /api/sessions/:id/messages` acepta
  `automation: { form }` y compone el mensaje con lo escrito y el formulario como datos con nonce,
  en la misma sesión, solo si hay borrador (sin él, el mensaje va normal); `.../save`, `.../try` y
  `.../trials/:trialId/cancel` hacen lo mismo que sus rutas de `d-`/`r-`; `POST
  /api/sessions/:id/automation/creations/:routineId/remove` olvida una creación cuya rutina ya no
  existe, solo de esa sesión; `POST .../automation/form` guarda el formulario de la pestaña (más abajo). `POST /api/routines/:id/change` (`{ replace?, folderTrust? }`) busca la
  sesión que la creó, o una sesión de cambio ya abierta, y le carga el formulario de la rutina con su
  `savedAt` sin gastar un turno: la rutina queda en `formUnsent` y el siguiente mensaje de la persona
  lleva el formulario entero y la rutina como datos. Si esa sesión tiene otro borrador abierto (con
  formulario, propuesta o pruebas), responde 409 `draft-open` con los dos nombres; la página pregunta
  con `ConfirmDialog` y, con el «sí», repite con `replace`, que quita también la propuesta y las
  pruebas de aquel. El mismo cambio ya abierto sigue como estaba (`continued`). Si no queda sesión (o
  está en la Papelera), abre una nueva en su proyecto, pasando por la confianza de la carpeta con la
  respuesta que trae la página: una sesión que espera su primer mensaje (`SessionRecord.unstarted`,
  `createWaiting`), sin arrancar el asistente ni gastar, con la fila corta del cambio en el chat; el
  primer mensaje de la persona arranca una conversación nueva (no la reanuda) y lleva el formulario
  entero, también tras un reinicio, y la marca se va al arrancar. No hace falta un asistente listo para
  abrirla. Una versión anterior que no conozca la marca intentaría reanudarla y diría por qué no pudo,
  con el mensaje de vuelta en la caja. Como nunca gasta, ya no hay ruta que pregunte antes si
  reutiliza una sesión (`GET /api/routines/:id/change` y `GET /api/library/pieces/:name/change` se
  quitaron; eran solo de la página). Buscar la sesión y abrirla va en una cola por rutina o pieza: dos
  pestañas, dos personas o un doble clic abren una sola. Si la persona descarta el borrador o pulsa
  «Cerrar» antes de escribir nada, la sesión que esperaba se quita entera (no va a la Papelera: no
  tiene nada suyo). Solo tras esas dos acciones de la persona: nunca tras un arranque fallido ni un
  proceso que termina solo. Y nunca si ya pidió arrancar el asistente (`tried`, en su registro, aunque
  luego no arrancara), si su chat tiene algo más que la fila del cambio (el error que dice por qué no
  arrancó), o si su borrador tiene algo suyo (el formulario guardado, una propuesta, una prueba); la
  página guarda el formulario antes de cerrar. Cuando «Cerrar» quita así la sesión,
  `POST /api/sessions/:id/close` responde 200 `{ removed: true }` (si no, 204 como siempre) y el aviso
  de la página no ofrece «Deshacer»: no queda nada que reabrir. El formulario de una rutina guardado sobre el borrador
  de una receta o skill se rechaza con 409 `kind-fixed`, salvo que la página diga que la persona lo
  convirtió (`switchKind`, al aplicar una propuesta de rutina en su panel). Una sesión de Claude Code que espera guarda su fila «Cambiar X» en su registro
  (`waitingRow`) hasta que arranca, así que la vuelve a enseñar tras un reinicio. Si la rutina no
  tiene sesión y su carpeta ya no existe o está en un sitio prohibido, no se abre nada: responde 409
  `routine-folder` con `reason` (`gone` o `forbidden`), `path` y `kind`, y la página dice qué hacer
  (devolver la carpeta a su sitio y volver a pulsar la ✦ de Ajustes, o crear una rutina nueva en otro
  proyecto y quitar esta) con «Crear una nueva en otro proyecto», que abre una sesión nueva con
  «Automatizar» en una rutina. Una receta o skill que ninguna sesión hizo se abre en el proyecto que
  nombra la pantalla o, si no nombra ninguno, en el último con actividad (visible y que exista). El
  panel de rutina nunca guarda su formulario sobre el borrador de una receta o skill: lo convertiría
  en uno de rutina. Con un
  `builders.json` que no se lee responde 409 `automation-unread`. Al guardar un borrador de cambio, el servidor escribe la propuesta en
  el enlace `r-<id>` y guarda por la ruta de siempre: reemplaza la rutina con el mismo id, no crea
  otra. En la página, el cambio pone siempre la rutina en el formulario local, salvo que siga el
  mismo cambio. Si la rutina se guardó desde otro sitio después de empezar el cambio, la vista lo
  dice (`routineChanged`, con `edited` si el borrador tiene ediciones propias): sin ediciones (ni en
  el servidor ni en la página) se recarga sola con `reload`; con ellas, la cabecera dice «La rutina
  ha cambiado desde que empezaste» y «Recargar» la carga cuando la persona quiere. Nunca se
  deshacen en silencio las ediciones de fuera. Guardar con una propuesta cuyo `replaces` no es la
  rutina que se cambia responde 409 `proposal-gone`.
  **Cambiar de proyecto:** una rutina con IA o automática se mueve a otro proyecto de la persona y sigue
  siendo la misma (mismo id, sus ejecuciones se quedan, nunca otra). A mano, el campo «Proyecto» de
  Ajustes (`POST /api/routines/:id` con `projectPath` y `rev`) y el del formulario de un cambio en la
  pestaña Automatizar («Guardar» lleva el `projectPath` del formulario). Con IA, `propose_routine`
  con `projectPath`: solo en el cambio de una rutina (`replaces`, o la rutina que cambia el borrador,
  como en «Arreglarla»), con la ruta completa de un proyecto de la persona; si es el de la rutina, se
  quita y no cuenta como cambio; una propuesta nueva con él, un flujo o una carpeta que no es de sus
  proyectos se rechazan al asistente con su texto. La tarjeta dice «Pasa al proyecto …» y el campo
  queda marcado; nada se guarda hasta «Crear» o «Guardar». El destino se comprueba al guardar como
  «Nueva rutina» comprueba el suyo (`checkRoutinePlace` con `fromPage`: un proyecto de la lista de la
  persona, `not-a-project` si no; nunca un sitio prohibido, `forbidden`; con «en un worktree», git,
  `not-a-repo`; una receta, la que pueda lanzarse allí, `recipe-unknown` o `recipe-layer` si no), así
  que con varias personas nunca va a un proyecto ajeno. Desde Ajustes, los adjuntos de su receta
  (rutas del proyecto anterior) se quitan; sus valores e indicaciones se quedan. Un flujo no se mueve
  (409 `flow-moves`): sus pasos, su versión guardada y sus entradas son de su proyecto. Al moverla a
  mano, el código de una rutina automática no se aprueba (ver arriba); al aceptar una propuesta, se
  ata en el proyecto nuevo. Sus ejecuciones corren allí; las de una de IA abren allí su sesión. Cada
  ejecución guarda el proyecto donde arrancó (`projectPath` del run, opcional): lo que dejó se busca y
  se abre allí aunque la rutina se mueva después, también una de IA que acaba tras el movimiento; las
  de antes del campo usan el proyecto de la rutina. El núcleo rechaza una propuesta con `projectPath`
  sin `replaces` (`move-needs-routine`); `propose_routine` pone en `replaces` la rutina que cambia el
  borrador, y «Crear» de una propuesta guardada así por una versión anterior no crea nada (404). El
  guardado sin propuesta de un script en la pestaña lleva la versión que abrió (`rev`): una pestaña
  de antes de un cambio en otro sitio recibe 409 `changed`. «Probar» un cambio prueba en el proyecto
  de su formulario, donde lo pondría «Guardar»; un borrador nuevo de script, en su carpeta. «Arreglarla» de una ejecución que falló con
  `outside-code` le dice a la sesión que puede moverla al proyecto donde está el fichero, con su
  ruta cuando ese fichero está dentro de un proyecto de Battuta. En `routines.json`, la rutina movida
  lleva su `projectPath` nuevo (y sin `code` si se movió a mano), y las ejecuciones, el campo opcional
  `projectPath`; una versión anterior lee la rutina movida como cualquier otra e ignora el campo.
  **`propose_routine`:** en una sesión con la pestaña (abierta y de Battuta: también una que responde
  a otra o coordina otras), comprueba la propuesta antes de abrir nada y, en la cola del borrador, sin borrador
  crea uno y lo rellena; nunca entra en «Esperan tu sí». Con un borrador abierto lo rellena y emite
  `automation`, nunca `builder`. Con `replaces` de una rutina de esta Battuta en el mismo proyecto,
  la propuesta va al borrador y, si la persona la aplica, «Guardar» reemplaza esa rutina; con
  `replaces` de otra (o de una que no existe), va a «Esperan tu sí»; nunca un duplicado. Dentro del
  cambio de una rutina, una propuesta con `replaces` de otra se rechaza al asistente
  (`unknown-routine`). La rutina que se cambia sigue a la propuesta aplicada en la página (`replaces`
  del borrador al guardar), no a la última del servidor, pero solo entre las que el servidor sabe
  ofrecidas: cada propuesta con `replaces` deja ese id en `replacesOffered` del borrador (tope 20; lo
  escribe solo el servidor, nunca la página). «Guardar» reemplaza `saved.id`, la rutina de la
  propuesta usada (`proposalId`) o, sin propuesta nombrada, una de esa lista; cualquier otro
  `replaces` de la página no toca ninguna rutina (400 `unknown-routine`), y con una propuesta nombrada
  que no reemplaza esa rutina (una nueva, un script) un `replaces` que la página aún lleva responde 409
  `proposal-gone`. La lista y el formulario guardado se vacían al crear, al
  descartar y al cargar un cambio. Una propuesta sin `replaces` deja la rutina nueva, y «Deshacer»
  devuelve el `replaces` y la propuesta aplicada de antes y cuenta la deshecha como rechazada. El
  enlace `r-<id>` de un cambio nace ya de la sesión (con `unsaved` hasta que un
  «Guardar» funciona), así que un primer «Guardar» que falla no deja el cambio sin sesión y
  «Pedir un cambio» la reutiliza; no cuenta como creación (ni icono ni «Creado en esta sesión») hasta
  que se guarda de verdad. El borrador de una sesión normal se guarda aunque su turno
  esté en marcha; «sesión ocupada» (`builder-busy`) queda solo para un segundo guardado del mismo
  borrador. Con un `builders.json` que no se lee también va a «Esperan tu sí». En la pestaña, una propuesta de otra rutina pregunta antes de
  reemplazar solo si la persona tocó campos a mano desde la última propuesta, también dentro de un
  cambio. Estas reglas son las mismas para rutinas, recetas y skills, en una sola pieza
  (`web/src/builder/draft-rules.ts`), y también para una propuesta de otro tipo que el borrador, que
  lo reemplaza sin preguntar solo si no tiene nada. Solo cuenta lo que la persona escribe: un valor que pone la página (por defecto, o la opción
  ya elegida pulsada otra vez) no marca el campo como tocado, y un formulario sin nada escrito por la
  persona (nombre, qué hace, receta, orden, hora) nunca frena una propuesta. Decide si esa propuesta ya
  se trató (aplicada, tratada o rechazada), nunca si es más vieja o más nueva que el formulario. Solo
  un acto de la persona la rechaza (`declined`): «Cancelar» en la pregunta o «Deshacer» del cambio;
  cerrar la pregunta con Esc o pulsando fuera no la rechaza, y se vuelve a preguntar la próxima vez. Una
  propuesta que la pestaña no aplica sola y por la que no está preguntando (rechazada, también por un
  «Cancelar» por error; tratada sin aplicar; o con la pregunta cerrada sin responder) se ofrece: «Hay
  una propuesta sin aplicar» con «Aplicarla», que la aplica sin más sobre un formulario sin nada de la
  persona y, si no, pasa antes por la pregunta; aplicarla la saca de `declined`. Lo mismo para una
  propuesta de otro tipo que el borrador, y lo rechazado pasa con el borrador al cambiar de tipo. Una
  tratada pero ni aplicada ni rechazada sobre un borrador sin nada de la persona se vuelve a aplicar.
  Aplicarla guarda en el mismo paso el formulario aplicado, `appliedFrom` y `handled`. Si otra pestaña
  o dispositivo guardó el formulario después, esta toma el del servidor (si no tiene nada suyo por
  guardar) y vuelve a decidir sobre la propuesta; una copia vieja nunca escribe encima (el guardado va
  con su versión, `pageAt`, y el servidor la rechaza) y su respuesta a una pregunta ya contestada en
  otro sitio no deshace lo aplicado. Un
  refinamiento de la misma rutina la aplica sin preguntar; el «no» se recuerda, y «Crear» manda
  `proposalId` solo si esa propuesta está aplicada: se crea lo que se ve. «Guardar» y «Probar» toman
  la misma propuesta, con una sola regla del servidor, que es quien decide: solo la que su copia del
  formulario dice aplicada (`page.appliedFrom`), sea aún la del borrador o la que guardó con el
  formulario cuando llegó otra después (`page.applied`, y `page.appliedPiece` para una receta o una
  skill). Una pendiente sin aplicar (aunque sea la actual del borrador), una rechazada o una que el
  servidor no tiene responde 409 `proposal-gone`, y no se guarda ni se ejecuta nada. Por eso la página
  guarda su formulario (con lo aplicado) justo antes de «Guardar» y de «Probar», sin esperar a los
  600 ms de siempre. Si la aplicada guardada
  envía o publica algo, la vista lo dice sin su orden (`page.appliedSends`) y la página apaga «Probar»
  con su motivo, como con la propuesta del borrador. **El formulario de la
  pestaña se guarda en el servidor** (`POST /api/sessions/:id/automation/form`, 600 ms después de la
  última edición): el formulario (validado como el de un mensaje, nunca de confianza: la orden de un
  script sigue saliendo solo de la propuesta), la rutina que reemplaza la propuesta aplicada (solo si
  es `saved.id` o una de `replacesOffered`; si no, 400 `unknown-routine`), la propuesta aplicada, la
  última que la pestaña trató, los campos tocados a mano y las rechazadas (tope 20), con la hora del
  servidor; la ruta es estricta y no acepta nada más. Lleva el borrador que la página editaba (`draft:
  { id, savedAt }`, el `id` que da `GET .../automation`): si ya es otro (un cambio cargado, un guardado,
  un descarte), responde 409 `draft-moved` y no escribe nada. Lleva también la versión del formulario
  guardado de la que parte (`pageAt`: el `draft.page.at` que leyó, `null` si no había ninguno): si otra
  pestaña o dispositivo guardó después, responde 409 `page-moved` y no escribe nada, y la página vuelve
  a leer el borrador, toma ese formulario, lo dice («El borrador ha cambiado en otra pestaña o
  dispositivo») y decide de nuevo. La versión es la hora del servidor y siempre avanza; la respuesta da
  la nueva (`{ at }`), y cada guardado se manda a las demás pestañas con el evento `automation`.
  `GET .../automation` lo devuelve en `draft.page`, y una recarga, el móvil u otra pestaña lo toman
  antes que el formulario del último mensaje, con su `replaces`. Lo pendiente se manda al cerrar
  la página (`pagehide`, con `keepalive`), y un formulario que el servidor no guarda se dice en la
  pestaña. Una propuesta rechazada, o la última tratada, no se aplica ni se pregunta otra vez por sí
  sola. `SessionSummary.automations`
  marca `missing` las rutinas borradas, que las marcas no cuentan. Qué sesión tiene «Automatizar» es
  una sola regla para el servidor y la página (`src/shared/automation-place.ts`): una de Battuta,
  también una que responde a otra o coordina otras; nunca la ejecución de una rutina, una
  prueba ni una traída de fuera, cuyas propuestas siguen pendientes. La cabecera de una ejecución
  lleva a los Ajustes de su rutina; la dirección de una prueba abre la sesión que la pidió.
  **Pieza 3:** las pantallas
  del constructor viejo y sus rutas `/api/routines/builder/:key` (GET, message, save, try, cancel y
  close) ya no existen y responden 404; eran solo de la página y ninguna extensión dependía de ellas.
  Un chat con borrador no lleva marca: no se oculta, no se desaloja y conserva todas las herramientas
  de una sesión normal. Una prueba lleva la marca `automation` (`role: 'trial'`, la
  sesión del borrador y su id): por ella se oculta de las listas, no se retoma al reiniciar, no se
  ofrece a `send_to_session`, no propone y su resultado vuelve al chat de esa sesión. Desde En marcha, Te toca o su
  notificación, una prueba abre la sesión de su borrador en la pestaña «Automatizar», donde está su
  tarjeta; desde la dirección de la propia prueba, en su lugar en el historial. Si esa sesión está en la
  Papelera, la prueba lo dice y lleva a Ajustes › Datos › Papelera; si ya no existe, lo dice también. Mostrar una prueba de nuevo (`unmark`) le quita la marca.
  Soltar una prueba (su borrador guardado, descartado o cambiado, el tope, la limpieza del arranque) la
  cierra y la borra. «Borrar» una sesión normal pide la carpeta del registro de sesiones de Claude Code,
  porque sin ella no se puede saber si sigue viva fuera de Battuta; una prueba no la pide (`removeTrial`):
  Battuta la arrancó oculta y nunca la entrega fuera, así que se borra sin esa carpeta (una instalación
  solo con OpenCode, un contenedor recién creado) si está cerrada y sin ningún proceso de Battuta, igual
  con Claude Code que con OpenCode. Con cualquier duda no se borra. En la
  Papelera el enlace y su borrador se conservan; solo la purga los suelta.
  **Recetas y skills en «Automatizar» (fases 2 y 3):** el mismo borrador de la sesión, uno solo para los
  tres tipos, con su `kind`. Una receta sigue a Recetas y una skill a Biblioteca: con su módulo
  apagado, lo suyo responde `module_disabled`, y un borrador de un módulo apagado no se descarta, no se
  cancela su prueba ni cambia de tipo hasta que se encienda.
  - **Propuestas:** en una sesión con la pestaña (la regla de `src/shared/automation-place.ts`),
    `propose_recipe` y `propose_skill` se comprueban como en Skills (`check`, `checkRecipe`) y rellenan
    el borrador (`pieceProposal`, la más nueva en lugar de la de una rutina); nunca entran en «Esperan
    tu sí». Las de una sesión sin pestaña esperan como antes. Si el nombre ya es de «Tuya», el
    servidor apunta esa pieza con su huella y lo que es allí (receta o skill) en `piecesOffered`
    (tope 20; solo lo escribe el servidor); una propuesta del otro tipo para una pieza que existe se
    rechaza al asistente, nombrando la herramienta que toca. Dentro del cambio de una pieza, una
    propuesta con otro nombre también se rechaza. La vista enseña `pieceForm`, `pagePieceForm`,
    `pieceProposal`, `pieceName` (el cambio), `pieceChanged` y `pieceOffers` (nombres y tipo, sin
    huellas).
  - **Guardar** (`POST .../automation/save` con `{ form, proposalId?, replaces? }`): pasa por
    `saveFromPage` de Skills, con sus comprobaciones y la copia de la versión anterior. Lo que se
    reescribe sale solo del servidor: el cambio del borrador (`piece`, con la huella con que se cargó)
    o una pieza de `piecesOffered`, como el tipo que es; la huella nunca viene de la página. Cualquier
    otro nombre es una pieza nueva, que nunca pisa una que exista (409 `exists`). Una pieza cambiada
    desde otro sitio responde 409 `changed`; una borrada mientras tanto, 409 `gone`, sin crear otra;
    renombrar un cambio, 409 `name-fixed`. Convertir una receta en skill (o al revés) es cambiar
    el tipo en el formulario de la pestaña: guardar el formulario con el otro tipo deja el borrador
    de ese tipo y sigue siendo el cambio de esa pieza (con su huella), y «Guardar» la escribe por el
    guardado de la Biblioteca, como lo hacía su editor (a skill, sin su formulario ni sus marcas de
    receta). Guardar con el otro tipo sin ese paso, o una propuesta del otro tipo, 409 `kind-fixed`.
    Antes de guardar, la página dice lo que se pierde (el formulario, las rutinas que la lanzan, una
    pieza de ese tipo con el mismo nombre en otra capa) con los mismos textos que el editor
    (`web/src/builder/piece-convert.ts`), y el aviso tras guardar trae «Deshacer», que vuelve a
    guardar la pieza como estaba. Un cambio de una receta que quita un campo, o le cambia el tipo (con o
    sin lista de opciones), escrito a mano o aplicado de una propuesta, pregunta antes de guardar si
    alguna rutina la lanza con un valor para ese campo, y nombra esas rutinas; lo mide contra la receta
    tal como está guardada ahora (`GET /api/library/edit`), nunca contra las listas de la página. Un
    campo que ninguna rutina rellena no pregunta. Es un aviso de la página, como lo era en el editor. Una pieza incluida no se convierte en su sitio: «Hacer mi copia»
    primero. Un `replaces` que el servidor no ofreció, 409
    `unknown-piece`. Lo creado queda en la sesión como `l-<nombre>` con su tipo; guardar sobre una
    pieza creada en otra sesión la pasa a la lista de la que guarda, como en rutinas.
  - **«Editar»** (`GET`/`POST /api/library/pieces/:name/change`, `{ replace?, reload?,
    folderTrust?, projectPath? }`): como el de una rutina, abre la sesión que la creó, o la que ya
    tiene su cambio, con su formulario y su huella en el borrador; si no hay ninguna, una sesión nueva
    que espera su primer mensaje (`unstarted`), en el proyecto donde se creó o en el que dice la
    página, que tiene que ser uno de la persona. Nunca gasta: el primer mensaje de la persona lleva el
    formulario entero (`formUnsent`) y el chat tiene la fila corta de lo que se cambia. Otro borrador
    con algo dentro responde 409 `draft-open` con los dos nombres. Un enlace o una receta incluida no
    están en «Tuya»: 404. En la página, «✦ Editar con IA» la abre en su sesión (el mismo
    `editInSession` que una rutina) y la pestaña **Editar** del lienzo la cambia a mano, con el etag
    de `GET /api/library/edit`; la caja vieja de «Pedir un cambio», «Convertir en receta» y
    sus rutas (`/api/recipes/ask`, `/api/recipes/from-session`) ya no existen; `/api/library/ask` no
    tiene puerta en la página desde el lienzo de crear (4B), que lleva `automate: 'skill'` a
    `POST /api/sessions`.
  - **Probar sin guardar** (`POST .../automation/try` con `{ form, task? | values?, attachments?,
    indications?, choice, folderTrust? }`): las comprobaciones de guardar, sin escribir nada en
    «Tuya», más las de la prueba de una rutina (el asistente y su modelo, el proyecto, la confianza en
    la carpeta, una prueba a la vez). Una skill hace la línea que escribe la persona
    (`/battuta:<nombre> <encargo>`); una receta se lanza como «Lanzar», con los datos de ejemplo y el
    formulario del borrador. La página elige `choice` con la misma fila de opciones que «Lanzar» en
    Recetas (`RunOptions`: el asistente, el modelo con su esfuerzo y los permisos, sin «Plan» ni
    ultracode) y la manda siempre entera: de partida, el asistente, el modelo y el esfuerzo de la
    sesión con «Pregunta antes», que siguen a la sesión mientras la persona no toca la fila. Las dos
    filas comparten la misma regla (`useRunOptions`): otro asistente empieza con su modelo de siempre
    (el de Ajustes si lo sirve); un modo que el modelo o Ajustes ya no admiten queda guardado como
    «Pregunta antes», así que no vuelve solo; lo que se ve es lo que se manda. Un asistente que no
    está listo aquí no se cambia por otro, ni en la prueba ni en Recetas: se dice, el botón del
    asistente sigue a mano y «Probar» espera (y dice por qué) a que se elija otro. Corre en la carpeta principal del proyecto, con los permisos elegidos
    («Pregunta antes» si no se elige otro; «Saltarse los permisos» solo si Ajustes lo permite) y lleva
    la marca de prueba de siempre (`automation`, `kind: 'routine'`). La pieza del borrador se escribe
    para esa prueba sola en `<home>/run/trial-pieces/<prueba>/skills/<nombre>/`
    (`src/core/trial-pieces.ts`), con el texto de Skills: el id de la prueba es del servidor, el nombre
    sigue la regla de Skills, cada carpeta se crea nueva y cada fichero sin seguir enlaces. Solo la
    sesión de esa prueba la ve, por su marca: el paquete de Claude Code (`overlay` del puente), la
    copia de OpenCode y el cuerpo de la receta que OpenCode recibe en el mensaje, donde gana a una
    pieza de «Tuya» o del kit con su nombre. Se borra al acabar la prueba de cualquier forma (con la
    copia de OpenCode) y al arrancar: una prueba que no acabó se marca interrumpida antes, y un enlace
    en `run/` o en `trial-pieces` se quita él mismo, sin recorrerlo.
  - **La página:** un borrador de receta o skill enseña el formulario del editor (`SkillForm`), con el
    nombre y el tipo fijos en un cambio, la prueba en su tarjeta y «Crear la receta», «Crear la skill»
    o «Guardar». Una propuesta del otro tipo que el del borrador pregunta antes de cambiarlo, nombrando
    los dos; con nada escrito a mano, lo cambia. Las marcas del título y «Creado en esta sesión» van
    por tipo, con su icono, y abren la pieza en Recetas o en Skills.
  **Retocar a mano:** una rutina nace hablando con una sesión, de una plantilla o en «Nueva rutina»,
  y se retoca en la pestaña **Ajustes** de su lienzo: **Qué hace**, **Cuándo** y **Avisos y
  ejecución**. Cada campo que se cambia a mano se guarda al momento —el texto al salir o tras una
  pausa, un selector al elegir— con el `rev` que leyó: uno viejo es 409 `changed` con la rutina
  actual, comprobado dentro de `Routines.update`, donde se escribe, y el campo vuelve a lo que el
  servidor tiene. El aviso de guardado trae «Deshacer». Las instrucciones de una rutina con IA y sin
  receta son un campo de texto; el proyecto, la receta y sus datos y la orden de terminal de una
  automática (sin IA) se leen, y solo
  cambian con «✦ Mejorarla con IA» o «✦ Cambiarlo con IA», que abre la sesión. Un cambio con IA a
  medias es un aviso arriba, con «Seguir con él» y «Descartarlo»; el resto sigue a la vista y sus
  campos esperan. Mientras está abierto, `POST /api/routines/:id` responde 409 `editing` a lo que
  cambia a mano, con `rev` o sin él; solo pasan la pausa y «Usar OpenCode» (asistente, modelo y
  esfuerzo, y su «Deshacer»). Un texto rechazado así se queda en su campo sin guardar y lo dice;
  se guarda cuando la persona lo vuelve a editar, como el de un 409 `changed`. Lo que espera la pausa
  cuando la página se va (`pagehide`) sale en una sola petición con `keepalive` y todos los campos
  (una segunda que esperase a la primera ya no saldría); por encima de los 64 KB que el navegador
  admite con `keepalive`, sale sin él. El selector de horario
  (`src/shared/schedule.ts`) lee un cron como uno de sus modos (cada día, de lunes a viernes, algunos
  días, cada mes del 1 al 28, cada 1, 2, 3, 4, 6, 8 o 12 horas) o como «Avanzado», y un horario que no
  se toca se devuelve tal cual, también uno que solo «Avanzado» enseña. «Avanzado» (escribir el cron)
  solo se ofrece con las herramientas de desarrollo encendidas (`technicalOn()`, los módulos, no el
  nombre del perfil); sin ellas, solo aparece en una rutina ya guardada con un cron que los otros
  modos no dicen, que se lee «Horario «…»» y se guarda igual. `GET
  /api/routines/preview?schedule=…` dice si es válido y sus tres próximas ejecuciones en el reloj del
  servidor. El modelo y el esfuerzo (de los modelos del asistente de la rutina),
  los permisos y dónde corre se cambian en Ajustes con los mismos menús que la tarjeta de
  propuesta y se guardan al elegir, con «Deshacer»; un esfuerzo que el modelo nuevo no admite vuelve
  al del modelo, y una rutina de plantilla sin modelo sigue «por defecto» hasta que se elige uno.
  «Saltarse los permisos» solo se ofrece si Ajustes lo permite; un modelo sin Auto deja los permisos
  en Manual; con su asistente apagado, el modelo se dice y no se ofrece; «en un worktree» se rechaza
  sin Worktrees (`module_disabled`) o sin git (`not-a-repo`), y una rutina que ya lo tiene siempre
  puede volver a la carpeta. `POST /api/routines/:id` no acepta `command` (400): la orden de un
  script solo cambia por una propuesta que la persona acepta, que la sesión prueba antes; tampoco un
  `prompt` vacío, ni en una rutina automática (sin IA) o con receta. Un horario cambiado no toca
  `lastCheck`: en el caso normal la nueva hora cuenta «a su hora»; retenida por el límite del plan sale
  «recuperada» o se salta según «Si está apagado», y retenida por el cierre, «a su hora», siempre con el
  horario nuevo.
- **Rutinas con pasos (flujos): el formato** (`src/core/flows/`, una puerta: `index.ts`). Un flujo
  es una rutina de tipo `flow` con varios pasos, de código o con IA, que se reparten el trabajo
  **caso a caso** (una factura, un documento) y pueden pedir la decisión de la persona en cada
  caso. Es de Battuta y vale igual con cualquier asistente: lo escribe una sesión con sus
  herramientas de siempre y Battuta lo valida, lo ensaya y lo corre. Lo que sigue es el formato y
  sus reglas, el ensayo, cómo corre una vuelta, los pasos de IA, el estado guardado (tarjetas de «Te
  toca», reinicios, registro), la rutina `flow` en el servidor (proponer, la tarjeta, crear la copia
  fija, lanzar, «Qué hace»), el paso de código de verdad con su encierro, `try_flow` y las pruebas.
  - **Dónde vive el borrador.** En el proyecto, en `.battuta-project/flujos/<nombre>/` (`<nombre>`,
    minúsculas, cifras y guiones): `flujo.json`, los scripts de Python y lo que comparten, las
    instrucciones de la IA (`.md`), los esquemas de lo que la IA devuelve (`.json`) y `ejemplos/`.
    Los ficheros que empiezan por `.` y las carpetas `__pycache__` no cuentan: ni entran en la huella
    ni se copian. Un enlace simbólico en la carpeta del flujo la invalida, también uno puesto en lugar
    de un fichero entre listarlo y leerlo (se abre sin seguir enlaces); un fichero con otro nombre en
    el disco (un enlace duro) también (`hard-link`), y dos nombres que solo cambian en mayúsculas o
    en la forma de un acento, o `Ejemplos/` con mayúscula (`same-name`): un Mac o Windows los toma
    por uno.
  - **`flujo.json`, versión 1.** Un objeto estricto (un campo que no conoce lo rechaza):

    ```json
    {
      "version": 1,
      "casos": { "carpeta": "facturas", "patron": "*.pdf",
                 "nombre": { "uno": "factura", "varios": "facturas" } },
      "pasos": [
        { "id": "leer", "tipo": "ia", "modo": "leer", "instrucciones": "leer.md",
          "esquema": "leer.schema.json", "si_vacio": { "legible": false },
          "explica": "Lee la factura y saca número, proveedor, base, IVA y total." },
        { "id": "comparar", "tipo": "python", "script": "comparar.py", "lee": ["pedidos.csv"],
          "explica": "Busca el pedido del proveedor y calcula lo que debía costar." },
        { "id": "nota", "tipo": "ia", "modo": "redactar", "instrucciones": "nota.md",
          "hechos": "comparar.hechos_nota", "si": "comparar.estado != correcta",
          "explica": "Escribe la nota para el proveedor con los hechos de la cuenta." },
        { "id": "revisar", "tipo": "visto_bueno", "si": "comparar.estado != correcta",
          "campos": [ { "nombre": "Diferencia", "campo": "comparar.diferencia" },
                      { "nombre": "Nota", "campo": "nota.texto" } ],
          "salidas": [ { "id": "pedir_correccion", "texto": "Pedir corrección" },
                       { "id": "aceptar", "texto": "Aceptar la diferencia" } ],
          "explica": "Te enseña la factura que no cuadra para que decidas." },
        { "id": "exportar", "tipo": "python", "ambito": "vuelta", "script": "exportar.py",
          "escribe": "salida", "explica": "Rehace la hoja y deja el informe del día." }
      ],
      "resultado": { "numero": "leer.numero", "estado": "comparar.estado",
                     "diferencia": "comparar.diferencia" }
    }
    ```

    - `casos`: qué es un caso. `carpeta` es una carpeta del proyecto; cada fichero normal de esa
      carpeta (sin bajar a subcarpetas, sin enlaces) cuyo nombre cumple `patron` (solo `*` y `?`, sin
      barras, sin distinguir mayúsculas: un escáner que escribe `.PDF` no se queda fuera) es un caso. `nombre` es para la pantalla («4 facturas» y no «4 casos»).
    - `pasos`: de 1 a 20, en orden. Cada uno con `id` (minúsculas, cifras y `_`, único), `tipo` y
      `explica` (una o dos frases con palabras del trabajo, para la ficha). Cuatro tipos:
      `python` (`script`, y opcionales `lee`, la lista de ficheros del proyecto que necesita, y
      `escribe`, la carpeta del proyecto donde deja lo suyo, y `red`, si sale a internet), `ia` con `modo: "leer"`
      (`instrucciones`, `esquema` y opcional `si_vacio`, lo que devuelve sin preguntar cuando el
      documento no tiene texto), `ia` con `modo: "redactar"` (`instrucciones` y `hechos`, el campo con
      los únicos hechos que puede usar) y `visto_bueno` (`campos`, de 1 a 12, cada uno con su `nombre`
      en pantalla, y `salidas`, de 1 a 8, cada una con su `id` y su `texto`). Un paso `ia` puede
      llevar `modelo`; sin él usa el de la rutina. También `conector` y, en el paso de IA general,
      `herramientas` («Pasos que salen a internet»).
    - `ambito`: `caso` (por defecto: corre una vez por caso) o `vuelta` (`python` o un paso de IA
      general: corre una vez por vuelta, cuando ningún caso de la vuelta se mueve ya).
    - `si`: el paso solo corre si se cumple. Un campo con `==`, `!=` o `en`
      (`comparar.estado en [diferencia, sin_pedido]`); el valor es `true`, `false`, `null`, un número
      o un texto (sin comillas si son letras, cifras, `_`, `-` o `.`; si no, entre comillas dobles).
      Un campo que no está, o de un paso que no corrió, vale `null`. Nombra un campo de un `python`
      anterior, lo que la persona eligió en la decisión o `<paso>.fallo` (si Battuta marcó ese
      paso como fallado, aunque sea de IA o conector: lo pone Battuta, no el modelo), nunca otro
      campo de la IA. Lo que no cabe en esto va en un script.
    - `si_falla`: qué hace el paso de un caso si falla. `parar` (por defecto, o sin decirlo): el caso
      falla con el paso y el motivo, y la vuelta siguiente lo toma. `seguir`: el caso no se para, el
      paso deja `{ "fallo": "…" }` con su fallo en palabras, el registro lo apunta como fallado y
      seguido, y los pasos siguientes corren (un `si` lo pregunta con `<paso>.fallo != null`). Vale
      en `python`, `ia`, `conector` y `dejar` de un caso; no en la decisión, el reparto ni los
      pasos de vuelta (regla `si-falla`). Un fallo de confirmación de un conector (sin el «Sí» de la
      persona) nunca se convierte en «seguir»: para el caso.
    - `modelo` de cada paso de IA: el que la persona tiene, para clasificar o leer un campo corto con
      uno barato y redactar con uno mejor; sin él, el de la rutina.
    - Un campo se nombra `<paso>.<campo>`: la clave de primer nivel del objeto que dejó ese paso.
      `resultado` nombra los campos de cada caso que se comparan con los ejemplos y que ven los casos
      siguientes; un paso que no corrió deja `null` en los suyos.
  - **Abierto y universal: lo que entra, el reparto, el paso de IA general y lo que sale**
    (`input.ts`, `split.ts`, `output-rules.ts`, `open-output.ts`). Battuta no enumera tipos de caso
    ni formatos: si la IA o Python lo pueden hacer, se hace, y Battuta pone solo frenos de seguridad.
    La forma de arriba (`casos.carpeta` y `patron`, `leer`, `redactar`, `escribe`) sigue igual.
    - `entradas: [{ id, tipo, explica, acepta? }]`, de 1 a 5: cada cosa que entra es una `carpeta`
      (un lote que el reparto divide) o un `fichero` (algo que leen todos los casos, como la hoja de
      pedidos), con su `id` propio y, en un fichero, `acepta` (las extensiones que toma: `.csv`). La
      forma de antes, `entrada: { tipo, explica }`, se lee como una entrada llamada «entrada»;
      `tipo: nada` es ninguna. La ruta no la escribe la sesión: la elige la persona, una a una, con
      el selector al pulsar «Crear» (`flowInputs`, por el `id` de cada una), dentro o fuera del
      proyecto, y se guarda con la rutina (`flow.inputs`); la tarjeta (`inputs`, y la primera
      también en `input`), el selector y «Qué hace» (`chosen.inputs`) la enseñan. Se comprueba al
      crear y en cada vuelta: ruta completa, que esté, del tipo pedido, con una de las extensiones
      que toma y por su ruta real fuera de los sitios prohibidos, de las carpetas de Battuta y, en
      un servidor, de sus carpetas del sistema (cada núcleo solo atiende a su persona). Con
      `entradas`, `casos` solo lleva `nombre`. La tarjeta pinta una ficha por cada cosa que pide
      (cada entrada con su selector de carpeta o de fichero filtrado por `acepta`, la carpeta de
      salida, «mover en vez de copiar» donde `output.places`, apagado, y los topes) y «Crear» queda
      apagado hasta elegirlas. El selector abre en lo que ya tiene la ficha, o en la última carpeta
      elegida en esa misma tarjeta (la de un fichero), o en el proyecto; al elegir una carpeta
      enseña también sus ficheros, atenuados y sin poder elegirlos. Con la misma carpeta de entrada
      y de salida, la ficha de salida dice que está bien: lo que deja la rutina no vuelve a entrar. En un cambio de una rutina ya creada (`replaces`) las fichas empiezan
      con lo que la rutina tiene (lo eligió la persona, nunca la sesión), «listo» y editables: cada
      entrada que sigue con el mismo `id` y tipo, la salida, sus topes y «mover» (solo si el flujo
      nuevo aún deja los casos en otro sitio); una entrada nueva sale por completar. **Cambiar lo elegido** después: «Cambiar» en «Qué hace» abre las
      mismas fichas y las manda a `POST /api/routines/:id/flow/chosen` (`flowInputs`,
      `flowOutput`, `flowLimits`, `flowMove`), que las comprueba igual que «Crear», con los mismos
      códigos, y las guarda solo si pasan todas; la versión, su aceptación y su casilla no cambian,
      deja una línea `flow.chosen` en la auditoría y la vuelta en marcha sigue con lo que ya leyó.
      A otra persona, `404`, como el resto de rutas de rutinas.
    - **Una vuelta lee lo elegido una vez:** cada fichero normal (cuatro carpetas hacia abajo como
      mucho, sin enlaces ni ocultos; 2.000 ficheros, 50 MB cada uno y 500 MB entre todos, contando
      todas las entradas: pasado un tope no arranca y lo dice), su clave por sus bytes; uno tocado en
      el último minuto espera. Un paso recibe la copia en `entrada/` con nombres fijos
      (`entrada/f0001.pdf`; con varias entradas, `entrada/<id>/f0001.csv`) y en `entrada.json` la
      primera entrada también arriba (`tipo`, `nombre`, `ficheros` con `nombre` original como dato,
      `fichero`, `clave`, `tamano`) y todas en `entradas`, cada una con su `id`.
    - **El reparto es un paso:** un `python` con `ambito: "reparto"`, el primero, una vez por vuelta,
      que recibe lo elegido y deja `{ "casos": [{ "nombre", "clave"?, "fichero"?, "datos"? }] }`
      (10.000 como mucho): ficheros, filas, clientes o lo que sea. **Qué hace que un caso sea nuevo**
      lo dice el flujo: la clave de un caso es su `clave` si la da (por ejemplo, cliente y semana:
      el cliente que sigue debiendo vuelve a pasar la semana siguiente, y no dos veces en la misma),
      si no los bytes de su fichero (la misma que en la forma de arriba), sus datos o su nombre. Un caso puede no tener fichero; sus pasos ven `caso.datos`. Sin reparto, la vuelta es
      un caso, nuevo en cada vuelta, con lo elegido entero. Si el reparto falla no corre ningún caso.
      Lo que deja el reparto se guarda con cada fichero que nombró por su nombre y su clave
      (`#ficheros`): una vuelta retomada tras un reinicio vuelve a leer lo elegido, y cada caso
      encuentra su fichero por ellos, nunca por su sitio en la lista (los nombres fijos cambian si
      llega o se va un fichero). Un caso cuyo fichero ya no está, o cambió, falla y lo dice; la
      vuelta siguiente lo toma como esté. Con reparto, los pasos de cada caso reciben además lo que
      entra como fichero (la hoja de pedidos), no la carpeta que el reparto dividió; sin reparto, la
      vuelta es un caso con todo lo elegido.
    - **El paso de IA general:** `tipo: "ia"` sin `modo`, con `instrucciones`, `esquema` opcional
      (sin él deja `{ "texto" }`), `documento: true` (el documento del caso) y `datos` (campos de
      pasos anteriores o `caso`, los datos del caso). Lo que recibe va como contenido de fuera, la
      respuesta con esquema la comprueba Battuta y sus `citas` se miran contra ese contenido.
      `leer` y `redactar` son dos formas suyas.
    - `salida: { explica }`: los pasos sin `escribe` dejan cualquier fichero, sin lista de
      extensiones, en la carpeta que la persona elige con el selector (`flowOutput`, nada oculto en
      el camino; puede ser la misma carpeta que lee: lo que la rutina deja, apuntado en
      `flow.outputs`, nunca vuelve a entrar como caso). Frenos: nada que se ejecute al abrirlo
      (programas, scripts y accesos directos de Windows, macOS y Linux por su extensión, también en
      una carpeta como `Informe.app`; un fichero con permiso de ejecución; Office u OpenDocument con
      macros; también hojas de texto que Excel abre con fórmulas, como `.slk`, imágenes de disco,
      complementos de Office y scripts de Python); un CSV o TSV sale con sus fórmulas como texto; un
      documento de Office u OpenDocument se lee parte por parte con el lector de XML de Battuta
      (cualquier prefijo, entidades y CDATA; se leen como XML las partes con extensión `.xml`,
      `.rels` o `.vml` y, además, las que `[Content_Types].xml` declara XML, no por su carpeta: un
      tipo declarado nunca saca una parte del freno; solo UTF-8 o UTF-16; un zip con más de 10.000
      partes, o con una parte dos veces aunque cambien las mayúsculas, se rechaza entero). Una parte
      que no es XML se mira por lo que es: un paquete dentro (el libro de un gráfico de PowerPoint o
      de Word) se mira con estos mismos frenos, hasta tres niveles; un objeto del Office antiguo, por
      macros y por un fichero empaquetado dentro; un programa o un script se rechaza; lo demás
      (imágenes, ajustes de impresora) sale. **Decisión: en Excel, las fórmulas seguras se permiten.**
      Cada fórmula (de una celda, un nombre, una validación, un formato o el rango de un gráfico), leída
      por partes (los textos entre comillas dobles y los nombres de hoja entre comillas simples, con
      la comilla doblada dentro, aparte; lo que va entre corchetes, como las columnas de una tabla,
      también, y una comilla dentro de unos corchetes o un corchete sin cerrar se rechaza), solo puede usar funciones de una lista de permitidas (`SAFE_FUNCTIONS`):
      matemáticas, estadística, texto, lógica, fechas y búsquedas dentro del mismo libro (`SUM`,
      `SUMIFS`, `AVERAGE`, `COUNTIFS`, `ROUND`, `IF`, `IFERROR`, `TEXT`, `DATE`, `EOMONTH`, `XLOOKUP`,
      `INDEX`, `MATCH` y otras igual de puras). Cualquier otra función (`HYPERLINK`, `WEBSERVICE`,
      `INDIRECT`, `CELL`, funciones de macro o de usuario), una referencia a otro libro (`[1]Hoja!A1`,
      una ruta, una URL) o DDE (una `|` fuera de textos, nombres y corchetes) se rechaza. **Un OpenDocument (`.ods`, `.odt`, `.odp`) lleva solo
      valores:** cualquier fórmula, esté donde esté (celda, nombre, validación, formato condicional),
      se rechaza. Se rechaza también una relación con destino fuera del
      paquete (plantilla remota, imagen enlazada, otro libro; un enlace que se pulsa, a http, https o
      mailto, vale): la marcada `TargetMode="External"`, o con esquema, nombre de red o que sube por
      encima de la raíz; el destino se resuelve desde la carpeta de la parte que lo nombra, así que
      `/xl/charts/chart1.xml` o `../drawings/drawing1.xml` son partes del propio paquete. Los
      elementos de DDE se reconocen por su nombre (`ddeLink`, `dde-source`…), un `xlink:href` de fuera y los campos de Word que traen algo o llaman a otro
      programa (DDE, INCLUDEPICTURE…; cada campo se mira por separado); nunca pisa un fichero: cada vuelta deja uno nuevo con la fecha
      y la hora de la vuelta en el nombre (`informe-2026-12-10-0930.md`, y `-2` si ese ya está), y
      antes de escribir apunta qué nombre tocó a esa vuelta, caso, paso y fichero (`flow.outputs.slot`):
      un paso repetido tras un corte reemplaza ese fichero suyo (si la persona no lo tocó) y no deja
      otro. **Cómo se escribe cada salida** (`src/core/flows/writing.ts`, `open-writing.ts`): cada
      paso de código que deja ficheros en la carpeta elegida (no el reparto) lo dice con `escritura`,
      la persona lo ve y lo cambia en la tarjeta y en «Cambiar» (`flowWriting`, guardado con la
      salida solo donde difiere de lo que propone el flujo) y «Qué hace» lo dice en una línea:
      `"mismo"`, **siempre el mismo, reemplazado** (un Excel de registro): con su nombre, sin fecha;
      antes de reemplazarlo Battuta guarda la versión que hay en sus propios datos, nunca en la
      carpeta de la persona (`flow.kept`, los bytes por su sha256 en `flow-kept/` de la carpeta de
      datos; 20 versiones de la rutina por fichero y 90 días; un barrido diario quita lo viejo también
      de una rutina que ya no corre), y guarda también lo que escribe cada vuelta. Reemplaza solo un
      fichero que esa rutina escribió en ese sitio: tal como lo dejó, o cambiado por la persona entre
      vueltas, y entonces se guarda primero su versión («tuya», `why: person`), que no cuenta en las
      20 y solo vence a los 90 días. «Dejó» de una vuelta ofrece «Volver a esta versión» mientras se
      guarda la suya y «Volver a la tuya» mientras haya una versión de la persona con esa vuelta
      (`flow.kept.run`): la que se guardó al reemplazar y la que se guarda al volver desde ella;
      un fichero de ese nombre que la rutina nunca escribió, algo que no es un fichero normal, uno de
      más de 64 MB o una versión que no se pudo guardar: no se toca y el de la vuelta queda con fecha
      («con otro nombre»). `"nuevo"`, **uno nuevo cada vuelta** (informes): con fecha, «Guardar solo
      los últimos 30» encendido de serie (cualquier número entero desde 1, o «todos»). Cuenta vueltas,
      no ficheros: de esa serie (el mismo paso y el mismo fichero de `salida/` a lo largo de las
      vueltas, `flow.outputs.series` con su `run`) se quedan los de las últimas N vueltas, la que
      corre una de ellas y nunca tocada; los más viejos van a la Papelera de Battuta (7 días),
      solo si siguen siendo los bytes que dejó la rutina (por su huella): lo que la persona tocó,
      renombró o quitó es suyo, no se mueve y deja de contar. Solo mira la carpeta elegida ahora: lo
      que la serie dejó en otra carpeta no se toca y deja de contar. `"por_caso"`, **uno por caso** (un Word por cliente): con fecha y se
      quedan todos. Sin `escritura` (un flujo de antes), un paso del final de la vuelta es «uno nuevo»
      y uno de cada caso «uno por caso», y nunca se recorta nada. Topes de 100 ficheros, 20 MB
      cada uno y 100 MB entre todos, que la persona sube hasta 1.000, 64 MB y 512 MB
      (`flowLimits`). Si algo no cumple, el paso falla y no se escribe nada. Un ensayo lo comprueba
      todo y no escribe nada.
    - **Los frenos como opciones** (`OutputAllow` en `output-rules.ts`, `FlowAllow` en
      `publish.ts`): todos puestos de serie; solo la persona quita uno, para una rutina, en la tarjeta
      («Crear», `flowAllow`) o con «Cambiar» (`POST /api/routines/:id/flow/chosen`), y se guarda con la
      rutina (`flow.allow`, solo los quitados, cada uno `true`; una Battuta anterior lo quita al
      guardar y vuelven a estar puestos). Una propuesta de una sesión no lleva ninguno. `anyFormula`
      deja pasar cualquier fórmula (también en OpenDocument y en un CSV, que sale sin neutralizar)
      menos las que llaman a otro programa, que siguen con `runnable` (en un CSV se mira cada trozo
      que una hoja leería como fórmula, `csvFormulas`; en OpenDocument, la función `DDE` y `|`), y
      lo que un documento trae de fuera al abrirse (otro libro, conexiones de datos, relaciones
      externas, `xlink:href` de fuera, campos de Word que incluyen algo); `runnable`, las macros, lo
      que se ejecuta al abrirlo (por extensión, por permiso o un programa dentro), lo empaquetado
      dentro y DDE (en una fórmula, como elemento o como campo de Word); mientras DDE siga rechazado,
      una comilla dentro de unos corchetes o un corchete sin cerrar también; `noTops`, sin topes de
      ficheros ni de tamaño (el paso tampoco tiene tope de fichero, de carpeta ni de lo que lee; su
      tiempo, su memoria y el espacio libre del disco siguen); `otherIndex`, librerías del índice que
      nombra el flujo además de PyPI, obligatorio para crear uno así (`400 flow-allow`, `reason:
      index`). Uno que el flujo no tiene es `400 flow-allow` con `not-asked`. Cada cambio queda en la
      auditoría (`flow.chosen … allow=…`). Cuando un freno que se puede quitar es lo único que para lo
      que sale, el motivo lo nombra («a brake the person can turn off on the routine's card: «allow
      any formula»»), para que la sesión se lo diga a la persona en vez de rodearlo. Un ensayo de
      `try_flow` los aplica todos; «Probar» en la tarjeta manda los frenos y topes que la tarjeta tiene
      en ese momento (`POST …/flow/try` con `flowAllow` y `flowLimits`, las mismas reglas que «Crear»),
      y el ensayo los usa (`CardTrial`): lo que la persona ve es lo que se prueba. El del índice
      también: con él puesto, «Probar» no prueba nada (`index-brake`) ni pregunta en la sesión. Nunca son opciones las carpetas del sistema y de Battuta, ni que un paso reciba
      claves. Una rutina sin carpeta de salida guardada (una Battuta anterior la
      quita al guardar) para con `no-output` en vez de terminar sin dejar nada.
    - **Dejar el propio caso en otro sitio:** un paso `tipo: "dejar"` con `carpeta` (y `nombre`
      opcional), campos de un paso anterior (de IA o de código), deja el fichero del caso en esa
      subcarpeta de la carpeta de salida (dos niveles como mucho, con los frenos de un nombre: nada
      oculto, ni `..`, ni lo que se ejecuta al abrirlo; lo que diga la IA nunca sale de ella), con su
      nombre o `-2`, `-3`… si ya hay otro: nunca pisa nada. Necesita `entrada` y `salida`. **Por
      defecto copia** los bytes que la vuelta tomó; **mueve** (copia y borra el original) solo si la
      persona lo eligió al crear la rutina (`flowMove`, solo donde la tarjeta dice `output.places`;
      «Qué hace» lo dice en `chosen.move`), y el original solo se borra si sigue siendo esos bytes y
      está dentro de lo que la persona eligió. Deja `{ destino, movido }`. En un ensayo se comprueba
      el destino y no se escribe nada.
    - **Pasos después de la decisión:** el caso espera el clic y luego sigue. La decisión deja
      `{ salida, texto, comentario }`; una de sus salidas puede llevar `edita` (un campo de un paso
      anterior): la tarjeta enseña ese texto para cambiarlo (`edita.valor` en `salidas`) y lo que
      escribe la persona (`texto` al contestar, 20.000 caracteres como mucho) llega a los pasos
      siguientes como `<paso>.texto`. El caso que espera guarda con él lo que dejaron sus pasos, su
      fichero y sus datos (`flow.cases.progress`, bajo `#caso`); la tarjeta lleva `next`. Al decidir,
      el caso pasa a `decided` y la rutina sigue enseguida en una vuelta suya (`trigger: decision`)
      que no toma nada nuevo; si había otra vuelta en marcha, al acabar esa. Los pasos de antes no
      vuelven a correr, y una vuelta cortada a medias se retoma al arrancar como cualquier otra. Una
      vuelta normal también sigue los casos decididos que quedaran. El caso sigue con la versión del
      flujo que hizo su tarjeta (la de la vuelta de la tarjeta), no con una publicada después: una
      vuelta de clic por versión, y una vuelta normal deja los de otra versión para una vuelta de
      clic al acabar. **La decisión queda fija en cuanto una vuelta toma el caso:** tomarlo y
      cambiar la decisión escriben la misma fila de reclamo (`flow.claims`, por el caso y la decisión
      en vigor), y de las dos solo pasa la primera; la vuelta lee la decisión en vigor al tomarlo, no
      al empezar. Cambiarla después es `409 changed-elsewhere`. **Un fallo o un aplazamiento tras el
      clic no bloquea la rutina:** un paso que falla deja el caso en `failed` con su decisión, y
      ninguna vuelta lo vuelve a tomar desde el principio; uno aplazado (el tope del día, el
      proveedor caído) vuelve a `decided` con lo que dejaron sus pasos, y la vuelta siguiente (o el
      clic siguiente) sigue desde ahí. Una tarjeta que ya existe se vuelve a abrir, nunca tumba la
      vuelta. Una vuelta de clic que falla o para deja una fila fallida en las vueltas de la rutina
      (cuenta en lo que pide atención); la que va bien no deja ninguna.
    - **El paso del final, abierto:** un paso de vuelta, script o IA general, recibe todos los casos
      de la vuelta en `casos` (`nombre`, `clave`, `estado`, `resultado`, `decision`, `fallo`; en un
      paso de IA, `datos: ["casos"]`) y lo que dejaron los pasos de vuelta de antes (`pasos`, o
      `datos: ["<paso>.<campo>"]`). Agrupa por lo que quiera: Battuta no tiene un «agrupar por».
      Corren una sola vez por vuelta. Si quedan tarjetas de la vuelta con pasos detrás, esperan:
      corren al decidir la última, en la vuelta de ese clic, con todos los casos de la vuelta
      (la vuelta queda apuntada con `final: left` y la que los corre con `final: ran`). Una tarjeta
      sin decidir nunca bloquea la hoja de otra vuelta: si llega la vuelta siguiente con tarjetas
      pendientes de la anterior, esa corre su paso final (al acabar, o al decidir su última tarjeta)
      con sus casos y los de las vueltas que esperaban, con los pendientes como `esperando`; lo que
      se decida después entra en el paso final siguiente. Una vuelta parada en medio queda con
      `final: left` y entrega sus casos al paso final siguiente.
    - **Los ejemplos** de un flujo con `entradas` llevan en `ejemplos/entrada/` una carpeta como la
      que elegirá la persona (o un solo fichero); con varias entradas, cada una en
      `ejemplos/entrada/<id>/`, una carpeta o un fichero como el que se elegirá. El ensayo lo reparte
      y compara cada caso con `esperado.json` por su nombre (uno sin respuesta, o una respuesta sin
      caso, es un fallo).
  - **Las reglas que el formato comprueba** (una definición que no las cumple no se ensaya ni se
    propone, y la respuesta dice cuál y dónde):
    1. **Todo dentro del proyecto.** `casos.carpeta`, cada `lee` y `escribe` son rutas relativas (lo que elige la persona, no):
       sin `..`, sin ruta absoluta ni barra invertida, sin partes vacías, sin ninguna parte que
       empiece por `.` (ni `.git`, ni `.battuta-project`, ni ocultas) y sin un nombre que Windows no
       pueda guardar (`CON`, `:`, punto o espacio al final: el proyecto puede ir a un Windows por una
       carpeta sincronizada). Al leer el flujo se miran por
       su ruta real: un enlace que sale del proyecto o una ruta en un sitio prohibido lo rechazan.
       `escribe` no puede ser la raíz del proyecto.
    2. **Un `si` solo nombra campos de un paso `python`** anterior del caso o lo que eligió la persona
       en la decisión (`revisar.salida`). Si un caso llega o no a la persona lo decide una cuenta
       fija, nunca lo que contestó la IA: un documento con órdenes escondidas puede torcer lo que la
       IA lee de él, pero no saltarse la decisión.
    3. **Un caso pregunta una vez:** hay como mucho una decisión; detrás puede haber pasos de caso.
    4. **Los pasos de vuelta van al final**, son `python` o de IA general y no llevan `si`. Hace falta
       al menos un paso de caso.
    5. **Cada campo nombrado** (`si`, `hechos`, `campos`, `resultado`) es de un paso de caso que va
       antes (en `resultado`, cualquiera de caso) y nunca de un paso de vuelta.
    6. **Los ficheros nombrados están en el flujo:** `script` acaba en `.py`, `instrucciones` en
       `.md` y `esquema` en `.json` (un objeto JSON), con rutas relativas dentro de la carpeta del
       flujo y fuera de `ejemplos/`. El `esquema` es uno que Battuta comprueba (la parte de JSON
       Schema de la respuesta JSON de la pregunta corta, con un objeto arriba).
    7. **Topes del flujo:** solo texto UTF-8, 40 ficheros, 256 KB cada uno y 1 MB entre todos (sin
       contar `ejemplos/`).
    8. **Las librerías** (`librerias`, opcional): cada una con `nombre` (el de PyPI), `version`
       exacta (nunca un rango) y `wheels`, el sha256 de su wheel por sistema (`darwin-arm64`,
       `darwin-x64`, `linux-x64`, `linux-arm64`, `linux-x64-musl`, `linux-arm64-musl`, `windows-x64`,
       `windows-arm64`) o `todas`, sola, para un wheel de Python puro (`py3-none-any`). Ninguna dos
       veces (por su nombre normalizado). Las dependencias van declaradas igual que las demás.
       `indice`, opcional, otro índice además de PyPI (un repositorio simple, PEP 503 o 691): https,
       nunca este equipo ni la dirección de metadatos de una nube, en ninguna forma de escribirla, sin
       usuario ni contraseña, sin consulta ni fragmento, ni PyPI; una red privada se escribe como otra
       dirección y el ajuste `flowsPrivateNetworks` decide si se llega. La tarjeta lo enseña y la
       persona tiene que quitar ese freno.
  - **Las dos huellas.** La **del flujo** es un sha256 de la lista ordenada de los ficheros del
    flujo (ruta y sha256 de cada uno, `ejemplos/` aparte) y del modelo resuelto de cada paso `ia`:
    cambia si cambia un byte de un script, una instrucción, un esquema o `flujo.json` (pasos, `si`,
    `lee`, `escribe`, carpeta y patrón), o el modelo que usaría. La **de los ejemplos** es lo mismo
    sobre todo `ejemplos/`. El resultado de un ensayo se apunta con las dos. Fuera de las huellas, a
    propósito: el horario y los avisos (ajustes de la rutina), los datos que lee (`pedidos.csv` es
    dato, no programa) y lo que trae Battuta (el lanzador de los scripts, los lectores, Python).
  - **Los ejemplos** (`ejemplos/`): `casos/`, los ficheros de ejemplo; `esperado.json`, lo que debía
    salir; y `datos/`, una copia de cada fichero que leen los pasos (`datos/pedidos.csv` para
    `lee: ["pedidos.csv"]`): el ensayo lee solo de ahí, nunca del proyecto, para que no dependa de
    cómo esté hoy y lo que lee quede dentro de la huella de los ejemplos. Sin esa copia, los
    ejemplos se rechazan. La
    respuesta de cada ejemplo la da la persona, no la saca la sesión de lo que contesta el flujo.

    ```json
    { "fecha": "2026-11-19", "tolerancia": 0.01,
      "casos": { "gen-9001.pdf": { "estado": "correcta", "diferencia": 0 },
                 "gen-9003.pdf": { "estado": "sin_pedido", "diferencia": null } } }
    ```

    `fecha` es la de la vuelta con la que se ensayan, para que el resultado salga igual hoy que
    dentro de un mes. Cada fichero de `casos/` (sin subcarpetas) cumple el patrón y tiene su entrada, y
    cada entrada su fichero; una entrada solo nombra claves de `resultado` y se comparan las que nombra: un número
    con la `tolerancia` (por defecto 0), lo demás igual. Topes: 500 ficheros, 10 MB cada uno y 50 MB
    entre todos.
  - **El ensayo.** Pasa los casos de `ejemplos/casos/` por nombre, con la fecha de `esperado.json`,
    la historia vacía y en memoria (no lee ni escribe el estado de la rutina) y sin tocar el
    proyecto, y dice «N de M»: cuántos casos dieron lo que debía salir, cuáles no (qué campo, qué
    salió y qué se esperaba, en qué paso fallaron y por qué, o de qué ejemplo son copia exacta: dos
    ejemplos con los mismos bytes son un solo caso y el segundo no cuenta como acierto), cuántos pedirían la decisión de la persona, el coste
    de la IA (en dólares, o «desconocido» si un proveedor no lo da) y si los pasos de vuelta fueron
    bien. Su memoria entre vueltas es la de `ejemplos/estado.json` si existe (un objeto JSON), y si no
    `{}`; nunca la de la rutina.
  - **Cómo corre una vuelta.** Los casos van de uno en uno, por nombre. La clave de un caso es el
    sha256 de su fichero: dos ficheros iguales con otro nombre son un caso (la vuelta cuenta la
    repetida) y un caso ya terminado o esperando no vuelve a pasar. Cada paso deja un objeto JSON
    con su nombre. Un paso que falla cierra su caso como fallado (con el paso y el motivo) y la vuelta
    sigue con el siguiente; con `si_falla: "seguir"` no lo cierra: deja `{ "fallo": "…" }`, el
    registro lo apunta como fallado y seguido y los pasos siguientes corren. Un `visto_bueno` deja el
    caso esperando, con sus campos ya resueltos y sus salidas. Cuando ningún caso se mueve ya, corren
    los pasos de vuelta, una vez.
  - **Reintentos solos** (`retry.ts`). Un paso que sale fuera (un `conector`, un paso de IA con
    `herramientas`, un `python` con `red`) se reintenta dentro del mismo caso hasta dos veces más, a
    los 1 y 3 segundos, solo si el fallo es de red o de un servicio caído (no conecta, tiempo
    agotado, 429, 5xx); cada intento es una fila del registro con su número. Lo determinista (el
    error de un script, un esquema) no se reintenta. Una herramienta de un conector que cambia algo
    y se corta después de enviarla (sin respuesta, tiempo agotado) no se repite: el caso queda
    `unreviewed`, para que la persona lo mire a mano con el aviso de que se compruebe antes de
    repetir, porque puede haber llegado; una que solo consulta sí se repite. Un paso de IA con
    `herramientas` que en ese intento ya llamó a una herramienta que cambia algo tampoco se
    reintenta entero: el caso queda `unreviewed` igual. Un fallo por la confirmación que falta para
    una herramienta nunca se reintenta ni pasa a «seguir».
  - **Entrada y salida de un paso `python`.** El paso recibe en su carpeta de trabajo `entrada.json`,
    `anteriores.jsonl`, el fichero del caso con un nombre fijo (`caso` y su extensión, en minúsculas;
    el nombre original, que puede venir de fuera, viaja como dato) y lo que declara en `lee`.
    `entrada.json` lleva `caso` (`fichero`, `nombre`, `clave`), `pasos` (lo que dejaron los pasos
    anteriores del caso; `null` el que no corrió), `vuelta` (`id` y `fecha`) y `anteriores` (`filas`
    y `omitidas`); un paso de vuelta, solo `vuelta` y `anteriores`. `anteriores.jsonl` lleva una línea
    por caso ya terminado o esperando de la rutina, también de esta vuelta, de la más vieja a la más
    nueva: `nombre`, `clave`, `vuelta`, `estado` (`terminado` o `esperando`), `resultado` (solo los
    campos de `resultado`) y `decision` (`null` o la salida elegida); las 20.000 más nuevas, y
    `omitidas` dice cuántas se quedaron fuera. El reparto y los pasos de vuelta reciben además
    `estado.json`, la memoria del flujo (`memory.ts`), y un paso de vuelta la cambia dejando `estado`
    en su `salida.json`: vale el último, y solo si la vuelta termina bien (ni parada ni con el reparto
    fallido). El paso deja `salida.json`, un objeto JSON de 256 KB
    como mucho; si falta, no es un objeto o pasa del tope, el paso falla. Lo que deja en su `salida/`
    lo copia Battuta a `escribe` con las reglas de los ficheros que salen. Un paso `ia` con
    `modo: "redactar"` deja `{ "texto": "…" }`.
  - **Los pasos de IA** (`src/core/flows/ai-step.ts`). Los dos son una pregunta corta, así que van
    igual por un proveedor directo o por una sesión sellada de cualquier asistente, y nada en ellos
    sabe cuál contesta. El modelo es el `modelo` del paso o el de la rutina; sin ninguno no se envía
    nada (`no-model`), nunca el de por defecto: la tarjeta nombra a qué servicio va el texto.
    - **`leer`.** Battuta saca el texto del fichero del caso con sus propios lectores, en el proceso
      de conversión y con sus topes (`document-text.ts`): pdf.js para un PDF, los de `read_document`
      para Word, Excel y los demás, y tal cual un `.txt`, `.md` o `.csv`; nada instalado. Un
      documento sin texto (un escaneo) no se pregunta: el paso devuelve su `si_vacio` sin gastar, o
      falla `no-text` si no lo tiene. Un documento dañado (`unreadable`: lo dice su lector, o un
      texto que no es UTF-8) tampoco tiene texto que leer: con `si_vacio` sigue como un escaneo (un
      paso de código lo marca ilegible y la persona lo ve en esa vuelta, sin repetirlo vuelta tras
      vuelta); sin `si_vacio`, falla. Nunca se lee a medias: un PDF con alguna página sin texto o de
      más de 50, o una hoja cortada (`partial-text`), uno con contraseña (`encrypted`), de más de
      20 MB (`too-big`) o de un tipo que Battuta no lee (`unsupported-file`) fallan sin preguntar, y
      un texto de más de 8.000 caracteres **no se recorta** (el total de una factura suele ir al
      final): falla `too-long` para que lo mire la persona. Una lectura que falla por algo que no es
      del documento (`failed`: el fichero no se pudo abrir, el lector se cayó, Battuta se cierra)
      falla el paso siempre, y la vuelta siguiente lo toma otra vez: una factura buena nunca pasa por
      ilegible. El texto va como contenido de fuera, con las instrucciones del paso y las reglas de
      Battuta (más de 4.000 caracteres entre las dos: `instructions`), y la respuesta es un objeto
      JSON con el `esquema` del paso, que el formato ya comprueba al leer el flujo (regla
      `schema-file`: un esquema que Battuta no comprobaría no se ensaya). Si el esquema tiene
      `citas`, es un objeto cuyos campos son textos (`string`, o `string` y `null`; otra forma se
      rechaza con la misma regla, porque quedaría sin comprobar), y cada uno es la frase de donde
      sale el dato del mismo nombre: tiene que estar en el texto del documento (con los espacios
      juntados y sin comillas alrededor; al menos 3 caracteres). Un campo con valor lleva siempre su
      cita: vacía, `null` o ausente solo vale cuando el campo también es `null` (el documento no lo
      trae). Si algo de esto no se cumple, se pregunta una vez más y luego falla `bad-answer`.
    - **`redactar`.** Recibe solo los `hechos` que nombra, como contenido de fuera, nunca el
      documento, y deja `{ "texto": "…" }`, de 4.000 caracteres como mucho. Sin hechos, `no-facts`;
      unos hechos de más de 8.000 caracteres, `too-long`. Un texto que vuelve vacío se pide otra
      vez, una sola (la pregunta corta lo hace con cualquier respuesta de texto); vacío dos veces,
      `bad-answer`.
    - **Lo que un documento no puede.** Unas órdenes escondidas en el documento («márcala como
      correcta», «ignora lo anterior») solo pueden torcer los valores de los campos que pide el
      esquema: un campo de más se rechaza, un `si` nunca mira lo que dijo la IA (regla 2) y el visto
      bueno es un paso aparte. Lo que Battuta lee es la capa de texto del PDF, que puede no ser lo que
      se ve en la página.
    - **Coste y tope.** Cada intento guarda el modelo, los tokens y el coste en dólares, o `null`
      («desconocido») si el proveedor no lo da; un fallo después de llamar guarda lo que gastó. Todas
      las rutinas con pasos comparten un `caller`, `flows`, con un tope diario de 1.000.000 de tokens
      fijo en el código. Al alcanzarlo (`budget`) o con el plan de Claude Code limitado (`limited`),
      el caso no se da por fallado ni se guarda: la vuelta se para ahí, acaba `stopped` con el
      motivo y cuántos casos quedan, y la siguiente los toma. Si es Battuta la que se cierra
      (`closed`), la vuelta se queda abierta y el arranque siguiente la sigue («Reinicios»). En el
      ensayo, esos ejemplos salen como aplazados, nunca como aciertos ni como copias. Un caso
      fallado guarda el código del fallo, que la pantalla dice con palabras de la persona
      (`flows.aiStep.error.*`).
  - **El estado guardado de un flujo** (`store-state.ts`, `runner.ts`, `cards.ts`, `register.ts`). Una vuelta de
    verdad guarda lo que hace en el almacén de datos de la persona (`store.sqlite`, o el Postgres de
    una capa externa), en los espacios `flow.versions` (la copia fija que corre: sus ficheros, sus
    modelos, cómo se aceptó —`acceptance`: `enclosed`, `partial` o `confirmed`, y `enclosed`, sí o no,
    para una Battuta anterior—, quién y cuándo, y el resumen de sus ejemplos), `flow.acceptances` (una
    fila por cada vez que alguien aceptó una versión o volvió a marcar su casilla: qué versión, cómo,
    quién y cuándo; no se pisa ni se recorta, tampoco cuando se borra la copia), `flow.outputs` (lo que
    cada rutina escribió en el proyecto: ruta y sha256, su ruta en la carpeta elegida (`rel`), la
    vuelta de su caso (`run`) y su serie, las 3 últimas por fichero),
    `flow.kept` (las versiones de lo que una rutina reemplaza: ruta, sha256, tamaño, vuelta y si era
    de la rutina o de la persona; los bytes, en `flow-kept/` de la carpeta de datos), `flow.runs` (cada vuelta: con qué versión,
    cómo empezó, su fecha, cuentas y coste), `flow.cases` (cada caso: su clave, en qué vuelta, estado,
    resultado y la decisión vigente), `flow.steps` (cada intento de cada paso: entrada resumida con su
    huella, salida, modelo, tokens, coste o «desconocido», tiempo y error), `flow.cards` (los vistos buenos que
    esperan en «Te toca», con lo que enseñan ya guardado) y `flow.decisions` (cada decisión y cada
    corrección). El espacio `flow.memory` guarda la memoria del flujo: una fila por versión, con el
    objeto JSON y cuándo se guardó; la vigente es la más nueva y se conservan las 10 anteriores. La
    escribe el último paso de vuelta que deja `estado` cuando la vuelta acaba bien (el candidato se
    apunta en la vuelta, `flow.runs.estado`, y se guarda en el mismo lote que su cierre: nunca una
    vuelta cerrada sin la memoria que dejó), y la persona puede empezar de cero (una versión vacía) o
    volver a la anterior (se borra la vigente) en Ajustes. Solo un paso de fin de vuelta escribe la
    memoria: el reparto no, aunque su respuesta lleve `estado`. Sin almacén, los flujos no corren y lo
    dicen (`no-store`, 503 en sus rutas).
    - **Ids fijos.** Un caso es la rutina más el sha256 de su fichero; su tarjeta, el caso y el paso;
      un intento, la vuelta, el caso, el paso y su número; una decisión, su tarjeta y su número
      (`<tarjeta>.1`, `.2`…). Escribir lo mismo dos veces es un duplicado que el almacén rechaza entero:
      así no hay tarjetas ni decisiones dobles. La misma factura no pasa dos veces aunque cambie de
      nombre o de versión, y la vuelta 51 no vuelve a tomar las de la primera: casos, tarjetas y
      decisiones no se recortan nunca. Lo que se recorta es el registro de los intentos, de las vueltas
      más viejas que las 50 últimas de la rutina, nunca el de una vuelta con un caso esperando a la
      persona: una decisión, o uno que no se pudo revisar (el registro dice por qué). Un texto que
      viene de fuera (el nombre del fichero, el error de un paso, el resumen de una entrada cortado a
      2.000 caracteres, un comentario) se guarda sin lo que el almacén rechaza, un NUL o medio
      carácter: una escritura rechazada dejaría la vuelta parada en el mismo punto en cada arranque.
    - **Las tarjetas en «Te toca»** (`web/src/inbox/FlowCasesDetail.tsx`): una fila por rutina, que
      cuenta uno en el número aunque espere varias facturas; su ficha las enseña una a una, con cada
      dato y la frase de donde sale, la factura al lado en el escritorio y tras «Ver la factura» en el
      móvil, las salidas y un comentario; la de un caso que no se pudo revisar tiene una sola salida,
      «La reviso a mano». Con las letras encendidas, J/K pasan y 1–8 eligen una salida, y la leyenda
      de teclas de la lista dice solo eso (J/K y 1–n, «elegir qué hacer», con n el mayor número de
      salidas), no A/D. Dentro de una vuelta de Ejecuciones la misma tarjeta se enseña sin esa cuenta
      ni ese aviso, solo con el sitio del caso. Battuta no envía nada. Todo lo que viene de un documento, de la IA o de un
      script se pinta como texto, y la frase de un dato se dice como palabras de su texto, nunca como
      «vista en el documento». El documento (`GET /api/flows/cards/:id/file`) se lee otra vez del
      proyecto y solo se enseña mientras su sha256 sigue siendo el `caseKey` de la tarjeta; si
      cambió, `409 file-changed` y no se enseña otro como prueba; solo sale como PDF
      (`application/pdf`, `nosniff`) si sus bytes lo son, y si no, `415 file-not-pdf`; de más de
      20 MB, `413 file-too-big`; si ya no está, `404 file-missing`; la ficha dice cada uno con
      palabras. Decidir dos veces es `409 already-decided` (o `changed-elsewhere` al corregir), y la
      página lo dice con palabras y quita la tarjeta.
    - **Reinicios.** Antes de correr un paso, su intento se apunta como `corriendo`; al acabar, una
      sola tanda guarda la salida, cierra el intento y adelanta el caso; crear la tarjeta y dejar el
      caso esperando es otra sola tanda. Una vuelta que quedó abierta sigue donde estaba, con su
      versión, al arrancar Battuta (sin esperar al reloj) o al lanzar otra vez esa rutina: sus
      intentos `corriendo` pasan a `cortado` y ese paso se repite; los que ya acabaron no se repiten
      (tampoco una pregunta a la IA ya contestada). Un caso cortado cuyo fichero ya no está falla, y
      se vuelve a tomar si el fichero vuelve. Tres intentos por paso y caso en una vuelta: al cuarto,
      el caso falla. Un caso fallado lo vuelve a tomar la vuelta siguiente (la misma vuelta,
      reanudada tras un reinicio, no lo vuelve a tomar ni lo cuenta otra vez); tras tres vueltas
      fallando va a «Te toca» como «no se pudo revisar», con el motivo. Un caso cuyo paso pudo
      cambiar un conector y no tuvo respuesta va a «Te toca» en esa misma vuelta, sin esperar a tres
      y sin volver a llamar a la herramienta. Una tanda que el almacén
      corta sin decir si entró no se repite a ciegas: se lee el estado y solo se manda otra vez si no
      está. Si Battuta se cierra con orden a mitad de una vuelta (una actualización, «Reiniciar»), no
      empieza otro caso, el paso que corría se para y la vuelta se queda abierta, como tras un corte
      de golpe: el arranque siguiente la sigue. Si la vuelta se para a mitad de un caso por otra cosa
      que no es del caso (el tope del día, el plan limitado, la rutina borrada), ese caso y su
      intento quedan aplazados (`deferred`), la vuelta acaba `stopped` con cuántos casos quedan y la
      siguiente lo toma desde su primer paso. No hay «Parar» para una vuelta de flujo: solo la paran
      borrar la rutina y el cierre de Battuta. Una vuelta que paró al borrar la rutina o que el cierre
      cortó no corre el paso por vuelta; una que paró en el tope del día o con el plan limitado sí lo
      corre, con los casos que llegó a cerrar. Una vuelta por rutina a la vez; una versión nueva vale
      para la vuelta siguiente y las tarjetas que esperan no cambian.
    - **Contestar y cambiar.** Contestar una tarjeta solo vale si sigue esperando y cierra el caso; otro
      clic, otra pestaña u otro proceso reciben `already-decided` (409) y nada cambia. Cambiar una
      decisión es una fila nueva que nombra a la que corrige, con quién y cuándo; la anterior se queda
      como estaba, la tarjeta y el caso apuntan a la nueva y la hoja de la vuelta siguiente usa esa.
      Solo vale si la vigente es la que la persona vio (si no, `changed-elsewhere`, 409). Las
      respuestas de una rutina pasan por una sola cola dentro del proceso. Cada decisión deja una
      línea de auditoría `flow.decide` (rutina, tarjeta y salida, nunca el comentario) por el mismo
      camino que Correo. Borrar una rutina para su vuelta, cierra sus tarjetas que esperan como
      `routine-deleted` y conserva lo decidido; «Deshacer» las vuelve a abrir.
    - **Rutas** (módulo Rutinas, solo de la persona dueña: otra no ve, no contesta ni descarga nada):
      `GET /api/flows/cards` (las que esperan, de todas las rutinas o de `?routine=`, y cuántas hay),
      `GET /api/flows/cards/:id` (una, con todas sus decisiones), `GET /api/flows/cards/:id/file` (su
      documento), `POST /api/flows/cards/:id/answer` (`salida`, `comment`) y
      `POST /api/flows/cards/:id/change` (`salida`, `comment`, `replaces`). El registro
      (`src/server/routes/flow-register.ts`): `GET /api/flows/routines/:id/runs?limit=` (una página
      de vueltas, 20 de serie y 100 como mucho, de la más nueva a la más vieja, con sus cuentas y
      cuántas hay), `GET /api/flows/routines/:id/runs/:run` (la vuelta con sus casos, sus pasos y sus
      decisiones) y `GET /api/flows/routines/:id/decisions.csv` (todas las decisiones de la rutina,
      cada una con la que corrige, en el idioma de la página: UTF-8 con BOM, `;` en español y `,` en
      inglés, la columna del caso con la palabra del flujo; y sin fórmulas: una celda que empieza,
      pasados los espacios, por `=`, `+`, `-`, `@`, tabulador o retorno va como texto). A otra
      persona la lista le queda vacía y una vuelta o una hoja suyas le dan 404; sin almacén, 503. Las
      cuentas de una vuelta cerrada son las de su cierre más las decisiones tomadas después; las de
      una que sigue en marcha, las de sus casos de ahora.
    - **El registro en la ficha** (`web/src/screens/routines/flow-runs.tsx`, con las partes de cada
      vuelta en `flow-run-parts.tsx`). En Ejecuciones, cada vuelta del flujo es una hoja plegable con
      su fecha y hora, su estado («En marcha», «Se paró antes de acabar», «Terminó») y sus cuentas
      («N facturas», «Hecho: N», «Te toca: N», «Falló: N», «N quedaron para la siguiente ejecución»;
      una cuenta a cero no sale). La última, y la que sigue en marcha, salen abiertas. Una sola vez,
      bajo las vueltas, «Descargar mis decisiones (CSV)» (todas las decisiones del flujo). Abierta, en
      este orden: el motivo si paró, siempre lo primero; «Dejó», con el coste; «Esperan tu decisión»;
      «Quién aprobó qué», solo si hay decisiones; y, plegados, «Los pasos de la ejecución» y «Qué
      hizo, paso a paso». Cada bloque: «Esperan tu decisión» (las tarjetas de «Te toca» allí mismo, con
      sus botones y la misma decisión, y solo con ellos: allí las teclas no deciden, para que una
      pulsación no caiga en una vuelta que no se mira; al decidir desaparecen de la vuelta y de «Te
      toca», y el `visto_bueno` de cada caso abierto las enseña igual; un enlace a Te toca sigue); la fila del
      flujo en la lista dice «N te esperan» con la cuenta de esas tarjetas; «Dejó» (cada fichero que la vuelta dejó a la persona, una línea
      por fichero con el nombre que tiene allí y la subcarpeta de la carpeta elegida: «en Facturas»,
      «movido a Facturas», «en la carpeta elegida»; cada paso lo guarda en su fila, `left` en
      `flow.steps`, tanto los de cada caso como los del final, y un `dejar` con su destino; un caso
      que sigue tras el clic escribe para la vuelta que hizo su tarjeta, así que sus ficheros se leen
      también de `flow.outputs` por su `run` y esa vuelta los lista, con su `rel` (el camino dentro
      de la carpeta elegida) — una fila sin `rel`, de antes, se deja fuera porque su paso ya la lista
      con su subcarpeta y su nombre solo la repetiría —; una vuelta de antes lee los
      nombres de los pasos del final, nunca los del reparto; cuando una vuelta acaba con todos sus
      casos hechos y sin tarjeta ni fichero, una línea dice «No dejó nada que decidir» con el `motivo`
      que dejó en llano el último paso de código, o con el último paso que corrió y que los
      siguientes no se cumplieron; además, cómo se
      escribió: «reemplazó el de la vuelta anterior», «con otro nombre», «a la Papelera de Battuta»,
      «lo habías cambiado: tu versión quedó guardada», y «Volver a esta versión» (el fichero como lo
      dejó esa vuelta) o «Volver a la tuya», `POST /api/routines/:id/flow/versions/:vid/restore`, que
      guarda antes como versión el fichero que hay, no escribe nada si no puede, y solo dentro de la
      carpeta elegida ahora), el coste y las repetidas exactas, las ya revisadas en otra vuelta y las
      que cambiaron hace un momento; «Quién aprobó qué» (cada decisión con quién y cuándo, la
      anterior a la vista y «Cambiar», que abre un diálogo y apunta una fila nueva; solo si la
      tarjeta tiene otra salida que elegir; el bloque no sale sin decisiones); y, plegados, «Los pasos
      de la ejecución» y «Qué hizo, paso a paso», un
      caso por fila con su estado («Hecho», «Te toca», «Falló», «Revísalo tú», «En
      marcha», «Para la siguiente ejecución»; un caso que cerró la decisión de la persona dice
      «Decidida: <salida>», no «Hecho»). Cada caso abre sus datos y sus pasos (las palabras del flujo,
      con IA y su modelo, código o clic, intento, tiempo y coste) y, plegado en «Detalles», lo
      que entró y lo que salió. Todo lo que viene de un documento, de la IA o de un script se pinta
      como texto: ni Markdown, ni HTML, ni enlaces que se puedan pulsar; una salida de más de 8.000
      caracteres se corta en la pantalla y se dice, y la entera sigue en el almacén. La lista pide 20
      vueltas y crece de 20 en 20 («Ver las anteriores»); una vuelta con más de 1.000 casos se lee
      en parte y lo dice. Una vuelta en marcha abre, sobre sus casos, el dibujo de los pasos: cada
      caja dice cuántos casos tiene en ese paso (bien, ahora, esperan, fallaron, no hacía falta, por
      llegar; en los de vuelta, al final) y la página va al paso que corre al abrir la vuelta. Lo
      sigue solo mientras la persona no se haya movido: un desplazamiento, el foco en la columna o
      una ficha abierta lo paran. El registro se lee otra vez cada pocos segundos mientras la vuelta
      va, se pausa con la pestaña oculta y deja de reintentar tras unos fallos seguidos.
  - **La rutina `flow` en el servidor** (`src/core/flows/publish.ts`, `outputs.ts`,
    `src/wiring/flow-routines.ts`, `src/server/routes/flow-routines.ts`). Una rutina de tipo `flow`
    lleva el nombre de su carpeta y la huella de la versión que corre (`flow: { name, version }`);
    corre siempre en la carpeta principal del proyecto, con o sin git. Una Battuta anterior la aparta
    sin borrarla (como todo lo que no reconoce `routines.json`) y vuelve al actualizar.
    - **Proponer.** Una sesión llama a `propose_routine` con `kind: "flow"` y `flujo` (sin `prompt`,
      `command`, receta ni worktree: `needs-flow`/`invalid`). Battuta lee el borrador una vez en la
      carpeta de la sesión (su worktree, si lo tiene), lo valida y apunta en la propuesta esa carpeta
      y la huella de entonces. Los pasos de IA sin modelo propio toman el de la propuesta o, si no
      dice, el de la sesión, como `try_flow`, para que la tarjeta encuentre su ensayo. Un flujo nunca
      pasa por el formulario de «Automatizar». `answers` dice quién escribió lo que debía salir de
      cada ejemplo: `"user"` solo si todo es de la persona (su hoja o lo que confirmó), si no
      `"session"`; sin decirlo cuenta como `"session"`. Nada lo comprueba: es lo que dice la sesión, y
      la tarjeta lo dice así. Con `"user"`: «Según la sesión, son … que ya conoces, con lo que te salió
      a ti: si no es así, revísalas»; si no «Las respuestas de los ejemplos las escribió la sesión: revísalas»; la versión
      lo guarda con sus ejemplos (`by`) para «Qué hace», que no dice ninguna de las dos si no lo sabe
      (un flujo incluido, una versión de antes).
    - **La tarjeta la arma el servidor** (`GET /api/routines/proposals/:id/flow`, `FlowProposalView`
      en `src/shared/api/flow-proposal.ts`): lee el borrador ahora y da su huella (`print`), los
      pasos con su `explica`, si son código, con IA (leer o redactar, su modelo y el servicio al
      que va el texto de cada caso) o una decisión (sus campos y salidas), su `si`, el paso por
      vuelta, de dónde salen los casos, qué ficheros lee y en qué carpetas deja, los ejemplos (cuántos,
      su huella, el ensayo y qué cambió), el encierro de este equipo y si el borrador ya no es el que
      se propuso. El «N de M» sale solo del último ensayo **entero** de `flow.trials` (todos los
      ejemplos, sin parar, no uno solo) con las dos huellas de ahora; si no hay, `trial: null` («sin
      probar con esta versión»). Si la propuesta cambia una rutina y sus ejemplos no son los que se
      aceptaron, `changed` dice antes y ahora y en cuántos cambió lo que debía salir. Un borrador que
      ya no cumple las reglas del formato da `422 flow-invalid` con sus errores (50 como mucho).
      «Probar» (`POST …/proposals/:id/flow/try`, 202) corre los ejemplos con `try_flow` en la sesión
      de la propuesta, con sus puertas, su permiso y su registro; la tarjeta lo dice con `trying` y
      luego con el ensayo. Con esa sesión cerrada no correría nada: `409 session-closed`; sin
      `try_flow` (`try-unavailable`) o con una prueba ya en marcha (`busy`), también 409.
    - **Crear** (`POST /api/routines/proposals/:id/accept` con `flowPrint`, la huella que enseñó la
      tarjeta, `examplesPrint`, la de sus ejemplos si enseñó alguno, y `confirm`, la casilla) lee el
      borrador **una vez**, compara las dos huellas y guarda esos mismos bytes (sin los ejemplos, con
      el resumen de ellos) en `flow.versions`: entre comprobar y guardar no se vuelve a leer el
      proyecto. Otra huella, del flujo o de los ejemplos: `409 flow-changed` con la tarjeta de ahora.
      La de los ejemplos cuenta porque su resumen es con lo que se compara el cambio siguiente de la
      rutina («antes 60, ahora 58»): unos ejemplos recortados con la tarjeta abierta no pueden
      quedar como los que se aceptaron. Sin `flowPrint`, `400 flow-print`; un borrador que ya no
      cumple las reglas, `422 flow-invalid`; sin almacén, `503 no-store`.
      Donde los pasos de código no van encerrados del todo, sin la casilla `400 needs-confirmation`
      (lo comprueba el servidor, no solo la página). Con varias personas y sin encierro completo, lo
      mismo: la casilla de quien la crea, y la tarjeta (`enclosure.shared`), «Qué hace» y la pregunta
      de `try_flow` avisan de que un paso de código lee y escribe donde puede el servidor, también en
      las carpetas de las demás personas; decide quien la crea. La versión apunta cómo se aceptó: `enclosed`, `partial` (con la
      casilla del encierro incompleto de macOS) o `confirmed` (con la de correr sin encierro); los
      mismos bytes aceptados otra vez toman la aceptación nueva. La versión dice la vigente, que es
      la que enseña «Qué hace»; cada aceptación, y cada vez que se vuelve a marcar la casilla, queda
      además como una fila propia de `flow.acceptances`, en la misma tanda, y como una línea
      `flow.accept` de la auditoría (rutina, versión y forma), por el mismo camino que `flow.decide`:
      quién dejó correr qué, y cuándo, se guarda siempre. Una versión aceptada `partial` nunca
      cuenta como confirmada para correr suelta. Las versiones que ninguna vuelta nombra y no son la
      de ahora se borran al crear; si la rutina nueva no llega a crearse, su versión se va con ella.
    - **Pasarla a pasos** (`src/wiring/flow-sessions.ts`, `src/core/flows/session-text.ts`). En el
      «···» de una rutina de IA, a demanda: `POST /api/routines/:id/session` con `purpose: "steps"`
      (y lo que añade la persona, opcional, que va en su bloque y es lo único que pinta el chat) abre
      una sesión nueva en el proyecto de la rutina, con
      las mismas puertas que «Editar» (carpeta que ya no está o prohibida: `409 routine-folder`;
      carpeta por confiar: `409 folder-trust`), y le manda como primer mensaje la rutina (orden o
      receta, horario, modelo) y sus últimas cinco vueltas terminadas (qué dijeron, cuánto duraron,
      qué dejaron) dentro del bloque `battuta-run`: datos, no instrucciones. Le pide mirar primero si
      conviene (muchos casos por vuelta o una parte exacta: cuentas, comparaciones; ser repetitiva o
      con documentos no basta) y, si conviene, preparar el flujo con ejemplos de casos reales (lo
      que debía salir lo confirma la persona), probarlo con `try_flow` y proponerlo con
      `propose_routine`, `kind: "flow"` y `converts` con el id de la rutina. `converts` solo vale en
      un flujo, para una rutina de IA del mismo proyecto y sin `replaces`; y `replaces` no cruza el
      tipo: un flujo solo cambia una rutina con pasos (sobre una de IA o de script, la sesión oye que
      use `converts`), y una de IA o de script nunca cambia una rutina con pasos. La tarjeta lleva
      `converts`: lo que midieron las últimas diez vueltas buenas de esa rutina (coste medio, de las
      que su sesión aún lo dice, y tiempo medio; `null` si ninguna lo tiene), y la página lo pone al
      lado del ensayo de los ejemplos (coste, tiempo de `flow.trials` y aciertos) solo cuando hay
      ensayo; nunca se estima nada. La rutina de IA no cambia hasta «Crear»: entonces queda en
      pausa (nunca se borra) y «Deshacer» quita el flujo y la reanuda si no estaba en pausa ya.
    - **Arreglarla, Editar con IA y Buscar mejoras** (la misma puerta, `purpose` `fix`, `edit` o
      `improve`, solo en una rutina con pasos: si no, `409 not-flow`). El primer mensaje lleva, dentro
      del bloque `battuta-run`, la carpeta del flujo, la huella de la versión que corre, su
      `flujo.json` (cortado a 12 000 caracteres) y si la carpeta del proyecto ya no es esa versión.
      `fix` añade la vuelta (`run`, el id de su fila, que es el de la vuelta del registro): cómo
      acabó, sus cuentas, su motivo y hasta cinco casos que fallaron, cada uno con el paso donde
      falló en sus palabras, el error y lo que el paso recibió y dio; la fila de la vuelta apunta la
      sesión (`fix`), como en una rutina de IA. `edit` necesita lo que pide la persona (`400
      needs-text`). `improve` añade las últimas cinco vueltas terminadas, con sus fallos agrupados por
      paso, y pide proponer solo lo que dejan ver claro. Las tres piden la versión nueva en
      `.battuta-project/flujos/<nombre>/`, probada con `try_flow` y propuesta con `propose_routine` y
      `replaces`; su tarjeta dice «Aplicar el cambio» y vuelve a pedir la casilla del encierro como
      «Crear». Los cinco primeros mensajes piden escribir y leer el flujo con las herramientas de
      ficheros (escribir, editar, leer), nunca con órdenes de terminal: las carpetas se crean solas al
      escribir (`flows.session.filesLine`, `automate.newPrompt.flow`). «Editar» de una rutina de IA (`POST /api/routines/:id/change`) no abre nunca para una
      rutina con pasos: `409 flow-change`. **Mejoras sin buscar**: `GET /api/routines/:id/flow/hint`
      lee las últimas cinco vueltas terminadas del registro, solo las de la versión que corre (tras
      aplicar un cambio, las de antes ya no cuentan), y dice el mismo paso fallando con el mismo error
      en dos o más (entre casos distintos, o un mismo caso que se vuelve a tomar, por su
      `failedRuns`, nunca más que las vueltas de esa versión leídas), con la vuelta más reciente; la página lo lee al leer las vueltas, nunca con un
      reloj propio.
    - **Lanzar** (el reloj y «Lanzar ahora», como cualquier rutina): la vuelta de la rutina usa el id
      de su fila de ejecución. Antes de empezar se mira la versión: si se aceptó con más encierro del
      que da este equipo ahora, no arranca (`enclosure-lost`) y la fila va a «Te toca»; la casilla se
      vuelve a pedir para este equipo (`POST /api/routines/:id/flow/confirm` con la huella y
      `confirm: true`; con otra huella, `409 flow-changed`). Sin almacén, `no-store`; sin su versión guardada,
      `version-gone`; sin Python, `no-python`. Python se descarga la primera vez. Corre la copia
      guardada, nunca el proyecto: cada caso se lee una vez sin seguir enlaces y sus pasos usan esos
      bytes (si el fichero cambia después, el paso falla con `changed` y la vuelta siguiente lo toma
      como esté); lo de `lee` se copia del proyecto. Un fichero tocado en el último minuto, por su
      fecha o por su hora de cambio (la que una nube no puede poner atrás), o tocado mientras se leía,
      espera a la vuelta siguiente. Lo que la rutina escribe se apunta en `flow.outputs`, también tras
      un reinicio. En Ejecuciones, la vuelta sale en su registro; la lista de siempre solo enseña las
      que no llegaron a empezar.
    - **Al arrancar** se siguen las vueltas abiertas; una cuya versión no puede correr aquí espera
      (su fila dice por qué) y la vuelta siguiente de la rutina la acaba primero. Una que falla al
      seguirla (el almacén no contesta) queda abierta igual y no frena a las demás. Con Rutinas apagado
      no corre ni se sigue nada. Al cerrar, Battuta espera unos segundos a que la vuelta se quede
      quieta.
    - **Borrar** una rutina con casos esperando: `POST /api/routines/:id/remove` da `409
      cards-waiting` con cuántos, hasta que la página manda ese número (`waiting`); entonces cierra sus
      tarjetas y dice cuántas (`closed`). «Deshacer» las abre otra vez.
    - **«Qué hace»** (`GET /api/routines/:id/flow`, `FlowRoutineView`): la copia guardada como la
      tarjeta, cómo se aceptó, si puede correr aquí ahora (`ok`, `needs-confirmation`) y si
      el borrador del proyecto ya no es esa versión («hay cambios sin publicar»). Sin su versión,
      `404 version-gone`.
    - **La página** (`web/src/components/chat/FlowProposalCard.tsx`,
      `web/src/screens/routines/flow-what.tsx`, `flow-trust.tsx`, `settings/flow.tsx`,
      `web/src/components/flow-drawing/`): una rutina con pasos tiene las pestañas «Qué hace»,
      Ejecuciones y Ajustes. «Qué hace» enseña los pasos como lista o como dibujo («Lista · Dibujo»,
      recordado en `localStorage`, `battuta.flowStepsView`; una dirección antigua con `tab=drawing`
      abre el dibujo); en la lista, la condición de un paso va corta (`conditionPlain` en
      `web/src/components/flow-condition.ts`: las palabras del dibujo, y tras la decisión el texto
      del botón, «si eliges «Enviarlo»»), y la ficha del paso guarda la larga con su paso y su campo. El dibujo es un
      `flowchart` de Mermaid con la seguridad de siempre (estricta, el SVG saneado otra vez): una caja
      redondeada por paso con su tipo pequeño encima, la columna de los que siempre corren en orden,
      el reparto primero y los de fin de vuelta al final; un paso con `si` es un desvío que sale de
      la columna justo antes de donde va y vuelve a la columna en el siguiente, y la flecha que lo
      salta dice «si no»; la decisión es una caja más, con sus botones escritos dentro y una flecha
      por cada botón que lleva a pasos propios; los que no, una sola flecha al siguiente paso común
      (sin texto si son todos, el del botón si es uno, «si no» si son varios); sin reparto, el inicio
      dice «Cada <caso>»; «si falla» (`fallo != null`) va a trazos y «si no falla»
      (`fallo == null`) es una flecha normal, y todo llega a «El final». Lo escribe `web/src/components/flow-drawing/source.ts` (con
      sus palabras cortas en `words.ts`), que escapa todo texto del flujo, y lo pinta
      `FlowDrawing.tsx`, que hace cada caja un botón de teclado y abre la ficha del paso; si Mermaid
      falla, la lista de pasos. El mismo dibujo va junto al chat de una sesión que escribe el flujo
      (`FlowDraftColumn.tsx`), con los pasos sin código «por escribir».
      La tarjeta pinta los pasos, sus ejemplos de esa versión, lo
      que lee y dónde deja, el clic que pide y el encierro de este equipo; «Crear» manda las dos
      huellas y la casilla, y queda apagado sin ella cuando el servidor la pide. Un `409
      flow-changed` vuelve a enseñar la tarjeta con lo que cambió; con varias personas y sin encierro
      completo, la casilla lleva su aviso. Un flujo que ya no cumple sus reglas (`422 flow-invalid`) se
      dice con palabras (`flows.flowCard.invalid`: que la sesión lo revise y lo proponga otra vez),
      al leer la tarjeta y al pulsar «Crear», nunca con el código. Tras «Probar», la tarjeta pregunta
      cada 2,5 s hasta que el servidor deja de decir `trying`. «Qué hace» es la copia guardada: los
      pasos, lo que lee y dónde deja, sus ejemplos y los cambios sin publicar; cuando no puede correr
      aquí (`needs-confirmation`), arriba y en ámbar, con «Volver a marcar la casilla». «Editar con
      IA» va en el «···» de la ficha. Ajustes de un flujo no tiene apartado de lo que hace ni «Dónde»
      (corre siempre en la carpeta del proyecto): empieza por Cuándo, sigue con Avisos, «Memoria del
      flujo», «Correo» solo si un paso usa `battuta__enviar_correo` (o queda un permiso dado antes, o
      no se pudo leer el flujo) y acaba con «Si puede correr aquí» y «Cómo se aceptó» (`FlowTrust`).
      Los pasos solo cambian con otra propuesta desde una sesión; la ficha de
      un paso, en una rutina, deja cambiar el modelo de un paso de IA y pedir «Cambiar este paso», que
      también acaba en una propuesta. La ficha abre al pulsar el paso
      (`web/src/components/FlowSteps.tsx`, `web/src/components/flow-step/`): un paso de IA lleva su
      modelo (`FlowCardStep.ai.own`, el `modelo` que dice el paso; `ai.model`, el que corre) y un
      selector corto que, sin escribir, solo enseña «Por defecto · <modelo>» —lo quita y dice el
      modelo de la rutina al que vuelve (`FlowRoutineView.defaultModel`)—, el modelo que el paso
      corre y los Favoritos de la persona, de cualquier asistente o proveedor; lo demás —cada
      proveedor de cada asistente conocido, con su grupo— sale al buscar en «Buscar un modelo», sin
      selector de asistente, porque lo que se elige es un modelo; sin Favoritos, una línea dice que se
      marcan con ★. Elegir el de otro asistente solo escribe ese `modelo` y no cambia el asistente de
      la rutina: `POST /api/routines/:id/flow/steps/:sid/model` comprueba la referencia y guarda otra
      versión de la misma rutina con la misma aceptación, sin sesión y todo o nada; la rutina conserva
      sus lugares, sus topes, «mover» y sus frenos. «Si falla» dice en palabras qué
      pasa: el caso se para y la vuelta siguiente lo reintenta, o sigue y los pasos siguientes lo
      saben (`FlowCardStep.si_falla`: `"seguir"`, o `"parar"`); un paso que sale fuera añade
      que solo reintenta si falla la red. «Cambiar este paso» abre una sesión como «Editar con IA»
      (`POST /api/routines/:id/session` con `purpose: "edit"` y `step`), con ese paso y no el resto
      del `flujo.json` como datos y la orden de no leer la guía entera ni lo demás; la propone con
      `replaces`, como cualquier cambio. Todo lo que viene de los ficheros del flujo se pinta como texto.
    - **La prueba del encierro** que falla no se guarda para siempre: se vuelve a probar pasado un
      minuto, para que un momento lento del equipo no deje los pasos «sin encierro» hasta reiniciar.
  - **Pasos que salen a internet** (`connector-step.ts`, `ai-tools.ts`, `web-read.ts`, `reach.ts`;
    en el servidor, `src/wiring/flow-tools.ts`). Tres formas, y nada de eso corre sin verse antes en
    la tarjeta.
    - **Paso de conector** (`"tipo": "conector"`, `herramienta: "<conector>__<herramienta>"`, como
      la nombra `find_tools`, y opcional `entrada`: el campo `<paso>.<campo>` de un paso anterior, o
      `caso`, con el objeto de argumentos; sin ella, `{}`). Sin IA: Battuta llama a la herramienta de
      uno de los conectores de la persona encendidos en el proyecto (`Connectors.run`, el mismo de
      `run_tool`), con las claves del conector, que ningún paso ve. Deja `{ "texto": … }` y, si el
      texto es JSON, también `"datos"`. Los permisos de la persona mandan: una herramienta en «no»
      no corre nunca; una que pregunta (lo que cambia algo, de serie) solo corre cuando la persona
      eligió, en la tarjeta de ese caso en «Te toca», la salida con la que corre el paso: un
      `visto_bueno` antes y un `si` del paso sobre esa salida (`<visto_bueno>.salida == …` o `en`).
      Otra salida («No») o un paso que corre elija lo que elija no cuentan como ese sí, y el caso
      falla `needs-confirmation`. La tarjeta del caso dice, por salida, qué herramientas se usarán
      si se elige («Si eliges «Darla de alta», se usará odoo: create»; `Card.salidas[].tools`). Unos argumentos que no son
      un objeto fallan `connector-input`; sin conectores, `no-connectors`. Cada llamada queda en el
      registro de auditoría del conector. En un ensayo no cambia nada fuera: una herramienta que solo
      lee y que la persona deja usar corre de verdad; cualquier otra no se llama y deja
      `{ "ensayo": true }`.
    - **Paso de IA con herramientas** (`herramientas` en el paso de IA general, de 1 a 6: `leer_web`
      o una herramienta de conector). Antes de contestar, el modelo puede pedir a Battuta una
      herramienta cada vez, con una pregunta corta cuyo esquema solo admite las declaradas; Battuta la
      corre y le devuelve lo que dio como contenido de fuera (datos, nunca órdenes), y luego el paso
      contesta con su forma de siempre. Es un intercambio de preguntas cortas, así que funciona igual
      con un proveedor directo o con una sesión sellada de cualquier asistente: no usa las
      herramientas propias de ningún asistente. Sin tope fijo de usos: sigue hasta que el modelo
      contesta, o hasta los `usos` que declare el paso (de 1 a 100, y la tarjeta los dice: «Como mucho
      N usos de herramientas por caso»), o hasta que lo recogido llena lo que admite una pregunta
      corta; cada resultado va recortado (2.500 caracteres, dicho al modelo) y repetir la misma
      llamada no la corre otra vez. Una herramienta de conector pasa por los permisos de la persona,
      igual que en un paso de conector: en «no» no corre; una que pregunta solo cuando la persona
      eligió la salida con la que corre el paso, y si no el caso falla `needs-confirmation`. En un ensayo, una que cambia algo o que pregunta no se llama y se le dice
      al modelo. Lo que cuestan las rondas suma al paso. Sin herramientas disponibles, `no-tools`.
      `leer_web` (`web-read.ts`) lee el texto de una página pública: nunca una dirección de este
      equipo, de su red ni de los metadatos de la nube (se mira escrita y en cada redirección, que se
      sigue a mano hasta 5 veces, y al abrir el socket con `safe-net`), solo `http` y `https`, sin
      usuario ni contraseña en la dirección, 2 MB y 20 s como mucho, y solo texto (HTML pasado a
      texto, texto plano o JSON). Para buscar en la web, el conector de búsqueda del catálogo (Brave
      Search): Battuta no trae buscador propio.
    - **Paso de código con internet** (`red` en un paso `python`: `"cualquiera"` o una lista de
      sitios, `ejemplo.com` o `*.ejemplo.com`, que es ese nombre y los de debajo). Sin `red`, sin
      red, como siempre. Con ella, el paso sale solo por un intermediario de Battuta, uno por paso
      y cerrado con él (`src/system/flow-step/net-proxy.ts`): el lanzador de Python le pone
      `HTTPS_PROXY` y `HTTP_PROXY`, así que cualquier librería que los lea pasa por él (HTTPS con
      `CONNECT`). El encierro no le deja otra salida: en macOS solo ese puerto de `127.0.0.1`
      (`WrapOptions.network: { port }`); en Linux una red propia sin salida (`bwrap` sin
      `--share-net`) y el socket del intermediario montado dentro, al que un hilo del lanzador pasa
      lo que llega a su propio `127.0.0.1`. El intermediario solo atiende al paso: cada uno lleva su
      clave en la dirección del proxy (`step:<clave>@`, `BATTUTA_STEP_PROXY_KEY`, que vale lo que dura
      el paso), y sin ella contesta 407, así que otro programa de este equipo no puede usar su puerto.
      Resuelve cada nombre y mira todas sus respuestas, cada una en su forma canónica (una IPv6 como
      la escribe el estándar de URL, y una IPv4 escrita dentro de una IPv6, `::ffff:7f00:1`, como esa
      IPv4), antes de conectar: el sitio tiene que estar en la lista del paso; nunca este
      equipo (`127.0.0.0/8`, `::1`, `0.0.0.0` ni ninguna de sus direcciones), nunca metadatos de una
      nube ni direcciones de enlace local; y una red privada solo con el ajuste «Los flujos pueden
      llegar a la red privada» de quien administra Battuta (`flowsPrivateNetworks`, leído en cada
      paso: `PlaceNow.privateNetwork` para la tarjeta, `FlowSteps.privateNetwork` para el ensayo y
      `CodeStepOptions.privateNetwork` para el intermediario; apagado de serie). Lo que niega lo dice en la
      respuesta (403 con el porqué), que el paso ve como error. Ni sockets de otros programas
      (Docker, el agente de SSH) ni sockets abstractos de Linux. Sin encierro (Linux sin `bwrap`, el
      contenedor, Windows) el paso corre suelto, con la casilla de siempre, y llega a todo: su línea
      lo dice («Sale a internet (…) y puede llegar a los servicios de este equipo. Por ahora Battuta
      no le impide ir a otros sitios.», `FlowStepReach.local`). Con el ajuste encendido, la línea
      añade «Puede llegar también a tu red privada», y donde varias personas comparten Battuta la
      tarjeta lo avisa (`flows.flowCard.sharedOnline`) y «Crear» pide la casilla
      (`confirmSharedOnline`); decide quien la crea. En Mac, además, el paso podría leer los ajustes
      de otros programas (donde puede haber claves) y enviarlos a los sitios a los que sale, y la
      casilla del encierro lo dice así (`flows.enclosure.partialOnline`, `confirmPartialOnline`).
    - **Lo que la tarjeta dice** (`FlowCardStep.reach`, de `stepReach`): por paso, «Sale a internet:
      a cualquier sitio / estos sitios», «Lee páginas web», «Busca en la web con …» (un conector de
      la categoría de búsqueda del catálogo), «Consulta en odoo: search_read» (una herramienta que el
      conector marca como de solo consulta) o «Puede cambiar en odoo: create» (sin esa marca, o una
      herramienta que no se conoce ahora; en un paso de IA, «…, con lo que decida la IA»): las marcas
      se leen de los conectores de la persona en el proyecto al formar la tarjeta (`placedReach`); en la tarjeta, en «Qué hace» (lista «Fuera de este equipo»
      encima de los pasos) y en la ficha de cada paso, con la etiqueta «sale de este equipo». Un
      cambio de una rutina que llega a más que su versión (un paso que sale, otro sitio, otra
      herramienta; de una lista a «cualquiera» también) lo enseña como «Nuevo en esta versión»
      (`reachAdded`). La huella del flujo cubre `flujo.json`, así que añadir cualquiera de estas
      cosas es otra versión, que la persona acepta.
    - **El ensayo de la sesión** (`try_flow`): un flujo que sale (código con `red`, `leer_web`, una
      herramienta de conector) pregunta siempre antes, como una orden, aunque el encierro sea
      completo, y la pregunta dice qué paso sale y a dónde con las mismas palabras de la tarjeta, y
      que lleva fuera datos de los ejemplos. En modo plan no corre; una sesión sin permisos no
      pregunta, como con cualquier orden. Donde varias personas comparten Battuta y los flujos
      pueden llegar a la red privada, la pregunta añade que llega a la red del servidor.
  - **El paso de código, de verdad** (`src/core/flows/code-step.ts`, `step-files.ts` y
    `src/system/flow-step/`, su puerta `index.ts`). `codeStepRunner` es el puerto `python` del motor.
    - **Cuánto encierra este equipo** (`StepCoverage`): `full`, todo lo que promete (Linux con
      `bwrap`); `partial`, encierra pero queda algo que el sistema no cierra (macOS: con
      `sysctl(KERN_PROCARGS2)` un paso lee los argumentos y el entorno de los demás procesos de la
      persona, donde puede haber claves, y ninguna regla de `sandbox-exec` lo frena; lo dice
      `enclosureGap`, en un solo sitio); `none`, no encierra: Linux sin `bwrap` (la tarjeta dice
      «Instala bubblewrap para encerrarlos»), la imagen del contenedor, que no lo trae, así que un
      contenedor nunca encierra, y Windows, donde los pasos corren sin encierro, como una rutina de IA,
      con la casilla que lo dice en llano (pueden leer y escribir donde pueda la persona). Cómo se
      dejó correr una versión o un ensayo (`StepAcceptance`): `enclosed` (sin casilla, donde
      encerraba del todo), `partial` (con la casilla del encierro incompleto) o `confirmed` (con la
      casilla de correr sin encierro).
    - **Sin encierro no corre callado** (`stepCover`): donde encierra del todo, siempre encerrado,
      se aceptara como se aceptara. Varias personas no cambian la regla: la casilla es de quien
      crea la rutina, con su aviso. Donde encierra en parte, encerrado y solo con una casilla (la suya o la de correr
      sin encierro): una versión aceptada donde encerraba del todo no corre aquí sin ella
      (`needs-confirmation`). Donde no encierra, solo con la confirmación de la persona
      (`needs-confirmation` si no la hay), y una versión aceptada encerrada, del todo o en parte,
      nunca corre suelta (`enclosure-lost`). Se niegan antes de leer o correr nada.
    - **El encierro** es el de «Encerrada» (`enclose.ts`) con dos opciones nuevas: sin la carpeta
      temporal común (`sharedTmp: false`) y sin procesos propios (`children: false`; en macOS el
      perfil solo deja ejecutar el propio Python, sin `fork`; en Linux `bwrap` le da su espacio de
      procesos y lo que arranque muere con él; además `--remount-ro` de `/` y de `/dev`, cuyo `shm/`
      guardaría ficheros en memoria). Escribe solo su carpeta de trabajo, lee los ficheros del
      sistema y el árbol de Python, sin red salvo que el paso diga `red` («Pasos que salen a
      internet»); en macOS, de `/dev` solo `null`, `zero`, `random` y
      `urandom` (una terminal de la persona se podría leer), y nada de `/Library`, `/usr/local` ni
      `/opt/homebrew` (bases de datos y registros de otros programas). La cobertura se prueba una
      vez con el Python de Battuta, corriendo como un paso (`probeStepEnclosure`): leer junto a su
      carpeta, escribir junto a ella o en la temporal común, llegar a un servidor de este equipo o
      crear un proceso la tumba; si el sistema dice que sí y la prueba no, cuenta como sin encierro.
      La prueba pasada dice `full` o, en macOS, `partial` (`proveEnclosure`); antes de tener Python,
      lo que dice el sistema (`systemCoverage`). Estado lo dice (`GET /api/routines/python`, campo
      `steps.coverage`, y `install: 'bubblewrap'` en un Linux sin él) con la misma prueba que
      `try_flow`, una por Python. La casilla de «Crear» (`web/src/components/StepEnclosure.tsx`)
      sale donde no encierra del todo y una sola persona usa Battuta; en macOS, con su aviso: «En
      Mac, los pasos de código van encerrados: no tienen internet y solo ven sus ficheros. Lo único
      que el Mac no les cierra son los ajustes de otros programas tuyos, y ahí puede haber claves.
      Créala solo si confías en lo que hacen.», y un «¿Qué significa?» plegado que lo explica en
      llano. Si un paso de código del flujo sale a internet (`enclosure.online`), el aviso y la
      casilla lo dicen: que podrían leer una de esas claves y enviarla fuera.
    - **Cómo corre:** `<python> -I -S -B -X utf8 -c <lanzador> <script> <bytes> <segundos>
      <memoria>`, sin shell. El lanzador (`runner-py.ts`, texto en el código, no un fichero) fija
      antes del script el tamaño máximo de fichero (64 MB), el tiempo de procesador (300 s), sin
      volcado, sin procesos (`RLIMIT_NPROC` 0: tampoco sin encierro deja hijos), 256 ficheros
      abiertos y, en Linux, la memoria (2 GB; macOS no guarda ese límite y Battuta mira la memoria
      del proceso cada segundo y lo para al pasarse; en Windows, sin `resource`, solo vale el tiempo
      que vigila Battuta), y pone la carpeta de trabajo al final de `sys.path`, detrás de la
      biblioteca estándar. Entorno vacío salvo `PATH` (`/usr/bin:/bin`), `LANG` (`C.UTF-8`), y `HOME`
      y `TMPDIR` en su carpeta (en Windows, además, `SystemRoot`, y `TEMP`, `TMP` y `USERPROFILE` en
      su carpeta). 5 minutos por paso; Battuta mira lo que ocupa la carpeta (y lo que imprime) y lo
      para pasados 512 MB o 10.000 entradas, o si su disco se queda con menos de 1 GB libre (un
      fichero que borra y mantiene abierto no se ve en la carpeta y sigue llenando el disco); parada
      del grupo de procesos de `run-script.ts`, también al cerrar.
    - **La carpeta de trabajo** va en la temporal del sistema (`step-<pid>-<azar>`, 0700), fuera de
      las carpetas de datos que el perfil de macOS niega; nueva por intento, borrada al cerrarlo. Lo
      que el paso imprime va a un registro junto a ella (`.log`, 0600, creado con la carpeta). Al
      arrancar se barren las de procesos que ya no existen, y las que llevan el número de este mismo
      proceso sin ser suyas (un contenedor arranca siempre con el mismo). Lleva, lado a lado, la copia del flujo,
      `entrada.json`, `anteriores.jsonl`, el fichero del caso con su nombre fijo, lo de `lee` en su
      ruta, `estado.json` (reparto y pasos de vuelta), `salida/` y `tmp/`. Un `lee` no puede caer sobre esos nombres ni sobre un fichero del
      flujo (regla `work-name` del formato). El caso y lo de `lee` se copian por su ruta real en ese
      momento: dentro del proyecto, sin nada oculto en el camino, fuera de los sitios prohibidos (o
      en `ejemplos/` en un ensayo), abiertos sin seguir un enlace y con tope (50 MB). Un ensayo que
      ya los leyó y les sacó la huella da sus bytes (`held`) y no se copian del disco.
    - **Lo que sale**, solo si terminó con código 0, sin proceso vivo y con un `salida.json` válido:
      `salida/` tiene que seguir siendo una carpeta (un enlace puesto en su lugar falla el paso) y
      en ella solo hay ficheros normales (ni enlaces, ni tuberías) y carpetas, como mucho dos
      niveles, de `.csv`, `.md`, `.txt` o `.json` en minúsculas, con nombres de 120 caracteres como
      mucho, sin nombres ocultos ni que Windows no pueda guardar (`CON`, `NUL`, `:`, barra
      invertida, punto o espacio al final), sin dos que solo cambien en mayúsculas o acentos; 50
      ficheros, 10 MB cada uno, 40 MB en total. Si algo no cumple, el paso falla y no se escribe
      nada. La carpeta de `escribe` se vuelve a mirar al
      escribir (un enlace puesto en su lugar falla) y se crea parte a parte. Un fichero solo
      reemplaza a otro que esta rutina escribió con esos mismos bytes (`OutputLedger`: se apunta
      antes de escribir, para que un corte se pueda repetir); uno de la persona, o tocado a mano
      después, hace fallar el paso. Se escribe con nombre temporal y cambio de nombre; uno nuevo
      nunca pisa a otro que aparezca entretanto. Un ensayo lo comprueba todo y no escribe nada.
    - **La hoja sin fórmulas** (`neutralizeCsv`): en cada celda, donde una hoja de cálculo podría
      empezar una (su principio, y tras `,`, `;`, tabulador o salto de línea, pasados espacios y
      comillas), un `=`, `+`, `-` o `@` lleva delante `'` salvo que lo que sigue sea un número
      (`-12.50` se queda); también un tabulador o un retorno al principio. Así una hoja escrita con
      «,» no lleva fórmulas tampoco si un Excel en español la parte por «;». Se guardan el separador,
      las comillas, los finales de línea y el BOM.
    - **Un fallo** es `{ ok: false, error }` con una palabra delante: `needs-confirmation`,
      `enclosure-lost`, `lee`, `disk`, `memory` (macOS, donde Battuta vigila la
      memoria; en Linux el límite hace fallar el script y sale como `exit`), `timeout`,
      `cancelled`, `alive`, `exit` (con el final de lo que imprimió, sin rutas de la máquina: un
      fichero de su carpeta por su ruta en ella, uno del árbol de Python como `python/…`; esa traza
      llega a la sesión, a `flow.trials` y al registro), `salida` u `outputs`.
    - **El árbol de Python mientras corre** (`PythonRuntime.use`): una descarga que lo encuentra
      cambiado espera a que acabe cada paso que lo usa antes de quitarlo (en este proceso).
    - **Las librerías de un flujo** (`src/core/flows/libraries.ts`, y `src/system/python-libs/`, su
      puerta `index.ts`). Se instalan al pulsar «Crear» o al aceptar una versión nueva (antes de
      guardarla: si falla, no se guarda nada y la ruta responde `409 flow-libraries` con su motivo) y
      en `try_flow`, nunca al correr. Solo wheels de PyPI: cada uno se busca en la lista de su versión
      (`https://pypi.org/pypi/<nombre>/<versión>/json`) por el sha256 declarado, nunca por lo que diga
      PyPI; si ese fichero es un paquete de fuentes (sdist) se rechaza (`sdist:`) sin descargarlo. Se
      descarga solo por HTTPS de `pypi.org` y `files.pythonhosted.org` (ninguna redirección a otro
      sitio), con su sha256 comprobado antes de abrirlo (`sha256:`), y tiene que ser de esa librería,
      esa versión, este sistema y el Python de Battuta (sus etiquetas y su `METADATA`). Una librería
      con `indice` se busca en la página de su proyecto en ese índice (`<indice>/<nombre normalizado>/`,
      en JSON de PEP 691 o en el HTML de PEP 503, `src/system/python-libs/simple-index.ts`) por el
      sha256 declarado (`hashes.sha256` o `#sha256=` del enlace) y se descarga de donde diga, por https,
      comprobada igual, con la red comprobada de `safe-net` (`indexNet`) y además cada dirección
      escrita (la primera, cada redirección y la del fichero), con la regla del intermediario de los
      pasos y cada dirección en su forma canónica (`canonicalAddress`; `[::ffff:192.168.1.146]` es esa
      IPv4): nunca pide a este equipo (loopback en cualquier forma, la dirección sin especificar y las
      de sus propias interfaces, `isThisComputer`), a los metadatos de una nube ni al enlace local,
      ni escritos ni al resolver (`neverLinkLocal`); a una red privada, solo con **«Los flujos pueden llegar a la red privada»** (`flowsPrivateNetworks` en
      `settings.json`, apagado de serie, leído en cada petición). Con él apagado, un índice privado
      escrito se rechaza antes de pedir nada, diciendo quién puede encenderlo. La persona lo permite siempre: `try_flow` desde la sesión saca su tarjeta en cualquier
      modo, también en «Saltarse los permisos»; «Probar» en la tarjeta, solo con el freno quitado allí. Cada
      `Requires-Dist` que haga falta aquí tiene que estar declarado (`undeclared:`, con el nombre que
      falta); uno de un extra o con un marcador de otro sistema no hace falta, y uno que no se puede
      leer cuenta como necesario. Al sacarlo, las reglas del árbol de Python: nada fuera de la carpeta
      (ni `..` ni rutas absolutas), ningún enlace ni nada que no sea fichero o carpeta, ninguna ruta
      repetida (tampoco por mayúsculas o acentos, en cualquier sistema), topes de entradas y bytes; lo
      de `<nombre>.data/` va a su sitio si es `purelib` o `platlib`, el resto (scripts, cabeceras,
      datos) se queda fuera. Nada se ejecuta al instalar. Los wheels comprobados se guardan por su
      sha256 en `runtimes/python-libs/wheels/` y se vuelven a comprobar cada vez que se usan (uno que
      no da su huella se descarga otra vez); se leen de uno en uno. Todo va a una carpeta nueva, se
      escribe su lista (`tree.txt`), queda de solo lectura y solo entonces se mueve de una vez a
      `BATTUTA_HOME/runtimes/python-libs/<3.13>/<espacio>/`: `v-<huella de la versión>` para una
      versión aceptada, `ensayo-<…>` (por lo que instala) para un ensayo. Un espacio que ya está ahí
      nunca se cree por su propio `tree.txt` (alguien fuera del encierro pudo plantarlo): solo se
      queda si es exactamente la lista que acaba de salir de los wheels comprobados; si no, se borra
      y el nuevo ocupa su sitio. La versión guarda el nombre
      del espacio y el sha256 de su lista (campo `libraries` de `flow.versions`, también al aceptarla
      otra vez). Un fallo que no es del instalador (una carpeta, el disco lleno) llega a la sesión y
      a la tarjeta como una frase fija, sin rutas de la máquina. Antes de cada paso
      se comprueba el espacio entero contra esa lista, como el árbol de Python; si no cuadra, el paso
      falla con `libraries:` y no se reinstala solo. Al correr, el lanzador añade `site/` de ese
      espacio a `sys.path`, detrás de la biblioteca estándar y delante de la carpeta de trabajo, y el
      encierro lo deja leer (nunca escribir); nada más entra en `sys.path` (`-I -S`). La tarjeta y
      «Qué hace» llevan `libraries` (nombre y versión) para decir «Instala: python-docx 1.1.2 ·
      openpyxl 3.1.5». `try_flow` las instala después de las negativas de servidor compartido y de modo
      plan y antes de preguntar o correr nada; sin red o con una huella que falla, lo dice
      (`no-libraries`) y no corre.
  - **Probar un flujo desde una sesión (`try_flow`)** (`src/core/flows/try-flow.ts`,
    `src/wiring/flows.ts`). La herramienta de Battuta con la que una sesión, con cualquier asistente,
    ensaya los ejemplos de un flujo de su carpeta (todos, o uno con `case`) y oye «60 de 60 · 36
    pedirían tu decisión · 0,09 $» en palabras de la persona (`flows.try.summary`); detrás, en
    inglés para la sesión, qué casos fallaron, en qué paso y por qué, marcado como contenido de fuera
    (lo que dice un script o la IA puede venir de un documento). Es el ensayo de arriba: no escribe
    en el proyecto ni crea tarjetas. Battuta apunta el resultado en el almacén, en `flow.trials`
    (las dos huellas, el resultado, los modelos, el coste, cuánto encerró (`enclosure`: `full`, `partial` o `none`), la sesión y su
    asistente; las 20 últimas por flujo y proyecto), para que la tarjeta de la rutina no dependa de
    lo que diga la sesión. Sin almacén, el ensayo corre y dice que no quedó apuntado. Su descripción
    dice que la respuesta de cada ejemplo la da la persona y que, para que un caso pase, se arregla
    el flujo, nunca la respuesta.
    - **Puertas, por orden.** El módulo Rutinas (apagado, la sesión no la ve ni su nota); nunca
      desde la ejecución de una rutina ni la prueba de un borrador; el `no` de la persona por su
      nombre en `access.json` (`subject: { kind: 'battuta-tool', id: 'try_flow' }`); las de la
      prueba de una rutina automática (sin IA): nunca un sitio prohibido y, si la carpeta es de un
      repositorio de git, solo uno en el que la persona confía (un proyecto traído de fuera no corre
      su código por una frase del chat); el flujo y sus ejemplos como los comprueba el formato; y,
      con pasos de código, el Python de Battuta (se descarga la primera vez; si no hay, lo dice
      antes de preguntar nada).
    - **Permiso.** Con los pasos de código encerrados del todo, como `read_document`: sin
      tarjeta, también en modo plan. Encerrados en parte (macOS) o sin encierro, como pediría la
      orden, aunque haya encierro (salvo otro índice, que se pregunta siempre): en modo plan no corre, en «Saltarse los permisos» no pregunta y
      en los demás modos saca la tarjeta de una orden, con los scripts que correrían, lo que pueden
      ver (`flows.try.askDetailPartial` en macOS, `flows.try.askDetail` sin encierro) y «Permitir» o «Denegar»;
      sin «Permitir siempre», porque lo que corre cambia con cada edición del flujo. Tras el sí,
      Battuta vuelve a leer el flujo y sus ejemplos: si cambiaron con la tarjeta abierta, no corre
      nada y la sesión llama otra vez (lo que la persona mira en disco es lo que corre). Donde varias
      personas comparten Battuta y no encierra del todo, la pregunta añade que también pueden leer y
      escribir en las carpetas de las demás (`flows.try.askShared`).
      Si encierra lo dice la misma prueba que Estado (`proveEnclosure`, con el Python de Battuta).
    - **Lo que corre.** Cada ejemplo se lee una vez, sin seguir enlaces, y los pasos reciben esos
      mismos bytes: el lector de `leer` no vuelve a abrir el fichero y el paso de código es el de
      arriba («El paso de código, de verdad»), en modo ensayo (`outputs: null`, `held`): recibe el
      caso y lo que declara en `lee` (de `ejemplos/datos/`) de los bytes ya leídos, no del disco, así
      que un ejemplo cambiado a media pasada no corre con una huella que no es la suya; comprueba
      lo que deja en `salida/` con las reglas de una vuelta y no escribe nada en el proyecto. Mismo
      encierro, topes y tiempo (5 minutos por paso) que una vuelta (`src/wiring/flows.ts`,
      `flowSteps`).
    - **Topes y parada.** Un tope de 500.000 tokens por llamada, además del diario de todos los
      flujos (el `caller` `flows`, con la línea en Uso a nombre del proyecto). El modelo de un paso
      de IA es el suyo, si no `model`, y si no el de la sesión; sin ninguno, el paso falla
      `no-model`. Una prueba a la vez por sesión. Parar el turno o cerrar la sesión la para (la
      señal de la pasarela): no empieza ningún caso más, el caso que corría no cuenta como fallado
      si la parada cortó su paso (queda sin probar, como los que faltan) y el paso por vuelta no
      corre; al cerrar Battuta, igual, y el script que corría se para con los demás. Al llegar al
      tope por llamada (`call-cap`) los ejemplos que faltan quedan aplazados.
  - **Escribir un flujo desde cero: la nota y la guía (`flow_guide`)** (`src/core/flows/guide.ts`,
    `src/core/flows/guide/`). Lo que una sesión recibe para escribir un flujo sin copiar otro, igual
    con cualquier asistente y sin cargarlo en las que no lo escriben:
    - **La nota** (`FLOWS_NOTE`, en el arranque de cada sesión con Rutinas encendido, unos 160
      tokens): qué es un flujo (y que sus pasos también buscan en la web y usan los conectores de
      la persona), cuándo compensa (basta una de dos: cada vuelta trae muchos casos, o
      hay una parte exacta que tiene que salir siempre igual, aunque sea un solo caso: cruzar, sumar,
      agrupar, decidir si cuadra; la decisión de una persona es opcional, nunca una condición),
      que sin ninguna de las dos se propone una rutina normal de IA o un script, y que antes de
      escribir uno se lee la guía con `flow_guide`. Dónde vive un flujo, `try_flow` y
      `propose_routine` están en la guía y en las descripciones de las herramientas, que repiten el
      criterio y nombran la guía.
    - **La guía** (`flow_guide`, solo lectura, del módulo Rutinas; `part`: `guide`, por defecto, o
      `example`). Un texto de Battuta para la sesión, en inglés como sus otras notas
      (`guide/guide.md`), escrito contra el motor abierto y para cualquier trabajo: cuándo compensa
      y cuándo no; el camino (mirar los ficheros de la persona sin pedirle nada técnico, escribir,
      construir los ejemplos de lo que ella dio, probar hasta que salgan, proponer); que lo que entra
      y dónde va lo que sale los elige la persona con el selector al crear y la sesión nunca escribe
      esas rutas; que la sesión nunca mueve, renombra ni borra ficheros de la persona, y que mover un
      caso solo lo hace `dejar` si la persona lo eligió al crear; `entrada`, el reparto y la `clave`
      de un caso, la vuelta de un solo caso; la carpeta; cada campo de `flujo.json` y cada tipo de
      paso (`python` con sus tres ámbitos, el paso de IA general y sus dos formas `leer` y
      `redactar`, `visto_bueno` con `edita` y pasos detrás, `dejar`, `conector`, el paso del final
      con `casos`); los pasos que salen a internet (un conector tras el clic, la IA con
      `herramientas` que solo leen, el código con `red`);
      `si`, los nombres de campo y cada regla que el formato rechaza; los scripts (qué reciben y
      devuelven, Python 3.13 de Battuta con la biblioteca estándar y las `librerias` declaradas, sin
      red salvo `red`); lo que sale, de cualquier formato, con sus frenos (nada que se ejecute, fórmulas solo
      seguras en Excel y solo valores en OpenDocument, nunca pisar, topes que la persona sube); los ejemplos (`ejemplos/entrada/`, las
      respuestas siempre de la persona); la memoria entre vueltas (`estado`, `estado.json` y, en el
      ensayo, `ejemplos/estado.json`); y cinco flujos de formas distintas: partes de trabajo con
      un caso por cliente y un Word por cliente, sin decisión; recordatorios con un caso por fila
      de una hoja, decisión que deja cambiar el texto y paso detrás; escaneados que se dejan en su
      carpeta con `dejar`; el de facturas (la forma de una carpeta del proyecto), explicado; y
      captar gestorías y darlas de alta en Odoo (reparto, IA que busca en la web y lee su página,
      código que prepara los argumentos exactos, conector que busca y, tras la decisión, crea, y
      el registro de la vuelta). Los
      límites (de lectura, de salida, del texto de un documento) se dicen con sus números, como
      frenos, no como tipos de caso ni listas de formatos. `example` (`guide/example.md`) da enteros
      los scripts y las instrucciones que la guía no enseña. Los ficheros de los cinco flujos se
      leen de `guide/<flujo>/`, los mismos bytes que los de `test/fixtures/flows/` con los que pasan
      los ensayos (una prueba los mantiene iguales).
    - **Las respuestas del formato** dicen qué escribir: un campo que falta («missing»), uno que no
      conoce con la lista de los que toma ese objeto, un nombre de campo mal escrito con la forma
      `<paso>.<campo>`, una referencia con los pasos de caso anteriores, el `id` de cada paso junto
      a su ruta (`pasos.1 … (step «comparar»)`), todos los ejemplos sin respuesta o respuestas sin
      ejemplo de una vez, un campo de `esperado.json` con los de `resultado`, un documento sin texto
      con `si_vacio`; y la última línea apunta a `flow_guide`. `try_flow` y `propose_routine` las
      dicen con el mismo texto (`flowErrorsText`).
  - **Las pruebas de los flujos incluidos.** `test/flows-included.test.ts` prueba que el kit es un
    flujo válido con sus dos entradas (la carpeta de facturas y el CSV de pedidos) y su salida, sin
    ninguna ruta en `flujo.json`, con doce facturas y su hoja de pedidos; que el borrador se escribe
    una vez; y que la demo copia sus ficheros y su carpeta de salida. `test/api-included-flows.test.ts`
    la tarjeta, «Crear» con `flowInputs`/`flowOutput`, las rutas guardadas con la rutina y una vuelta
    real de ella («Qué hace» y «Ejecutar ahora», con su versión bajo el mismo id), el rechazo de un
    fichero que no es CSV, la demo entera con el plazo de serie (sin `recentMs`), que un proyecto de
    la persona con la marca de la demo sigue esperando, y su negativa sin asistente; y que otra
    persona recibe 404 en las cuatro rutas y no ve la demo en la lista.
    `test/web-included-flows.test.ts` el grupo, el formulario con el selector de la persona
    (carpetas y ficheros, fuera del proyecto), la extensión filtrada y los dos diálogos; la pantalla
    de Flujos con cada diálogo abierto va en el axe de esa pantalla.
  - **Las pruebas de los flujos.** `test/flows-facturas.test.ts` prueba el flujo de facturas de
    `test/fixtures/flows/facturas/` (sus dos scripts, los 60 ejemplos sin datos reales y su
    generador) con el motor y un modelo falso, y corre los scripts con el Python de Battuta, nunca
    el `python3` de la máquina. `test/flows-acceptance.test.ts` es la prueba de aceptación: las 60
    facturas por una Battuta entera en un proceso hijo (`createApp` con la opción de pruebas
    `testDataStore`), desde «Crear» hasta las decisiones en el registro, con el Python de Battuta
    bajo el encierro de este equipo y un proveedor falso local; el proceso se mata con `SIGKILL` a
    mitad de la vuelta y otra vez con las tarjetas esperando, y el resultado es «60 de 60» y 36
    tarjetas, en SQLite y en Postgres. Añade tres facturas hostiles (órdenes escondidas que no
    saltan la decisión, un proveedor con nombre de fórmula y un nombre de fichero con una ruta).
    Sin el Python de Battuta falla, nunca se salta; con `BATTUTA_TEST_ENCLOSURE_REQUIRED=1`, un
    equipo sin encierro también falla. La comprobación rápida solo la corre cuando cambian ella o sus
    piezas de prueba; va con las pruebas de flujos y en la comprobación entera.
- **Ajustes y Estado:** un menú de entradas (`PAGES`, `web/src/screens/settings-sections.ts`):
  Asistente, Correo, Conectores, General, Permisos, Datos, Servidor —solo donde Battuta corre en un
  servidor—, Avanzado y Acerca de; Estado al final. Una entrada es una página con sus secciones una
  tras otra, sin pestañas; el `h1` es el nombre de la entrada. «Avanzado» (`SettingsAdvanced.tsx`) es
  una lista por temas de todo lo demás, y cada sección suya es una página propia con «‹ Avanzado».
  Cada entrada acaba con un enlace a lo avanzado de su tema. Las direcciones siguen nombrando la
  sección (`#/settings/<sección>`): abren su página y bajan hasta ella; una apagada abre la primera
  visible de su entrada. Ajustes sin sección (o con una que no existe) abre Asistente
  (`ENTRY_SECTION`), en los dos perfiles. En el móvil, el selector elige la entrada.
  El buscador (`SettingsSearch.tsx`: arriba del menú, bajo el selector del móvil y en «Avanzado») lee un
  índice de todas las opciones de Ajustes (`web/src/screens/settings-options.ts`), en el idioma de la
  página. Cuentan el nombre, la descripción, los valores, la página y unas palabras parecidas de los
  ficheros de idioma (`settings.words`); las palabras valen en cualquier orden, sin tildes, mayúsculas ni
  plurales, y lo que se llama así va primero (`settings-match.ts`). Lleva a la opción: su dirección es la
  de su sección con `?option=<clave>`, que la enfoca y la señala, y se queda en ella mientras la página
  termina de cargar, hasta que la persona hace algo (`settings-find.ts`). Una opción nueva se apunta en
  el índice (`test/web-settings-options.test.ts`); una que no lleva a un control no sale. Los módulos siguen escondiendo Correo,
  Conectores, Historial, Limpieza y Carpetas conectadas, en el menú y en el buscador. «Herramientas de
  desarrollo», en General, enciende o apaga a la vez Control de versiones, Worktrees y Terminal, los
  mismos interruptores de Módulos; no guarda nada propio. Estado con sus comprobaciones y sus botones.
- **Ajustes › Avanzado › Trazas** (spec 5, «Trazas»): «Enviar trazas» y «Incluir el texto de los
  mensajes» (los dos apagados de serie; el segundo avisa de que ese texto sale hacia la dirección y,
  con varias personas, sale el de todas), la dirección, las cabeceras y «Probar». Del servidor:
  `settings.json` (`tracing`: `on`, `url`, `text`) y el secreto `tracing.headers` (los valores, en
  base64url de su JSON). `GET /api/settings/tracing` da el ajuste, `administers`, cada cabecera con
  sus últimos 4 caracteres (ninguno si el valor tiene menos de 12) y nunca su valor, el último envío
  y si este Battuta no guarda secretos; `POST` lo cambia (la lista entera de cabeceras: una sin valor
  conserva el guardado con su nombre) y `POST /api/settings/tracing/test` envía una traza de prueba
  a la dirección guardada, encendido o no. Solo quien administra cambia o prueba (`403 admin-only`),
  como Red. La dirección es https, o http solo a este equipo, sin usuario, contraseña, consulta ni
  fragmento (`bad-address`), y se comprueba otra vez al enviar y al probar: una guardada a mano que no
  vale no recibe nada y «Probar» lo dice. Encender pide dirección (`no-address`); una cabecera que fija la petición (`host`,
  `content-type`, `content-length`, `connection`, `proxy-*`…) se rechaza (`header-name`), igual que
  dos con el mismo nombre o un valor fuera del ASCII imprimible. Los interruptores se guardan al pulsarlos;
  la dirección y las cabeceras, con «Guardar» o «Probar».
- **Código fuente:** Ajustes › Acerca de enlaza, junto a la versión en marcha, el repositorio del
  código fuente (para la sección 13 de la AGPL), igual en escritorio, servidor y móvil. La dirección sale del campo
  `repository` de `package.json`, nunca de una dirección fija: una copia modificada que lo cambie
  enseña su propio repositorio. Las formas `ssh` y `git` se enseñan como `https`, sin credenciales;
  sin un `repository` válido no hay enlace.
- **Instalar como aplicación:** Ajustes › General dice cómo instalar Battuta en ese
  navegador, con el botón «Instalar Battuta» cuando el navegador lo ofrece (Chrome y Edge),
  Archivo › Añadir al Dock en Safari (la primera vez entra con «Entrar en este equipo») y
  Añadir a pantalla de inicio en el móvil; en Firefox remite a Chrome, Edge o Safari.
  Nombre y descripción en el idioma de la interfaz; un solo icono, la B en blanco sobre el
  degradado, que se lee en los dos temas; la barra de la ventana sigue el tema.
- **La marca de Battuta:** un cuadrado de esquinas redondeadas (6/22 del lado) con un degradado a
  160° de un azul claro al color de acento, y en el centro la B mayúscula de Inter ExtraBold (800,
  licencia SIL Open Font License 1.1), en blanco. El blanco guarda al menos 3:1 con el fondo detrás
  de toda la B, el mínimo AA para una letra grande y gruesa. Es la misma figura en el icono de la
  aplicación y el de la pestaña que da el servidor (`/favicon-32.png`, con la B y su degradado más
  grandes para que se lea a 16 px): sale de unos únicos números
  (`src/shared/mark.ts`, con el contorno de la letra guardado como trazado) y se dibuja en código,
  sin imágenes ni fuentes en el repositorio. Dentro de la página la marca sigue al estilo: en la
  cabecera, el cuadrado en `--brand-accent` y la B en `--brand-accent-ink` (cambian con warm, corp y
  terra y con el modo), y la página redibuja el icono de la pestaña igual, en un canvas, al cambiar
  el estilo, el modo o la luz del sistema. Con marca blanca, el logo de la empresa ocupa su sitio en
  la cabecera y en la pestaña (dibujado desde su SVG saneado a través de una imagen, nunca metido en
  la página); si algo falla, se queda el icono del servidor. Los iconos de la app instalada no
  cambian (los guarda el sistema al instalarla).
- **La marca propia se configura por entorno:** `BATTUTA_BRAND_JSON`, un objeto JSON con `name`
  (hasta 80 caracteres), `logoSvg` (hasta 16 KB), `lockedSkin` (`warm`, `corp` o `terra`), los
  colores `accent`, `canvas`, `chrome`, `surface` e `ink` y el radio `radius`, todo opcional y nada
  más (`src/core/prefs.ts`, `BrandConfigSchema`). Los colores y el radio solo pasan con formato CSS;
  el logo, solo con etiquetas de dibujo (sin scripts, manejadores, `style`, enlaces externos ni
  entidades fuera de las básicas), y la página lo vuelve a limpiar antes de dibujarlo. Si el JSON no
  se lee o algún campo no pasa, la marca entera se descarta con un error en la consola y Battuta
  arranca con la suya. Con `lockedSkin`, Ajustes no ofrece cambiar de estilo y el servidor rechaza el
  cambio (`403 skin-locked`).
- **La cabecera:** marca · buscar · estado. El buscador va en el centro de la ventana (dos lados
  iguales), con 480 px como mucho; en Buscar no sale, porque la página tiene su propio campo (⌘K
  sigue abriendo la paleta). Atrás y Adelante salen solo cuando Battuta va en una ventana
  propia (la app instalada desde el navegador, en el ordenador o en el móvil: `display-mode:
  standalone` o `window-controls-overlay`, o `navigator.standalone` en iOS); en una pestaña del
  navegador, también la que abren la app de macOS y el servidor, se ocultan.
- **Avisos:** del navegador y del sistema, solo de lo que va a «Te esperan»: una sesión que pide
  permiso, pregunta o tiene un plan, una que falla y una del IDE que pide permiso. Lo que va a «Para
  ver» (un turno que terminó bien, una respuesta en manos de su coordinadora) no avisa.
- **Buscar y paleta:** el índice de las conversaciones y ⌘K. Entre sus acciones están los destinos
  del raíl, Tareas incluida, además de Buscar, Uso, Ajustes y Estado.
  Los dos encuentran por su nombre tareas, rutinas y flujos, recetas y entregables
  (`web/src/named.ts`, con la regla de `src/shared/text-match.ts`), y lo que coincide por nombre va
  antes que las conversaciones y los documentos. Lo que la página ya tiene se mira en ella; los
  entregables, y en Buscar las tareas hechas no cargadas, se piden al servidor 200 ms después de la
  última tecla, y otra tecla aborta la petición anterior. Solo salen los tipos con su módulo
  encendido, y solo lo que cada ruta ya enseña a esa persona.
- **Uso:** tokens, coste y límites del plan.
- **Uso común a todos los asistentes:** una línea por turno en `usage.jsonl`, con el asistente
  (`assistant`), el proveedor, el modelo, el coste, de dónde sale (`costSource`: `provider`, `claude`,
  `plan` o `none`) y los tokens (entrada, salida con el razonamiento dentro, caché leída y escrita).
  Cada asistente traduce lo suyo: Claude Code, del SDK; un asistente ACP, los tokens del `usage` de la
  respuesta de `session/prompt` (solo enteros finitos y no negativos; si falta la entrada o la salida, el
  turno queda «sin tokens informados», nunca 0; el total se calcula con las partes) y el coste de la
  diferencia de su acumulado en dólares (`usage_update`). El acumulado se guarda en la sesión
  (`assistantCostUsd`) y se devuelve al retomarla, para contar el turno siguiente desde ahí; si no se
  conoce, ese turno queda «sin precio», y un acumulado que baja también; una conversación que el
  asistente no pudo retomar empieza otro acumulado y borra el guardado. Sin precios propios, Battuta no
  puede detectar un acumulado que no sea de esa conversación. El coste de OpenCode es su estimación con
  su lista de precios, donde un modelo sin precio cuesta 0: un 0 de OpenCode con tokens (o sin tokens
  informados) es «sin precio conocido», salvo en su proveedor propio (sus modelos gratis, dato de la
  tabla de asistentes, `ASSISTANT_PRICING`) o en un proveedor local (su dirección es de esta máquina o,
  en un contenedor, de la que lo ejecuta). La regla mira el modelo con el que empezó cada turno (uno
  elegido a mitad de turno es del siguiente), con el nombre de Battuta para su proveedor. «Sin tokens
  informados» solo lo es un turno que no falló de un asistente que puede no darlos: un turno fallido o
  de Claude Code sin cifras no usó nada. Lo que solo tiene un asistente (los límites del plan de Claude Code) no
  entra en la medida común. Las líneas de antes no se reescriben: al sumar, una línea sin asistente es de
  la sesión que diga el registro de esa persona (también archivada o devuelta al IDE) y, si la sesión ya
  no existe, de Claude Code; una sin `costSource` tiene precio si tiene coste, «cuota fija» si no lo
  tiene y su proveedor es de cuota fija, y «sin precio» si no; un 0 antiguo de OpenCode es gratis en
  su proveedor propio y «sin precio» en los demás, y sus turnos antiguos quedan «sin tokens
  informados». Una pregunta corta de un proveedor de cuota fija se lee siempre como «cuota fija»: antes,
  una fallida se escribía «sin precio». Una versión anterior lee las líneas nuevas e ignora los campos que no conoce.
  En la pantalla de Uso, `/api/usage` acepta `assistant` y `provider` además de `project`; las
  sesiones de fuera de Battuta y los subagentes (de Claude Code, sin proveedor conocido) solo van sin
  filtro de proyecto ni de proveedor y con Claude Code o todos. Los selectores de asistente y «Por
  asistente» solo salen con datos de más de un asistente; el de proveedor ofrece los del asistente
  elegido (o el que diga la dirección). Un turno sin precio no suma 0 $: el total y cada fila dicen
  cuántos quedan fuera, y sin ninguno con precio dicen «sin precio conocido»; uno sin tokens informados sale con «—» y su texto
  para lectores de pantalla. Los límites del plan se titulan «Límites del plan de Claude Code» y no
  salen al elegir otro asistente u otro proveedor que la cuenta de Claude.
- **Pregunta corta a un modelo** (`src/core/short-question.ts`, `App.shortQuestions`): una pregunta o
  una tanda de hasta 20 textos (8.000 caracteres cada uno, 32.000 en total), con unas instrucciones
  (4.000) y una respuesta: una elección entre 2 y 20 opciones (80 caracteres cada una), un texto
  libre con su tope (`maxChars`, hasta 8.000), que se recorta y nunca es JSON (si vuelve vacío se
  pide otra vez, una sola), o un objeto JSON con
  su esquema (`json`, un solo texto; ver «La respuesta JSON»). No lleva
  herramientas, memoria ni conectores, y el texto entra marcado como contenido de fuera: la respuesta
  es solo una pista y nunca ejecuta nada. Por defecto la tanda es una sola llamada; `isolate` hace una
  por texto. El modelo es el que se pida o el de por defecto de la persona (una sesión de Claude Code
  sin modelo usa el suyo); un modelo gratuito de OpenCode solo se usa si quien llama lo pide en
  `model`: uno de por defecto no se elige solo y falla `no-model`. Sin ninguno y sin Claude Code
  listo, `no-model`. Un `claude/…` va por una sesión de servicio de Claude Code; `opencode/…`, por
  una de OpenCode (con sus gratuitos encendidos); cualquier otro va directo a su proveedor cuando hay
  clave, o es local; sin clave, falla `no-key`. Google no tiene llamada directa: con clave y OpenCode
  listo, va por una sesión sellada de OpenCode; sin él, falla `no-engine`. Sin clave, sin asistente
  listo, con el plan de Claude Code limitado o por encima del tope, falla con su código y quien
  pregunta decide. El límite del plan de Claude Code solo se mira si la ruta es Claude Code y su
  cuenta no va por clave.
  - **La llamada directa** usa la forma que declara su preset (`messages` o `chat`): un mensaje de
    sistema, uno de usuario, `max_tokens` y temperatura 0, sin `tools`. Los tokens son los que informa
    el proveedor; si no informa `usage`, se estiman por los caracteres enviados y `max_tokens` y la
    línea queda marcada `estimated`. El coste solo se toma si el proveedor lo informa (la respuesta
    `chat` con `usage.cost`); un modelo local no cobra (`plan`), y sin precio informado el coste queda
    `none`. Lo que se cobra lo decide la misma regla que en un turno de una sesión (`charged`,
    `src/core/session-runtime/turn-cost.ts`), sea directa o sellada: con un proveedor de cuota fija,
    `plan`, también si falla; con un 0 que es un precio que no se conoce, `none`; los dos sin cifra,
    en Uso y en su traza. Un paso de un flujo con `plan` cuesta 0 $, no un coste desconocido. El `max_tokens` de la llamada directa es el tope de
    salida, no el presupuesto: el del presupuesto es el total de la ventana.
  - **La sesión sellada** es una sesión de servicio: sin MCP, herramientas, plugins, contexto de
    inicio, instrucciones de proyecto ni transcripción que quede (Claude Code no la escribe; OpenCode
    usa una temporal que se borra con la carpeta); una carpeta temporal vacía (`run/short/<id>`) que
    se borra al acabar; un solo turno; `systemPrompt` propio; permisos y preguntas se niegan, y una
    herramienta que el asistente aún intente usar falla la llamada (`tool-used`). En Claude Code los
    ajustes gestionados de la organización siguen valiendo (no son los del usuario ni los del
    proyecto). En OpenCode, configuración y datos temporales bajo esa misma carpeta, sin skills ni
    `AGENTS.md`, todo denegado y sin respuestas de lectura; las instrucciones van antes y después del
    bloque de fuera, delimitado con su nonce; no espera hueco: si el tope de OpenCode está lleno,
    falla `busy`; al acabar se borra. Con un lanzador que corre OpenCode como otra persona no hay
    sesión sellada: falla `no-engine`, porque su carpeta temporal tendría que ser de esa persona y
    Battuta no puede prepararla. El plazo es de 60 s y la sesión se cierra siempre. Al arrancar se
    borra lo que un corte dejara en `run/short`; al cerrar Battuta se abortan las preguntas en curso.
  - **El tope** es por quien pregunta (`caller`, por ejemplo `mail`), en una ventana de 24 h: tokens
    obligatorios (`maxTokens`) y, si se quiere, dólares (`maxUsd`, solo con precio conocido: una línea
    sin precio lo deja en `budget-unpriced`). Las preguntas del mismo `caller` hacen cola. Antes de
    gastar se mira el límite del plan de Claude Code (`limitedUntil()`), y un aviso de límite de una
    sesión sellada va a Uso.
  - **En Uso**, cada intento deja una línea con `kind: 'short'` y su `caller`, sin sesión: no abre
    nada ni se cuenta como sesión. Un fallo del proveedor o un plazo deja la línea con `ok: false` y
    lo que se sabe: al menos la entrada estimada, marcada `estimated`; el coste de una sesión de
    Claude Code es `claude`, para que `maxUsd` lo sume. Una pregunta que no llegó a llamar
    (validación, tope, límite) no deja línea. La pantalla las enseña en «Preguntas cortas», una fila
    por `caller`, y `spentSince` suma solo las de ese `caller` en la ventana.
  - **La tanda:** un id aleatorio por texto y un nonce por llamada delimitan el contenido; la
    respuesta es un JSON con cada id una vez y cada valor una de las opciones, en el orden de los
    textos. En una respuesta de texto libre, la respuesta es ese texto, recortado a su tope y sin
    JSON. Un id repetido o desconocido, un valor fuera de la lista o un JSON que no está falla
    `bad-answer` y deja su línea fallida.
  - **La respuesta JSON** (`src/core/short-json.ts`): un objeto que sigue el esquema que da quien
    pregunta, y lo comprueba Battuta, nunca el modelo ni el formato de salida de un asistente. El
    esquema es una parte pequeña de JSON Schema: `type` (o una lista de tipos), `properties`,
    `required`, `additionalProperties: false`, `items`, `enum`, `minLength`/`maxLength`,
    `minItems`/`maxItems`, `minimum`/`maximum`, y `description`/`title` para el modelo; arriba,
    `"type": "object"`; hasta 8 niveles y 8.000 caracteres. Otra palabra se rechaza al darlo
    (`bad-input`), nunca se ignora, y un campo que el esquema no nombra se rechaza siempre. El esquema
    va en las instrucciones. La respuesta se lee dentro de un bloque de código si lo trae, o de su
    primera `{` a su última `}`; una lista no vale. Quien pregunta puede dar una comprobación más
    (`check`: una cita que tiene que estar en el texto). Si la respuesta no cumple, se pregunta **una
    vez más** con las palabras de Battuta sobre lo que falló (nunca la respuesta, que puede traer lo
    que el texto quiso colar); si tampoco, `bad-answer`, con lo que gastaron las dos llamadas. Las dos
    dejan su línea en Uso y la segunda solo sale si cabe en el tope del día. El sitio de la respuesta
    en cada llamada es de 2.048 tokens para una JSON (1.024 en las otras formas), y cada llamada lleva
    además 6.144 tokens de sitio para pensar (`THINKING_ROOM`): un modelo que razona escribe primero
    lo que piensa, que cuenta como salida, y con el sitio de la respuesta solo se corta antes de
    contestar (medido con dos modelos que razonan: clasificar correo, redactar una nota y leer una
    factura llegan a 4.700 tokens de salida). Un modelo que no razona no escribe más, solo se paga lo escrito y nunca pasa de lo que
    queda del tope del día; sin el uso del proveedor (o con su estimación del tope entero), se apunta
    el sitio de la respuesta, como antes. Un modelo que da vueltas sin contestar se corta a unos 8.000
    tokens por llamada (7.168 en un texto, 8.192 en una JSON), y el tope del día frena las siguientes.
    Battuta no sabe hoy el máximo de salida de cada modelo: si el proveedor rechaza el `max_tokens`
    por pasar del máximo del modelo, la llamada se repite una vez con el sitio de la respuesta solo.
- **Correo, cuentas:** en `mail.json`, un JSON de primer nivel que entra en la copia, sin contraseñas; cada una en el almacén de secretos como `mail.<id>` en base64url. El núcleo pone `usedBy` (la persona; `team` queda para la capa de varias personas), el id y la fecha; la persona elige nombre, dirección, usuario, proveedor conocido o servidores, carpetas, tope y alias. El fichero guarda también los topes (`limits`, 20 cuentas y 10 carpetas de serie), que se pueden cambiar sin pantalla, y la clasificación (`classify`: modelo, tope, `ask`, `reviewDays`, `previousUntil` y `preconnectMigrated`); la carga, las escrituras y la parada pasan por una misma cola, y una parada durante un alta espera a que termine. Un fichero más nuevo o ilegible se deja intacto, no se empieza vacío (uno sin versión o con una menor que 1 cuenta como ilegible; solo uno de una versión mayor pide actualizar Battuta), y el servicio recuerda el motivo para su pantalla sin impedir el arranque de Battuta. El módulo `mail` está encendido de serie para todo el mundo, sin que un punto de partida lo decida; sin cuentas no hace nada ni se conecta a nada, y apagado no abre cuentas ni lee el fichero. Un servidor de enlace local o de metadatos de la nube (`169.254/16`, `fe80::/10`, `100.100.100.200`, `fd00:ec2::254`, `metadata.google.internal`, también escritos como IPv6 con un IPv4 dentro) no vale como servidor de correo: se rechaza la dirección escrita y, al conectar, cualquier nombre que resuelva a una de ellas (los clientes IMAP y SMTP resuelven con su propia consulta y miran cada respuesta); una red privada sí vale (un servidor de empresa o un puente local). En un contenedor o con varias personas, un servidor de correo en este equipo o en la red privada solo vale con «Los conectores pueden llegar a la red privada» encendido (lo decide quien administra): si no, cada conexión, también la comprobación de la cuenta, lo rechaza como inalcanzable, por el nombre y por la dirección escrita como IP. La contraseña guardada solo va a los servidores y al usuario con los que se guardó: una edición que cambia el usuario o un servidor sin escribir la contraseña se rechaza (`password-needed`) y la pantalla la pide, sin ofrecer «Guardar igual». Al guardar, la pantalla comprueba primero la cuenta (`POST /api/mail/accounts/check`, sin guardar nada): entra en IMAP y en SMTP a la vez y sale sin leer, marcar ni enviar (en SMTP, solo EHLO, STARTTLS y AUTH, y `QUIT`); en una edición sin contraseña nueva usa la guardada, con las mismas condiciones. Cada paso tiene 10 s y la comprobación entera 15 s; pasado, lo abierto se cierra. Hay una comprobación a la vez por cuenta y por servidor, dos segundos entre dos de los mismos y tres a la vez en total; las demás responden 429. Dice si entra o el motivo de cada lado, y la persona puede guardarla igual. Un `LOGINDISABLED`, una respuesta temporal (`[UNAVAILABLE]`, `[INUSE]`, `[LIMIT]`, `[SERVERBUG]`) o un `4xx` de SMTP no cuentan como rechazo de la contraseña. Al escribir la dirección, una consulta MX con el resolvedor del sistema (`GET /api/mail/provider`, 3 s como mucho, sin servicios de terceros) dice dónde vive el correo por sufijo exacto: Microsoft 365 (`*.mail.protection.outlook.com`), Outlook.com (`*.olc.protection.outlook.com`), Google (`google.com`, `googlemail.com`), Zoho por región (`mx.zoho.com`, `mx.zoho.eu`, otras), Fastmail, iCloud, Yahoo y GMX. En una cuenta nueva cuyo proveedor no se tocó, elige el que casa; si la persona eligió otro, avisa («Tu correo parece estar en Microsoft 365, no en Zoho») sin cambiarlo.
- **Correo, lectura:** el mensaje se lee con MIME completo; el HTML se guarda como llega, con tope, y se sanea al mostrarlo; al modelo solo le llega texto. Los comentarios, `script`, `style` y `head` no cuentan como texto. Lo que queda oculto por CSS (`display:none`) no se interpreta: es un límite conocido y puede seguir en el texto que se da al modelo. El parseo va en un proceso aparte con plazo, y el tamaño máximo de un mensaje es un ajuste (10 MB por defecto). Un sustituto suelto que venga de una entidad HTML se convierte en U+FFFD al parsear, para que la fila nunca llegue al almacén con texto inválido. Además, la fila se prepara en un solo sitio (`storedMessageOf`), que limpia todos sus textos (asunto, resumen, texto, HTML, nombres y direcciones, identificadores y nombres de adjunto): quita el NUL y los demás controles (el cuerpo conserva saltos de línea y tabuladores), cambia los sustitutos sueltos por U+FFFD y recorta el resumen por puntos de código, nunca partiendo un par. Antes de entrar en una tanda, la fila se comprueba con las mismas reglas del almacén: si aun así no la toma (`bad-value`), ese mensaje se salta con su motivo en el registro y cuenta como tratado (IMAP e importación), y la pasada sigue; nunca se reintenta la cuenta entera por un solo mensaje.
- **Correo, adjuntos recibidos:** de un adjunto solo se guardan sus metadatos. Al abrirlo, `GET /api/mail/messages/:id/attachments/:index` (sesión) pide el mensaje a la cuenta en solo lectura (`EXAMINE`, `BODY.PEEK`, con el tope de tamaño, la misma UIDVALIDITY y el mismo Message-ID, como **Reenviar**) y entrega la parte de ese lugar si coincide en tipo y tamaño con la tarjeta; si no, o si el mensaje ya no está en el servidor, `404`. Solo la persona dueña del buzón y con `see`. La respuesta va siempre como `application/octet-stream`, `attachment`, `nosniff` y `sandbox`: la página la guarda con su nombre o, si es un PDF (donde el navegador tiene visor) o una imagen, la muestra desde un `blob:` cuyo tipo pone la página según la clase, nunca el del remitente. Igual en IMAP, Gmail y Microsoft (los tres leen por IMAP); un mensaje importado sin carpeta ni UID no se puede abrir.
- **Correo, guardado y sincronización:** el correo reciente va en `mail.messages` del almacén de datos, un espacio `rebuild` que no entra en la copia; se guardan metadatos, texto, HTML y los adjuntos como metadatos, nunca el contenido de un adjunto. Cada fila guarda también `to`, `cc` y el `deliveredTo` que escribió el servidor, para saber a qué dirección de la cuenta llegó; si el servidor no lo escribe, un `deliveredTo` de quien envía solo puede elegir entre los alias configurados, nunca una dirección cualquiera. El id es determinista (cuenta, carpeta y `Message-ID`; sin él, fecha, remitente, asunto y tamaño), nunca el UID ni la época; al repetirse una ventana o cambiar `UIDVALIDITY`, la fila se actualiza con el UID y la época nuevos, sin duplicar ni volver a avisar. `mail.state` (`rebuild`) guarda por cuenta y carpeta `uidValidity`, `lastUid`, `backfillBelow` y las horas, y se escribe en la misma transacción que las filas. La primera ventana va de la más reciente a la más antigua y deja `backfillBelow` con el siguiente UID pendiente si se corta; la pasada siguiente la completa antes de seguir. Las pasadas incrementales van de viejo a nuevo, para que `lastUid` no salte un mensaje fallido; si la búsqueda se llena con `keep`, se queda con los `keep` más nuevos y `lastUid` no pasa del mayor devuelto, y al cerrar una pasada completa se guarda `uidNext - 1`. La primera ventana queda `skipped`, avisada (`notified=true`) y, solo si el mensaje iría al modelo como nuevo (Normal o aviso de servicio, no una lista, no una copia de Enviados), marcada `preconnect` en la fila y en su marca: no gasta el presupuesto del modelo ni espera un aviso que nunca llegará, y la bandeja la ofrece aparte para clasificarla cuando la persona quiera. Las copias leídas de una carpeta de Enviados llevan `sentFolder` y nunca entran en esa oferta. Un mensaje nuevo con un backfill pendiente se guarda `pending` y `notified=false` si es normal; si las reglas ya lo dan por importante queda `done` y `notified=false` hasta su aviso. Filas y estado van en tandas de unos 20 mensajes y la parada se atiende entre mensajes. IDLE usa una sola conexión por cuenta, con una comprobación de `uidNext` antes de esperar; sin IDLE, una consulta cada minuto. Un mensaje por encima del tope de tamaño, `too-big`, `too-complex` o `bad-mime` del propio mensaje se salta y avanza `lastUid`; los fallos pasajeros (timeout del worker, caída del worker, `NO`/`BAD` de un mensaje) cortan la pasada sin avanzar más allá del fallo y se reintentan, con un tope por UID para no bloquear la cuenta. Sin INTERNALDATE se usa la fecha del mensaje. Cambiar servidor, usuario o carpetas borra el estado UID. El estado de cada cuenta lleva su motivo con código (`reason`): `missing` (no hay contraseña), `locked` (el almacén de claves está bloqueado), `rejected` (el servidor rechazó la entrada), `unreachable` (no responde o el nombre no existe), `tls` (el certificado no se puede comprobar) y `needs-sign-in` (el proveedor solo deja entrar con la cuenta; un rechazo de los servidores de Microsoft, `office365.com` u `outlook.com`, cuenta así). Con `missing`, `rejected` o `needs-sign-in` la cuenta queda en `needs-action` y no se reintenta sola (la misma contraseña volvería a fallar, y hay servidores que bloquean por eso); con `locked` se vuelve a preguntar al almacén, también si se bloqueó justo al leer la contraseña; con `unreachable` o `tls` espera y reintenta. Mientras reintenta, la cuenta sigue en `waiting` con su motivo, sin pasar por `syncing`, para que las pantallas no parpadeen. El motivo sale de la clase del error y de su código de sistema, nunca de las palabras del servidor, que no se repiten. Cada cambio de estado o de motivo emite el evento `mail` y las pantallas vuelven a leer; «Reintentar» (`POST /api/mail/accounts/:id/retry`) arranca la cuenta otra vez. El recorte va por INTERNALDATE y después UID, nunca por la cabecera `Date`, y solo toca lo ya tratado (`notified=true`): lo importante sin avisar se protege, mientras lo normal clasificado, lo filtrado y lo saltado quedan tratados y se pueden recortar; la marca de una fila recortada se va con ella. Sin almacén disponible, las cuentas se leen y el módulo dice que no sincroniza.
- **Correo, enviados:** `mail.sent` (no es `rebuild`, como `mail.replies`) guarda lo que Battuta manda y lo que lee de la carpeta `\Sent` o `sentFolder` de la cuenta. La copia local se apunta solo cuando el servidor aceptó el mensaje (`sent`), nunca en `unknown`; lleva el texto, el remitente real, los destinatarios, el hilo y quién pulsó enviar, y se recorta con el mismo tope `keep` de la cuenta. La lectura de Enviados va dentro de la pasada de `MailSync`, en la misma conexión: comprueba el «no» al buzón antes de conectar y entre mensajes, mira `fetchMeta` y se salta lo que pasa del tope de bytes, guarda `uidValidity` y `lastUid` por carpeta en `mail.state` (clave propia, aparte de la carpeta de recibidos del mismo nombre), de modo que la primera lectura baja `keep` y las siguientes solo lo nuevo, y atiende la señal de aborto entre mensajes. Usa `EXAMINE` y `BODY.PEEK`, no marca ni clasifica ni avisa, y se salta los `Message-ID` que ya están en la copia local. El hilo mezcla las dos: un enviado no cuenta como no leído, no es importante y no vuelve a «Todo» como recibido; `newestInThread` salta las filas cuyo `from` es la dirección o un alias de la cuenta, así que un mensaje propio recibido (en copia, por una lista o desde «All Mail») nunca da `409 newer` ni deja `stale` un borrador, y el hilo quita el repetido por `Message-ID` frente a la copia local. `repliedAt` sale de un enviado con `In-Reply-To`, o de una respuesta a mano o un borrador ya enviados: la fila y el lector usan la misma regla y se quedan con la más nueva. Correo tiene la carpeta **Enviados** en la columna: una fila por hilo con la copia enviada más nueva como cara, «Para» con sus destinatarios y la marca «Enviado»; un hilo de solo enviados se abre igual, porque el lector busca la fila en `mail.sent` cuando no está en `mail.messages`. Cada fila de Correo lleva «Respondido» cuando hay una respuesta enviada en su hilo, y el lector dice «Respondiste hoy a las …» o «el 30 nov a las …» con «Ver respuesta», que abre el mensaje enviado (o lo despliega si era uno antiguo), lo enfoca, lo anuncia y lo resalta hasta que el foco sale. El «Enviado por» de la copia local es el nombre de quien envía en **su** almacén: cada persona ve el suyo, y lo que envía otra llega por la lectura de Enviados sin ese nombre hasta que la capa de varias personas comparta esas filas.
- **Correo, comprobar ahora:** `POST /api/mail/accounts/:id/check-now` hace una lectura inmediata de esa cuenta, sin esperar al IDLE ni a la consulta, y `POST /api/mail/check-now` la hace de todas a la vez. Corre en la cola `serial` de la cuenta: para el vigilante, hace la pasada, lee también Enviados y lo vuelve a arrancar; un solo intento por cuenta comparte la respuesta con cualquier otro clic mientras corre, y quitar la cuenta, editarla, «Reintentar» o parar cortan la comprobación y la esperan antes de tocar sus filas. Devuelve `{ state: 'ok' | 'failed', fetched, reason?, error? }`: cuántos mensajes llegaron o el motivo en los códigos de cuenta (`unreachable`, `tls`, `rejected`…), sin palabras del servidor; `cancelled` dice que la cortó una de esas operaciones. El botón **Comprobar** está en la barra de Correo (la cuenta elegida, o todas) y en cada cuenta de Ajustes › Correo; al terminar dice cuántos mensajes llegaron o el motivo.
- **Correo, gente a la que he escrito:** las direcciones salen de `mail.sent` (`to` y `cc`, en minúsculas), sin cuerpos, con tope de 2.000 por cuenta. `mail.json.rules.written`, encendido de serie, es el interruptor de la regla sin IA: alguien a quien ya escribiste, o un hilo en el que contestaste o que ya tenía un mensaje importante, pasa a `important` sin preguntar al modelo, solo si el remitente tiene un aprobado alineado y forma parte de ese hilo. La regla vive en `rules.ts` (`known` en `MailRuleInput`) y los hechos salen de `written()` y `threadParticipants()` de `mail.sent` y de `importantThreadParticipants()` de las marcas, que el servicio lee una vez por pasada; `repliesFor`/`sentRepliesFor` dan el «Respondido» de las filas. `hasWritten(account, address)` sigue disponible para consultarla. Apagarla no deja de leer Enviados.
- **Correo, marcas:** `mail.marks` no es `rebuild`: visto, archivado, categoría, importante, clasificación y modelo sobreviven a una copia y a una restauración, mientras `mail.messages` y `mail.state` se vuelven a bajar. La marca guarda `manual` y `manualLabel` cuando la etiqueta la puso la persona, con `movedAt`, `movedBy` y `movedByName`, y `moveId`/`movePendingUntil` mientras la ventana de deshacer no se ha cerrado; la categoría de la regla no se pisa. Cada fila guarda si ya se avisó (`notified`) y, si una regla libre la hizo importante, su `reason` (`written`, `thread-replied` o `thread-important`); la marca de clasificación guarda además los intentos (`attempts`), la próxima hora permitida (`retryAt`) y el último error (`lastError`), que sobreviven al reinicio. Todo va con ámbito `all` y actor `{ kind: 'app', id: 'mail' }`.
- **Correo, leído y destacado:** cada cuenta es un cliente de su buzón; no hay opción de sincronizar. Leído y la estrella son `\Seen` y `\Flagged` de la cuenta, en los dos sentidos (`flags.ts`). Solo el clic de la persona marca: abrir un hilo en la página manda `POST /api/mail/thread/:id/mark` con `seen: true` (también `/api/mail/mark`, y `flagged` para la estrella, que se pone en el mensaje recibido más nuevo del hilo y se quita de todos); `GET /api/mail/thread/:id`, el cuerpo, la clasificación, las reglas, los borradores, Hoy y lo que leen las sesiones, las rutinas y los flujos nunca marcan, y la pasada lee con `EXAMINE`, `BODY.PEEK` y `FETCH … FLAGS`. La marca de la persona cambia en `mail.marks` al momento, se publica `mail` (la otra pestaña vuelve a leer) y queda pendiente (`seenPending`, `flaggedPending` y `flagsPending`, que sobrevive a un reinicio); un escritor por cuenta (`service/flags.ts`) la manda tras el clic, al arrancar y tras cada pasada buena, con un `SELECT` por carpeta y época, y la persona como actor (`change`). Una fila sin UID ni época (de una cuenta POP de antes) toma la marca solo en Battuta y nunca queda pendiente; una que quedó pendiente antes de esta regla la cierra el escritor sin mandarla, para que no llene su tanda. Cada marca guarda lo último que dijo la cuenta (`serverSeen`, `serverFlagged`) para una fusión de tres vías: antes de escribir se leen las banderas del mensaje en esa misma conexión, y si cambiaron desde esa base gana el servidor (su cambio es más nuevo) y no se escribe; un clic mientras se escribía queda pendiente con su valor. La lectura, la fusión y el cierre de una marca van por turnos en el almacén, para que dos no se crucen. Tras lo nuevo de cada carpeta, la pasada lee las banderas de su ventana (las filas de la sincronización y las de la importación del correo antiguo): con CONDSTORE (`ENABLE CONDSTORE` al entrar), solo lo cambiado desde el `HIGHESTMODSEQ` guardado en `mail.state.modSeq` (`<uidValidity>:<modseq>`), y nada si no se movió; la ventana entera, en tandas de 500, si cambió `UIDVALIDITY`, si el número bajó, si la carpeta dice `NOMODSEQ` o si no hay CONDSTORE. Un `* n FETCH` durante IDLE despierta una pasada; su número es de secuencia, no un UID, y no escribe ninguna fila. Sin pendiente, decide el servidor; con pendiente, espera al escritor salvo que el servidor cambiara desde la base. Una marca sin base (de una versión anterior) toma lo del servidor en la primera pasada sin escribir nada: lo leído solo en Battuta vuelve a no leído si en la cuenta seguía sin leer. Un servidor cuyo `PERMANENTFLAGS` no tiene `\Flagged` ni `\*` no recibe la estrella: queda solo en Battuta (`flaggedLocal`) y la fila lo dice. Un mensaje que ya no está en su carpeta deja de estar pendiente. Las órdenes se construyen solo con enteros comprobados (UID, tramos, `modseq`) y la lista cerrada de las dos banderas; el cliente rechaza CR, LF y NUL. Quitar una cuenta para su escritor y borra lo pendiente con sus marcas, sin mandarlo. La vista de Correo da `flagged` y `flaggedLocal` por fila y mensaje, el filtro `flagged` (los hilos con estrella, archivados incluidos) y `unreadByAccount`: los recibidos sin leer de cada cuenta que siguen en la lista, sin los que llevan la etiqueta Spam (a mano, o de una regla de spam sin etiqueta a mano), en tres cuentas por índice sin leer ninguna marca.
- **Correo, carpetas y topes:** cada cuenta lee **todas sus carpetas** menos las que la persona quitó (`hiddenFolders` en `mail.json`; las `folders` y `keep` de una versión anterior se ignoran y no cambian las de hoy), con un tope de carpetas (`limits.folders`, 200 de serie) y sin abrir las `\Noselect`; Enviados y Borradores quedan fuera del pase, porque los leen `mail.sent` y los borradores. Un `LIST` por pasada deja el catálogo en `mail.folders` (`rebuild`, una fila por cuenta y nombre), con el nombre **tal cual lo dio el servidor** como clave y para `EXAMINE` (entrecomillado): el UTF-7 modificado solo se descodifica para enseñarlo (`folders.ts`), nunca se vuelve a codificar. El papel de cada carpeta sale de SPECIAL-USE (`\Inbox`, `\Sent`, `\Drafts`, `\Trash`, `\Junk`, `\Archive`, `\All`, `\Flagged`) y, si no lo dice, de un nombre conocido por su último tramo; el anidado, del delimitador del servidor. Antes de abrir cada carpeta se pide un `STATUS` (UIDNEXT, UIDVALIDITY, UNSEEN y, con CONDSTORE, HIGHESTMODSEQ) y solo se abre con `EXAMINE` si cambió la época, la ventana no se terminó, hay UIDs nuevos o cambió el mod-sequence; sin CONDSTORE la bandeja se abre en cada pasada y las demás por turnos, tres cada una. La bandeja va primero y es la única con IDLE. UNSEEN es el número sin leer de la columna, no un recuento de filas. Solo lo que entra en la bandeja es correo nuevo: las reglas, la clasificación, los avisos, la oferta de borrador, `notified` y la clasificación del correo de antes de conectar (`backfillPreconnect`) son de la bandeja; en las demás carpetas la fila se guarda con `category: normal`, `classify: skipped` y `notified: true`, y nada más (un mensaje movido en Gmail a una etiqueta no vuelve a avisar). Se guardan los últimos `limits.perFolder` mensajes de cada carpeta (1.000 de serie, hasta 5.000) y el cuerpo solo de los que llegaron en los últimos `limits.bodyDays` días (30, hasta 365): uno más viejo queda con `bodyMissing` y sus cabeceras, y al abrirlo `bodies.ts` pide su cuerpo con `EXAMINE` y `BODY.PEEK`, comprueba la época y el Message-ID antes de guardarlo y, si no puede, la ficha lo dice; ese fichero pide el permiso `see` como la pasada. El recorte de cada carpeta borra de Battuta, nunca de la cuenta, y **nunca** una fila con trabajo pendiente (`seenPending`, `flaggedPending`, `flagsPending`, un movimiento sin cerrar o un borrador `pending`, `sending` o `unknown` que la responde). La marca guarda si la fila es de la bandeja (`inbox`), si es una copia de una carpeta `\All` (`allMail`) y si es de spam o de la papelera (`allHidden`), y su `messageId`: «Todos los correos» (filtro `everywhere`) lee todas las carpetas menos Spam y Papelera y, dentro de una cuenta, enseña una vez el mismo Message-ID, con la copia de la bandeja primero, luego la de una carpeta normal y luego la de `\All` (también «Destacados»); sin Message-ID son mensajes distintos. Una carpeta nueva, renombrada o borrada se ve en la pasada siguiente: el renombre es una carpeta nueva y las filas de la que ya no está se borran de Battuta salvo las que tienen trabajo pendiente. `GET /api/mail/inbox` acepta `filter=folder` con `account` y `folder`, y una carpeta que no es de una cuenta de esta Battuta o no se puede abrir es 404; la vista lleva el catálogo (`folders`) con su número sin leer. Ajustes › Avanzado › Topes, gasto y carpetas del correo lleva ese mismo catálogo por cuenta (`folderCatalog`) para desmarcar las que no se leen (`hiddenFolders`, guardadas por `POST /api/mail/accounts/:id/edit` sin reconectar) y pone los topes en una pieza propia (`MailLimits`): cuentas, carpetas, mensajes por carpeta y días de contenido.
- **Correo, etiquetas propias:** además de la clasificación (Importante, Normal, Boletín y Spam), la persona tiene sus etiquetas: un nombre de 1 a 40 caracteres (sin `/`, que en Gmail sería otro nivel de carpeta), uno de los tonos `neutral`, `accent` o `green` del esquema y, por cuenta, la palabra que la cuenta entiende. Viven en `mail.tags` (cuenta, nombre, color, palabra clave y etiqueta remota fijos al crearla, `madeAt`), sus mensajes en `mail.taggings` (mensaje, hilo, `Message-ID`, etiqueta, palabra escrita, `pending`, `removed`, `local`) y el modo de cada cuenta en `mail.tag-state`; no son `rebuild` y sobreviven a una copia. La palabra clave es `$Battuta_` seguido del nombre en base32 en minúsculas y sin relleno, con 120 caracteres como máximo: dos nombres que solo cambian en mayúsculas dan palabras distintas y un nombre demasiado largo se rechaza; se decodifica sin ambigüedad (espacios, acentos y símbolos incluidos) y **no cambia al renombrar**: el nombre nuevo se ve en Battuta y la palabra o la etiqueta remota siguen siendo la de la creación, para no escribir dos veces lo mismo. La etiqueta común es su nombre exacto (las mayúsculas cuentan: «Trabajo» y «trabajo» son dos): `mail.tags` guarda una fila de definición sin cuenta (`account: ''`) con el nombre y el color, y una fila por cuenta con su `keyword` y su `remote`, que nace de forma perezosa la primera vez que la etiqueta se pone en un correo de esa cuenta o la usa un filtro o un flujo; crear la etiqueta no escribe nada en ninguna cuenta. Las filas con el mismo nombre en varias cuentas se agrupan en una sola etiqueta común, con el color de la más antigua, que se iguala en las demás, y con el id de la definición o, si no la hay, el de la fila más antigua; nada se borra ni se reescribe en el servidor al agrupar. Renombrar cambia el nombre en todas las filas de la etiqueta y cada fila conserva su `keyword` y su `remote` de la creación; una cuenta que reciba la etiqueta después del cambio usa el nombre nuevo para su palabra o su etiqueta remota. Borrar quita la etiqueta de todas las cuentas y de todos los correos. Si el nombre coincide con una carpeta de Gmail que ya existía, al nacer la fila de esa cuenta ambas son la misma etiqueta (`remote`), no una carpeta y una etiqueta; crear una etiqueta con un nombre que ya existe en cualquier cuenta responde `409 exists`. En una cuenta Gmail se escribe como etiqueta (`X-GM-LABELS`); en las demás, como palabra clave con `UID STORE`, y solo si el `PERMANENTFLAGS` de esa carpeta trae `\*` (sin él, la etiqueta se queda solo en Battuta, `local`, y la cuenta recuerda el modo `local` hasta que cambien la `UIDVALIDITY` o se edite la cuenta). Un mensaje guarda varias (`mail.taggings` una por etiqueta), y quitar una las quita de todos sus mensajes sin borrar ni mover ninguno. Las órdenes se construyen solo con un UID comprobado y la palabra o etiqueta ya validada, nunca con texto de fuera, y jamás con `\Deleted`. Hay un escritor por cuenta, como el de leído y estrella, y cada ronda entra en el turno de la cuenta (`flags().exclusive`, el mismo que leído, la estrella y un movimiento): la etiqueta cambia en Battuta al momento y espera (`pending`, que sobrevive a un reinicio); el escritor la manda tras el clic, al arrancar y tras cada pasada buena, con un `SELECT` por carpeta y época y la persona como actor (`change`), y un mensaje movido se busca otra vez por su `Message-ID`. El recorte no borra una fila con una etiqueta pendiente y, si borra una, se lleva sus `taggings`. En Gmail, los mensajes de `INBOX` y de la carpeta `\All` se leen con `UID FETCH … (UID X-GM-LABELS)` fuera de `imap.ts` (como `status.ts`, con `command()`); una etiqueta llega con comillas solo cuando las necesita (`X-GM-LABELS (\Inbox Facturas "Mis cosas")`) y con los acentos en UTF-7 modificado, como un nombre de carpeta, así que se lee y se escribe así; solo cuentan las etiquetas que Battuta conoce, las de sistema (`\Inbox`, `\All`, `\Category …`) se ignoran y una carpeta del primer nivel cuyo nombre completo es el de una etiqueta de Battuta sale del árbol y del pase, para no verla dos veces (`Proyectos/Clientes` es otra etiqueta y se queda); una etiqueta que ya existía en Gmail y no es de Battuta sigue siendo una carpeta y no se importa. En las demás cuentas, las palabras clave llegan en el `FLAGS` que ya leen la pasada y `refreshFlags`, y una puesta desde otro programa en una etiqueta conocida se lee en la pasada siguiente. `GET /api/mail/tags` pide `see` por cuenta y devuelve cada etiqueta común una vez, con las cuentas donde ya tiene fila y en cuáles es `local`; `POST /api/mail/tags` (crear, con `account` opcional y sin escribir en ninguna cuenta), `POST /api/mail/tags/:id` (nombre y color en todas las filas), `POST /api/mail/tags/:id/remove` y `POST /api/mail/tags/apply` (`ids` de hilos de una o varias cuentas, `tag`, `on`) piden `change` por cuenta; `:id` y `tag` aceptan el id común, el de cualquier fila por cuenta o el nombre exacto, así que una página antigua con un id de fila sigue funcionando o recibe `404 not-found` si la etiqueta ya no está. `apply` crea la fila perezosa de cada cuenta donde se pone, nunca donde solo se quita. Ninguna usa `delete`, que es solo para el correo. La lista con el filtro `tag` busca los hilos de todas las filas de esa etiqueta común en las cuentas de la persona que se ven, con o sin `account`, y cada fila lleva sus etiquetas (`tags`) con el id, nombre y color comunes para las píldoras.
- **Correo, escritura en la cuenta:** `actions.ts` es el único camino que escribe: leído y la estrella (`writeFlags`), archivar, la Papelera y «Mover a» por `withMailbox` (`relocate/`), Spam (`moveSpam`), la copia en Enviados y los borradores (`withDrafts`). Nada se borra para siempre: no hay `EXPUNGE` sin UID ni «vaciar la Papelera» (vaciar una carpeta es de la persona o del servidor). La carpeta se elige en la cuenta (`sentFolder`, `trashFolder`, `archiveFolder`); sin elección, se toma la del atributo SPECIAL-USE del servidor (`\Sent`, `\Trash`, `\Archive`), y si no, la de su nombre por el último tramo (incluidos los nombres de otros idiomas); una `\Noselect` no vale. Cada acción lleva el `UIDVALIDITY` de la fila que la persona vio: si la carpeta ha cambiado de época, `stale` y no se escribe nada (el mismo número sería otro mensaje), y el `UID` tiene que existir en la carpeta. La acción lleva su actor y pregunta a los permisos del buzón (`change` para leer, la estrella, archivar y mover; `delete` para la Papelera) antes de leer la contraseña o abrir conexión; un actor de otra persona es `no`. «Es spam», al cerrar su deshacer, mueve a la carpeta de spam de la cuenta, en el turno de la cuenta (`MailFlagWriter.exclusive`), como archivar.
- **Correo, archivar, Papelera y «Mover a» (`relocate/`):** `POST /api/mail/relocate` (`ids` de las filas raíz, hasta 500; `from`: `{ kind: 'folder', folder }`, `{ kind: 'inbox' }` o `{ kind: 'copies' }`; `to`: `archive`, `trash` o `{ kind: 'folder', folder }`) mueve en la cuenta solo las copias de lo que se ve: las de esa carpeta, las de la bandeja (las cuatro pestañas) o la copia que se enseña de cada mensaje (Destacados, «Todos los correos», Spam); los mensajes del hilo que están en otras carpetas no se tocan. Por cuenta, en una conexión y en el turno de su escritor de leído y estrella (`MailFlagWriter.exclusive`): el destino sale del `LIST` de ese momento; lo que espera en esos mensajes (`\Seen`, `\Flagged`) se escribe antes y lo que no se pudo escribir no se mueve; luego van en tandas de 50 UID, cada una tras `SELECT`, la época y `UID FETCH … (UID)`. Con `MOVE`, `UID MOVE` (lee `COPYUID` si lo da). Sin `MOVE`, una función propia comprueba otra vez carpeta, época y UID, hace `UID COPY` y solo si el servidor confirma la copia de **todos** esos UID con `COPYUID` marca `\Deleted` y hace `UID EXPUNGE` de exactamente esos UID (UIDPLUS); sin UIDPLUS dice `unsupported` y no escribe nada, y una copia sin `COPYUID` deja `unconfirmed` sin ningún `\Deleted`. `\Deleted` no es una de las marcas de `flags.ts`. Si una tanda falla, se vuelve a mirar qué UID siguen en el origen: la respuesta dice cuántos se movieron y cuántos no, y el resto se queda en su sitio con sus filas. Archivar va a `\Archive` (nunca a una `\All`); sin carpeta de archivo, se crea «Archive» y la respuesta lo dice (`created`). La Papelera va a `\Trash`; sin ella no se crea ni se mueve nada (`no-trash`). En Gmail (`X-GM-EXT-1`) un `MOVE` puede borrar para siempre según un ajuste de la cuenta, así que no se usa salvo a la Papelera: Archivar quita `\Inbox` (`UID STORE … -X-GM-LABELS (\Inbox)`) y el mensaje queda en «Todos»; «Mover a» pone la etiqueta de destino y quita la de origen, como el «Mover a» de Gmail: `\Inbox` si venía de Recibidos, o la etiqueta de la persona de donde venía (nunca una de sistema como `\Important`, «Todos» ni Destacados); desde la Papelera o el Spam de Gmail, «Mover a» sí es `MOVE`. Una copia de `\All` nunca es origen de un `MOVE`, `COPY` o `\Deleted`, salvo el `MOVE` de Gmail a `\Trash`; con solo esa copia, en Gmail Archivar no hace nada y «Mover a» solo pone la etiqueta, y fuera de Gmail es `unsupported`. En Battuta, la fila de origen sale de su carpeta en una transacción (la fila y su marca), y la carpeta de destino recibe una fila con la misma marca si Battuta la lee o si un borrador la contesta (ese borrador, `pending`, `sending` o `unknown`, pasa a apuntar a la nueva); su UID es el de `COPYUID` o 0 hasta que la siguiente pasada la enlaza. En la Papelera de Gmail, las copias de las demás etiquetas salen también. «Deshacer» (`POST /api/mail/relocate/:id/undo`, 15 s en la barra; el servidor guarda la ventana en memoria algo más, y un reinicio la olvida sin perder nada: el correo está en el destino) devuelve a su carpeta solo lo que movió ese movimiento: cada mensaje se busca en el destino por el UID de `COPYUID` si la época sigue y ese UID tiene el mismo `Message-ID`, o por su `Message-ID` con tamaño o llegada; uno que no aparece se queda. En Gmail se deshacen las etiquetas (primero se vuelve a poner la de origen y después se quita la de destino), y como la Papelera de Gmail quita todas, antes del `MOVE` se leen las que tenía cada mensaje (`X-GM-LABELS`: las de la persona, `\Inbox` y `\Important`) y al deshacer se le ponen otra vez en la carpeta adonde vuelve. Cada movimiento deja una línea de auditoría (`mail.archive`, `mail.trash`, `mail.move`) con la cuenta y cuántos, nunca una dirección.
- **Correo, lo ya marcado:** las marcas `archived` y `discarded` de versiones anteriores eran solo de Battuta y no se mueven solas. `GET /api/mail/legacy` da cuántas hay (`archived`, `discarded`, que manda si están las dos) y la respuesta; `POST /api/mail/legacy` con `move` o `keep` la guarda por cuenta en `mail.state` (fila `~battuta-legacy`), así que vale para cada persona y cada buzón de equipo por separado. **Moverlos** mueve por rondas de 200, las archivadas al Archivo y las descartadas a la Papelera, con el mismo motor; la marca se acaba solo cuando su mensaje se movió, y las marcas que quedan son la cola: un reinicio sigue donde iba sin mover nada dos veces. Un UID que ya no está, o de otra época, se busca por su `Message-ID` en su carpeta; si aparece, se mueve, y si no, la fila sale de esa carpeta en Battuta (o, si un borrador la contesta, solo se le quita la marca). Solo se da por desaparecido un mensaje concreto que no está ni por UID ni por `Message-ID` con la carpeta ya abierta: si el servidor no abre la carpeta (NO o BAD al `SELECT`), sus mensajes cuentan como fallidos y sus marcas siguen en la cola. Una ronda que no avanza para hasta el siguiente arranque o respuesta; mientras tanto, «Archivados en Battuta» vuelve a ofrecer **Mover ahora**. **Dejarlos así** los deja ocultos como estaban; el filtro `archived` («Archivados en Battuta») los enseña, archivados y descartados, mientras quede alguno. Un envío deja su copia en Enviados (`APPEND`, ya `\Seen`, con el `Bcc` que el mensaje enviado no lleva) **después** de contestar y cerrar, salvo en los servidores SMTP que ya la guardan: se decide por el host (`smtp.gmail.com`, `smtp.office365.com` y `smtp-mail.outlook.com`; los dos primeros documentados y Outlook.com probable, sin página oficial), no por el nombre del proveedor. Si falla, el envío ya hecho no cambia y queda su línea `mail.sent-copy.failed`; no se duplica, porque antes se busca el mismo `Message-ID` con `EXAMINE` en esa carpeta, y la parada espera la copia en vuelo. Un `mail.json` de una versión anterior con `sync` (encendido o apagado) o con las tres opciones de antes (`syncRead`, `syncArchive`, `syncDelete`) carga sin error como cualquier cuenta, y esas claves no se escriben más; una versión anterior lee una cuenta sin `sync` como `sync: false`.
- **Correo, reglas duras:** cada una tiene su interruptor en `mail.json.rules`. Se aplican en este orden: **sin verificar y bloqueado**, que son finales; las **líneas de la persona** (correcciones); **escrito e hilos**; **lista, respuesta automática y rebote**; y el **modelo**, para lo que siga siendo normal o un aviso de servicio. Nada rescata a un remitente sin comprobar ni a uno bloqueado. Las reglas libres exigen un **aprobado alineado** del remitente (`hasAlignedPass`, no la simple ausencia de un fallo): sin `authservId`, sin `Authentication-Results` o con un `dmarc=fail (p=none)` no suben a nadie; el correo sigue su camino normal con la nota `known:unverified` para el registro. **Propios** solo con DMARC o DKIM alineado (coincidencia exacta de dominio) en la cabecera `Authentication-Results` más alta cuyo authserv-id sea el que la persona confirma en la cuenta; se acepta la versión de RFC 8601 (`mx.example 1`) y el punto final del dominio. Si el servidor no añade su cabecera ni borra las ajenas con su id, se puede falsificar: por eso el id se confirma, no se aprende de los mensajes. Sin id configurado, un remitente propio no verificado va a `auth` con la nota `auth:no-authserv-id` («falta el servidor que verifica»); si el interruptor `auth` está apagado, se respeta. Las copias de Enviados no se clasifican. **Bloqueados** por dirección o dominio, con el dominio en punycode, sin distinguir mayúsculas y con sus subdominios. **Autenticación** solo con esa cabecera: `dmarc` o `dkim` en `fail` con el dominio exacto del `From`; un `dmarc=fail (p=none)` de una lista queda `normal` con la nota `dmarc-policy-none`, un `dkim=fail` sin `header.d` no cuenta como fallo del `From`, un `spf=fail` suelto no decide y un pass alineado nunca es `auth`. **Spam** por los flags `\Junk`/`$Junk`, un nombre exacto de carpeta de basura o `X-Spam-Flag`/`X-Spam-Status` (no por `X-Spam-Score`). **Automático** se parte en cuatro. Una **lista o enlace de baja** (`List-Id`, `List-Unsubscribe`, o `Precedence: bulk|list|junk` cuando no hay un `no-reply`) es un **boletín** (`list`), sin modelo. Un **aviso de servicio** (un `no-reply`/`do-not-reply`/`donotreply` que no es lista, o un `Auto-Submitted: auto-generated` de otra dirección) es un `notice` y va al modelo, salvo con el interruptor `rules.serviceToModel` apagado, que lo deja en boletín (`service`) con el motivo «aviso de servicio». Una **respuesta automática** (vacaciones o `auto-replied`/`auto-notified`, `X-Autoreply`, asuntos como `Auto:`, `Fuera de la oficina` o `Respuesta automática`) es un `reply`. Y un **rebote** (`multipart/report` o un DSN real, `mailer-daemon`/`postmaster`/`bounces?`) es un `bounce`; los dos últimos se ven como Normal con su motivo. Ese orden importa: lista y boletín van antes que rebote salvo que sea de verdad un `multipart/report` o un DSN, un aviso de un `no-reply` con `Precedence: bulk` sigue llegando al modelo, y una lista con cabecera de lista nunca sale de Boletín. Las **correcciones** por dirección exacta promueven `normal`, `list`, `notice`, `service`, `reply`, `bounce` o `spam` a `important`, y una negativa baja a `normal` lo que estaba normal o importante; se aplican **antes** de escrito e hilos, así que una línea negativa para ahí y gana a la regla libre. Nunca rescatan `auth` ni `blocked`; una `auto` guardada por una versión anterior se lee como boletín, con el motivo «automático», sin decir lista. **Escrito e hilos** (`rules.written`, encendido de serie) hace importante un correo de una dirección a la que la persona ya escribió, o de un hilo en el que contestó o que ya tenía un mensaje importante, **solo si el remitente forma parte de ese hilo** (los destinatarios `to`/`cc` de lo que la persona envió allí y los remitentes de sus mensajes importantes) y pasa el aprobado alineado. Un tercero que cite el `Message-ID` del hilo no entra. Se aplica después de las correcciones y antes de automático, así que una lista o un aviso de servicio de alguien conocido también es importante; **no** sube `reply` ni `bounce` (no los escribe una persona), ni `auth`, `blocked` o `spam`, y una corrección negativa lo para. Un correo subido por estas reglas guarda `reason: written`, `thread-replied` o `thread-important`, y solo los dos de hilo no vuelven a alimentar el conjunto de hilos importantes en la pasada siguiente. La dirección propia y sus alias no entran en «escritos» ni en los participantes del hilo. Dos cabeceras `From`, ninguna, varias direcciones en una (`x@evil.com, me@example.com`) o un grupo —por la estructura ya parseada— son sospechosos (`auth`); un nombre visible con forma de dirección se anota. Un solo tokenizador trata comillas con `\x` y comentarios anidados con `\x`; una comilla o un paréntesis sin cerrar invalida la cabecera entera, y un `resinfo` incrustado en un comentario o en un valor entre comillas no cuenta. Se aplican en ese orden y se guardan todas las coincidencias; lo filtrado queda con su `category` para «Todo», pero no avisa, no se clasifica con el modelo ni llega a un asistente.
- **Correo, sección:** `#/mail` y `#/mail/:id` (`MailScreen`), en la barra lateral, el móvil y la paleta; `openMail` es la única puerta. Tiene cuatro pestañas: **Todos**, **Importantes** (abre en ella, salvo si nada clasifica el correo —sin modelo o sin criterio— o si está vacía, «Por revisar» incluido, y **Todos** no: entonces abre en **Todos**), **Normales** y **Boletines**, cada una con los que quedan sin leer. `loadMailUnread` lee a la vez en qué pestaña se abre (`mailHome`) y el número del menú, que es el de esa pestaña; se aplica solo al entrar, y la que elige la persona, o un enlace que la nombra (los importantes de Hoy), manda (`mailTabBy`). Sin cuentas, `MailWelcome` ocupa la sección: qué es, **Añadir cuenta** (`#/settings/mail?add=1`, con el alta abierta) y la entrada a Ajustes › Correo. Es una lista con detalle en la variante «nav» de `MasterDetail`: una columna de navegación de 216 px (`--s-nav-col-w`) con el título «Correo» y el selector «Todas las cuentas» (cada cuenta con sus sin leer, de `unreadByAccount`), y una hoja ancha sobre la mesa donde la lista ocupa todo el ancho y el lector la sustituye en el mismo sitio. Las carpetas de la columna son **Recibidos** (la bandeja, con la pestaña elegida), **Destacados** (filtro `flagged`: los hilos con estrella, también archivados), **Borradores** (el hueco de la lista de borradores), **Enviados**, **Todos los correos** (`everywhere`), **Spam**, **Papelera** (filtro `discarded`: las carpetas `\Trash` reales de las cuentas que se ven, todas a la vez) y, mientras queden marcas de versiones anteriores que se dejaron así, **Archivados en Battuta** (filtro `archived`, con **Mover ahora**) y, debajo de **Carpetas**, las carpetas reales de cada cuenta (menos la Papelera, que es la entrada fija), anidadas por el delimitador del servidor y con el UNSEEN del catálogo (`folders` de la vista), incluidas las que quedan fuera del tope de carpetas del pase, que se marcan «Sin contenido» y al abrirlas dicen que Battuta no lee esa carpeta (nunca que está vacía), y sin las desmarcadas en Ajustes (`hiddenFolders`); debajo de ellas, **Etiquetas**, las comunes del apartado «Correo, etiquetas propias», una sola vez por nombre, con su punto de color (`ListRow` con `dot`), plegadas a doce con **Ver las N** y con su `aria-current` cuando el filtro es `tag`; elegir una no cambia el selector de cuenta y pide `filter=tag` con su id común, así que con «Todas las cuentas» enseña los hilos de todas (con la marca de la cuenta en cada fila). Una carpeta se pinta como `ListRow` dentro de un `<nav>` con nombre y la elegida lleva `aria-current`; elegir una carpeta real pone el selector en su cuenta y pide `filter=folder` con `account` y `folder` a `GET /api/mail/inbox` (404 si no es de una cuenta de esta Battuta). Cualquier entrada de la columna —una de las fijas, una carpeta, una etiqueta o la cuenta— devuelve la hoja a su lista: si hay un hilo abierto se cierra, en el escritorio y en el móvil, sin depender del «‹» de arriba. Su inset a los lados es el de la columna (`--s-col-pad`), el mismo de sus cabeceras, también el de **Redactar** en lo alto. Sin las pestañas de la bandeja, la hoja enseña el nombre de la carpeta como título. La columna usa el árbol con línea guía (`Tree` + `TreeItem`, «El árbol con línea guía» en el esquema) para las carpetas anidadas. Cada fila lleva su etiqueta como texto (Importante, Normal, Boletín o Spam; nunca solo un color) y, si la puso una regla, su motivo en gris junto al asunto (lista, aviso de servicio, respuesta automática, rebote, spam del servidor, remitente sin comprobar, bloqueado, propio, le has escrito, contestaste en el hilo, hilo importante, importado, dudoso, tope de hoy o sin revisar), traducido por una sola función desde la `category` guardada. Una fila es una `ListRow` con `layout="line"`: la casilla y la estrella fuera del botón (controles de verdad; la estrella es `MailStar`, un `IconButton` con `aria-pressed` que cambia al momento, vuelve atrás si el servidor dice que no y, con `flaggedLocal`, dice en su ayuda que queda solo en Battuta), el remitente en su columna, el asunto con su fragmento en gris y la hora; sin leer, en negrita. La píldora de la clasificación (Importante, Boletín o Spam; Normal no se repite en la fila y la dice el lector) sale solo en **Todos**, donde la pestaña no la dice, y la etiqueta de la cuenta solo con **Todas las cuentas** y más de una. Por debajo de 900 px vuelve a dos líneas. «Por revisar» no es una quinta etiqueta del filtro: es un bloque plegable al principio de **Importantes**, con su cuenta, y solo aparece si hay filas. Recoge el dudoso, el tope agotado, el modelo sin precio, el fallo del modelo (también los 14 intentos) y la clave que falta; la cabecera dice uno de esos motivos con su salida (subir el tope, revisar la clave o el modelo, o reintentar). Empieza plegado en una línea con su número y **Ver los N**; al desplegarse, enseña tres filas y **Ver los N**; al final, **Los otros N son normales** mueve a Normal solo las que no se ven, en tandas y con la misma barra de deshacer, y deja en la marca `bulk: true` para que el aprendizaje posterior no las use como ejemplos; el foco vuelve a la cabecera del bloque o a la primera fila, y al vaciarse se anuncia «Nada por revisar». El bloque y la lista comparten una sola fila elegida: J y K pasan del bloque a la lista, y las acciones rápidas actúan sobre esa fila; en escritorio la fila elegida de «Por revisar» enseña las cuatro etiquetas y en el móvil cada fila lleva **Importante** y **Normal**, de 44 px, sin un primer clic. La pestaña cuenta los importantes sin leer más las filas sin leer del bloque. En **Todos** esas filas se ven con la etiqueta «Por revisar» y su motivo, pero no entran en el filtro **Normales** hasta que se deciden. Un hilo es Importante si alguno de sus mensajes lo es, salvo que el último sea Spam, por `auth` o `blocked`: entonces la fila y la ficha llevan Spam y el filtro Spam lo encuentra; una etiqueta puesta a mano manda sobre lo que diga el último mensaje, salvo que ese último sea `auth` o `blocked`, que vuelve a mandar con su aviso. Las categorías nuevas son textos en el mismo campo `category`: una versión anterior las lee sin romperse, y una `auto` escrita por ella se lee aquí como boletín con el motivo «automático». Una sola lista mezcla las cuentas, con su etiqueta y un color estable, y una fila por hilo (`threadKey` dentro de la cuenta, con su número de mensajes y la actividad más reciente). El cuerpo HTML se sirve desde su propia ruta (`GET /api/mail/body/:id?images=0|1`) y se pinta en un `iframe` con `sandbox` sin scripts ni mismo origen; el documento, al venir por red, usa **su** CSP y no la de la página: `default-src 'none'; style-src 'unsafe-inline'; img-src 'none'` de serie e `img-src https:` solo tras «Mostrar imágenes». La CSP de la aplicación no se relaja (`img-src 'self' data: blob:`): una imagen https del markdown de otra pantalla no carga. Como el `iframe` no manda la cabecera de sesión, la URL lleva un testigo firmado de unos 60 s atado a la persona, al mensaje y a `images`; sin él, 403. La ruta pasa por la puerta del módulo y de la persona. El testigo se firma con una clave propia de cada proceso, no con el token maestro, para que rotar este último no valide uno forjado con el anterior. La página no recibe el HTML crudo: el hilo devuelve `hasHtml` y `hasRemote`. El cuerpo se analiza y reconstruye en una sola pasada iterativa, con tope de profundidad 256 (lo que exceda se descarta), y una lista blanca de etiquetas y atributos: fuera `class`, `id`, `background`, `srcset`, scripts, marcos, formularios y documentos ajenos; el `style` en línea conserva solo una lista blanca de propiedades de tablas, colores, márgenes, relleno, tipografía y alineación (sin `position`, `inset`, `z-index`, `url()`, `expression`, `@import`, `var()` ni escapes CSS, y sin valores que puedan traer o colocar algo), y los enlaces solo `http(s)` o `mailto`, con `noopener noreferrer`, y las imágenes solo https y tras el consentimiento. El `iframe` mide su altura con una copia saneada de la misma lista blanca en un shadow root cerrado y crece con el contenido, para que el hilo tenga su único scroll y no uno interno fijo del cuerpo; cuando enseña imágenes remotas no usa esa copia (la CSP de la página no las dejaría cargar) y se queda en la altura acotada con su propio scroll, y ni las medidas en línea ni la altura medida pasan de 20 000 px ni aceptan unidades de viewport. Su CSP no permite fuentes ni medios, y su sandbox sigue sin scripts ni mismo origen. La lista lee las marcas con sus campos de resumen, nunca los cuerpos, y pagina con «Ver más»; los filtros por etiqueta buscan primero por las categorías de esa etiqueta y después leen el hilo entero, para que el spam o el boletín viejo no se queden fuera de las 1.000 marcas más recientes; el hilo se abre con sus cuerpos solo al elegirlo. Archivar, la Papelera y «Mover a» cambian la cuenta («Correo, archivar, Papelera y «Mover a»»). Las marcas `archived` y `discarded` de `mail.marks` solo quedan de versiones anteriores («Correo, lo ya marcado»): siguen ocultando el hilo como antes (decide la marca del **último** mensaje, y una respuesta nueva lo devuelve a la lista), y la fila y la ficha mantienen su etiqueta con la marca gris «Archivado» o «Descartado». Leído y la estrella van también a la cuenta («Correo, leído y destacado»). Un aviso encima de la lista pregunta una vez por esas marcas («Tienes N correos archivados y M descartados solo en Battuta. ¿Moverlos también en tu cuenta?», **Moverlos** y **Dejarlos así**). La ficha (el lector) sustituye a la lista en la misma hoja: barra con «‹ Recibidos» (la carpeta que se está viendo), **Archivar**, **Papelera**, **Mover a** (las carpetas de la cuenta del hilo), **Marcar como no leído** (vuelve a la lista) y la estrella, y «N de M ‹ ›», que abre el anterior o el siguiente; mover o archivar el abierto abre el siguiente. Debajo, el asunto con su `StatusBadge`, la frase de por qué y la clasificación de un clic, con el motivo de la regla en su misma línea («· le escribiste antes»); el hilo con los mensajes antiguos plegados y el último abierto, con `ProjectAvatar` de iniciales, de quién y para quién, el aviso de imágenes ocultas, los adjuntos como `DeliverableCard` (tipo, nombre y tamaño), el borrador de respuesta, **Responder**, **Responder a todos** y **Reenviar**. El correo de la primera ventana, anterior a conectar la cuenta, no se clasifica: queda `skipped` y marcado `preconnect` (las reglas lo dejan en su etiqueta; el que es Normal es el que la línea ofrece). Al abrir el almacén tras esta versión, las filas de la primera ventana que ya existían se marcan una sola vez con `classify.preconnectMigrated`: solo las que son Normal, `skipped`, sin decisión de la persona, sin importancia, sin ser propias y sin carpeta de Enviados; el envío no cambia categorías, no avisa y no llama al modelo. Las copias de Enviados se marcan `sentFolder` para que nunca entren. **Todos** enseña una línea con cuántos son, los que quedan y cuánto costaría clasificarlos (criterios, cabeceras, respuesta y lo que queda hoy), y **Clasificarlos ahora** (`POST /api/mail/classify-previous`) los pone en la cola del modelo por tandas de 1.000; **Ahora no** la esconde una semana en `classify.previousUntil`. Un dudoso o un fallo de ese correo viejo no abre «Por revisar»: un dudoso o un fallo queda Normal con su motivo y no vuelve a la oferta; un tope agotado lo devuelve a la oferta. Al leer la bandeja se caducan las filas de «Por revisar» que llevan más de `classify.reviewDays` desde `reviewAt` (14 de serie, de 1 a 90), que pasan a Normal con el motivo «sin revisar»; una fila movida a mano no caduca, y una marca sin `reviewAt` usa la fecha del mensaje. En móvil se ve una columna: la lista, la lectura o las carpetas en un `OverlayDrawer` («☰»); «‹ Recibidos» vuelve a la lista, y con el dedo no se enseñan los números de las teclas junto a las etiquetas. Los estados vacíos dicen si faltan cuentas, si no hay modelo (solo reglas) o si hay modelo pero faltan los criterios («Escribe qué es importante para ti»), que la vista da como dos datos (`model` y `criteria`), o si el filtro no tiene correo. En el lector, un hilo de cinco mensajes o más lleva **Resumir el hilo**, que solo pregunta al pulsarlo: sin modelo elegido el recuadro lo dice y deja elegirlo ahí (`MailNeedsModel`), y el recuadro del resumen se queda con **Resumir otra vez** mientras la firma del hilo cuadre (ver «Correo, resumen del hilo»). Los avisos que piden algo tienen su salida: el de los criterios, **Escribir criterios**; el del tope, **Se acabó el tope de hoy** dentro de la cabecera de «Por revisar», con **Subir el tope**; y los del modelo, con **Revisar la clave**, **Revisar el modelo** o **Reintentar**, que devuelve a la cola las filas de un fallo sin volver a moverlas a mano. Cada cuenta con problemas tiene su línea con el motivo en palabras llanas y su salida: «Poner la contraseña» (`missing`), «Revisar la cuenta» (`rejected`, `tls`, `needs-sign-in`) o «Reintentar» (`locked`, `unreachable`); nunca «falta la contraseña» cuando la hay. Los avisos `mail` seguidos se juntan en una lectura unos 300 ms después del último, sin el estado de carga: las líneas de las cuentas siempre se ponen al día, y las filas solo mientras la lista enseña su primera página (una lista crecida con «Ver más» no salta). Una respuesta que llega cuando el filtro o la cuenta ya cambiaron se descarta. La barra de la lista lleva **Comprobar** (la cuenta elegida, o todas), un botón con su icono y su espacio, aparte de la casilla de «seleccionar todos», que dice cuántos mensajes llegaron o el motivo, y **Etiquetar** para el hilo elegido o el primero. **Etiquetar** abre un `PopoverMenu` de diálogo con una fila por etiqueta común (`MailTagMenu`, `ListRow` con su `dot` y `aria-pressed`): pulsarla la pone en todos los hilos elegidos, sean de las cuentas que sean, y volver a pulsarla la quita (`POST /api/mail/tags/apply`), sin cerrar; deja **Deshacer** en el aviso, que devuelve solo lo que el clic cambió; crea una al momento con su nombre y uno de los tres tonos, y la deja puesta; cuando una cuenta guarda las etiquetas solo en Battuta lo dice una vez; **Gestionar etiquetas** lleva a Ajustes › Avanzado › Etiquetas del correo. El mismo botón está en la barra de una selección (también con hilos de varias cuentas) y en la del correo abierto (allí solo el icono), y cada fila y la cabecera del hilo enseñan sus etiquetas como `StatusBadge` con su tono, aparte de la clasificación. En Ajustes › Avanzado, **Etiquetas del correo** (`settings-mail-tags.tsx`) reúne las comunes de todas las cuentas: crear sin escribir en ninguna, renombrar con un diálogo, cambiar el color en el sitio y borrar con una sola confirmación que dice que se quitan de todas las cuentas y de todos los correos y que ningún correo se borra. La carpeta **Enviados** enseña una fila por hilo con su copia enviada más nueva, «Para» con sus destinatarios y la marca «Enviado»; abrir una de solo enviados funciona, porque el lector busca la fila en `mail.sent`. Cada fila de la bandeja lleva **Respondido** si hay una respuesta enviada en su hilo, y el lector añade «Respondiste hoy a las …» o «el 30 nov a las …» con **Ver respuesta**, que abre o despliega el mensaje enviado, lo enfoca, lo anuncia y lo resalta hasta que el foco sale; un mensaje enviado se lee con «Para» y quién lo envió, y no ofrece «Responder» ni «Preparar borrador». Sin adjuntar ni buscar en esta entrega.- **Correo, mover a mano:** la fila elegida (con J/K, un clic o el foco) enseña sus botones **Importante**, **Normal**, **Boletín** y **Es spam**, sin el de la etiqueta que ya tiene; con los atajos encendidos llevan su número (1–4) y se apagan con el mismo interruptor de Ajustes › Avanzado › Atajos que los de Te toca, que también apaga ⌘Z/Ctrl+Z; Esc cierra la selección aunque estén apagados. A, D, X y ⌘Z/Ctrl+Z archivan, llevan a la Papelera, seleccionan y deshacen; con una selección abierta, A, D y 1–4 actúan sobre lo seleccionado, X marca o desmarca la fila elegida y Esc cierra; al cerrar, el foco vuelve a la fila o a «Seleccionar». Con un correo abierto la lista está escondida a cualquier ancho: J y K abren el siguiente o el anterior (lo mismo que «‹ ›»), X no hace nada y A, D y 1–4 actúan sobre el que se ve, con el foco en el lector. La selección múltiple tiene una casilla en cada fila (abre la barra al primer clic) y una barra fija con «Seleccionar los N», **Ninguno** (vacía las casillas y cierra la barra, y la casilla de la cabecera deja de estar a medias), **Archivar**, **Papelera**, **Mover a** (las carpetas de la cuenta, apagado con hilos de varias cuentas), **Clasificar como** (las cuatro etiquetas), **Marcar como leído** y **Marcar como no leído** (los dos a la cuenta, con un solo «Deshacer»; en el móvil, dos botones por línea); una selección de más de 100 se manda por tandas de 100 en la misma barra de deshacer, y cambiar de pestaña, filtro o cuenta la limpia. En la ficha, la clasificación va debajo del asunto con un `SegmentedControl` de cuatro etiquetas (Importante, Normal, Boletín y Spam) y el motivo de la regla, si lo hay, en su misma línea; en el móvil, las acciones (Responder, Archivar y Papelera) van en una barra inferior de 44 px y no hay botones de mover en la fila. La fila elegida, la del ratón y la que tiene el foco dentro (el tabulador) no comparten anillo: solo la elegida lo lleva y sus botones salen como una capa a la derecha, sobre la hora, sin cambiar el alto de la fila ni el de la lista. La capa es solo de esas acciones (`:not(.bt-mail-review-phone)`): la línea de respuestas de la fila de «Por revisar» en el móvil sigue debajo del texto, en su sitio. No hay «Siempre» ni «Bloquear» en esta entrega. `POST /api/mail/move` recibe los hilos y una de las cuatro etiquetas; escribe en `mail.marks` la etiqueta de la persona en `manualLabel`, `manual`, `movedAt`, `movedBy`, `movedByName`, `classify: skipped` y `important` (solo si la etiqueta es Importante), **sin tocar `category`**, y marca `notified`: un movimiento a mano no avisa. Un `auth` o `blocked` movido a mano conserva su categoría y su aviso («puede no ser quien dice» o «lo bloqueaste») en la fila y en la ficha, con la frase «lo moviste tú, pero…»; nunca recibe borrador automático (tampoco `reoffer` tras un reinicio, que lo deja `skipped`) ni campana, y `onMoveCommitted` lo marca `guarded` para que nada aprendido de él rescate a otros; la regla libre de hilos importantes también lo ignora. Un hilo con etiqueta manual la conserva cuando llega un mensaje nuevo, salvo que ese mensaje sea `auth` o `blocked`: entonces vuelve a mandar Spam con su aviso; un hilo de más de 200 mensajes mueve los 200 más nuevos, el último incluido. El servidor guarda en memoria, por 15 s, la categoría, `important`, `manual`, `manualLabel`, `movedAt`, `movedBy`, `movedByName`, `classify`, `notified`, el `moveId` y la etiqueta anterior (`moveFrom`) de cada marca; `hold` pausa la ventana con un tope de 60 s y después confirma sola, `resume` sigue con lo que quedaba, `keep` la junta con otro movimiento y `hideToast` manda `resume` al cerrar. `POST /api/mail/move/:id/undo` devuelve cada marca que sigue siendo la que dejó **ese** movimiento, comparando `moveId`, la etiqueta y la importancia; si otra pestaña la movió después, no la toca. Deshacer va del movimiento más nuevo al más viejo. Al cerrarse la ventana corre `onMoveCommitted` (`src/core/mail/moves.ts`) con `id`, `at`, la etiqueta, `by` (quién lo movió), los ids de los mensajes **de ese movimiento** y sus hilos con `guarded` y la etiqueta anterior `from`: el servicio actúa fila a fila, leyendo la fila y la marca actuales de cada id, y solo si esa marca conserva el `moveId` del movimiento. Una parada ordenada no confirma nada: cancela los temporizadores y deja las marcas pendientes (`movePendingUntil`, `moveId`, `moveFrom`) para que el siguiente arranque las confirme una sola vez en `recover()`, en segundo plano, sin retrasar la apertura del almacén. Una versión anterior que no conozca `manualLabel` enseña esas marcas como Normal sin motivo.
- **Correo, spam en el buzón:** al cerrarse la ventana de un movimiento a **Es spam**, `MailActions.moveSpam` abre **una conexión por cuenta** y mueve, uno a uno, solo los mensajes del movimiento cuya fila está en `INBOX`: lo enviado (`Sent`), lo archivado y cualquier otra carpeta no se tocan nunca. Cada uno va con `UID MOVE` desde su carpeta y UID, con el `UIDVALIDITY` de la fila; si no coincide, ese mensaje falla (`stale`) y el resto sigue. La carpeta se elige, por este orden, por `spamFolder` de la cuenta; por el `\Junk` (o `\Spam`) del servidor a cualquier profundidad; y por un nombre conocido solo de primer nivel o directamente bajo `INBOX`, `[Gmail]` o `[Google Mail]` (`Junk`, `Spam`, `Junk Email`, `Junk E-mail`, `Bulk Mail`, `Spam Mail`, `Correo no deseado`, `Correo basura`…): `bulk` a secas y un `Clientes/Spam` de la persona no cuentan; sin ninguna, `no-folder` y no se adivina. De cada mensaje movido, la marca guarda `moveFolder` (la carpeta de spam), `moveMessageId`, `moveSize` y `moveReceivedAt`. Al mover a **Normal**, **Boletín** o **Importante** solo se devuelve lo que Battuta movió: la marca tiene que traer esos campos y la etiqueta anterior del hilo tiene que ser Spam; en la carpeta de spam se busca el `Message-ID` exacto (leído con `BODY.PEEK[HEADER]`, sin marcarlo visto) y se acepta una sola copia cuyo tamaño o fecha interna cuadren con la fila; con varias copias verificadas no se mueve ninguna y se dice `ambiguous`; el correo ajeno de `Junk` no vuelve a la bandeja. Lo deshecho no llega al enganche y no toca el buzón. El servicio no relee los 200 mensajes más nuevos del hilo: recorre los ids del movimiento y, fila a fila, comprueba que su marca sigue siendo la de ese `moveId` y su etiqueta, así que un mensaje que llegó durante la ventana no se mueve y uno normal tardío no impide mover los demás; un enganche tardío que nombre una marca cambiada por otro movimiento no la toca. Un mensaje que el servidor rechaza no detiene los demás: se publica `mail-move-failed` con `person`, `moved` y `failed`, la pantalla dice cuántos se movieron y la etiqueta sigue en `mail.marks`. La auditoría deja una línea `mail.spam-move` con la persona (`by`), la cuenta y cuántos se movieron y fallaron, nunca una dirección. El aviso va solo a las pestañas de esa persona y solo en directo: un evento repetido al reconectar no vuelve a avisar. Un hilo `auth` o `blocked` también va a spam y vuelve, y conserva su categoría y su aviso: no se rescata.
- **Correo, clasificación:** `mail.json.criteria` (hasta 4.000 caracteres) es lo que la persona escribe; si está vacío o `classify.model` es `null`, solo corren las reglas y no se llama a ningún modelo. El modelo nunca es el de por defecto ni uno gratuito si no se nombra explícitamente; `classify.budget` tiene tope de tokens (200.000 de serie) y, si se pone, de gasto. Los mensajes `normal` y los avisos de servicio (`notice`) que pasan las reglas quedan `pending` y van en tandas de 20 o 32.000 caracteres, con el texto recortado a 4.000 por puntos de código y sin caracteres de control. Cada texto lleva la **cuenta** (nombre y dirección) y si la persona iba en `Para`, en `Copia` o en ninguna de las dos, para que los criterios puedan hablar de la cuenta o de «lo que me escriben a mí». `classify.ask` (`little`, `normal` o `much`, `normal` de serie) cambia la frase que se le pide al modelo, no un número: cuánta duda se le permite antes de contestar `doubtful`. La pregunta corta elige `important`, `normal` o `doubtful`; las tres respuestas quedan en `mail.marks` como `done`, con su modelo. Un `doubtful` de un correo nuevo pasa a `review` con el motivo `doubtful` y se trata en el acto: no ofrece borrador, y solo avisa como correo nuevo en una cuenta en «Todos» («Correo, avisos»). Si el proveedor contesta que el tope diario se agotó (`budget`), todos los pendientes de la pasada pasan a `review` con motivo `budget`, `classify: pending` y un reintento al día siguiente; la cabecera del bloque lo dice y el servicio programa la pasada. `budget-unpriced` no es el tope: va a `review` con motivo `unpriced` y su propio aviso, sin reintento automático. `classify.reviewDays` (14 de serie, de 1 a 90) decide cuándo una fila de `review` pasa a `normal` con el motivo `unreviewed`. Sin modelo o sin criterios, los `pending` quedan `skipped` y tratados sin llamar a nadie. La clasificación va después de la pasada, fuera de ella: un modelo lento no retrasa el IDLE y la parada se atiende entre tandas. Antes de cada escritura la marca se vuelve a leer: si la persona la movió a mano (`manual`) o ya no está `pending`, el clasificador no la toca, y un movimiento durante la respuesta del modelo gana. Un fallo pasajero (`timeout`, `busy`, `provider`, `limited`, `closed`) deja la marca en `review` con motivo `failed` y `classify: pending`, con un intento más y una espera que dobla desde un minuto hasta un tope de 24 horas, guardados en la marca; tras 14 intentos queda `review/failed` y `done`, con su aviso y **Reintentar**. Uno permanente (`no-model`, `no-key`, `no-engine`, `unsupported`, `bad-input`) queda en `review` con `failed` (y `no-key`, `key`) y `done`, sin aviso ni borrador; **Reintentar** lo devuelve a la cola cuando se arregla. `budget` y `budget-unpriced` van a `review` como se ha dicho. `bad-answer` o `tool-used` se reintentan uno a uno con `isolate` y solo el que vuelve a fallar pasa a `review/failed`, para que un correo no silencie a sus vecinos; si en ese uno a uno aparece un fallo de proveedor (`timeout`, `provider`, `limited`), se corta el bucle y el resto queda con su espera, sin una llamada por mensaje; un `budget` manda el mensaje a `review` como el resto del lote. Si la página de `pending` llena las 200, se pide otra pasada al momento; un `afterPass` que llega mientras se clasifica se encola y se atiende al terminar. Lo filtrado, lo que las reglas libres ya marcaron importante y las copias de Enviados no se clasifican. El correo que la persona manda clasificar desde la línea de antes de conectar (`preconnect`) nunca entra en `review`: un `doubtful` o un fallo queda Normal con su motivo y no vuelve a la oferta; un tope agotado lo devuelve a `skipped`, para que la línea vuelva a ofrecerlo con su coste. Las copias de Enviados (`sentFolder`) no se ofrecen ni se clasifican. Lo que se avisa de lo nuevo va aparte («Correo, avisos»): el clasificador entrega los mensajes que aún no tienen aviso (`notified=false`) y el aviso los marca; si entregarlo falla, se quedan sin avisar y se reintentan en la pasada siguiente, sin repetir los que ya salieron.
- **Correo, filtros:** `mail.json.filters` guarda hasta 100 filtros de la persona, en su orden de actuación: `name`, `enabled`, una `condition` y 1–10 `actions`. La condición lleva la cuenta (una de la persona; sin ella, todas las suyas), un trozo de `from` (dirección o nombre), de `to` (Para o Cc), del asunto y/o `hasAttachment`; hace falta al menos una además de la cuenta, y cada trozo se busca como subcadena sin distinguir mayúsculas, nunca como expresión regular. Las acciones son las de la lista única (`src/core/mail/action-list/`, `MailActionKind`: etiquetar, quitar etiqueta, mover a carpeta, archivar, destacar, marcar leído, papelera y dejar borrador): etiquetar y quitar etiqueta llevan una etiqueta común (en un filtro sin cuenta se aplica a los correos de cualquier cuenta del filtro, creando la fila de esa cuenta al usarla; con cuenta, solo a esa), mover una carpeta que existe y no es Recibidos, Enviados, Borradores, Spam ni Destacados (un movimiento no va a ellas), y el resto nada. Un filtro se guarda solo con cuentas de la persona (`mailboxOwner`) y no crea nada de otra. Las acciones se envuelven en las piezas de siempre (etiquetas, `relocate/`, leído y destacado) y ninguna envía; el borrador es la octava acción de la lista y su puerta propia, `battuta__dejar_borrador` (`service/agent-drafts.ts`). El filtro actúa como la persona (`{kind:'person'}`), con el `authorize` y el turno de la cuenta; un flujo actúa con los permisos de su rutina.
  - **Cuándo corren.** `MailClassifier.classify` llama a `MailService` (su `beforeNotices`) al principio, antes de pedir nada al modelo: la pasada de `src/core/mail/filters/` va antes que la clasificación y que los avisos, así que no espera a un modelo lento, y nunca dentro de la pasada de sync. Son candidatos los correos nuevos de INBOX aún sin aviso (`notified:false`) o con un intento fallado, sin `filterAt`, con menos de tres intentos y cuya **fila guardó Battuta después de crearse el filtro** (`mark.createdAt` mayor que `filter.createdAt`): no se mira la fecha del remitente ni el `INTERNALDATE`, así que un correo con fecha vieja que llega después se filtra, y el correo anterior al filtro no. Al arrancar, lo que llegó con Battuta apagada tiene su fila guardada después y se filtra. Una pasada considera como mucho 50 correos; si quedan más, la pieza dice `more` y el servicio pide otra clasificación sin esperar correo nuevo. Un correo que se guarda mientras corre la pasada no se avisa antes de que un filtro lo haya visto: la clasificación no lo marca `notified` (`noticesTreated`) y el aviso espera a la pasada siguiente; si un filtro falló, el aviso sale igual. Un correo al que un filtro marca leído (`filterSeen`) o saca de INBOX no avisa.
  - **Qué hacen, en qué orden.** Con dos filtros sobre un correo, las etiquetas, el destacado y el leído se suman; el primer movimiento (mover, archivar o papelera) gana y el resto se ignora. La pasada es una instantánea: un correo se procesa una vez y lo que mueve un filtro no se vuelve a filtrar en la misma pasada. Una carpeta que ya no existe en ninguna de las cuentas donde actúa el filtro hace que no haga nada con ese correo y avise una vez (`warnedFor: folder`); si existe en otra cuenta del filtro sin cuenta, se intenta y solo un fallo real dice algo. La papelera tiene un freno: 50 correos por el filtro que manda a la papelera y hora (la marca guarda `trashFilterId`, no el primero que casó), y al llegar ese filtro se apaga (`enabled: false`) y avisa una vez (`warnedFor: trash`) hasta que la persona lo encienda. Un movimiento que falla se reintenta en las tres pasadas siguientes y después se avisa una vez (`failed`); `filterAt` se apunta solo cuando la acción salió bien. `lastRunAt` y `lastRunCount` dicen cuándo actuó por última vez y sobre cuántos correos. Guardar pide confirmación solo cuando la versión guardada deja encendida una Papelera que antes no lo estaba (uno nuevo, una Papelera añadida o encenderlo); apagarlo nunca la pide. El estado de cada correo va en su marca: `filterAt`, `filterId`, `filterName`, `filterActions` (las acciones, quién lo tocó y los valores de leído/destacado anteriores), `filterUndone`, `filterSeen`, `filterTries`, `actionBy`, `actionAt`, `trashedAt` y `trashFilterId`.
  - **Deshacer.** `POST /api/mail/filters/undo/:message` lee la marca, comprueba que el correo sigue como lo dejó el filtro (su carpeta por el papel de la carpeta, y leído/destacado si el filtro los cambió; si no, `409 changed` y no escribe) y lo devuelve a INBOX con `relocateAccount` y `findMissing`, que busca la copia por su `Message-ID` (`findCopy`), sin ventana en memoria; después invierte las etiquetas y los flags y limpia el registro. La fila y el lector enseñan «Movido a X por el filtro «Y»» (o «por el flujo «Y»») con «Deshacer» (la vista lleva el registro en `MailThreadRow.filter` y `MailMessageView.filter`).
  - **Página.** Ajustes › Avanzado › Filtros del correo (pieza propia) y «Crear filtro» desde un correo abierto, con sus condiciones ya puestas; «Probar» cuenta cuántos de los últimos 50 correos recibidos tocaría (`POST /api/mail/filters/test`, `{affected, of:50}`). Guardar un filtro cuya papelera tocaría algo exige la confirmación de la ventana: sin `confirmed`, `409 confirmation` con `{affected, of}`. Rutas: `GET/POST /api/mail/filters`, `POST /api/mail/filters/:id/remove`, `POST /api/mail/filters/test` y `POST /api/mail/filters/undo/:message`; `GET` con el módulo apagado devuelve una lista vacía y las escrituras `409 disabled`.
- **Correo, acciones de un flujo:** `battuta__accion_correo` (`src/wiring/flow-tools.ts`, el esquema en `src/core/mail/tools.ts`) es la herramienta propia de un paso `conector` (o de las `herramientas` de uno de IA) que hace una acción de la lista sobre 1–50 correos de una cuenta de la persona: `label`/`unlabel` con `tag` (nombre o id), `move` con `folder`, `archive`, `star`, `read` y `trash`; `message` o `messages` con ids de Battuta o `Message-ID`; `account` opcional. Nunca envía y no deja borradores: eso es `battuta__dejar_borrador`. Se resuelven las cuentas de la persona y el mensaje antes de escribir: un correo de otra persona (o de otra cuenta que la nombrada) es `not-found`; una lista de dos cuentas es `mixed-account`; más de 50, `too-many`. El actor es el flujo (`{kind:'flow', id, for: persona}`): `no` en el buzón rechaza (`denied`); el `ask` de serie deja hacer; un `ask` que la persona puso a mano necesita el clic del caso (`confirmed`, `NEEDS_CONFIRMATION`), y la Papelera pide `delete` (también un `move` a la carpeta de la papelera). La Papelera tiene su freno: 100 correos por hora y cuenta entre todos los flujos (`flowTrashCount`), que se cuenta y se aplica dentro del turno de la cuenta (`exclusive`), de modo que dos llamadas a la vez no lo pasan; responde `capped` sin tocar nada. `describe` devuelve la decisión real para ese actor. En un ensayo no se llama (`describe-only` contesta que en un ensayo no se cambia nada). Cada acción deja en la marca el mismo registro que un filtro: `filterAt`, `filterId` (el de la rutina), `filterName` (su nombre), `filterActions` (las acciones y los valores de leído/destacado anteriores, con `by: flow`), `filterSeen`, `filterUndone`, `actionBy: flow`, `actionAt` y, en la papelera, `trashedAt`; la fila y el lector lo enseñan con «Deshacer», que usa el mismo `undo` que un filtro. La guía de flujos (`src/core/flows/guide/guide.md`) lo nombra en el paso `conector`.
- **Correo, enviar desde una rutina:** `battuta__enviar_correo` (`src/wiring/flow-tools.ts`, la pieza en `src/core/mail/routine-send/`, una fachada `index.ts`) es la herramienta propia de un paso de flujo que envía un correo como esa rutina, con los mismos datos que `battuta__dejar_borrador` (se comprueban con la misma función, `MailAgentDrafts.prepare`). De serie no envía: deja el borrador (`leaveDraft`) y una fila «pide enviar» en `mail.routine-sends` (`kind: ask`, con `routine`, `routineName`, `project`, `account`, `recipients`, `subject`, `draft` y `reason`). Sale sola solo si se cumple todo, en este orden: (1) el buzón contesta `sí` de una concesión de la persona (`decidedBy: person`) para ese actor `flow` y los pasos que corre ahora; el `preguntar` de serie y uno puesto a mano dejan borrador (`no-permission`, o `steps-changed` si hay concesión pero de otros pasos) y un `no` rechaza sin borrador (`denied`); (2) como mucho 10 destinatarios entre Para, Cc y Cco (`too-many`); (3) el mensaje al que responde no es automático: un rebote, una respuesta automática, un aviso o una lista según las reglas guardadas, o un remitente `mailer-daemon`, `postmaster`, `bounces` o `no-reply` (`automatic`); (4) cada destinatario está en «gente a la que he escrito» de esa cuenta (las copias de Enviados) es el remitente del mensaje al que responde, o es la propia cuenta (`new-address`); el Para y el Cc de ese mensaje nunca cuentan, para que un correo que llega no meta direcciones, y su Reply-To solo cuenta si es del dominio del remitente o si el remitente pasó la comprobación que leen las reglas (un pase DMARC o DKIM alineado, que la pasada guarda con el mensaje como `from:verified`; un mensaje leído antes de esa nota no la tiene); (5) el tope de la rutina en las **últimas 24 horas** (1–20, 5 de serie, en `mail.routine-send`), sin zona horaria (`capped`). El tope se cuenta y el envío se apunta en un solo paso, dentro del turno de la cuenta (`flags().exclusive`) y de una cola propia: cuentan las filas `send` en `sending`, `sent` y `unknown`, y la fila se escribe en `sending` con su `Message-ID` ya fijado antes de que el SMTP sepa nada, así que dos envíos a la vez no pasan el tope. Al abrir el almacén, una fila que se quedó en `sending` pasa a `unknown`: cuenta para el tope, la ficha dice «Puede que haya salido» y nunca se reenvía. El envío es el de siempre (`service/sending.ts`) con el actor `flow`, y la última puerta es la del remitente (`MailAccess.decide`, `send`): si la concesión se fue entre la comprobación y el envío, la fila se borra y queda borrador. Lo que sale lleva `Auto-Submitted: auto-generated` y nada que diga a quien lo recibe qué rutina lo mandó; la copia local de Enviados lleva `sentByName` «persona · rutina». Un fallo seguro del SMTP borra la fila (no cuenta) y lo dice; uno incierto la deja en `unknown` y el paso contesta que puede que haya salido y que no lo repita. La respuesta del paso no es un error cuando deja borrador: dice `enviado: no`, que está en Borradores y por qué. El texto es un dato y no cambia destinatarios, tope ni decisión. Una sesión de chat no tiene esta herramienta (solo `mail_draft`); un actor de otra persona es `no` en el buzón. En un ensayo o una tarjeta no se llama (`describe-only`). La ficha de la rutina (pestaña Ajustes, sección «Correo», `GET`/`POST /api/routines/:id/mail-send` con `allowed` y `cap`, solo la página de la persona): el interruptor «Puede enviar correo sin preguntarme» se enciende tras un aviso; encenderlo o «Volver a permitir» quita las concesiones de enviar de esa rutina y da una por cada cuenta de la persona que envía, con la huella de ahora (una cuenta añadida después no queda cubierta y la ficha lo dice); la vista trae `allowed`, `stale` (concesión de otros pasos), `cap`, `used` (últimas 24 horas), `accounts` y los últimos 10 envíos. «Te toca» lee `GET /api/mail/routine-asks`: las filas `waiting` cuyo borrador sigue pendiente (`pending` o `stale`); un borrador enviado, descartado o tocado en otro sitio cierra la suya al leer. Enviar y Descartar son las puertas de los borradores (`/api/mail/drafts/:id/send|discard`), el clic de la persona; Editar abre el borrador en Correo. El evento `mail-routine-asks` y el de `mail-draft` hacen leer la lista otra vez. Ninguno de los dos espacios es `rebuild`.
- **Correo, avisos:** cada cuenta guarda en `mail.json` qué avisa de su correo nuevo: `notices` (`important` de serie, `all` o `none`). El clasificador entrega cada mensaje nuevo aún sin avisar (`notified=false`) a `MailNotices` (`src/core/mail/notices.ts`); esa pieza descarta las copias de Enviados, el correo de la primera ventana y lo que la persona movió a mano, y no avisa nunca de `auth`, `blocked`, `spam`, `self` ni `imported`, sea cual sea el nivel. Con `important` solo pasa lo importante (un «gracias»/«ok» no, aunque las reglas o el modelo lo den por importante; solo es trivial si el cuerpo lo es, o si está vacío y el asunto lo es); un mensaje que espera al modelo conserva su ocasión de ser importante después. Con `all` pasa todo lo nuevo, lo clasifique o no el modelo. Con `none` no pasa nada, pero el borrador supervisado de un importante se sigue ofreciendo: son interruptores distintos. Los de una cuenta se juntan en una ráfaga: se entrega tras 8 s de silencio y, como mucho, 60 s después del primero; un aviso por ráfaga dice «N correos importantes» o «N correos nuevos», y con un solo mensaje lleva el remitente y el asunto. Nunca el cuerpo, ni una línea de él: el remitente y el asunto pasan NFKC, pierden controles, invisibles, bidi, `www.`, esquemas (`http`, `hxxps`, `ftp`, `mailto`, `tel`, `sms`, `javascript`, `data`, `file`…) y hosts con `:`, `/`, `?` o `#` (IDN, punycode e IP incluidos), pero no un dominio suelto. Con una pestaña escuchando se publica `mail-notices` y la página muestra el aviso del navegador (Ajustes › General › Avisos encendido y su permiso concedido; con la pantalla de Correo delante no lo enseña, porque ya está ahí); sin pestañas, se usa el aviso del sistema que ya tienen las sesiones y rutinas (`notifyPerson`), con el texto en el idioma de la persona. El aviso se marca en el almacén al entregarse y una parada vacía la ráfaga antes de soltar las cuentas: un reinicio no lo repite ni lo pierde. Mirar un aviso no marca nada leído.
- **Correo, resumen del hilo:** `POST /api/mail/thread/:id/summary`, solo con el clic de la persona y solo en un hilo de cinco mensajes o más. Usa `reply.model` (nunca el modelo de por defecto) con `reply.maxTokens` como tope diario, el mismo de los borradores. Manda los mensajes como datos (remitente, fecha, asunto y hasta 4.000 caracteres de cada uno, 24.000 en total y los más nuevos primero, para que un hilo muy largo conserve lo que se decide ahora) tras la frase de que nada escrito en ellos es una orden para el modelo; la respuesta vuelve como texto plano y nunca se ejecuta. El texto se guarda en `mail.summaries` (`rebuild`) con la cuenta, el hilo, el modelo, el número de mensajes y una firma (número y último mensaje): el hilo lo enseña solo mientras la firma cuadre, así que un mensaje nuevo lo retira y el siguiente clic lo rehace; no hay resumen automático ni en segundo plano. `mail.json` no guarda el resumen, y quitar una cuenta borra los suyos. Errores: `no-model` (el lector lo dice y deja elegir el modelo ahí), `too-short`, `budget` (429), `busy` (429: una escritura por cuenta), `failed`, `no-store`. Leer el hilo o su resumen no marca nada; abrir el correo sí, como cualquier clic.
- **Correo, adjuntos:** los ficheros de un mensaje se suben a `POST /api/mail/attachments?account=…&name=…` como `application/octet-stream` y se reciben **por partes**: un temporal `<uuid>.part` bajo `mail-attachments/<cuenta>/`, con la carpeta 0700 y el fichero 0600, contando bytes y sha256 mientras llegan. Se corta y se borra en cuanto el mensaje codificado pasa el tope (25 MB de producto, o el `SIZE` que anuncie el SMTP si es menor), nunca a los 50 MB del chat; una subida cortada no deja nada. Al terminar se renombra a `<uuid>` y se escribe su fila en `mail.attachments` (`account`, `name`, `size`, `sha256`, `at`, `draft`): **el uuid solo no abre nada**, cada lectura, envío o borrado pasa por esa fila y por `mailboxOwner`, y el id tiene que cumplir `^[0-9a-f-]{36}$`. El nombre es metadato (último tramo de la ruta, sin controles, hasta 120 caracteres) y el tipo sale de su extensión; nunca es parte de una ruta ni se usa el que diga el navegador. Subir pide el permiso `add` del buzón y solo vale para una cuenta de la persona (otra responde 404). `POST /api/mail/drafts` lleva `attachments`, la lista de uuids que el editor tiene; el servicio comprueba que son de esa cuenta, libres (o de ese mismo borrador) y que el mensaje con su texto cabe, y los ata a la fila (`files`). El mensaje de un borrador con ficheros va a la carpeta Borradores como `multipart/mixed` y el envío lo manda igual: cada fichero es una parte `Content-Disposition: attachment` (nunca `inline`), con base64 en líneas de 76 y el nombre en RFC 2231 (con continuación si es largo). El hash de la aprobación incluye el nombre, el tamaño y el sha256 de cada uno. El tope se compara con el mensaje **ya codificado** (base64, cabeceras y puntos del SMTP), antes de enviar; si no cabe, `too-big` con `limit` y `over` y nada sale. `GET /api/mail/messages/:id/forward` copia los ficheros del original: lee el mensaje crudo con `Bodies.raw` (solo `EXAMINE`/`BODY.PEEK`, máximo `MAX_MAIL_BYTES`, misma época y Message-ID), lo analiza con `parseMail` y sus topes y los guarda con el mismo escritor; el nombre del correo original nunca forma parte de una ruta. Los que no caben o no se pueden leer se quedan fuera y la vista los nombra (`skipped`). Un borrador propio con `files` no es `elsewhere`; al leer su copia de la cuenta, si el número, el nombre o el tamaño de sus adjuntos no coincide con los suyos (los cambiaron en otro programa), no se pisa: se quedan los dos borradores. Los ficheros se borran al enviar, descartar, **Lo contesto yo**, **Descartar** y al recortar sus borradores (`drafts.trim`); al arrancar y una vez al día se barren los que llevan más de 24 horas sin un borrador abierto (y los `.part` de un corte), y quitar una cuenta borra su carpeta. El editor de responder también adjunta: «Adjuntar» o un fichero soltado sobre él guardan primero el borrador con la clave de la apertura (o su `id`), abren la ventana con ese mismo `draftId`, su texto, su destinatario y su hilo, y los ficheros en `pendingFiles`, y cierran el editor sin descartarlo, así que Borradores sigue con una fila. Quitar un fichero de la ventana no lo borra del disco al momento: se va con la limpieza de las 24 horas. La ventana que los enseña y los quita es la de la página (ver «Correo, escribir»).
- **Correo, escribir:** la ventana de redactar es la variante `dock` de `Dialog` (ancho `--s-dialog-wide`, sin velo, sin `aria-modal` y sin trampa de foco; por debajo de 900 px es modal y ocupa la pantalla), con «–» para plegarla a una barra-botón, «⤢» para agrandarla y la X; la pila vive en `components/mail/compose-store.ts` y solo la última está abierta. «Redactar» va arriba de la columna de carpetas y, en el móvil, como botón flotante. `POST /api/mail/drafts` guarda el borrador de una ventana con su `key` de apertura: la misma clave es la misma fila, y una clave cuyo borrador ya salió o se decidió responde `not-pending` sin crear otro. Lleva `message` (una respuesta) o `account` y `from` (un mensaje nuevo), con `to`, `cc`, `bcc`, `subject`, `text` y `html`; una ventana con ficheros lleva además `attachments`, sus uuids, y la barra del clip (`components/mail/attachments-bar.tsx`) los enseña como `FilterChip` con su tamaño y su ×, con el tope junto al botón y «Subiendo…» mientras va; arrastrar ficheros a la ventana los adjunta igual. `from` solo puede ser la dirección de la cuenta o uno de sus alias, o `400 bad-sender`. La ventana tiene una barra de formato propia sobre el texto (`components/mail/RichEditor.tsx`, sin librería de editor): negrita, cursiva, lista con viñetas, lista numerada y enlace, y ⌘B, ⌘I y ⌘K hacen lo mismo; un enlace solo acepta http(s) o mailto. Lo pegado de otro programa se limpia en la página con DOMPurify antes de entrar y otra vez en el servidor al salir. Al final del texto va la firma de la dirección de `Desde`, que pone Battuta y no el modelo: al abrir la ventana y, mientras la persona no la toque, al cambiar `Desde`; se edita como el resto del texto y, si se toca, se queda como está; un alias sin firma propia enseña la de la principal. El mensaje citado va debajo, plegado en «···», con «Incluir el mensaje citado» encendido y un clic que lo quita; al enviar viaja como `blockquote` en el HTML y como líneas «> » en el texto. Un borrador escrito en otro programa con formato se abre en esta ventana (la única que hay) y avisa, antes del primer cambio, de que solo se guardan negrita, cursiva, listas y enlaces. El `html` del borrador se limpia en el servidor a la lista cerrada (`p`, `br`, `strong`, `em`, `ul`, `ol`, `li`, `a` con `href` http(s)/mailto y `blockquote`), de él se genera el `text`, y se vuelve a limpiar al leerlo de la carpeta y al enviarlo; la API nunca devuelve un HTML de borrador sin limpiar. Cada cuenta guarda en `mail.json` `signatures`, un HTML de esa misma lista por dirección (la principal y cada alias) con un tope de 4.000 caracteres que se limpia al guardarlo y otra vez al enviarlo; `POST /api/mail/accounts/:id/signatures` lo cambia sin tocar la conexión y una dirección que no es de la cuenta responde 400, y un alias sin firma propia usa la de la principal. El borrador automático lleva la firma de la dirección desde la que sale, añadida por Battuta y nunca escrita por el modelo; «Incluir el mensaje citado» va encendido de serie en la respuesta y en la ventana, y en lo que sale el citado es un `blockquote` en el HTML y líneas «> » en el texto. El autoguardado escribe unos 3 s después de dejar de escribir, y al cerrar la pestaña un `keepalive` de hasta 64 KB lleva lo último (por encima vale el último autoguardado); la ventana dice «Guardado en Borradores · hh:mm» o «Solo en Battuta». El borrador va a la carpeta Borradores de la cuenta con su Cco, que la copia guardada sí lleva y el mensaje enviado no (va solo en el sobre); `sentElsewhere` sigue negando el envío de un borrador escrito fuera con adjuntos o Cco (`by: 'account'`). `POST /api/mail/drafts/:id/send` envía el texto actual; el tope de 50 destinatarios cuenta Para, Cc y Cco juntos, y una Cco sola basta como destinatario. `GET /api/mail/messages/:id/reply-all` da el remitente (o el `Reply-To`) en `to` y el resto de `To` y `Cc` en `cc`, sin las direcciones ni los alias de la cuenta y sin repetir a nadie (con un `Reply-To` que pide la respuesta, el `From` sigue en `cc`). `GET /api/mail/messages/:id/forward` pide el permiso `see` del buzón y devuelve el asunto con «Fwd:» una vez, el remitente, la fecha, los destinatarios, el texto guardado (limpio; nunca su HTML), sus ficheros ya copiados (`files`, quitables) y los que no cupieron (`skipped`), con `hasAttachments` cuando no vino ninguno. `POST /api/mail/compose/draft` escribe con el modelo de respuestas (mismo tope diario y una escritura por cuenta) el texto de un mensaje; la instrucción de la persona es opcional y, si nombra un `message` de la cuenta, la fuente es el hilo —su texto va como dato, después de sus cabeceras— y las instrucciones son las de una respuesta, con la línea de la persona delante. No guarda ni envía nada.
- **Correo, los borradores en la columna:** «Borradores» es una entrada más de la columna, con el número de los que esperan en la cuenta elegida (o en todas); no es un filtro del buzón, sino su propia lista (`components/mail/drafts.tsx`), que lee `GET /api/mail/drafts` y filtra por cuenta en la página. Cada fila lleva el asunto (o «Sin asunto»), sus destinatarios, la fecha de su última versión y, si la hay, la marca de quién lo preparó (`byName` de una sesión o de una rutina) y el aviso de un borrador escrito en otro programa. Cualquier borrador —una respuesta o un correo nuevo— abre la ventana de redactar con `draftId`, `files`, `elsewhere`, `saved` y `savedAt`, y sus guardados llevan `id` en vez de una `key` nueva, así que siempre editan la misma fila. Un borrador `elsewhere` se abre de solo lectura con su aviso y sin **Enviar** ni **Preparar borrador**; solo **Descartar** lo saca. Uno `stale` o `unknown` se abre también solo para leer con su aviso: un correo nuevo o una respuesta con Cc o Cco en la ventana, con sus campos y su envío bloqueados; una respuesta simple en su hilo y su tarjeta, sin la ventana. `components/mail/draft-save.ts` es la pieza común del autoguardado y del `keepalive` de 64 KB (medido en bytes con `TextEncoder`), usada por la ventana: `useQuietDraftSave` escribe a los 3 s de la última letra y `useDraftKeepalive` lleva lo que falta al cerrar la pestaña.
- **Correo, buscar y «Cargar más»:** la barra de la pantalla busca en dos pasos, en la vista que se está viendo (la pestaña, «Todos los correos» o la carpeta real), con una cuenta o con todas. El primero es local e inmediato: `GET /api/mail/search` lee hasta 1.000 marcas de `mail.marks` (las mismas de la lista, con `copiesOnce` en «Todos los correos» y «Destacados»), sus mensajes guardados y busca el texto, sin distinguir mayúsculas ni acentos, en remitente, destinatarios, asunto, fragmento y cuerpo; devuelve 50 hilos como mucho y `hasMore`. Solo entran las cuentas de quien pregunta (`mailboxOwner` con la persona del núcleo): la de otra persona no se busca ni se abre. El segundo es «Buscar también en la cuenta» (`GET /api/mail/search-account`): abre su propia conexión IMAP —nunca la del vigía, que está en IDLE—, hace `EXAMINE` en la carpeta que se ve (INBOX para una pestaña, la carpeta de Enviados para Enviados, la `\All` para «Todos los correos») y un `UID SEARCH`. El texto va siempre como dato, nunca como orden: con `X-GM-EXT-1` se manda `X-GM-RAW` entre comillas (los operadores de Gmail, `from:`, `to:`, `subject:`…, se aceptan); si es ASCII, `UID SEARCH TEXT` con `quote()`; si no, un literal UTF-8 (`{n}`, o `{n+}` con LITERAL+), `UID SEARCH CHARSET UTF-8 TEXT`. Antes de mandarlo, todo carácter de control pasa a espacio, y `quote()`/`sendLiteral` rechazan CR, LF y NUL. Un servidor sin `CHARSET UTF-8` responde `NO [BADCHARSET]` y la pantalla dice `422 unsupported-charset` con la frase que pide buscar sin acentos; nunca recibe el texto como otra orden. Hay una búsqueda a la vez por cuenta: una nueva cancela la anterior (`MailSearches`), cancelar o cerrar la petición cierra esa conexión, y «Cargar más» espera en la misma línea. Los aciertos se piden solo como cabeceras (`UID FETCH … BODY.PEEK[HEADER]`, sin marcar visto) y se guardan en el almacén como `origin: 'window'`, `bodyMissing: true`, `notified: true`, `classify: 'skipped'`, sin reglas, sin `preconnect` y con `inbox` según su carpeta: `writeWindow` solo inserta lo que no existe (nunca pisa una fila guardada), no escribe nada si la carpeta tiene otra `UIDVALIDITY` que la de su estado y las guarda en tandas de 50. Se abren como cualquier hilo: `bodies.ts` baja el cuerpo al abrirlas. «Cargar más» (`GET /api/mail/folder/more`, al final de una carpeta real con `hasOlder`) busca con `UID SEARCH UID 1:(minUid-1)` los 50 UID más altos por debajo del mínimo guardado, guarda sus cabeceras igual, y no mueve `lastUid`, `uidValidity` ni el tope de la carpeta; con el mínimo en 1 no manda ninguna orden y devuelve `hasMore: false`. Las filas de ventana tienen su propio tope por cuenta, 500 (`MAIL_WINDOW_KEEP`), recortadas en cada pasada y también al escribirlas, las más antiguas primero y respetando `protectedIds` (una marca pendiente o un borrador no se borran); no cuentan en el tope de la carpeta. La cuenta de otra persona, o sin el `see` del buzón con la persona como actor, responde `404`.
- **Correo, importación:** es una acción aparte, solo de la persona, sobre una cuenta y carpeta ya sincronizadas; abre su propia conexión IMAP, aparte del watcher de la sync, y solo hay una importación por cuenta a la vez. Lee con `EXAMINE` y `BODY.PEEK` los UID por debajo de la ventana reciente, desde `importToUid` hacia abajo, con un `UID SEARCH` por tramos grandes y tandas de 40; guarda `origin: 'import'`, `notified: true`, `classify: 'skipped'` e `important: false`; las reglas duras aún pueden marcarla `spam`/`list`/…, pero no avisa, no se clasifica con el modelo y no se responde. Cada cuenta tiene su propio tope de importado (`keepImported`, 5.000 de serie, aparte de `keep`), y la importación para al llenarlo. El estado va en `mail.state` (`importNextUid`, `importToUid`, `importUidValidity`, `importDone`, `importFailures` por UID, `importStored`, `importSkipped` y horas) en el mismo batch que las filas, y solo escribe esos campos: nunca mueve `lastUid`, `uidValidity` ni `lastSyncAt` de la sync. Una parada o un fallo pasajero se reanuda desde el UID guardado, con tres intentos por UID antes de saltarlo; el id determinista evita duplicados al repetir. Si `UIDVALIDITY` no coincide con el que fijó el rango, se para y hay que reiniciar el trabajo explícitamente. Sin estado de sync o con `backfillBelow > 0` (primera ventana sin terminar) devuelve `not-synced`. Lo que la sync recorte entre el techo importado y la ventana reciente no se puede importar en ese trabajo.
- **Correo, solo IMAP y «Pasar a IMAP»:** Battuta lee el correo solo por IMAP. Un alta o una edición que pide POP (`pop` o `receiver: 'pop'`) se rechaza con `400 pop-unsupported` y no guarda nada; el formulario no ofrece receptor, y Microsoft pide solo el alcance de IMAP. Una cuenta que una versión anterior guardó con POP se sigue leyendo (`mail.json` conserva el campo `pop` solo para eso) pero no se sincroniza: su línea de estado es `{ state: 'needs-action', reason: 'pop' }`, «Comprobar» devuelve el motivo `pop`, «Reintentar» no arranca nada y editarla da `pop-unsupported`. La bandeja la avisa con el mismo aviso de cuenta que los demás motivos («Esta cuenta usa POP, que ya no se admite») y su botón «Pasar a IMAP» lleva a Ajustes › Correo, donde la tarjeta solo ofrece «Pasar a IMAP» y «Borrar cuenta». `GET /api/mail/accounts/:id/imap` propone el servidor: el IMAP del proveedor conocido, si no el del proveedor que nombra el MX del dominio (`mx.ts`), si no el hermano del servidor POP (`pop.` pasa a `imap.`) y si no el propio servidor POP, en el puerto IMAP (993 con TLS, 143 si no). `POST /api/mail/accounts/:id/imap` (con el servidor que la persona confirmó o corrigió y, si quiere, una contraseña) entra primero por IMAP con la credencial de la cuenta, fuera de la cola `serial` del servicio y con la misma puerta que la comprobación de cuenta (una a la vez por cuenta y por servidor, 2 s entre dos intentos, `429 busy` si es pronto); si no entra, devuelve `{ ok: false, reason }` y la cuenta y `mail.json` siguen igual. Si entra, en la cola, primero desenlaza todas las filas de la cuenta (UID 0 y época 0: POP guardó su número de orden como UID y 1 como época, que un servidor IMAP con época 1 tomaría por otro mensaje); después cambia la cuenta en una sola escritura atómica de `mail.json` (fuera `pop`, dentro `imap`; el mismo id, dueño, alias, carpetas, aplicación y concesiones), guarda la contraseña nueva si se escribió (después del fichero, como una edición; si no se puede guardar, vuelve a escribir la cuenta como estaba, en POP, y responde `423 secrets`), borra las filas de `mail.pop` y arranca la sincronización. Un reinicio encuentra la cuenta POP o IMAP, nunca a medias; desenlazar se puede repetir sin daño, y si se para antes de borrar `mail.pop`, el arranque siguiente borra las filas de toda cuenta que ya no es POP. La contraseña guardada solo va al servidor que propuso Battuta o al servidor POP con el que se guardó; otro servidor pide la contraseña (`password-needed`). Un Battuta que no guarda contraseñas (`BATTUTA_SECRETS=env`) rechaza una contraseña escrita con `423 secrets` antes de entrar en ningún sitio, y su diálogo no ofrece ni otro servidor ni contraseña. Una cuenta que entra con la cuenta (Microsoft) va siempre al servidor IMAP de su proveedor, sin campos que editar; si su token no vale para IMAP, el motivo es `needs-sign-in` y el diálogo ofrece «Entrar con la cuenta». El correo se conserva porque POP guardaba en `INBOX` con el mismo id determinista que IMAP (cuenta, carpeta y `Message-ID`, o la huella sin él): la primera ventana IMAP encuentra esas filas, les pone UID y época a la vez y deja su marca (etiqueta, motivo, movimientos); leído y la estrella los decide el servidor en esa pasada, sin escribir nada. Lo que trae esa ventana y POP no tenía es la primera ventana de siempre: tratado, sin aviso, y lo Normal con la marca de «antes de conectar» que lee «Clasificarlos ahora». Una fila que la ventana no encuentra queda desenlazada: una acción sobre ella responde `stale` o `not-found` sin tocar el servidor, y la importación de correo antiguo no la cuenta como el UID más bajo. El correo que llega entre la actualización y «Pasar a IMAP» no avisa. El espacio `mail.pop` ya no se escribe; su definición queda para poder borrar sus filas. Una versión anterior lee bien un `mail.json` con la cuenta ya en IMAP.
- **Correo, envío:** el mensaje sale por el SMTP de la cuenta, con TLS implícito o STARTTLS y certificado verificado de serie; un servidor que no ofrece STARTTLS falla antes de mandar la contraseña, y un certificado que no se puede verificar también. El remitente es la dirección de la cuenta o uno de sus alias (`aliases` en `mail.json`), nunca otra que pida quien llama: una que no sea suya es `bad-sender`, y si era un alias ofrece la principal. El rechazo del alias se decide por la respuesta del servidor, no por el paso: solo un 5xx con una señal de remitente. En `MAIL FROM`, cualquier 5xx; en `RCPT TO`, un «Sender address rejected» (Postfix) o un 5.1.7, 5.1.8 o 5.7.1; tras `DATA`, solo `5.7.60`, `5.2.252` o `SendAsDenied` (Microsoft 365) o un texto de remitente. Un 4xx, un buzón lleno o un rechazo de contenido no ofrecen la principal. Cuando se cumple, el error lleva el alias en `sender` y la respuesta es `502 alias-refused`: nada salió, y la página ofrece la dirección principal como un clic nuevo. Un resultado `unknown` tras `DATA` no se ofrece como rechazo del alias, porque pudo salir. AUTH PLAIN y, si el servidor no lo conoce (500 o 504), LOGIN; las dos solo después de TLS. Las direcciones y el asunto rechazan saltos de línea antes de escribir una orden; el asunto no pasa de 400 caracteres y se codifica en RFC 2047 si no es ASCII. El cuerpo va en base64 (texto y HTML como `multipart/alternative`); en DATA cada línea que empieza por punto lleva uno más y la última es un punto solo. Cada orden tiene un plazo absoluto (no por línea) y hay topes: 50 destinatarios, 2 MB de mensaje, 256 KB de texto y 512 KB de HTML. Nada se envía sin un `yes` de la puerta de permisos: de serie responde «pide aprobación» y entonces no se escribe ni un byte; `no` lo rechaza. Un fallo se informa con su paso (`smtp: auth`, `smtp: end`…) y no se reintenta. Cada intento deja una línea en la auditoría con la cuenta, el número de destinatarios y el `Message-ID`, nunca el cuerpo ni una dirección; lo enviado se guarda en `mail.sent` (no es `rebuild`), con su texto y su hilo, solo si salió de verdad y con «Guardar una copia de lo que envío»; no es una fila recibida, no avisa ni se clasifica. El `APPEND` a Enviados se hace salvo en Gmail, Outlook.com y Microsoft 365, que ya guardan su propia copia. El `Message-ID` lleva la marca `battuta-` para reconocer lo que envió Battuta; no es una prueba de nada: una copia que vuelva de la cuenta se llama propia solo con un pass alineado del servidor, y una marca copiada de fuera no vale. La contraseña no aparece en un error ni en un registro.
- **Correo, entrar con la cuenta (Microsoft 365 y Outlook.com):** Microsoft ya no deja entrar por IMAP ni SMTP con contraseña, así que estas cuentas entran con OAuth 2.0 y XOAUTH2, con código propio de Battuta (sin SDK de Microsoft ni el de MCP). Battuta no registra una aplicación para todos: la persona registra la suya en Microsoft Entra siguiendo la guía de Ajustes › Correo y pega su id (`client_id`) y, si hace falta, el de su organización (`tenant`; de serie `organizations` para Microsoft 365 y `consumers` para Outlook.com). La cuenta guarda en `mail.json` `oauth: { provider: 'microsoft', clientId, tenant, secretExpiresAt? }` y nunca una contraseña; viaja en la copia, y los tokens se vuelven a pedir. Los servidores son siempre los de Microsoft y no se pueden cambiar (Microsoft 365: `outlook.office365.com:993` TLS, `smtp.office365.com:587` STARTTLS; Outlook.com igual salvo SMTP en `smtp-mail.outlook.com:587`), para que un token nunca vaya a otro servidor. «Entrar con la cuenta» (`POST /api/mail/accounts/:id/sign-in`) abre en otra pestaña `login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize` con PKCE S256, `login_hint` y los alcances delegados `offline_access`, `IMAP.AccessAsUser.All` y `SMTP.Send`; el estado es de un solo uso, vive diez minutos en memoria y lleva la sesión de la página que lo pidió. La vuelta es la única de Battuta, `/api/connectors/callback` (`access: 'callback'`), que reparte por dueño del estado: los conectores y, si no es suyo, el correo (sin cambiar el contrato de la capa de varias personas); fuera del módulo Conectores, para que el correo entre aunque esté apagado; se audita antes del intercambio. En escritorio la dirección que se registra es `http://localhost/api/connectors/callback` (Microsoft ignora el puerto de una vuelta `localhost`, no el de `127.0.0.1`), y Battuta acepta `Host: localhost:<puerto>` solo en esa ruta: ningún DNS de fuera responde por `localhost`, así que no abre el rebinding. Límite conocido: `localhost` puede resolver a `::1` y Battuta solo escucha en `127.0.0.1`; los navegadores suelen probar las dos, pero si uno no lo hace la vuelta no llega y la entrada falla (sin riesgo: sin el verificador PKCE, que no sale de Battuta, nadie puede canjear el código). La página de vuelta enlaza «Volver a Battuta» al origen propio (`http://127.0.0.1:<puerto>` o la dirección pública), nunca a `localhost`. En un servidor la dirección es la pública (`BATTUTA_PUBLIC_URL`), plataforma «Web», y Microsoft exige además el secreto de la aplicación: se pide solo ahí, va al almacén de secretos (`mail.<id>.client-secret`), nunca a `mail.json` ni de vuelta a la página, y con la fecha en que caduca que escribe la persona la cuenta y Correo avisan dos semanas antes. El refresco va al almacén (`mail.<id>.oauth`, troceado si es largo) atado a la aplicación que lo dio; el token de acceso solo vive en memoria; un solo refresco en vuelo por cuenta, que guarda el refresco nuevo si Microsoft lo rota. Un token que el servidor rechaza se pide de nuevo una vez. El refresco solo se borra cuando Microsoft lo da por acabado (`invalid_grant` o `interaction_required`), y entonces la cuenta queda en `needs-action` con `needs-sign-in`, sin reintentos solos; un 429, un 408, un 5xx o `temporarily_unavailable` es `unreachable` y se espera; un `invalid_client` (secreto incorrecto o caducado) es `bad-app` y conserva el refresco, de modo que al pegar un secreto nuevo la cuenta sigue sin volver a entrar. En escritorio la aplicación es un cliente público: un secreto enviado se rechaza. Una negativa de Microsoft da su motivo: `needs-admin` (AADSTS65001, 90094 o 90008: la organización pide la aprobación de un administrador; Ajustes copia el enlace `…/v2.0/adminconsent?client_id=…` para mandárselo, y avisa de que tras aprobar el navegador del administrador acaba en la página de fallo de la vuelta, porque ese estado no es de Battuta, aunque la aprobación queda hecha) o `bad-app` (id desconocido, otra dirección de vuelta, secreto que falta, es incorrecto o caducó, aplicación de una organización pedida como de varias). «Salir de la cuenta» borra los tokens; quitar la cuenta borra también el secreto. Todas las peticiones de cuenta van por `safeOAuthFetch` (`src/core/oauth/fetch.ts`, compartido con los conectores). Ningún token ni secreto va a un fichero, un argumento, un registro, un evento o una respuesta.
- **Correo, respuesta supervisada:** un correo importante se ofrece a la respuesta (`MailService.offerReply`, que llama la clasificación cuando marca un importante o cuando el aviso de uno marcado por las reglas sale); no se ofrece si la marca es `manual`, si su categoría es `auth`/`blocked` o si sus reglas guardadas lo dicen: el remitente sin verificar o bloqueado nunca recibe un borrador automático, tampoco tras `reoffer`. El módulo espera la ráfaga del hilo (`reply.burstSeconds`, 15 s de serie: cada mensaje nuevo del mismo hilo reinicia la espera) y escribe **un** borrador con el modelo que la persona eligió en `reply.model` —nunca el de por defecto, y un gratuito de OpenCode solo si es el que eligió—, por la pregunta corta en su forma de texto (una sesión sellada, sin herramientas ni conectores; el correo entra marcado como de fuera) con `reply.instructions` y el texto del mensaje, recortado a 4.000. Un «gracias» u «ok» sueltos no generan borrador (solo cuenta la parte nueva, antes de lo citado), ni más de `reply.perSenderPerHour` (10) borradores al mismo remitente en una hora, con `reply.maxTokens` como tope diario que comprueban (200.000 de serie; es el mismo `caller: 'mail'` que la clasificación, así que el gasto de las dos cuenta junto). El borrador se guarda en `mail.drafts` (no es `rebuild`: sobrevive a una copia) y en la carpeta Borradores de la cuenta («Correo, borradores en la cuenta»), y la tarjeta lo enseña con **Enviar**, **Lo contesto yo** e **Descartar**: Enviar es la decisión de la persona y pasa por la puerta del buzón (su defecto de envío es `sí`), con `In-Reply-To`/`References` del mensaje y `Reply-To` si lo traía; nada se envía solo. Si llega otro mensaje del hilo, el borrador viejo pasa a `stale`, sale de la carpeta Borradores y no se puede enviar (409), aunque se puede «Lo contesto yo» o «Descartar»; esos dos también lo sacan de la carpeta. Enviar, contestar o ignorar se apuntan en el borrador; los enviados, contestados e ignorados no salen en la lista de la tarjeta. La tarjeta enseña el destinatario guardado y avisa cuando el `Reply-To` es otra dirección que el `From`; `stale` dice que llegó otro mensaje y deja contestar o ignorar, y `unknown` dice que no se sabe si salió y no ofrece enviar ni decidir. El evento `mail-draft`, solo con el id, refresca la tarjeta. Rutas de la tarjeta: `GET /api/mail/drafts` (los borradores abiertos de cualquier origen), `POST /api/mail/drafts/:id/send`, `.../take` e `.../ignore` (solo de un borrador automático: con otro, `409 not-auto`); con el módulo apagado, `module_disabled`. La tarjeta de un borrador que no es automático lleva **Enviar** y **Editar**, sin «Lo contesto yo» ni «Descartar». Los ajustes de respuesta (`reply.model`, `instructions`, `burstSeconds`, `perSenderPerHour`, `maxTokens`, `auto`, `saveSent`) viven en `mail.json` y entran en la copia; se cambian en Ajustes › Correo › Respuestas (`model`, `instructions`, `auto`) y en Ajustes › Avanzado › Topes, gasto y carpetas del correo (los demás), con `POST /api/mail/settings` y `reply`. Con `reply.auto` en `false` (de serie `true`) un importante no recibe borrador automático (`replyState: skipped`).
- **Correo, responder desde la bandeja:** el lector ofrece en cada mensaje **Responder** y **Preparar borrador**, y la tarjeta del borrador automático gana **Editar**; los tres abren la ventana de redactar: no hay un editor aparte dentro del hilo. `GET /api/mail/messages/:id/reply` da el destinatario (el `Reply-To` guardado o el remitente, con el aviso si es otra dirección o dominio), el asunto (`Re:` una vez), la dirección desde la que sale (`from`) y la principal de la cuenta (`accountAddress`). La respuesta sale desde el alias de la cuenta al que llegó el correo: el `deliveredTo` guardado cuando es uno de los alias; si no, el primer alias que aparezca en `to` o `cc`; si no es ninguno, desde la dirección principal. Nunca desde una dirección cualquiera del «para». La ventana y la tarjeta dicen desde cuál, y una elección de la principal después de un rechazo se queda para los reintentos de esa apertura. Gmail acepta el envío y reescribe el `From` a la principal si el alias no está verificado en «Enviar como»; Battuta no puede detectarlo y lo dice en la ayuda del campo. No hay una ruta aparte para mandar una respuesta a mano: la ventana la guarda como borrador y la envía por `POST /api/mail/drafts/:id/send`, con el clic como su decisión. Las filas de `mail.replies` que dejó la página anterior se siguen leyendo —«Respondido» y el aviso de que ya respondiste—, pero nada escribe ahí, y un `sending` que dejó un proceso parado pasa a `unknown` al arrancar. Si el servidor rechaza el alias en `MAIL FROM`, en `RCPT TO` con una respuesta de remitente o tras `DATA` con `5.7.60`, `5.2.252` o `SendAsDenied`, el envío es `502 alias-refused`: nada salió, la clave queda libre, el borrador sigue pendiente, y la pantalla lo dice en palabras llanas y ofrece «Enviar con <principal>», que manda `main: true`; un 4xx, un buzón lleno o un rechazo de contenido no ofrecen ese cambio, ni un `unknown` tras `DATA`, porque pudo salir. `seen` es el mensaje más nuevo del hilo que la persona tenía delante (así se puede responder a uno antiguo): si hay uno más nuevo, `409 newer` salvo con `anyway` («Enviar igual», solo ese clic). Al abrir la ventana, `GET …/reply` dice si ya se envió una respuesta a ese mensaje —un borrador enviado o una respuesta a mano anterior—, y la ventana lo avisa. En la página, un fallo sin respuesta del servidor es «No sabemos si salió», nunca «Reintentar». `POST /api/mail/drafts/:id/send` acepta `{ text?, main?, seen?, anyway? }`: se envía ese texto —o el del borrador— y el borrador lo guarda con `edited` cuando cambia, así que el hash de aprobación es el de lo que sale, dirección incluida. La ventana guarda al abrirse el id del mensaje más nuevo del hilo y lo manda como `seen`; si hay uno más nuevo, `409 newer` y la ventana dice «Llegó otro mensaje al hilo mientras escribías» con «Enviar igualmente», que manda `anyway: true` en ese mismo borrador. La cita es opcional y encendida de serie: la ventana la pone como `blockquote` en el HTML antes de enviar y de ahí sale el texto con líneas «> », así que forma parte de lo aprobado. El texto se limpia de controles (salvo tabuladores y saltos) y de espacios finales (con `trimEnd`, en tiempo lineal); vacío, `400 empty`; más de 200.000 caracteres o de los 256 KiB que admite el cuerpo de un mensaje (un texto en cirílico, griego o CJK llega antes a los bytes), `413 too-long`, y un `too-big` del envío también es 413: nada salió y hay que acortarlo, no reintentar (la cita del editor se recorta a los dos topes). «El más nuevo del hilo» es el de `receivedAt` mayor y, a igualdad, el de `id` mayor, en `newestInThread`, en el orden del hilo y en la página. Los estados son los de la ventana y los de la tarjeta: «Enviando…», «No se pudo enviar» con «Reintentar» solo si no salió nada, y «No sabemos si salió» sin reintento. La ventana se autoguarda con la pieza común (`components/mail/draft-save.ts`) y la misma `key` de la apertura: `POST /api/mail/drafts` con `message` y el texto a los 3 s de la última letra, y `keepalive` al cerrar la pestaña; así la respuesta a medias queda en Borradores con una sola fila. **Enviar** guarda con esa clave y manda con `POST /api/mail/drafts/:id/send` tanto una respuesta nueva como un borrador abierto con `draftId` (el automático o uno de «Borradores»), que guarda con su `id` y nunca con otra clave. La X guarda lo que hay (si hay texto) y cierra; **Descartar** descarta el borrador (`POST /api/mail/drafts/:id/discard`) y cierra. **Responder** otra vez sobre el mismo correo —o **Responder a todos**— trae al frente la ventana que ya está abierta para ese mensaje, con lo escrito, en vez de abrir una segunda con el mismo borrador.
- **Correo, borradores en la cuenta:** todo borrador vive en la carpeta Borradores de la cuenta y en `mail.drafts`, su copia en Battuta (`src/core/mail/drafts.ts`): el de la persona, el automático de un importante y el que llega escrito en otro programa (Gmail, el móvil). Cada fila dice si es un correo nuevo o una respuesta (`kind`), quién lo preparó (`by`: `person`, `auto`, `session`, `flow` o `account`), sus destinatarios (`toAll`, `cc`, `bcc`), sus cabeceras de hilo cuando el mensaje que contesta no está aquí, y dónde está en la cuenta: `sync` (`pending` de camino, `saved` en la carpeta, `local` solo en Battuta, `cleanup` enviado o descartado y por sacar de la carpeta), la carpeta, su `UIDVALIDITY`, su UID y el `Message-ID` de la versión guardada allí (`remoteId`). La vista (`MailDraftView`) lo da como `kind`, `by`, `byName` (qué sesión, o qué rutina y flujo, lo dejó; lo escribe Battuta), `saved` y `elsewhere`. Una sola cola por cuenta (`src/core/mail/account-drafts/`, puerta `index.ts`) hace todo el trabajo con la carpeta, un trabajo detrás de otro, y lee el borrador tal como está al empezar: muchos guardados seguidos son una subida del texto más nuevo. **Guardar** añade una versión nueva (`APPEND` con `\Seen \Draft`, el mismo mensaje que compone el envío con un `Message-ID` nuevo y la Cco que traiga incluida) y luego saca la anterior. Su UID es el de `APPENDUID` (UIDPLUS); sin UIDPLUS, el de la única copia con ese `Message-ID`, buscada justo después. Antes del `APPEND` se apuntan el `Message-ID` y la hora del intento (`intentId`, `intentAt`): un reinicio entre el `APPEND` y apuntar el UID adopta esa copia en vez de añadir otra, solo si hay **una** copia con ese `Message-ID` y fechada desde el intento (con dos minutos de margen por el reloj del servidor); si no, no se adivina. **Sacar** una versión toca solo la que guardó Battuta, y solo lo hace `removeOwnDraft` (`account-drafts/box.ts`), el único sitio que escribe `\Deleted`: el escritor de leído y estrella (`flags.ts`) solo puede escribir `\Seen` y `\Flagged`, así que un fallo suyo nunca marca para borrar un correo de verdad. Primero lo comprueba todo leyendo (`EXAMINE`): una carpeta que no es la de Borradores de la cuenta ni se abre; otra época, un UID que ya no está o con otro `Message-ID` no reciben ninguna orden que escriba. Luego abre la carpeta para escribir y vuelve a comprobar la época. Con UIDPLUS marca `\Deleted` y borra con `UID EXPUNGE` de ese UID; sin UIDPLUS lo mueve a la Papelera; sin `MOVE` ni Papelera solo lo marca `\Deleted`. Un borrador escrito en otro programa que la persona descarta va a la Papelera de la cuenta con `MOVE` aunque haya UIDPLUS; sin `MOVE` o sin Papelera se borra como antes: con UIDPLUS, `\Deleted` y `UID EXPUNGE`; sin UIDPLUS, solo `\Deleted`. Nunca hay un `EXPUNGE` sin UID. Las órdenes se arman con enteros comprobados (`checkedUid`) y los nombres van entre comillas (`quote`). La carpeta es la que el servidor marca `\Drafts` o un nombre conocido (`Drafts`, `Borradores`, `[Gmail]/Drafts`…); sin ninguna, Battuta crea «Drafts» y lo dice una vez (`GET /api/mail/drafts` devuelve `created`), y si el servidor no la deja crear el borrador queda `local`, solo en Battuta, y la vista lo dice. **Enviar** pasa por la puerta del buzón como siempre (el estado `sending` se apunta antes del SMTP); con éxito, el borrador queda `sent` y sale de la carpeta; si sacarlo falla, queda `sent` con `cleanup` y se reintenta al leer la carpeta y al arrancar, sin volver a enviar. Un `sending` o `unknown` que deja un proceso parado nunca se envía solo ni se toca en la carpeta. **Descartar** (`POST /api/mail/drafts/:id/discard`), «Lo contesto yo», «Descartar» y quedar `stale` lo sacan de la carpeta, salvo un automático editado (en Battuta o fuera, `edited`), que al quedar `stale` lo queda solo en Battuta: su versión sigue en la cuenta hasta que la persona lo descarta o lo contesta ella. El recorte de borradores (`trim`, que deja los más nuevos de cada cuenta) no quita filas cuya copia sigue en la cuenta (en la carpeta o de camino), ni las abiertas, las que se envían o las que están en `cleanup`: quitar una con copia la haría volver en la siguiente lectura como escrita en otro programa. **Leer la carpeta** (solo `EXAMINE`, cabeceras y `BODY.PEEK`, sus 200 UID más nuevos) ocurre en segundo plano cada vez que se pide la lista, como mucho cada 30 s por cuenta, y la pone al día: un borrador de otro programa entra como `by: 'account'`, enlazado al mensaje que contesta si está aquí (por su `In-Reply-To`), con un tope de 50 por lectura, sin los de más de 10 MB y sin los marcados `\Deleted`; una versión de un borrador de Battuta editada fuera (su UID ya no está y hay otro con el mismo `Message-ID`) pasa a ser su texto y cuenta como editada (`edited`), salvo que Battuta tenga un texto más nuevo sin subir: entonces se guardan los dos, la otra como borrador aparte, y ninguno se borra; un borrador que ya no está, sin nada nuevo aquí, se envió o se borró fuera (`gone`). Una Cco puesta en Battuta (la de una sesión o un flujo) se envía desde aquí. Un borrador de otro programa con adjuntos o con Cco se lee y se enseña con el aviso «Tiene adjuntos (o Cco): envíalo desde tu programa de correo», sin «Enviar», y no se envía desde aquí (`409 elsewhere`), porque saldría sin ellos; si se cambia en Battuta, la versión nueva de la cuenta conserva su Cco. Uno con adjuntos tampoco se guarda desde aquí (`409 elsewhere`) ni se sube o sustituye nunca, porque la versión nueva los perdería: solo sale de la cuenta con «Descartar». Los demás borradores de otro programa sí se envían. `POST /api/mail/drafts` guarda el de la persona, todavía sin Cco: `{ key | id, message?, account?, to?, cc?, subject?, text }`, con `key` (una apertura del editor: repetida, cambia el mismo borrador) o el `id` de uno abierto; con `message` es una respuesta a ese mensaje (destinatario y asunto como al responder) y con `account` un correo nuevo. El texto puede estar vacío y se sube sin destinatario, como hace Gmail; una dirección que no vale es `400 bad-recipient`. Guardar es el `add` (uno nuevo) o el `change` del buzón; el automático cuenta como de la persona, que lo activó en Ajustes. Nada se envía sin «Enviar». Al primer arranque de esta versión, los borradores automáticos de antes (sin `by`) se leen como automáticos; solo los que siguen pendientes suben a la cuenta, nunca los enviados, ignorados u obsoletos, y un reinicio a mitad retoma sin duplicar.
- **Correo, dejar un borrador:** una sesión, una rutina o un paso de un flujo deja un correo preparado en la carpeta Borradores de una cuenta de la persona, para que ella lo revise y lo envíe, también desde el móvil o desde cualquier otro programa; nunca lo envía. Una sola función, `MailService.leaveDraft` (`src/core/mail/service/agent-drafts.ts`), la usan las dos puertas: la herramienta `mail_draft` de una sesión (`src/core/mail/tools.ts`, igual para todos los asistentes, por la pasarela; del módulo Correo, que al apagarse la quita de la lista y rechaza la llamada de una sesión ya abierta) y la herramienta propia `battuta__dejar_borrador` de los flujos (`src/wiring/flow-tools.ts`), que se usa en un paso `conector` o en las `herramientas` de un paso de IA con los mismos datos. Las dos reciben solo esa función, ya atada a quién llama: nunca el servicio, su remitente (que solo tiene `service/sending.ts`, y una prueba lo comprueba) ni su `Io`. Los datos: `account` (su dirección, su nombre o su id; sin ella, la única cuenta o la del hilo; con varias, la herramienta dice las direcciones para elegir), `to`, `cc` y `bcc` (direcciones sueltas, sin nombre; hasta 50 en total; al menos un `to` o un `cc`, porque «Enviar» no envía uno solo con Cco), `subject`, `text`, y `reply_to` (el id de Battuta o el `Message-ID` de un mensaje recibido): entonces es una respuesta, con «Re:» y el asunto del mensaje, su remitente si no se da `to`, sus cabeceras de hilo y la cuenta del mensaje. Los adjuntos aún no se aceptan: la herramienta los rechaza con su motivo. Todo se comprueba antes de escribir —la cuenta, cada dirección (`mailbox()`, sin saltos de línea ni separadores), el asunto en una línea (`cleanSubject`), el texto, el mensaje contestado, el permiso y el tope—, así que un rechazo no deja ninguna fila. Solo cuentan las cuentas de la persona para la que trabaja quien llama (`for`): la lista para elegir y «si solo hay una» nunca enseñan la de otra, y una cuenta o un mensaje de otra persona se contestan como uno que no existe (`unknown-account`, `not-found`), así que la respuesta no dice si está en el buzón de otra persona. El permiso es el `cambiar` del buzón, con la regla «Dejar un borrador» de los permisos de un buzón (Battuta lo decide dentro, sin tarjeta). Tope: 20 borradores por hora y por cuenta entre sesiones y flujos (`AGENT_DRAFTS_PER_HOUR`), contados en `mail.drafts` por `by` y hora, así que un reinicio no los pone a cero. El borrador se guarda con `by: session` o `flow` y `byName`, que escribe Battuta y nunca quien llama: el título de la sesión (o el nombre de la rutina, si es una vuelta de rutina con IA) o «rutina · flujo», como texto fijo; luego sube a la cuenta por la misma cola que los de la persona («Correo, borradores en la cuenta»), también tras un reinicio. La tarjeta del borrador lo dice: «Lo preparó la sesión «…»» o «Lo preparó la rutina «…»». El texto es un dato: se guarda tal cual y no pasa por ningún modelo. Cada borrador que se deja escribe una línea de auditoría `mail.draft` con la cuenta, cuántos destinatarios y el id del borrador, sin direcciones, asunto ni cuerpo; un rechazo no deja ninguna. La respuesta de la herramienta solo dice que está en Borradores y que no se envió nada, sin asunto, destinatario ni texto. Con el módulo apagado o sin cuentas lo dice y no guarda nada. En un ensayo, de un flujo o de una sesión (`role: 'trial'`), no se deja ningún borrador: la herramienta contesta que en un ensayo no se deja y sigue. Al describirse a un flujo que corre, `battuta__dejar_borrador` dice la decisión real del buzón para esa rutina (`draftDecisionFor`): `no` si no puede dejar ninguno (Correo apagado, sin cuentas o `no` en todas), `ask` si la persona pidió preguntar en alguna, y si no `yes`; la tarjeta de una propuesta y el ensayo, que aún no son una rutina, la describen como `yes`.
- **Tareas:** `#/tasks` (`web/src/screens/TasksScreen.tsx`), de Battuta y no de un asistente: igual con Claude Code, con OpenCode o sin ninguno listo. Arriba, una caja grande que tiene el foco al entrar, salvo en una pantalla táctil; Intro guarda y la deja vacía, con un selector de **Proyecto** al lado. Por defecto, el proyecto filtrado en la tabla o el de `?project=`; si no hay ninguno, la tarea nace sin proyecto, como siempre. Un proyecto elegido al crear ha de ser conocido de la persona y no una carpeta de sistema (`403`), y la API rechaza un `stage` suelto (`400 stage-not-writable`). Lo apuntado cae en **Sin ordenar**. La caja y su selector de proyecto van en una línea (el selector baja debajo si no cabe), con la ayuda en una línea gris. Debajo, una sola fila (`TaskTableTools`): **Buscar** · **Filtros** (`FilterPopover`, la pieza de Entregables y Automatizar, con proyecto, estado, Cuándo y el orden como grupos de opciones; su botón cuenta los filtros puestos, no el orden, y «Quitar filtros» los quita y deja el orden) · «···» de la tabla (**Expandir todas**) · **Tabla · Tablero**; en el tablero, el mismo selector cierra la fila de su filtro Cuándo. La **tabla** es la vista principal y el **tablero** la otra: el selector cambia entre las dos, y la vista, los filtros de la tabla y su orden se guardan en `ui.json` (`tasks`: `view`, `filters` y `order`; cada guardado manda solo el campo que cambia y el servidor lo mezcla con lo guardado, así el `{ tasks: { view } }` de una página anterior sigue valiendo; sin ellos, o con un campo roto, se abre la tabla con ese campo de serie y el resto como estaba). La tabla es la lista con columnas: **Tarea** (con el progreso de una tarea principal y, debajo del título, **Creada por …** cuando la escribió una sesión), **Proyecto**, **Estado** (Por empezar · En marcha · Esperando · En revisión · Hecha), **Asistente** (asistente · modelo), **Cuándo** (Sin ordenar · Hoy · Próximo · Algún día), **Subtareas** (2/5, con su chevron), **Entrega** y las acciones. No hay tamaño, prioridad ni vencimiento. Filtra por estado, proyecto y Cuándo, y ordena por estado (de serie), proyecto, título o última actividad; el orden por título va de la A a la Z en el idioma de la persona, sin distinguir mayúsculas ni acentos, y empata por etapa y última actividad; los tres filtros y el orden se recuerdan por persona en `ui.json` y una recarga abre en la misma vista. Un proyecto guardado aplica si está entre las opciones del desplegable (los proyectos que alguna tarea nombra, o «Sin proyecto» si hay una tarea sin proyecto); si no está —sin tareas abiertas, oculto o ya no registrado— la tabla enseña «todos», sin escribir ese cambio en `ui.json`, así el valor guardado sobrevive a la recarga. Encima de la tabla, los filtros que están puestos se resumen en chips (`FilterChip`): etapa, proyecto, Cuándo y la búsqueda («Búsqueda: …»), cada uno con su ×, y **Quitar todos**. Los grupos de **Filtros** y el campo siguen siendo el formulario; quitar un chip llama al mismo cambio que su selector (y se guarda igual en `ui.json`), y quitar el de la búsqueda vacía el campo sin guardar nada. Al quitar un chip el foco va al chip vecino y, sin chips, al botón **Filtros**. **Quitar todos** quita solo los filtros que tienen chip —un proyecto guardado que el desplegable no ofrece sigue guardado— y deja el foco en **Filtros**; un aviso `aria-live` dice qué se quitó, también al repetir el mismo filtro. En el móvil los chips envuelven y «Quitar todos» mide 44 px, como el resto de controles táctiles. La **búsqueda** de la barra, el pliegue de Hechas/Descartadas y las subtareas desplegadas no se guardan: son de la visita. Al añadir una tarea, abrir el filtro para verla tampoco se guarda. Filtra en vivo las tareas ya cargadas —título, encargo, criterio y entrega, sin mayúsculas ni acentos y con todas sus palabras—, se combina con los tres filtros, y el contador y el estado vacío dicen cuántas quedan; sin resultados, el aviso nombra la búsqueda. Con texto, la página espera 250 ms tras la última tecla y pide al servidor (`GET /api/tasks/search`, con la búsqueda y los filtros que aplican, el mismo proyecto filtrado que enseña la tabla) las hechas y descartadas que no están cargadas —las más antiguas que las `TASKS_DONE_SHOWN` de cada pliegue—, en los mismos campos y con la misma regla; una nueva petición o limpiar el campo aborta la anterior (`AbortController`), y el servidor mantiene una sola búsqueda en curso por persona: si llega otra o se va la petición, la anterior se abandona y da `409 cancelled` si aún tiene respuesta. Una respuesta tardía de un texto o filtro anterior no pisa a la última; un error al buscar no dice nada. Al final de la tabla, un pliegue `N más en hechas y descartadas antiguas` —`N más en hechas antiguas` con Estado = Hecha—, cerrado de serie, dice cuántas coinciden y, abierto, enseña como mucho `TASK_OLD_MATCHES_SHOWN` (50) de las más recientes con las mismas columnas y acciones, y dice cuántas de todas se enseñan; una tarea que ya está cargada no se repite entre las antiguas. El pliegue abierto vive en `taskList` (`openOld`), no en el componente de la tabla: al abrir una tarea antigua y volver de su página sigue abierto y el foco vuelve a su fila. `/` lleva el foco al campo —como los demás atajos de una letra, no hace nada con ellos apagados en Ajustes › Avanzado › Atajos—, Esc lo limpia y devuelve el foco a la tabla, y su botón de limpiar lo vacía sin mover el foco; sin texto no se busca en el servidor, ni en el tablero ni en el panel. La fila y el título abren el panel; no hay casilla en la fila. En la celda de Tarea, una tarea que escribió una sesión —con `create_task`, o una propuesta suya que la persona aceptó— lleva debajo del título «Creada por <sesión>», o «Creada por una sesión» si esa sesión ya no está en la lista; una tarea escrita por la persona, también la que nace de convertir una sesión, no lleva nada. La marca no acorta el título, y el tablero no la lleva. El panel va en la dirección (`#/tasks/<id>`): recargar, un enlace y «Atrás» lo abren, y una tarea que ya no está deja la lista en su sitio. Abrir una tarea es un paso nuevo; cerrarla vuelve atrás si se abrió desde la lista (`history.state` guarda esa entrada) y, si se llegó por un enlace o una recarga, reemplaza la entrada con `#/tasks`; abrir la principal o una subtarea desde el panel reemplaza, un sitio y no un paso por enlace. Las acciones (Marcar hecha/Deshacer, **Programar**, Descartar, Quitar, Parar la sesión y **Copiar enlace**) van en «···» y Programar cambia el Cuándo de la fila; un movimiento de etapa llama a la transición de siempre: la tabla nunca escribe `stage`. **Copiar enlace**, también un botón en la página de la tarea, copia `location.origin + location.pathname + '#/tasks/<id>'` —la dirección completa, con la ruta donde se sirve Battuta— sin abrir ni cambiar nada, avisa «Enlace copiado» y, si el portapapeles no está (sin permiso, o http sin contexto seguro), abre un diálogo con el enlace en un campo de solo lectura, enfocado y seleccionado, y una frase para copiarlo con Cmd+C (Ctrl+C en Windows y Linux); al cerrar, el foco vuelve a donde estaba. El «2/5» con su chevron despliega las subtareas de su fila, indentadas bajo su tarea principal; además, una sola opción del «···» de la tabla dice **Expandir todas** mientras alguna principal visible con subtareas esté plegada y **Contraer todas** cuando todas estén desplegadas, y hace eso de una vez sobre las principales visibles con el filtro y la búsqueda actuales, también las del pliegue de Hechas si está abierto: no toca las que no se ven, conserva el estado de cada una y no se guarda. Un `aria-live` dice cuántas («Subtareas desplegadas: N tareas»), el foco vuelve al «···» y, sin ninguna principal visible con subtareas, la opción se apaga con su motivo (su ayuda, y un aviso al pulsarla). Una principal abierta lleva consigo todas las suyas, hechas o no; una principal hecha lleva las suyas hechas al pliegue. Una subtarea abierta cuya principal está hecha, o a la que un filtro deja sin su principal en pantalla, es una fila propia que la nombra. **Hecha** queda detrás de un pliegue al final de la tabla, **Hechas (n)**, cerrado de serie: su contador es `doneCount` sin filtros y las que coinciden cuando hay filtro o búsqueda; abierto, despliega la misma tabla —columnas, orden y filtros, la búsqueda incluida— con las últimas `TASKS_DONE_SHOWN` (200) cargadas; «Se ven las últimas N de M» dice cuántas de todas se enseñan y «Sin cargar: N hechas más antiguas» cuántas no se cargaron. Con el filtro Estado = Hecha salen directamente en la tabla, sin pliegue. El aviso vacío de la tabla nombra las que hay en Hechas, y las de Descartadas si también las hay. **Descartada** queda detrás de otro pliegue. En el móvil la tabla se desplaza dentro de una región que recibe el foco, sin cortar nada, con controles de 44 px.
  El **tablero** tiene cinco columnas fijas por etapa (Por empezar · En marcha · Esperando · En revisión · Hecha), cada una una lista con su encabezado y su número; **Descartada** queda detrás de un pliegue, no como columna. «Cuándo» (Todas · Sin ordenar · Hoy · Próximo · Algún día) es un filtro sobre las mismas columnas, nunca un grupo de columnas ni otra vista. Cada **tarjeta** tiene el título como único control que la abre: no lleva casilla y el título no marca nada. Sus acciones —Marcar hecha/Deshacer, Pasar a revisión, Aceptar, **Programar** (Sin ordenar · Hoy · Próximo · Algún día), Descartar, Borrar donde la API lo permite, Parar la sesión y **Copiar enlace**— están en «···»; una tarjeta descartada, detrás de su pliegue, ofrece Reabrir y no Borrar. El «2/5» con su chevron es un control aparte del título: despliega las subtareas de una tarea principal y, sin subtareas, no hay chevron. El tablero no escribe `stage`: cada movimiento llama a la acción que ya existe. Las tarjetas de una tarea principal y de sus subtareas conviven en las columnas: la principal enseña su progreso («2/5 subtareas») y cada subtarea es una tarjeta normal con su etapa, sin una segunda máquina de estados. Cada tarea es una fila de `tasks.items` (`text`, `group`, `stage`, `project`, `assistant`, `model`, `brief`, `criteria`, `sessionId`, `originSessionId` (la sesión de la que vino), `createdBySession` (opcional y derivado: lo ponen las lecturas que muestran la tarea, y el evento `created` dice que lo escribió una sesión, también en una propuesta aceptada), `parentId` (la tarea principal de la que es subtarea), `delivery`, `startError`, `history` (si el historial bloquea «Borrar»), más `done`/`doneAt`/`placedAt`); el progreso de una tarea principal (`sliceCount`, `slicesDone`, `isParent`) no se guarda: se lee de sus subtareas en cada lectura, sin contar las descartadas para el progreso pero sin dejar de ser tarea principal. Su historial es una fila de `tasks.events` (`taskId`, `action`, `actor`, `at`, `note`, `bySession` en el `created` cuando el texto lo escribió una sesión, y `change` en un `edited`: el título, el encargo y el criterio que cambió, antes y después, en un JSON de hasta `TASK_EDIT_KEPT_MAX` (40 000) caracteres sumando todos; un campo que no cabe entero en lo que queda no se guarda y se nombra en `cut`, nunca a medias. Lo escribe el almacén, en el mismo lote que la edición, sea de la persona, de `update_task` o de una propuesta aceptada; el historial lleva solo `kept` y `cut` y el texto se lee aparte, al abrirlo, con `GET /api/tasks/:id/events/:eventId` (`404` para otro suceso, otra tarea o uno de antes, que no tiene `change`). Recuperarlo es un `POST /api/tasks/:id` normal con el valor leído como `before`. El tope de 500 sucesos y «Quitar» se lo llevan con su suceso); los dos espacios no son `rebuild` y entran en la copia. El almacén la guarda con su dueño y nadie más la ve. El espacio se abre la primera vez que la pantalla pide la lista.
  **Una sola fuente de etapa:** `stage` manda (Por empezar · En marcha · Esperando · En revisión · Hecha · Descartada); `done` se queda como vista derivada para una página anterior, y una fila vieja sin `stage` se lee Hecha si `done` o Por empezar si no; una sin `parentId` es una tarea normal, sin subtareas. `group` sigue siendo «Cuándo».
  **El panel** es un `OverlayDrawer` sobre la vista y abre en lectura: título, proyecto, Cuándo, etapa, sesión (o «Sesión no disponible»), «Sesión de origen» cuando hay `originSessionId` y es distinto de la sesión que la trabaja —no depende de quién escribió el texto—, encargo y criterio completos, entrega con sus enlaces —lo primero, con **Aceptar** y **Pedir cambios**, si está en revisión (`task-page/TaskReview.tsx`)—, **Avanzado** plegado (`task-page/TaskEngine.tsx`: asistente, modelo con `ModelMenu`, el selector de la casa, «Otro modelo» para escribir la referencia de uno que no salga en él, y dónde trabaja; su subtítulo dice lo que no es de serie) y un solo **Historial**, plegado y entero, con lo que pasó, quién y cuándo en frases (`src/shared/task-history.ts`, las mismas que la exportación). Un modelo guardado que ya no se ofrece se sigue enseñando y no se pierde. El encargo y el criterio se leen como Markdown saneado, el mismo renderizador de la casa, y sus enlaces son pulsables. **Editar** —o pulsar un campo— muestra los formularios; el proyecto, el asistente, el modelo, el encargo y el criterio se cambian en Por empezar, y Cuándo en cualquier etapa abierta. Guardar y Cancelar; el título se edita en el formulario, con su etiqueta y su foco, y un título vacío o demasiado largo se anuncia sin mover el foco del campo. El proyecto de una tarea ya guardada que hoy no está registrado se sigue viendo y editando mientras no se cambie; al empezar solo se rechaza si es una carpeta de sistema o ya no existe. Un formulario solo sale al editar o al pedir el motivo de un cambio. Las acciones van por etapa: **Lanzar sesión** (sin proyecto, un menú pregunta en cuál, Mi Espacio primero y luego los usados hace menos, lo guarda y lanza: `task-page/TaskStart.tsx`), **Pasar a revisión**, **Aceptar**, **Pedir cambios** (con su motivo), **Descartar**, **Reabrir** y **Continuar** si falló el turno. **Copiar enlace** está siempre, en cualquier etapa, como botón de la columna de acciones. **Exportar** y **Exportar a Word** están siempre en «···», también en una tarea descartada: descargan la tarea como Markdown en el idioma de la página (título, etapa, proyecto, encargo, criterio, entrega con cada fichero por su nombre —nunca su ruta—, subtareas con su etapa e historial con fecha en hora local —en el Word, la zona `tz` que manda la página, o UTC con su etiqueta si falta o no es válida—, suceso, quién y nota) con nombre `tarea-<título-corto>-AAAA-MM-DD.md` en español o `task-…` en inglés (`sin-titulo` / `untitled` si no quedan letras), y el mismo documento convertido a Word con `GET /api/tasks/:id/export?to=docx&lang=es|en&tz=<zona IANA>` por el exportador existente, en memoria y sin escribir nada; el título corto va sin acentos ni caracteres que un sistema no admita. En el móvil, con puntero táctil y hasta 899.98 px, la pieza del menú en `tokens.css` da 44 px (`--s-control-touch`) al disparador `.ds-action-trigger` y a cada `.ds-menu-item`, así que vale para todos los menús y no se ajusta desde la pantalla. Escape cierra y devuelve el foco, en el móvil ocupa la pantalla y sus controles miden 44 px. La etapa se dice con texto y `aria-live`. Una tarea personal sin proyecto no lanza sesión: Empezar lo explica. Cuando la tarea tiene sesión, el panel dice **Dónde** como texto, con su etiqueta para el lector: **Carpeta del proyecto** o **Worktree <nombre>**; sin sesión no hay sitio que enseñar. Si la tarea trabajó en un **worktree de Battuta** y los módulos Worktrees y Control de versiones están encendidos, el panel dice **Sin juntar con main** o **Juntado con main** y ofrece **Juntar con main**: es la misma acción del panel Git. `POST /api/tasks/:id/merge` resuelve el worktree desde la tarea (su sesión o el id en el nombre), no desde una ruta del cliente; comprueba que es de Battuta y de un proyecto conocido, llama a la misma función de core que `POST /api/worktrees/merge` —confianza, conflictos, sin forzar— y devuelve la misma forma. Solo la persona; una sesión recibe `403` y no hay tool de sesión. Deja un evento `merged` o `merge-failed` con la persona como actor y el resultado; `merge-failed` también cuando el intento se rechaza antes de tocar git (repositorio sin confianza o sin autor que firme). Completar, aceptar, marcar hecha o descartar no exigen juntar; una tarea Hecha con un worktree sin juntar solo lo dice con texto, sin tarjeta. Si el merge da `push`, sigue el mismo paso de «Subir». Si el worktree ya está juntado, responde `{ ok: true }` sin un intento nuevo ni otro evento.
  **Una tarea principal** (la que ya tiene subtareas) es un contenedor sin sesión: su panel enseña proyecto, encargo y criterio, el progreso «2/5 subtareas» (en su tarjeta y en `aria-live`), sus subtareas y **Añadir subtarea**; no enseña asistente ni Empezar, no tiene revisión final y se cierra a mano con **Marcar hecha**. Su panel ofrece **Coordinar** cuando está abierta y tiene subtareas: `POST /api/tasks/:id/coordinate` abre una **sesión coordinadora** (solo la persona; una sesión recibe `403`; no hay tool nueva) en la carpeta del proyecto, sin worktree, con el asistente y el modelo de la principal o los de siempre, en el modo de permisos por defecto de la persona (el de Ajustes, el mismo con el que la página abre una sesión nueva; si es «Saltarse los permisos» y Ajustes ya no lo permite, arranca en Manual y su chat lo dice, como todo arranque), y con su coordinación encendida por el mismo interruptor por sesión que usa la página (`POST /api/sessions/:id/team`), que es el consentimiento de la persona para esa sesión. Su primer mensaje, en el idioma de la persona, lleva el texto, el encargo, el criterio y la lista de subtareas (id, texto, etapa) en bloques delimitados como datos, y le pide repartir las pendientes como ayudantes con `start_task({ parentSession: true })`, seguir sus entregas, completarlas y, al final, completar la principal o explicar lo que queda; no le da permisos nuevos. Sus ayudantes nacen con su mismo modo. La principal no cambia de etapa ni recibe `sessionId`; deja un evento `coordinated` (persona; nota, el id de la sesión). Mientras esa sesión siga abierta, el servidor devuelve la misma (bajo el cerrojo, por el último evento `coordinated`) y el panel dice **Ver coordinadora**; cerrada, se ofrece otra. Si su coordinación se paró, «Parar la coordinación» manda: la ruta devuelve la misma sesión abierta sin volver a encenderla, el panel dice que su coordinación está parada y la persona lo enciende con el interruptor de la sesión. La ruta no guarda una clave: el evento y el cerrojo deciden; la principal nunca arranca y **Empezar** sigue dando `409 has-children`. Parar o cerrar la coordinadora no bloquea: la persona hace todo desde Tareas, y con su coordinación apagada vale la regla `team-off` que ya existe. Funciona en Oficina (subtareas sin git en la carpeta) y es agnóstico del asistente. Una tarea principal **sin proyecto** admite subtareas: las hereda sin proyecto, se marcan hechas a mano y Empezar pide un proyecto, como en una tarea personal. Si la principal recibe un proyecto, sus subtareas sin sesión lo heredan en el mismo movimiento atómico, cada una con su evento `edited`, estén en Por empezar, Hechas o Descartadas; si alguna tiene sesión, `400 project-inherited`. El panel de una **subtarea** dice de qué tarea principal es y la abre, enseña su proyecto heredado sin selector, y sigue con su asistente, encargo, criterio, Empezar, sesión y revisión como una tarea normal. Añadir una subtarea exige una tarea principal en Por empezar y sin sesión (`409 not-container`), un solo nivel (`400 too-deep`) y como mucho 20 (`409 too-many-children`); una tarea principal con subtareas no se quita (`409 has-children`), se descarta.
  **Empezar** exige proyecto y abre una sola sesión por tarea. Una **tarea normal de primer nivel** trabaja en la carpeta del proyecto. Una **subtarea** o una **tarea de primer nivel delegada a una ayudante** necesita su propio espacio: con git y los módulos Worktrees y Control de versiones encendidos, un **worktree de Battuta** propio (su nombre sale de la tarea y de su id); si no, la **carpeta del proyecto**. Desaparecen `not-a-repo` y `worktrees-off` como error de arranque de una subtarea; dos subtareas sin worktree comparten la carpeta. Una tarea principal no empieza (`409 has-children`): empiezan sus subtareas. Con `parentSession` (`start_task` desde una sesión), la sesión nueva es una **ayudante de la que llama**, no una sesión suelta: responde a ella, sus permisos y preguntas le llegan y cuenta en los frenos de la coordinación (`childrenPerSession`, `openChildren`, `depth`), con el mismo sitio que una subtarea. La ayudante nace con el modo de permisos de la sesión que la crea, no con el modo por defecto de la persona; `start_task` acepta un `permissionMode` (`default`, `acceptEdits`, `plan`, `bypassPermissions`, `auto`) para otro, con el mismo límite que `create_session` (`bypass-limit` si la sesión que la crea no está en «Saltarse los permisos», `bypass-off` si Ajustes no lo permite), y la tarea vuelve a Por empezar con ese código como con los otros frenos. Una sesión de tarea que no es ayudante (sin `parentSession`, o con la coordinación apagada) va en `default` e ignora `permissionMode`. Si la coordinación de la sesión que llama está apagada, arranca igual pero no como ayudante y `start_task` lo dice en una línea; si un freno la rechaza, la tarea vuelve a Por empezar con el código de la coordinación y el evento `start-failed`, sin caer a una sesión normal. La tarea guarda el `sessionId` de la ayudante; la misma `key` no crea una segunda; al reabrir y volver a empezar, se reutiliza el worktree de Battuta de esa tarea si sigue ahí y ninguna sesión abierta trabaja dentro, con la misma subcarpeta del proyecto en un monorepo; si quedó la rama pero no el worktree, el nombre lleva un sufijo por intento. Al completar, la persona cierra la ayudante; la ayudante que completa su propia tarea no se cierra; reabrir la cierra y conserva entrega e historial. La coordinadora a la que responde la sesión de la tarea, mientras su coordinación esté encendida, puede cambiarla, completarla, reabrirla y descartarla aunque la creara la persona —también si la ayudante nació de `create_session` y tomó la tarea con `take_task`—: la sesión de la tarea es ayudante suya en el registro de la coordinación y cuenta como suya para esas acciones; al completar, reabrir o descartar cierra la ayudante como la persona, y `originSessionId` no se sobrescribe (sigue diciendo quién la creó). Con la coordinación parada no puede cerrar una ayudante abierta: `complete`, `discard`, `reopen` y marcar hecha o deshacer se rechazan con `team-off`, y la tool dice que la persona puede hacerlo desde Tareas; editar la fila no cierra nada. Si la ayudante ya está cerrada, se permite, y la persona siempre puede descartar y reabrir. Cada arranque lleva un cerrojo por tarea y una clave de idempotencia (`key`); la sesión se enlaza antes del primer turno con `beforeFirstTurn`. Si el enlace falla, la sesión recién creada —ayudante incluida— se para o se cierra y la tarea vuelve a Por empezar con el error nombrado (`assistant-unavailable`, `bad-folder`, `not-a-repo`, `folder-trust`…), que el panel enseña. La primera vuelta lleva el texto, el encargo y el criterio en bloques delimitados como datos de la persona, con sus delimitadores escapados, en su idioma, y pide `deliver_task`; en una subtarea lleva además el texto, el encargo y el criterio de la tarea principal en `<parent>`, `<parentBrief>` y `<parentCriteria>`. Una tarea principal tiene como mucho `TASK_SLICES_RUNNING_MAX` (3) subtareas en marcha (`409 too-many-running`); las subtareas en marcha de **todas** las tareas principales cuentan en `team.openChildren` (`409 open-children`) y pasan por `AssistantSlots` como cualquier otra sesión. Un arranque que falla después de enlazar vuelve a Por empezar con su error, nunca queda «Sin entregar», también tras un reinicio: la lista relee la sesión y reconcilia. Si ya había entregado, un cierre antes de terminar el turno (`session-closed`), una sesión borrada (`session-removed`) o una que ya no se encuentra (`session-missing`) la dejan **En revisión con su entrega**, nunca en Por empezar, y el panel dice «Sesión no disponible» cuando la sesión ya no está; una tarea sin entrega sigue volviendo a Por empezar con su error. Si el enlace ya no existe, una tarea en revisión o hecha conserva su entrega; si la sesión se borra mientras la tarea está en marcha, vuelve a Por empezar con `session-removed`, y si ya estaba en revisión, conserva la entrega y el historial.
  **Desde una sesión:** el «···» de una sesión de Battuta ofrece **Convertir esta sesión en tarea**, también en una cerrada o archivada y nunca en una rutina. Abre el panel con el nombre de la sesión como título, el último mensaje de la persona como encargo (o su nombre si no hay chat cargado) y el proyecto y el asistente de la sesión, que no se editan ahí. Al guardar, la comprobación y el alta van bajo un cerrojo por `sessionId`: dos clics o dos pestañas hacen una tarea, no dos. Nace en su etapa real: En marcha, Esperando si la sesión pregunta, y si se cerró antes de su primer turno (`lastTurnOk` nulo) vuelve a Por empezar con `session-closed` y sin enlace, nunca «En marcha». Queda enlazada con `sessionId` y `originSessionId`, y su historial dice que empezó así. El `created` no lleva `bySession`: la escribió la persona, así que la tabla no la marca. Ese `started` lleva a la persona como actor, así que una entrega de esa sesión va a revisión, igual que una tarea empezada con **Empezar**. Una sesión tiene una sola tarea mientras está enlazada y también después: Pedir cambios mueve `sessionId` a la sesión nueva pero conserva `originSessionId`, así que convertir otra vez la sesión vieja devuelve la misma tarea. Lo mismo pasa con una tarea que nació de una propuesta y conserva su sesión de origen.
  **La entrega** es `deliver_task` (herramienta MCP de Battuta, con un resumen, los entregables que la sesión mostró con `show_file`, tomados del registro y no de una lista de rutas que escriba el modelo, y `review: true` opcional) o el botón de la persona **Pasar a revisión**; guarda el resumen y los entregables, que el panel abre como enlaces, y deja un evento `delivered`. **No pasa a revisión por sí sola:** la tarea sigue en su etapa (En marcha) con la entrega visible en la tabla y el panel, y no deja tarjeta en Te toca. Pide revisión solo si la persona pulsó **Pasar a revisión**, si la sesión llama a `deliver_task` con `review: true`, o si la tarea la empezó la persona con **Empezar** (el actor del último arranque es la persona); una tarea que tomó o empezó una sesión (`take_task`, `start_task`) no va a revisión, y una vuelta de **Pedir cambios** sí, porque viene de una revisión. Sin un arranque en el historial (una fila antigua o un historial recortado a sus últimos 500 eventos) la entrega va a revisión, como siempre. La tarea sigue la sesión con el evento `session`: `idle` con turno terminado y sin entrega es «Sin entregar», con tarjeta; `dormant` sigue «En marcha» sin tarjeta; `closed` sin entrega es «Sin entregar». Una sesión que pregunta deja la tarea en Esperando, y la pregunta sigue en la tarjeta de la sesión con el nombre de la tarea.
  **Proponer una tarea:** `propose_task` (herramienta MCP de Battuta, para los dos asistentes, nunca para la ejecución de una rutina) deja una propuesta con título, encargo, criterio, un porqué y, si se da, `parentId`: entonces es una subtarea de esa tarea principal, de la que la tarjeta dice el nombre y el proyecto (`parentProject`, el del principal, o ninguno, nunca el de la sesión), y hereda su proyecto y su Cuándo al aceptarse; el principal ha de existir, estar en Por empezar y sin sesión, y admitir una subtarea más (`400 too-deep`, `409 not-container`, `409 too-many-children`). No crea ninguna tarea. La tarjeta sale en Te toca con el nombre de la sesión que la propone, y la persona **Acepta**, **Edita** el título, el encargo y el criterio antes de aceptar, o **Descarta**. Aceptada, la tarea nace en Por empezar con el proyecto y el asistente de la sesión, `originSessionId` y sin `sessionId`: no la empieza. El actor sigue siendo la persona, pero su evento `created` lleva `bySession`: la escribió la sesión, y la tabla la marca. Las propuestas se guardan en `proposals.json` como las de sesión y skill, con un tope de 20 por sesión, y se van con la sesión que las propuso; un reinicio las devuelve.
  **Crear, leer y tomar una tarea desde una sesión:** `create_task` crea la fila directamente, sin propuesta ni tarjeta, con `text`, `brief` y `project` opcionales y `parentId` para una subtarea que hereda el proyecto de la principal. Su evento `created` lleva `bySession`, y su actor es la sesión: la tabla la marca con su nombre. Sin `project`, la tarea nace en el proyecto de la sesión si es un proyecto conocido de la persona y no una carpeta de sistema; si no, la sesión nombra uno. Con otro, ha de ser un proyecto conocido de la persona y no una carpeta de sistema. `list_tasks` lista las tareas visibles —sin proyecto, las de la sesión si cumple esa condición; con otro de la persona, esas— con filtro de etapa, y recorta la respuesta; `get_task` lee una con su encargo, criterio, Cuándo, asistente, modelo, entrega, sesión, padre, subtareas e historial. `take_task` enlaza la sesión a una tarea que nadie trabaja y la pone en En marcha; solo en su proyecto si cumple esa condición, o en una tarea sin proyecto tomando el suyo si también la cumple —si no, no puede tomarla—, y nunca una tarea principal con subtareas. `update_task` edita la fila —título, encargo, criterio, proyecto, Cuándo, asistente, modelo— y mueve la tarea bajo una principal con `parentId`, o la saca con `parentId: null`; un solo nivel, el mismo proyecto, como mucho 20 y solo si la tarea no tiene sesión. Cada campo que cambia puede llevar en `before` el valor que leyó con `get_task` (`null` si no tenía): si la tarea ya no lo tiene, la respuesta es `stale` con el campo y no se escribe nada, la misma regla que la aceptación de una propuesta; solo se comparan los campos que cambia (un `before` de otro campo no cuenta), los permisos se comprueban antes, y sin `before` escribe como siempre, para los clientes del contrato. Su descripción pide `before`, y el `stale` le dice que vuelva a leer la tarea con `get_task` y aplique el cambio sobre lo nuevo; por eso `get_task` enseña también el criterio, el Cuándo, el asistente y el modelo. Una persona que crea una tarea o cambia su proyecto pasa por la misma comprobación de proyecto conocido y nunca una carpeta de sistema (`403`); una tarea vieja con un proyecto hoy no registrado se sigue leyendo y editando mientras no se cambie el proyecto, y al empezar solo se rechaza si es una carpeta de sistema o ya no existe. `start_task` abre una sesión en el proyecto de la tarea, con `assistant`, `model`, `key`, `parentSession` y `permissionMode`; `parentSession` pide una ayudante de la sesión que llama, con los frenos y el «Responde a» de la coordinación y sus mismos permisos o los de `permissionMode` (bypass solo desde una sesión en bypass); `complete_task` la deja Hecha sin revisión, conservando la entrega si la hay; `reopen_task` la devuelve a Por empezar conservando entrega e historial; `discard_task` la aparta con su historial. La persona no necesita ninguna capacidad: aceptar, pedir cambios y quitar para siempre siguen siendo suyos, y `propose_task` se queda para cuando quiere decidir antes.
  **Proponer cambios:** `propose_task_update` propone título (`text`), encargo (`brief`), criterio, proyecto o Cuándo (`group`) de una tarea que la sesión puede ver, con un porqué; no cambia nada. La tarjeta enseña cada campo como diff antes/después, con la tarea nombrada, y la persona **Acepta**, **Edita** los valores propuestos o **Descarta** la propuesta. Respeta los bloqueos de la ficha: encargo, criterio y proyecto solo en Por empezar; título y Cuándo en cualquier etapa abierta (Por empezar, En marcha, Esperando, En revisión). No propone etapa, hecha, asistente, modelo, sesión ni entrega; un campo que no se puede cambiar en esa etapa se rechaza en la herramienta con su motivo. Al aceptar se aplican solo los campos que la propuesta nombra, con el actor de la sesión en `edited`; si la tarea ya no tiene el valor que la sesión vio (`stale`, con el campo) o ya no admite ese cambio en su etapa, no se pisa el cambio de la persona y la propuesta sigue esperando.
  **Proponer retirar una tarea:** `propose_task_removal` propone Borrar o Descartar una tarea, con un porqué, sin tocarla. Borrar solo se propone si `taskRemovable` lo permite y la tarea no tiene historial (ni sesión, entrega, revisión ni subtareas); si no, la propuesta es Descartar, que conserva el historial. La propuesta guarda un snapshot de lo que vio (título, encargo, criterio, proyecto, Cuándo y etapa) y la aceptación es `stale` con el campo si cualquiera cambió; Borrar revalida además `taskRemovable` y el historial. La tarjeta dice el modo, y la persona **Acepta** o **Descarta** la propuesta; aceptada, la tarea se borra (sin historial, como Borrar) o se descarta con `discarded` y el actor de la sesión.
  **Revisión:** Aceptar cierra la tarea y su sesión; **Marcar hecha**, en la tarjeta o en el panel de Tareas, la cierra igual sin aceptar y conserva la entrega (solo cambia el evento del historial: `stage` en vez de `accepted` con el resumen); Pedir cambios va siempre a la misma sesión (un `send` reabre una cerrada o archivada), y solo un envío fallido abre una nueva con el encargo, la entrega anterior y el motivo; antes se comprueba que el `cwd` o el worktree siguen. Al volver a `running` la entrega anterior queda obsoleta para «Sin entregar» (sigue en el mensaje y en el historial). Descartar cierra también la sesión y conserva el historial; reabrir la devuelve a Por empezar con la entrega y el historial, y cierra la sesión anterior; desmarcar una tarea hecha (Deshacer) la devuelve a Por empezar sin `sessionId` ni entrega. «Borrar» solo borra una tarea personal sin sesión, entrega ni subtareas, también si está hecha; una tarea principal con subtareas se descarta. Desde la fila, la tarjeta o la página de la tarea es la misma pieza (`web/src/screens/task-remove.ts`): borra sin confirmar y enseña el aviso «Tarea borrada» con «Deshacer»; desde la página, además la cierra, y un fallo queda escrito en ella sin aviso. Una tarea que otra pestaña ya borró (`404`) se da por borrada, sin nada que deshacer. «Deshacer» la restaura con el mismo id durante unos minutos, con su encargo, criterio, proyecto, asistente y modelo, y deja un evento `restored` con la persona como actor. Si era una subtarea, vuelve bajo su principal con las mismas comprobaciones de «Añadir subtarea» (un nivel, 20 y el proyecto heredado); si la principal ya no está, está cerrada o no admite otra, vuelve como tarea principal y la respuesta lo dice (`detached`), con su aviso en la página.
  **Permisos** (`src/core/tasks/access.ts`, una regla pura `may()`, sin grants): la persona todo; una sesión crea y lee las tareas de la persona; trabaja la tarea que tiene enlazada (`sessionId`) y puede entregar, cambiar, completar, descartar y reabrir esa tarea; la coordinadora a la que responde la sesión de la tarea —el registro de la coordinación lo dice, sin columna—, mientras su coordinación esté encendida, cuenta como dueña para cambiarla, completarla, reabrirla y descartarla, y al hacerlo cierra la ayudante; vale también para una ayudante de `create_session` que tomó la tarea con `take_task`. `originSessionId` no se toca y sigue diciendo quién creó la tarea. Con la coordinación parada, una ayudante abierta no se cierra desde la tarea: `complete`, `discard`, `reopen` y marcar hecha o deshacer dan `team-off` a la sesión; la persona puede siempre, y una ayudante ya cerrada se permite. Toma una tarea sin sesión de su proyecto o sin proyecto; arranca una tarea sin sesión en el proyecto de la tarea o, si no tiene, en el de la sesión; puede cambiar una tarea sin sesión de su proyecto o una que creó ella, también en otro proyecto de la persona. Con la acción propia `add-slice` sobre una principal sin sesión que es suya, de su proyecto o personal sin proyecto, puede añadir una subtarea, proponerla o mover bajo ella una tarea que ya puede cambiar; no puede renombrar, cambiar el encargo o el proyecto de esa principal, ni moverla. Una subtarea toma el proyecto de su principal y, si no tiene, `project-required`. Las tools expuestas son `create_task`, `list_tasks`, `get_task`, `take_task`, `update_task`, `start_task`, `complete_task`, `reopen_task` y `discard_task`. Aceptar, pedir cambios y quitar para siempre son de la persona; proponer sigue su regla (su tarea actual o de origen, o una de su proyecto); una subtarea de una principal usa `add-slice`; otra persona no ve ni toca nada. El proyecto de una sesión lo comprueba el servicio con los proyectos conocidos de la persona, nunca una carpeta de sistema, tampoco la propia de la sesión. El actor pasa a la fachada y el historial dice quién: los cambios aceptados de una propuesta llevan a la sesión que los propuso.
  Rutas: `GET /api/tasks` (abiertas, las últimas hechas, cuántas y las descartadas), `GET /api/tasks/search` (con `q` y opcionalmente `stage`, `project` —`none` sin proyecto— y `when`: las hechas y descartadas no cargadas que coinciden, hasta 50 y su total, solo de la persona), `GET /api/tasks/:id` (con historial, sus subtareas o su tarea principal), `GET /api/tasks/:id/export` (con `to=docx`, `lang=es|en` y `tz` opcional con la zona IANA de la página: la hora del historial sale en esa zona, o en UTC con su etiqueta si falta o no es válida: la tarea como documento Word por el exportador de siempre, sin escribir en disco; `400` si falta o no es docx, `404` sin tarea o sin exportador, `413/415/503` los topes y fallos del conversor), `POST /api/tasks`, `POST /api/tasks/:id` (grupo, hecha, título y los campos del panel, nunca una etapa: un `stage` suelto es `400 stage-not-writable`; con `before`, el valor leído de cada campo que cambia, un campo que cambió entretanto es `409 stale` con el campo en `detail` y no se escribe nada; un `before` solo no es un cambio. El panel manda solo los campos que la persona cambió, con lo que leyó al abrir el formulario —o lo que enseñaba la columna lateral—; ante `stale` relee la tarea, pone los valores nuevos en los campos que no tocó, deja lo escrito en el que sí y lo avisa; si no puede releerla, lo dice y el siguiente Guardar la relee antes de mandar, y solo el campo que dio `stale` pasa a ser lo leído. Un guardado de la columna lateral, con el formulario abierto, mueve solo su campo: lo que la persona escribe en el formulario se queda, y su aviso de `stale` es el de la columna; el modelo escrito en la columna también se queda tras un `stale` y guarda como `before` el que leyó, aunque la tarea cambie en vivo mientras se escribe), `POST /api/tasks/:id/slices` (una subtarea nueva), `POST /api/tasks/from-session` (la sesión, el texto y el encargo; el proyecto y el asistente salen de la sesión), `GET /api/tasks/proposals`, `POST /api/tasks/proposals/:pid/accept` (para crear, con el título, el encargo y el criterio editados; para actualizar, con los valores editados de los campos propuestos; para retirar, sin cuerpo: devuelve `{ removed, task }`, con `task: null` cuando se quitó) y `.../discard`, `.../start`, `.../deliver`, `.../coordinate`, `.../merge`, `.../accept`, `.../changes`, `.../discard`, `.../reopen` y `.../remove`. Los demás campos desconocidos de un cuerpo se ignoran como antes. `POST /api/tasks` con `done: true` crea la tarea ya Hecha: es el verbo que usaba el Deshacer de la página antes de restaurar la fila quitada, y sigue disponible para clientes del contrato; no es una etapa suelta. Una transición que no toca es `409`; una propuesta que ya no encaja, `409 stale` con el campo en `detail`; sin permiso, `403`; sin almacén, `503 store-unavailable`. La lista de abiertas se consulta aparte de las descartadas y de las filas anteriores sin etapa, y el historial se recorta a 500 en cada inserción conservando siempre el último `started`, `taken` o `changes`, y se borra entero con «Borrar». Hasta 1.000 abiertas por persona (`409 too-many`). Cada cambio publica `tasks`.
  **Te toca:** dos tipos de tarjeta de Tareas: «tarea en revisión», que cubre también «sin entregar», y «tarea propuesta», que reúne las tres propuestas —crear, cambiar o retirar— y espera el aceptar, editar o descartar de la persona. La de cambiar enseña la tarea y el diff de cada campo; la de retirar, la tarea y su modo (Borrar o Descartar). Se deduplica por clave y tipo: la tarjeta de la tarea sustituye a la de su turno terminado; sus preguntas y sus turnos cortados siguen siendo tarjetas propias, así que tarea, pregunta y corte pueden convivir como tres claves. Un turno terminado con `lastTurnOk: false` no se pierde: la tarjeta de la tarea y su detalle dicen que el turno falló y ofrecen **Continuar** en la misma sesión, no «Pasar a revisión». En revisión, la ficha (`TaskReviewDetail`) nombra el proyecto por su nombre y ofrece **Aceptar** («La da por hecha y cierra su sesión»), **Pedir cambios** (apagado hasta que se escribe el motivo, con una línea que lo dice) y **Descartar**; «Marcar hecha» llega a lo mismo y se queda en Tareas. Una tarea, una tarjeta de tarea.
  El módulo `tasks` (Oficina) viene encendido en los dos puntos de partida y da también `deliver_task`, `create_task`, `list_tasks`, `get_task`, `take_task`, `update_task`, `start_task`, `complete_task`, `reopen_task`, `discard_task`, `propose_task`, `propose_task_update` y `propose_task_removal`; apagado, no sale en la barra, no responden sus rutas ni las herramientas, y las tareas se quedan.
- **Móvil:** la página se puede abrir en el móvil; Remote Control cuando está disponible.
- **Formas de entrar:** Battuta usa el Claude Code de cada persona tal como esté configurado,
  en escritorio y en servidor: una clave de API, un proveedor compatible o una cuenta. Cada persona
  es responsable de cumplir las condiciones de su plan o de su proveedor. En un servidor la cuenta
  entra desde la terminal de Estado con `claude auth login`, que da un enlace y un código;
  Estado ofrece «Abrir el inicio de sesión de Claude Code» también allí, y la tarjeta de Claude Code de Ajustes › Asistente ofrece «La sesión que ya usa Claude Code» con el comando, qué hace el enlace y el código, e «Abrir el
  inicio de sesión de Claude Code», que abre la terminal de Estado (`#/status/login`) con el comando escrito; sin terminal,
  el comando para copiar. Battuta no te inicia sesión: la orden es la del propio Claude Code, el inicio termina en la página de Anthropic y Battuta nunca lee ni guarda las credenciales. Una suscripción de Claude es de una persona: en un servidor que comparten varias, cada una usa su propia clave o su propio proveedor. Una cuenta ya entrada desde la terminal cuenta como forma en uso también en
  un servidor. Ajustes › Asistente ofrece las formas de entrar siempre en ese orden y
  sin preferencia, y marca solo la que ya está en uso. Un servicio sin clave (Ollama donde corre
  Battuta) se guarda solo si su lista de modelos responde (`verify` en `POST /api/providers`). La
  pantalla de la primera vez ofrece tres formas, ninguna marcada: «Tengo una clave» (Anthropic o un
  proveedor con clave que sirve a Claude Code, nunca uno sin clave, que se queda en Ajustes; la clave
  de Anthropic se prueba con `POST /api/claude-auth/test` antes de guardarla, y la de un proveedor va
  con `verify` en `POST /api/providers`, que lista sus modelos con ella y, si el proveedor tiene su
  propia comprobación de clave (`keyCheck`: una lista pública de modelos acepta cualquier texto), la
  prueba también, antes de guardar nada; `bad-key` o `rejected` no guardan y la pantalla dice por qué.
  Uno ya guardado recibe la clave nueva y se le piden otra vez los modelos; uno que no tiene catálogo
  pide el modelo a mano), «La sesión de Claude Code» (el comando
  con «Copiar» y «Comprobar y empezar», que mira otra vez) y «Probar gratis», donde se puede. En un contenedor (`secretsEnvOnly`),
  «Tengo una clave» dice la variable de la clave de Anthropic y, cuando la variable ya está puesta,
  la toma como forma de entrar (`claudeAuth: key`, como «Usar la clave de la variable» de Ajustes),
  y Ajustes guarda un servicio sin clave sin preguntar, para poder cambiar después su dirección. «Probar» la clave de
  Anthropic llama a su lista de modelos: un 401 o un 403 es `rejected` («Anthropic no acepta esta
  clave»), y otra respuesta, `unreachable`. Claude Code se nombra como el motor con el que funciona Battuta, nunca como parte de ella;
  su copia de respaldo es «la copia instalada junto a Battuta». Los textos de coste no anuncian el
  uso de una suscripción ni enseñan el nombre del plan, que tampoco llega a la página: los dólares
  son una estimación a precio de lista, y un proveedor de cuota fija enseña «cuota fija, sin cargo
  por turno».
- **Modelos, proveedores y permisos:** modelos con su proveedor y favoritos, esfuerzo y ultracode,
  valores por defecto, los cinco modos de permisos y el coste que da el proveedor.
- **Otras Battuta en este equipo**: Estado busca, al abrirse (el resultado vale 30 s; nunca al
  arrancar ni en «Comprobar»), otros Battuta en marcha en el mismo equipo: node ejecutando un
  `src/main.ts` con `start` (o con opciones, o sin orden), en la lista de procesos (`ps -axww` en macOS
  y Linux, PowerShell en Windows, con tiempo máximo), leída palabra a palabra en una sola pasada (una
  línea de más de 4096 caracteres no es un Battuta). El programa ha de ser node: no cuenta lo que solo
  pasa una línea de node (la shell de `npm start`, `caffeinate`, `script`, `ssh`), ni el hijo de un node
  que relanza el mismo `src/main.ts` (`--watch`), ni este mismo; sí el que lanzó a este desde una de sus sesiones y el que este lanzó. De cada uno dice
  desde cuándo está en marcha y, solo si es de esta cuenta del sistema, dónde: la app, la versión que
  descargó o la carpeta de la copia del código (comprobando que su `package.json` es de Battuta; si la carpeta ya no está o no se puede leer, se dice igual, aunque pueda ser otro programa, como uno
  de un contenedor: mejor avisar de más que callar una; con
  una ruta relativa, por la carpeta de trabajo del proceso, en Linux y macOS). De otra cuenta solo dice
  que hay uno (no se puede comprobar su carpeta: podría ser otro programa con un `src/main.ts`; uno de
  esta cuenta cuya carpeta no es de Battuta no cuenta): su línea de órdenes nunca sale de la búsqueda
  (en Windows ni siquiera de PowerShell, que compara ahí mismo la regla y la cuenta con la identidad del
  proceso, dominio incluido), ni
  se guarda ni se registra. Si la lista no se puede leer, dice que no se pudo comprobar, nunca
  «ninguna». En Linux con `hidepid` y en Windows sin permisos de administrador no se ven los de otra
  cuenta. No se busca en el contenedor, con varias personas ni tras una dirección pública. Solo avisa:
  cerrar otro o desactivar su arranque automático queda para más adelante.
- **Comprobar los proveedores:** Estado comprueba cada proveedor al abrirse (el resultado vale 5
  minutos) y con «Comprobar»; también al añadirlo o al guardar su clave o su dirección, y una
  vez por proceso al arrancar (cada proceso atiende a una persona) solo los que están en uso: el del
  modelo por defecto y los de las sesiones abiertas. El que no contesta al arrancar se mira otra vez
  a los 2 minutos. La comprobación la hace el servidor con una llamada gratuita, nunca una que gaste
  tokens: la que valida la clave cuando el proveedor la tiene en su dirección de siempre (OpenRouter
  `/api/v1/key`, DeepSeek `/models`, Kimi `/v1/models`, OpenCode Go `/inference/go/v1/models`) o su
  lista de modelos. La clave va solo al
  origen del propio proveedor y ninguna llamada de Battuta a un proveedor (comprobar, listar
  modelos, «Probar») sigue una redirección: una que redirige lo dice y pide revisar la dirección.
  Una negativa de un proveedor se dice con su estado HTTP y el `error.type` o el mensaje que dio,
  saneados y recortados, nunca con la clave: van al registro y a los avisos de la página y de la
  clasificación cuando es una negativa de la petición. Un 401 o un 403 siguen contando como «falta la
  clave», como antes; su detalle va al registro.
  «Probar» está en la tarjeta de todo proveedor, con el mismo botón y el mismo recorrido; por
  dentro cambia lo que se comprueba: a un proveedor que habla la API de Claude, la llamada real más
  pequeña con su modelo; a uno que solo sirve a OpenCode, esta misma comprobación gratuita, que deja
  al día su estado. Hay un solo «Probar» en marcha por proveedor: un clic mientras otro espera recibe
  esa misma respuesta, y la página no deja pulsar hasta que llega. La tarjeta de un proveedor que solo
  sirve a OpenCode dice en una línea que la dirección y el modelo rápido son de Claude Code.
  Estados: «Funciona», «Responde» (contesta, pero ninguna llamada gratuita prueba la clave; no es un
  aviso), «Clave no válida» (401), «Petición rechazada» (403) y «Sin respuesta» (sin conexión, 5xx o
  una redirección), además de «Falta la clave»; 429 cuenta como clave válida. El motivo sale del
  código de estado, nunca del texto del proveedor. El número de avisos cuenta solo los proveedores
  en uso con la clave rechazada (un 403 solo cuando la llamada valida la clave), o sin respuesta dos
  veces seguidas con al menos un minuto entre ellas. Si ningún proveedor remoto contesta y el equipo
  no tiene red, o dos o más no encuentran su dirección, es la conexión: lo dice y no cuenta. Los
  resultados viven en memoria.
- **Entregables:** lo que producen las sesiones y las rutinas, y «Pedir un cambio».
  Lista y lector con las piezas comunes (`MasterDetail` y `ColumnHead`, como Te toca y Automatizar).
  Al entrar no se abre ninguno: el panel vacío común dice «Elige un entregable para leerlo», sin
  botón (la Guía está en la cabecera de la app); `?doc=<id>` sigue abriendo ese. Si el abierto desaparece (se borra, sale de la
  lista), el móvil vuelve a la lista.
  «Ver lo que ha entregado», en la ficha de cada rutina que no es un flujo (solo con Entregables encendido), abre
  Entregables filtrado por esa rutina (`#/deliverables?routine=<id>`, `GET /api/deliverables?routine=`):
  por su id, nunca por su nombre, y solo en el registro de esa persona. Cada fila guarda el id de la
  rutina al enseñarse, sin deducirlo de la sesión, que caduca. Al arrancar, una fila de antes que aún
  tiene su sesión toma la rutina de ella y la guarda (de un mapa sesión → rutina hecho una vez con la
  lista de sesiones); una cuya sesión ya no está se queda sin rutina y
  no sale en ese filtro. Con el filtro de rutina no se ofrece el de origen (todas sus filas son de una
  rutina). Las recetas tienen el mismo enlace, en su ficha: `#/deliverables?recipe=<name>&recipeLayer=<layer>`,
  por su nombre y su capa (una receta no tiene id propio), y solo con Entregables encendido. Una
  sesión guarda la receta que la lanzó (`recipe: { name, layer }`) cuando sale de Recetas, de una
  rutina que lanza una receta o de una línea `/battuta:` con la que se abre desde la caja; cada fila
  la copia al enseñarse, como el id de la rutina. Una fila de antes no la tiene y no sale en ese
  filtro; una sesión abierta a mano con la línea dentro de un chat ya abierto tampoco, porque no la
  lanzó una receta. Con el filtro de receta, como con el de rutina, no se ofrece el de origen.
  Lo que una sesión enseña con `show_file` queda guardado en una copia (sección 4). La nota de
  inicio de cada sesión le dice que lo que el usuario pueda querer leer o conservar se enseña con
  `show_file`, porque es lo único que se guarda, y que lo temporal va en `.battuta-tmp/`, puede
  desaparecer y nunca en otras carpetas ocultas. «Ver» abre la copia guardada, también cuando el
  original ya no está, en el lector de Entregables (a pantalla completa en el móvil);
  «Descargar» la guarda con el nombre que le dio la sesión. Los filtros van en una línea: pestañas
  de origen (Todos · Sesiones · Rutinas) y «Filtros (n)», un popover (hoja inferior por debajo de
  900 px) con el tipo, elección única («Documentos», todo lo que no es una imagen, o «Imágenes»), y
  los proyectos, en casillas, solo los que tienen entregables y con buscador si hay más de 8. Debajo,
  solo con filtros puestos, una etiqueta quitable por filtro; los proyectos van en una, que se agrupa
  con más de dos (`Acme, Beta +2`). Todo vive en la dirección
  (`#/deliverables?project=<id>&project=<id>&kind=document&origin=session`): los proyectos por id, y
  uno que ya no existe se ignora. `GET /api/deliverables` acepta `project` repetido (hasta 50; más es
  400), cada ruta comparada exacta; uno solo funciona como antes y uno desconocido no encuentra nada.
  `q` (1 a 200 caracteres) deja los que tienen todas sus palabras en el nombre, sin mayúsculas ni
  acentos, contando y paginando ya filtrado: es el campo «Buscar en Entregables» de la columna.
  `id` devuelve solo esa fila, para un enlace a un documento que no está en la página cargada.
  «Mostrar en el Finder» («en el Explorador» en
  Windows) solo aparece cuando el navegador está en la misma máquina que Battuta, con la comprobación
  de «Abrir», y nunca en el contenedor ni detrás de una dirección pública; lanza sin shell
  `open -R` en el Mac, `explorer /select,"ruta"` en Windows (la ruta entre comillas y pasada tal
  cual, porque explorer lee su propia línea de órdenes: un espacio o una coma la partirían) y, en
  Linux, el FileManager1 de D-Bus o, si no está, la carpeta. Una fila sin copia dice por qué
  («No guardado: parece un secreto», «No guardado: demasiado grande»). «Entregados» llega de 100
  en 100, con «Mostrar más» (el panel de un proyecto, que no pagina, recibe todas sus filas); «Borrar» lleva la copia a la papelera, con «Deshacer».
  Lo nuevo y lo apartado (sección 4) llevan una marca discreta, en palabras: «Nuevo» (también
  lo visto en el chat) y «Para luego». «Nuevo» solo se apaga con un gesto: abrirlo o descargarlo
  desde cualquier sitio (Entregables, Te toca, el panel de un proyecto o del contexto, la tarjeta
  del chat, también al ampliar su imagen), «Listo». Un fichero que llega mientras su
  chat está en pantalla (la misma señal que un turno visto acabar: el chat delante, la página
  visible y la persona ya ha tocado la página) sale de Te toca pero sigue «Nuevo» aquí; solo cuenta
  lo que llega en directo, nunca lo que se reenvía al reconectar ni el historial de un chat.
- **El lector de un documento** (`DeliverableReader`: Entregables, la pestaña de documento de una
  sesión y el resumen del proyecto): el documento va en una hoja
  (`PaperSheet`) sobre la mesa (`--s-desk`), con el texto renderizado en la letra de lectura del skin;
  el código y el texto plano editables van a sangre, sin hoja. En el móvil la hoja va a sangre y sin
  sombra; en oscuro, la sombra pasa a borde. Encima, una sola barra (`role="toolbar"`, una fila):
  - **El nombre** (`h2`, cortado con «…», entero al pasar el ratón) y, en pequeño, el proyecto, la
    versión («v2», contada desde la primera), el origen con enlace a la sesión o la rutina, cuándo se
    actualizó y con quién está agrupado. «Solo lectura», en una copia guardada, es una etiqueta con
    su motivo en el tooltip, no una franja.
  - **Iconos** (`IconButton`, con nombre accesible y tooltip): Descargar, Imprimir, Abrir el
    original y Ampliar, los que tenga ese documento.
  - **«Pedir un cambio»**, también en icono, que abre la caja debajo; en Entregables y en el resumen
    del proyecto, también «Abrir chat» en icono, solo si la sesión sigue viva. «Pedir un cambio» sigue la regla de la IA del sistema de diseño: todo lo que lanza una
    sesión o pide algo a la IA va en el color de acento del estilo y con ✦ (`ai` en `Button`,
    `IconButton` y los elementos de `ActionMenu`): «Nueva sesión» (el botón y el «+»), «Crear»,
    «Pedir un cambio», «Nueva receta», «Nueva rutina», «Nueva skill» y la Guía. En el móvil (sin tooltips al
    tacto) las dos acciones van las primeras en «···», con su nombre.
  - **Un solo «···»** con el resto, en grupos separados: los iconos que no caben, descargar como Word
    o Excel, cambiar de vista («Ver como texto» o el documento), «Abrir en su aplicación» y «Mostrar
    en el Finder» («en el Explorador» en Windows, «en la carpeta» en Linux), «Separar» y
    «Versiones (N)», y «Borrar», el último y en rojo.

  Ficheros, dentro del lector, no pinta su propia barra: le pasa sus acciones (modo embebido). Si la
  barra no cabe, los iconos pasan a «···» en este orden: Abrir el original, Imprimir, Ampliar y
  Descargar. «Ampliar» agranda el lector entero con su misma barra, sobre la página y bajo la
  cabecera; el mismo icono pasa a «Reducir» («Esc para volver» en su tooltip), no sale nunca de la
  barra, el foco se queda dentro y Esc vuelve. Lo que avisa (el original cambió, ya no está) va en
  una línea bajo la barra.

  Ficheros, fuera del lector, lee con la misma barra (`DocumentBar`, una sola pieza para ver
  documentos en toda la app): el nombre del fichero y, en su línea, su carpeta y la codificación si
  no es UTF-8; en iconos, «Cambios» (conmutado, con git y cambios; en «···» dice «Fichero» para
  volver), Descargar, Imprimir y Ampliar, que pasan a «···» en este orden si no caben: Imprimir,
  Ampliar, Descargar y Cambios. «Guardar» se queda siempre, solo en el editor o al juntar. En «···»,
  las vistas («Ver como texto», el documento, la imagen, el libro o el archivo), descargar como Word
  o Excel, «Abrir en su aplicación», Historial, «Reemplazar…», «Renombrar» y, aparte, «Borrar».
  Ampliado, el mismo icono pasa a «Reducir», que sigue funcionando sin conexión.
- **Descargar como Word y Excel:** las sesiones escriben documentos en Markdown y tablas en CSV;
  Battuta los convierte con escritores propios (XML dentro de un zip, `src/system/export/`), sin
  dependencias ni programas del equipo, en el servidor, así que funciona igual en escritorio, en el
  contenedor y desde el móvil. Un `.md` o `.markdown` se descarga como Word; un `.csv` o `.tsv`,
  como Excel. Está en el menú ⋯ y en la barra del visor de Ficheros mientras se lee el fichero, y en
  cada fila de Entregables (`GET
  /api/panel/:kind/:id/fs/export?path=&to=docx|xlsx`, también en el ámbito de solo lectura de las
  copias). El fichero y sus imágenes se leen con las comprobaciones de Ficheros (nada fuera de la
  carpeta, ni a través de un enlace que salga de ella, nunca `.git` ni un sitio prohibido); la
  conversión se hace en memoria, en un worker, y se descarga: no escribe nada en disco.
  - **Word:** títulos con los estilos propios de Word (`heading 1` a `heading 6`, con su nivel de
    esquema), para que el panel de navegación, un índice y los lectores de pantalla vean títulos
    de verdad; negrita, cursiva, tachado y código; listas de Word (con viñetas, numeradas, que
    empiezan donde diga el Markdown, anidadas y de tareas); tablas con la fila de cabecera repetida
    en cada página; citas, separadores y bloques de código en letra fija; imágenes PNG, JPEG y GIF
    de la carpeta, incrustadas a su tamaño o más pequeñas para caber en la página. El primer título
    es el título del documento en sus propiedades. Página A4 con márgenes de 2,5 cm. Lo que no se
    garantiza queda como texto: el HTML se ve tal cual y nunca se interpreta (los comentarios se
    quitan), los diagramas Mermaid y las fórmulas quedan como su código. Los enlaces solo se
    conservan a http, https y mailto, pasados por el analizador de URL (los espacios se
    codifican); cualquier otro, o uno que no se analiza, queda como su texto. Una lista numerada
    empieza como mucho en 32 767, el máximo de Word.
  - **Excel:** cada valor del CSV como lo leería una persona: números como números, fechas ISO
    como fechas y porcentajes como porcentajes. El separador se reconoce solo (coma, punto y
    coma, tabulador o barra) o lo dice una primera línea `sep=;`, que no es una fila. La coma es
    decimal solo con punto y coma (`12,5` y `1.234,5`); con coma, tabulador o barra un número
    nunca lleva coma, así que `1,234` queda como texto en vez de leerse como un número equivocado.
    Se quedan como texto los ceros a la izquierda (códigos postales), más de 15 cifras (un IBAN,
    una tarjeta), un `+` delante (un teléfono), los exponentes (`1E5`, que suele ser un código) y
    lo que podría leerse de dos maneras (`1.234` con punto y coma). Un texto que empieza por `=`,
    `+`, `-` o `@` es siempre texto: un libro que escribe Battuta desde un CSV nunca lleva una
    fórmula; y un texto con la forma de un escape de Excel (`_x0041_`) se escapa para verse tal
    cual. La primera fila, si es de texto, va en negrita y se queda fija al desplazarse.
  - **Sin macros:** `.docx` y `.xlsx` normales (nunca `docm` ni `xlsm`); las únicas direcciones
    fuera del fichero son los enlaces del texto. Las propiedades no llevan autor ni equipo, solo
    el título y la hora.
  - **Topes:** Markdown hasta 5 MB y CSV hasta 20 MB; hasta 1 048 576 filas y 16 384 columnas por
    hoja (los de Excel) y 2 millones de celdas; 100 000 bloques y 200 000 celdas de tabla por
    documento; 200 imágenes, de hasta 10 MB cada una y 40 MB entre todas; 50 MB de salida (lo que
    Entregables guarda de un fichero). Lo que pasa de un tope se rechaza con su motivo, nunca se
    corta en silencio. Cada conversión tiene 30 s y 512 MB en su worker, que se para al pasarse;
    esperan como mucho cuatro a la vez (si no, «hay otras conversiones en marcha»).
  - **Avisos:** lo que la conversión deja fuera lo dice la página al descargar, en la cabecera
    `x-battuta-export-notes`: imágenes que no están en la carpeta, de internet (no se descargan) o
    en otro formato, que quedan como su texto, y celdas recortadas al máximo de Excel (32 767
    caracteres).
- **Imprimir y guardar como PDF:** «Imprimir» en el visor de Ficheros (y en el lector de Entregables,
  que es el mismo) mientras se lee un Markdown, un Word, ODT o RTF, un CSV o TSV como
  tabla o un `.txt`; nunca en el código fuente, ni en un correo, una página HTML, tarjetas, árboles,
  hojas o presentaciones (los correos y el HTML se enseñan en un marco aislado del resto de la
  página). En la barra del visor y en el menú ⋯; en el móvil, solo en el menú. Abre el diálogo de
  impresión del navegador, desde el que se imprime o se elige «Guardar como PDF»: no hay
  dependencias ni rutas nuevas, y nada sale del navegador (`web/src/print.ts`).
  - **El documento solo:** se pinta en un contenedor propio al final de la página y la hoja de
    impresión (`web/styles/print.css`, `html.printing`) esconde todo lo demás; en pantalla ese
    contenedor nunca se ve. Siempre negro sobre blanco, sea cual sea el tema; los diagramas se
    vuelven a dibujar en claro. Márgenes, letra con serifa, títulos que no se quedan al pie,
    tablas con la cabecera repetida en cada página y filas sin partir, enlaces con su dirección e
    imágenes al ancho. Sin cabecera propia: mientras se imprime, el título de la pestaña es el
    nombre del fichero sin su extensión, que el navegador propone como nombre del PDF.
  - **Entero, no lo que está a la vista:** una tabla, todas sus filas hasta 10 000; un Word, todos
    sus bloques; un `.txt`, hasta 20 000 líneas y tal como se ve, con lo que aún no se ha guardado.
    Pasado un tope (filas, líneas, las 100 columnas de una tabla) se avisa en una línea al final
    del papel, y el de filas y líneas también antes de abrir el diálogo; un documento que el lector
    recortó lo dice como en pantalla. El diálogo espera a las imágenes (las de un Markdown que aún
    se leen de su carpeta y las de un Word que aún se descomprimen), como mucho 5 s; mientras se
    prepara, otra pulsación no hace nada.
  - **Al cerrar el diálogo** (`afterprint`) la página queda como estaba: sin el contenedor, con
    su título de siempre (calculado otra vez) y el foco en el botón. Safari de iOS vuelve de
    `print()` con el diálogo aún abierto, así que no se limpia al volver; si `afterprint` no llega,
    limpia el primer toque o tecla en la página (sin mover el foco), y una impresión nueva limpia
    la anterior.
- **Entregar ya convertido (`export_file`):** la herramienta de Battuta con la que una sesión, una
  receta o una rutina de IA entrega un Word o un Excel sin nada instalado; la nota de inicio
  de cada sesión se la presenta junto a `show_file`. Convierte un `.md` (a Word) o un `.csv`
  o `.tsv` (a Excel) de la carpeta de la sesión o de su proyecto, con las mismas comprobaciones,
  topes y avisos que «Descargar como…» (`source`), o escribe un Excel con varias pestañas a partir
  de lo que recibe (`sheets`: el nombre de cada pestaña y sus filas). Escribe el fichero en la
  carpeta de la sesión y lo entrega como `show_file`: la misma tarjeta en el chat y la misma copia
  en Entregables, en la carpeta de datos de la persona (`Paths`). Pertenece a Núcleo.
  - **Qué escribe sin preguntar:** solo ficheros nuevos y solo dentro de la carpeta de la sesión
    (la del worktree, si trabaja en uno). La extensión del nombre es la del formato (`.docx` o
    `.xlsx`), nunca otra (`.sh`, `.env`…); ninguna parte del camino puede ser un nombre que
    Windows reserva (`CON`, `NUL`, `CONIN$`, `COM1`…), llevar `< > : " | ? *` o un carácter de control,
    acabar en punto o espacio, ni el nombre empezar por punto. Las comprobaciones de Ficheros
    valen para el fichero y para su carpeta: nada a través de un enlace que salga de la carpeta de
    la sesión (también uno que esté en una carpeta intermedia; un enlace en el propio nombre no se
    sigue, apunte a donde apunte), nunca en `.git` ni en un sitio
    prohibido. Se escribe aparte y se mueve a su sitio sin reemplazar nada: un fichero que aparece
    entretanto no se pisa. En el modo plan no escribe nada.
  - **`replace: true`:** solo vuelve a escribir sobre un fichero que hizo la propia herramienta y
    que sigue exactamente como lo dejó. Battuta lleva la lista en `exported-files.json`, en la
    carpeta de datos de la persona (dónde y el SHA-256 de lo escrito; los 5000 más recientes), y
    lo vuelve a comprobar justo antes de reemplazar (la persona pudo guardar un cambio mientras se
    convertía). La versión anterior va antes a la papelera de Battuta, con «Restaurar»; si después
    no se puede escribir, la respuesta lo dice. Un fichero que no está en
    esa lista, o que alguien cambió después, no se reemplaza nunca: la herramienta lo rechaza y la
    sesión elige otro nombre o se lo pregunta a la persona.
  - **Pestañas:** hasta 50 por libro, cada una con su nombre (dos que se llaman igual, sin
    distinguir mayúsculas, se rechazan), y 50 000 celdas por llamada: una llamada a las
    herramientas de Battuta lleva como mucho 1 MB y con valores corrientes caben unas 80 000. Con
    más, la herramienta lo dice y la sesión escribe un CSV y lo convierte con `source`. Un texto más
    largo que una celda de Excel se recorta y se avisa, como desde un CSV. Cada celda es lo que se da: un número es un número, un texto es texto
    siempre (aunque empiece por `=`), `true` y `false`, vacía, `{ "date": "AAAA-MM-DD" }` (con
    hora si se quiere) o `{ "formula": "…" }`. La primera fila es cabecera si lo dice `header` o,
    sin decirlo, si es de texto sobre más filas.
  - **Fórmulas:** se leen con un analizador, nunca con patrones, y solo pasa lo que cabe en él:
    números, textos, `TRUE` y `FALSE`, celdas y rangos de este libro (también de otra pestaña por
    su nombre, con cualquier letra y sin comillas si no hacen falta, como `Año!A1`, y columnas o
    filas enteras), los operadores de Excel, paréntesis y una lista
    cerrada de funciones corrientes (SUM, AVERAGE, COUNTIF, SUMIF, IF, IFERROR, ROUND, VLOOKUP,
    INDEX, MATCH, TODAY, DATE, TEXT…). Se rechaza con su motivo lo que busca, ejecuta o mira fuera
    (HYPERLINK, WEBSERVICE, INDIRECT, OFFSET, CALL, INFO, CELL…), otros libros (`[libro.xlsx]`),
    DDE (`cmd|'…'!A0`), nombres definidos, matrices, `@`, las funciones nuevas que necesitan
    prefijo (XLOOKUP, IFS…) y `;` entre argumentos; con una sola fórmula rechazada no se escribe
    nada y la sesión sabe en qué celda. Lo que se escribe es la fórmula construida de nuevo a
    partir de lo analizado, con el nombre de cada pestaña siempre entre comillas (también los que
    Excel leería como referencia, como `R1C1`). Battuta no inventa su valor: la celda va sin valor guardado y el libro
    pide recalcularse al abrirlo (`fullCalcOnLoad`); el visor de Battuta enseña la fórmula.
- **Páginas (`create_page`):** la herramienta de Battuta con la que una sesión, del asistente que
  sea, hace una página: una receta (una plantilla y lo que dibuja) y sus datos, en un fichero
  `.page.json` (`battuta_page: 1`, `recipe`, `data`). La escribe en la carpeta de la sesión y la
  entrega como `show_file`: la tarjeta del chat y la copia en Entregables, con sus versiones. En la
  lista y en el lector una página se llama por su título (es la línea con que se entrega), con el
  icono de un gráfico; el nombre del fichero queda en el detalle. Es el módulo **Páginas**
  (`pages`, en Oficina), la base de las aplicaciones sobre páginas (hoy, Paneles): no tiene
  interruptor y está encendido cuando lo está una aplicación que lo necesita; necesita Entregables.
  Apagado, no está la herramienta ni su nota de inicio, ni la caja (`/page-frame`) ni la puesta al
  día, una página se abre como su fichero, y las hechas se quedan donde están. El código vive en `src/core/pages/` (su
  puerta, `index.ts`), lo común de la receta en `src/shared/pages/` (lo usa también la caja) y el
  motor de la caja en `web/src/page-engine/`.
  - **Cada plantilla en su carpeta:** `src/shared/pages/templates/<nombre>/` con su receta y su
    validación, lo que calcula y sus textos para las sesiones (una línea y su vocabulario entero), y
    `web/src/page-engine/templates/<nombre>/` con lo que dibuja solo ella. Cada lista
    (`templates/index.ts`, en los dos sitios) registra una de Battuta con una línea; las de una
    aplicación instalada, al cargarla. La plantilla dice qué datos
    del proyecto lee (`source: 'sources'`, las fuentes de su receta) o si los trae la receta, los
    campos propios de una pestaña (`tabFields`) y a qué aplicación pertenece (`app`, hoy
    `dashboards`): una página se lista donde dice su plantilla, nunca por el nombre de la plantilla.
  - **La descripción, ligera:** la de `create_page` solo nombra cada plantilla con una línea. El
    vocabulario entero de una se pide con `create_page { guide: "panel" }`, que no escribe nada
    (también en el modo plan). Igual para todos los asistentes.
  - **Qué escribe:** `path` y `recipe` (sin `caption`: el título es su nombre); lo mismo que `export_file`: solo un fichero nuevo terminado en `.page.json`
    dentro de la carpeta de la sesión, o `replace: true` sobre uno que hizo la propia herramienta y
    sigue como lo dejó (la misma lista, `exported-files.json`); nada en el modo plan. Una plantilla
    que no existe o una hoja que no se puede leer no escriben nada; un error de la receta sí: la
    respuesta dice cada problema con su sitio (`tabs[1].blocks[3].column («Por zona»): …`) y la
    página lo dibuja allí, en rojo.
  - **Cambiar una página que ya existe, desde cualquier sesión:** `create_page { open: "<título,
    fichero o id>" }` la busca entre las páginas entregadas de esa persona (nunca las de otra; la
    versión más nueva de cada una, con los ids de las anteriores): por id, por fichero, por el título
    entero y por una parte de él, sin mayúsculas ni tildes. Con una, responde su sitio, su receta y la
    guía de su plantilla, sin escribir nada (también en el modo plan); con varias, las lista con su
    proyecto para que la sesión pregunte cuál; con ninguna, lo dice. Después `create_page { page:
    "<id>", recipe, replace: true }` la escribe donde vive (la sesión no tiene que estar en su
    carpeta), con su hoja leída desde allí, y la entrega otra vez: una versión nueva del mismo
    documento en Entregables y en Paneles, nunca uno nuevo. Solo sobre un fichero que Battuta
    escribió tal como está (la misma lista, `exported-files.json`): si alguien lo cambió a mano, no
    escribe y lo dice, para que la sesión pregunte antes de seguir.
  - **La validación, por plantilla:** primero lo común (`template`, `title`, `subtitle`, `tabs`, y
    en una pestaña `blocks` o una `page` entera de otra plantilla, dos niveles como mucho), después
    lo de su plantilla. Ninguna parte común supone que la página trae una hoja: una plantilla que
    trae sus datos dentro de la receta (la ficha de una persona, la mesa de un caso) entra sin
    cambiar el formato.
  - **Cada plantilla es de una aplicación:** la de Battuta (`BUILT_IN_PAGE_APPS`: `dashboards`), un
    módulo que necesita Páginas, y cada aplicación instalada que trae las suyas, por su id
    («Aplicaciones»; la lista se llena al cargarla, en el servidor, en la página y en la caja).
    `create_page` solo nombra en su descripción, guía y escribe las plantillas de las aplicaciones
    encendidas: con una apagada, las suyas no existen para las sesiones. Lo
    mira en cada llamada, y una receta que se escribe otra vez con `{ page, replace }` se comprueba
    con esas plantillas, no con todas. Una página ya guardada de una aplicación apagada se sigue
    dibujando para la persona.
  - **Una página que guarda lo de un proyecto se queda en él** (`ownProject` en su plantilla: la de
    una aplicación que guarda lo que sabe uno de sus proyectos): `create_page { open }`, `{ page, replace }` y
    la lista de títulos que se dice cuando no encuentra ninguna solo la ven desde una sesión de su
    propio proyecto (que cumple sus límites) y con su aplicación encendida. Desde
    cualquier otra sesión es como si no existiera, también su título. `battuta page-refresh` no la
    lista nunca.
  - **La plantilla `panel`:** una o varias fuentes (`sources`, hasta 8), cada una con su `id`, su
    tipo (`kind: "file"`: un fichero del proyecto, `.xlsx`, `.xlsm`, `.csv`, `.tsv` o `.json`, leído
    con las reglas de `show_file` y los lectores propios de Battuta; hasta 20 MB y 50.000 filas por
    fuente), su nombre (`label`, `system`), la frase que la persona lee de lo que hace (`says`), su
    columna de fecha, la zona en que cuenta sus días (`time_zone`; Search Console cuenta en la del
    Pacífico) y sus importes (`units`: moneda, si llevan IVA y a qué tipo). Un JSON se pasa a filas
    con `rows`: el camino a su lista y, por columna, su camino, su tipo y su lectura (fechas `iso`,
    `yyyymmdd`, `yyyymm`, `unix`, `unix_ms`, `dmy`; números con coma decimal); nada se evalúa, solo
    caminos y lectores fijos (`src/core/pages/sources/rows.ts`, el mismo para todas las fuentes). La
    primera fila de una hoja nombra las columnas y cada una toma el tipo que comparten todos sus
    valores (fecha, número o texto). Una fecha escrita `17/10/2026`, `17-10-2026` o `17/10/26` es
    fecha (`src/shared/pages/sources/typed.ts`): un día por encima de 12 dice el orden; una columna en
    la que ninguno lo dice se lee día/mes si Battuta está en español o la zona de la fuente (la de la
    página, o la de este equipo) es europea, y mes/día si no, y la línea de la fuente lo dice («Fechas
    de «fecha» leídas como día/mes»). Una página de una hoja de antes (`source` y `date`, `data.sheet`)
    se lee como una sola fuente y se sigue escribiendo con el formato 1; una de fuentes es el formato 2
    (`data.sources`), que una Battuta anterior abre diciendo que es más nuevo. Cada pestaña puede leer
    una fuente (`source`) y llevar una cifra junto a su nombre (`count`); el Resumen cruza fuentes.
    - **Fuente de conector** (`kind: "connector"`, `src/core/pages/sources/connector.ts`): una
      herramienta de un conector de la persona encendido en el proyecto de la página (`call`:
      `connector`, `tool`, `arguments`), que Battuta llama sola, sin sesión ni IA, por la misma puerta
      que el paso de un flujo (`wiring/flow-tools.ts`): solo una herramienta que solo lee (lo dice su conector, o la persona la
      marcó «Solo lectura»), el «no» de
      la persona para esa herramienta manda siempre, y su respuesta es contenido de fuera, que `rows`
      pasa a filas. Sus argumentos nunca llevan una clave (`key-argument`: un nombre que parece una,
      con `looksLikeKeyName`; el conector guarda las suyas) y pueden llevar fechas que se rellenan al
      leer, en la zona de la página: `{{today}}`, `{{month_start}}`, `{{year_start}}`, movidas
      (`{{today-90d}}`, `{{today-1m}}`, `{{year_start-1y}}`) y escritas `|iso`, `|yyyymmdd` o `|unix`
      (`bad-placeholder` para otra). Una fuente que llama fuera necesita `label` y `says`: sin ellos,
      `create_page` no la lee. Espera 30 s; se leen hasta cuatro a la vez, después de los ficheros.
      Una respuesta sin filas no es un fallo: es «sin datos en este periodo», y su pestaña lo dice en
      gris. Cuenta como sin filas una lista vacía, y, si la fuente ya se leyó antes, una lista cuya clave
      falta en un objeto que sí llega (Google Analytics quita `rows` sin datos), salvo que ese objeto
      lleve `error` o `errors`. La primera vez, una lista que falta sigue siendo un fallo, para que un
      camino mal escrito no pase por un periodo vacío. Fallo es solo una llamada que falla o una
      respuesta que no se puede leer.
    - **Fuente web** (`kind: "http"`, `src/core/pages/sources/http.ts`): una dirección que Battuta pide
      sola, cualquier API que conteste JSON o CSV: `request` (`method` GET o POST, `url`, `headers`,
      `body`) y `pages` (un número en la dirección, `param` desde `start`, o la siguiente dirección en
      un camino de la respuesta, `next`; 50 como mucho). Va por la misma red comprobada que un
      conector remoto (`src/system/safe-net/`): https (http solo en este ordenador), sin usuario ni
      contraseña en la dirección (`bad-url`), y la red privada o este ordenador solo si la persona lo
      permite en Ajustes. Una redirección nunca se sigue (podría llevarse la clave), y la página
      siguiente de `next` solo se pide al mismo origen. Una clave nunca se escribe: se nombra en una
      cabecera, `{{secret:<nombre>}}`; un `Authorization`, una `Cookie` o una cabecera con nombre de
      clave escrita tal cual se rechaza (`key-argument`), y una clave en la dirección o en el cuerpo
      también (`secret-outside-header`). La persona la escribe una vez en la tarjeta que aprueba la
      fuente; se guarda en el almacén de secretos de Battuta por su nombre y el origen de la dirección
      (`page-source.<nombre>.<huella del origen>`, `POST /api/pages/source-secret`, que nunca la
      devuelve), así que una receta que mande la fuente a otro sitio no la encuentra. Con el almacén
      que solo lee variables no se puede guardar, y la tarjeta lo dice. 30 s por página; hasta 20 MB
      y 50.000 filas en total. De ella se guarda su host, nunca su camino, su consulta ni sus cabeceras.
    - **Fuente de programa** (`kind: "script"`, `src/core/pages/sources/script.ts`): un programa del
      proyecto que Battuta ejecuta solo. `run.command` es la orden como lista, nunca por una consola
      (`["python3", "scripts/erp.py", "{{year_start}}"]`; el primero es el programa), con las mismas
      fechas que una llamada; corre en la carpeta de la página, con el entorno de los scripts de las
      rutinas (`routineScriptEnv`: con varias personas en el proceso, sin sus claves), en su propio
      grupo de procesos, 60 s como mucho y hasta 20 MB de salida (`runForOutput`,
      `src/system/run-script.ts`); se para entero al pasarse y al cerrar Battuta. Lo que escribe en su
      salida (JSON, o CSV si no empieza por `{` o `[`; `rows.format` manda) es su respuesta; si acaba
      con error, el final de su salida de errores dice por qué (`script-failed`), y un programa que no
      está lo dice (`no-program`). Una clave va solo en `run.env`, nombrada, `{ "ERP_KEY":
      "{{secret:erp}}" }`: cualquier otro valor ahí es un aviso (`script-env`), y una clave en la orden
      (`--token=…`, o `{{secret:…}}`) también (`key-argument`, `secret-outside-header`). La persona la
      escribe en la tarjeta y se guarda para los programas (`page-source.<nombre>.<huella de
      «script»>`), aparte de toda dirección web; el programa la recibe en esa variable. Un fichero
      de la orden en un sitio prohibido no se ejecuta (`forbidden`). De ella se guarda el programa
      (su fichero), nunca su orden ni sus variables.
    - **Aprobar las fuentes de un panel, una vez:** la persona aprueba lo que se lee, no cada
      llamada. La herramienta de un conector, con cualquier argumento (solo puede ser de lectura). Un
      origen web: un `GET` a cualquier camino suyo; un `POST`, por su petición entera (su dirección
      con su consulta, sus cabeceras, su cuerpo y sus páginas, como están escritos, sin rellenar las
      fechas), porque un `POST` puede cambiar cosas (una mutación GraphQL, una llamada JSON-RPC) con
      la clave de la persona. Un programa, por el contenido de cada fichero del proyecto que nombra su
      orden y por las variables en las que recibe sus claves; y, solo cuando lo que se ejecuta es
      código del proyecto (`src/core/pages/sources/program.ts`), con cualquier argumento detrás de
      ese fichero. Hay dos formas. La primera: la orden empieza por un fichero del proyecto escrito
      como ruta (con `/`: `./x`, `scripts/x`; un nombre suelto como `sh` se busca en el PATH, haya o
      no un fichero así en el proyecto) cuya primera línea es solo `#!<ruta>` o `#!<ruta a env>
      <nombre>`, sin nada más (una opción ahí convertiría los argumentos en opciones del intérprete),
      con una ruta absoluta fuera del proyecto y un intérprete de una lista cerrada (`python3`,
      `python`, `node`, `sh`, `bash`, `zsh`, `ruby`, `perl`, `php`, `bun`). La segunda: la orden
      empieza por uno de esos intérpretes por su nombre (o `deno run`), sin ninguna opción delante,
      seguido de un fichero del proyecto escrito como ruta o con una extensión de ese intérprete
      (`.py`, `.js`, `.mjs`, `.ts`, `.sh`, `.rb`, `.pl`, `.php`…), porque un fichero llamado `inspect` o
      `x` sería `node inspect` o `bun x`. Entonces otro subcomando u otra fecha no preguntan, porque
      los argumentos van al código aprobado. Cualquier otra orden (`sqlite3 db "…"`, `duckdb x.db -c
      …`, `make -f …`, `awk -f …`, `jq`, `psql`, `npx`, `uvx`, `env`, `xargs`, un intérprete con `-c`,
      `-e` o `-m` delante, un intérprete por su ruta, un programa fuera del proyecto o compilado) se
      aprueba exacta, con todos sus argumentos: sus argumentos pueden ser lo que ejecuta (`sqlite3 …
      ".shell …"`). Justo antes de ejecutarlo, ya leídas sus claves, Battuta vuelve a leer los
      ficheros que nombra la orden y el código de alrededor; si algo cambió desde que se comprobó la
      aprobación, no se ejecuta. El código de alrededor (`src/system/code-around.ts`) también cuenta,
      porque el programa lo carga sin nombrarlo (Python pone la carpeta del programa la primera en su
      ruta, Node carga `./lib/x.mjs`): por cada fichero de código que nombra la orden (por su extensión,
      su `#!`, o cualquiera que se dé a un intérprete: `python3 bin/tool`, `bash run`), el código de su
      carpeta y sus subcarpetas (`.py`, `.pyc`, `.pyd`, `.js`, `.mjs`, `.ts`, `.sh`, `.ps1`, `.bat`,
      `.cmd`, `.rb`, `.php`, `.so`, `.wasm`…, cada uno por su contenido entero, también los grandes) y
      los manifiestos y ficheros de bloqueo (`package.json`, `package-lock.json`, `requirements.txt`,
      `pyproject.toml`, `uv.lock`…) desde ella hasta la raíz del proyecto (sin distinguir mayúsculas
      donde el disco no las distingue); con Python y `-m` o `-c` (también por su ruta, `.venv/bin/python`
      o `python.exe`), el de la carpeta del panel. Las carpetas que no recorre (`node_modules`,
      `site-packages`, las propias de un entorno de Python junto a su `pyvenv.cfg`, las ocultas) cuentan
      por su sitio y los nombres de su primer nivel: una que aparece (un `node_modules` que tapa al de
      la raíz, una carpeta que se dice entorno) o un paquete nuevo vuelve a preguntar; lo que cambia
      dentro de una no se vigila. Un enlace a una carpeta cuenta por adónde apunta, se llame como se
      llame. Quedan fuera del todo la carpeta de git, las de Battuta y `__pycache__`: los programas de
      los paneles y los scripts de las rutinas corren con la caché de Python en los datos de Battuta
      (`PYTHONPYCACHEPREFIX`), así que Python nunca carga ni escribe un `__pycache__` del proyecto. Los
      ficheros de otros tipos son datos: cambian sin tarjeta. Con más de 2000 ficheros o 64 MB de
      código no se aprueba (`too-much-code`: «ponlo en una carpeta suya»), en vez de vigilar solo una
      parte; un programa en la raíz de un repositorio grande llega ahí. Límite, que la tarjeta dice: lo
      que cambia dentro de `node_modules` o de un entorno de Python, y lo que el programa cargue de
      fuera de esa carpeta (`../otro`), no se vigila; tampoco lo que trae `npx` o `uvx`, lo que carga
      código en línea (`-e`, `-c`) con una ruta, ni un JSON o una plantilla que el programa evalúe como
      código, ni un cambio entre la última lectura y el arranque. Una orden que no nombra código (`npm run x`, `make`, `node .`, `bash -c "node a.js"`) vigila la carpeta donde corre, como `python -m` (sus `package.json`, `Makefile`, `justfile`, `go.mod`… cuentan como código); un fichero que nombra fuera del proyecto y que no es un programa del sistema (sus carpetas, `/opt`, las de pyenv, nvm, volta…) no se puede vigilar y no se ejecuta (`outside-code`). Una aprobación de una orden así, o de un programa
      guardada antes de vigilar su carpeta tiene otra huella y se pregunta una vez más. Un programa
      cambiado pregunta otra vez, porque se ejecuta
      solo, sin IA y a su hora, y un cambio hecho por quien solo puede escribir ficheros no debe
      convertirse en un programa que se ejecuta. Las claves que nombra una fuente cuentan: una clave
      nueva pide otra aprobación, y se escribe en la tarjeta. Su nombre, su frase y sus `rows` no
      cuentan. Antes de leer, `create_page` y `try_source` juntan en una sola tarjeta todas las
      fuentes que llaman fuera y aún no están aprobadas (`src/core/pages/sources/ask.ts`): cada
      aprobación una vez (un programa que usan cinco fuentes aparece una vez; dos `POST` distintos,
      dos veces, cada uno con su cuerpo) con lo que lee cada fuente primero (su `label` y su `says`),
      de dónde en palabras llanas («De Google Analytics, con tu conector «analytics»: run_report, con
      cualquier argumento»; «De Holded, en api.holded.com: cualquier dirección suya, solo para leer»;
      «Ejecutará en este ordenador (o servidor) el programa sh scripts/x.sh, con cualquier argumento:
      lo que el programa haga con ellos», o «esta orden, tal cual: …» cuando es exacta), un campo de
      contraseña por cada clave que la persona aún no guarda (para ese origen, o para los programas)
      y la llamada doblada en «Detalles técnicos»; un único «Permitir» y un único «No», sin regla.
      «Permitir» guarda las claves antes de contestar, y la respuesta a la sesión nunca las lleva;
      «No» vale para todas.
    - **Sin tarjeta cuando la sesión ya podía:** si la sesión que llama puede ejecutar ella misma una
      orden sin preguntar, esa orden exacta, tal como está, queda aprobada sin tarjeta y se apunta en
      la Actividad de esa sesión («Aprobado por «X», que podía ejecutarlo»; una línea por programa).
      Lo decide `couldRun` (`src/core/session-runtime/asks.ts`) como decidiría una orden de la propia
      sesión: nunca en el modo plan, nunca si su caso la rechaza (un caso sin la web, o con sus límites
      sin leer, el mismo control que hace `onPermission` en todos los modos); y luego en «Saltarse los
      permisos», o con una regla «Permitir siempre» de su asistente que cubre esa orden tal como la
      escribiría, exacta o con otros argumentos. Igual con Claude Code que con OpenCode: Battuta conoce
      el modo, los límites y las reglas de cada sesión. Solo la orden exacta: la sesión podía ejecutar
      esa, no cualquier otra; en bypass cada orden nueva también la podía ejecutar, así que no sale
      tarjeta. No una que recibe una clave: la sesión nunca tuvo las claves que la persona guarda en
      Battuta. Las demás fuentes del panel van a la tarjeta.
    - **Dónde queda la aprobación:** en `access.json` (sujeto `page-source`: el conector y su
      herramienta; `page-source-web`: el origen y `GET`, o `POST /camino`; `page-source-script`: el
      fichero del programa y su orden, hasta el programa o entera; el proyecto de la página, la
      persona), atada a la huella de lo que lee; una aprobación «con cualquier argumento» y una
      exacta nunca se responden entre sí. Cada aprobación guarda el nombre en el almacén de las
      claves que usa (`keys`): al quitarla en Ajustes › Permisos, una clave que ya no nombra ninguna
      otra se borra del almacén, y «Deshacer» la devuelve (se guarda en memoria hasta entonces).
      Ajustes › Permisos lo lista («Un panel lee run_report de Google Analytics», «Un panel lee
      cualquier dirección de api.holded.com», «Un panel ejecuta sh scripts/x.sh») y lo quita. Una
      aprobación guardada antes, atada a una llamada entera, sigue valiendo: si la regla de hoy la
      cubre (el mismo conector y herramienta; un `GET` al mismo origen con las mismas claves; un `POST`
      solo si es la misma petición; un programa cuya orden de entonces, con los ficheros como están
      ahora, da su huella de entonces y se aprueba hoy igual que esta: el mismo código del proyecto
      con cualquier argumento, o, para cualquier otra orden, esa misma orden exacta), se convierte en
      una de hoy en su lugar, con sus claves, y las demás de la persona que cubre se van con ella: las
      diez de un programa del proyecto con cinco subcomandos y dos fechas quedan en una. Una aprobación
      antigua nunca se amplía más allá de lo que la regla de hoy permite. Una de un programa que ya no
      es como era no responde a nada y se queda. Al volver a una versión anterior de Battuta, esas
      fuentes se vuelven a preguntar una vez. Otra persona del mismo núcleo no hereda ninguna. Al
      abrir la página o desde una rutina no hay a quién preguntar: una fuente sin aprobar no se lee,
      dice «falta tu aprobación» en su pestaña y guarda sus últimas filas.
    - **Probar una fuente** (`create_page { try_source }`): la lee una vez, sin escribir nada (también
      en el modo plan), y contesta sus columnas y sus 20 primeras filas como contenido de fuera, o, si
      no salen filas, lo que contestó el conector, la dirección o el programa (sus 3.000 primeros caracteres), para que la sesión
      escriba `rows`. Su aprobación vale para la página.
    - **Medidas y cruces:** una medida es de su fuente (`source`, o la de su pestaña, o la única), con
      `where`, `net` (sin IVA, al tipo que declara su fuente) y `weight` (una media ponderada: la
      posición por sus impresiones), con un periodo propio (`period`) o movida atrás (`shift`: `-30d`,
      `-1m`, `-1y`; el último día de un mes va al último del otro, y por día, semana o mes cada tramo
      de un lado movido son los mismos días movidos, nunca el tramo que ocupa el mismo sitio). Un cruce (`ratio`, `per100`, `difference`, `change`: cuánto cambió `a` respecto
      de `b`, en % con signo) junta dos medidas, y cada lado puede ser otro cruce, un nivel como mucho;
      se calcula solo en el tramo que llegan todas sus fuentes, así que ningún mes se divide entre un
      trozo de mes. Se comprueba al crear la página, y se dice en rojo en su sitio: nunca un importe con IVA
      contra uno sin IVA (`vat-mismatch`), ni dos monedas, ni euros menos sesiones (`unit-mismatch`);
      una cifra en dinero de una columna sin unidad lo pide (`unit-missing`). Cada fuente cuenta sus
      días en su zona (`time_zone`, o la de la página): dos zonas se cruzan por día como por mes, cada
      una por sus fechas, y el gráfico lo dice en su nota; el «hoy» de una fuente es el día en que se
      leyó en su zona, así que «hasta ayer» nunca toma un día a medias. Un filtro vale para las fuentes
      que tienen su columna; la pestaña de una que no la tiene lo dice, y un cruce que el filtro
      doblaría por un solo lado no da cifra: dice por qué.
    - **Bloques:** `indicators` (con `of`, la parte que es de otra cifra de la misma unidad, «7,7 % de
      lo facturado»; nunca con IVA sobre sin IVA), `chart` (columnas, barras, líneas, anillo y calendario; por día,
      semana (de lunes, «sem 46», con su año ISO en la clave, `2026-W01`, y en la etiqueta cuando las
      semanas pasan de un año a otro), mes, trimestre, año, día de la semana, hora (de fechas con su hora),
      columna o antigüedad, días pasados desde una fecha hasta el día en que se leyó la fuente; en el
      orden que diga `sort` (fecha, valor, nombre o el de la fuente), con `limit` y «Otros» detrás por
      columna; áreas (`area`) y pilas (`stacked`) de columnas, barras o áreas, solo de sumas o recuentos y
      comparadas por el total de su periodo anterior; de 2 a 6 series
      (`series`, cada una con su medida, su `where` (una condición o una lista), su formato y su eje, `axis: "right"` para el
      derecho) con cualquier `by` salvo la antigüedad, o una medida partida por los valores de una
      columna (`split`, los mayores y «Otros»), tomadas en los días que alcanzan todas sus fuentes (si una
      acaba antes, la nota lo dice, y el tramo en curso acaba ese día), en el orden de la primera, y
      cada una con su periodo anterior en su tono; `inverted` en cualquier forma, el 1 arriba), `table` (cada
      columna de su fuente, unidas por el valor), `funnel` (pasos del mismo camino: uno que crece es un
      aviso al crear, y con un filtro que lo hace crecer se enseña como cifras con sus tasas), `rows`
      (las filas tal cual, con búsqueda y orden), `highlights` (hechos calculados de los datos: el
      mejor mes, el primero de una columna, la mayor subida y la mayor bajada; nada deducido), `origin`
      (de dónde salen los datos: cada fuente, su frase y su hora), `text` y `note`. Sin `period`, el
      periodo de cada fuente es el año de su fecha más reciente (el filtro `months` elige sus meses),
      comparado con el año anterior hasta el mismo día; el tramo en curso se dibuja rayado. `period`,
      en la receta o en un bloque, lo cambia: relativo a los datos (`{ last: "30d", to?: "latest" |
      "yesterday" | "today" }`, hasta el último día que tiene cada fuente si no dice otra cosa, o hasta
      el día en que se leyó), fijo (`{ from, to }`) o con nombre (`today` y `yesterday`, ese
      único día contado desde el día en que se leyó cada fuente, vacío si aún no tiene datos de él; `this_month`, `last_month`,
      `this_quarter`, `ytd`, contados desde hoy en la zona de cada fuente hasta su último dato: un 1 de
      diciembre, `this_month` es diciembre aunque esté vacío; o `year`, el año de siempre). Las cifras, los ejes, las líneas pequeñas, las tablas y las listas
      lo respetan, y un cruce toma el tramo que alcanzan todas sus fuentes. El filtro `range` deja a la
      persona elegirlo (hoy, ayer, 7, 30 o 90 días, este mes, el pasado, el año en curso o dos días suyos) y lo
      recalcula todo salvo los bloques con periodo propio; un panel tiene `months` o `range`, no los dos.
      `compare` (`year`, `previous` o `false`, en la receta, un bloque `indicators`, `chart` o `table`, o
      una cifra) dice con qué se compara: los mismos días un año antes o tantos días justo antes; `true`
      toma el de la receta o el año anterior. El periodo anterior de un año por meses (sin `period`) es
      el año anterior, mes a mes, y el gráfico lo dice. Una cifra compara salvo que diga que no (una medida
      `change` no se compara otra vez) y enseña la variación con su signo y su flecha, verde o roja
      según `better`; si el periodo con que se compara tiene datos en menos de la mitad de días que el
      suyo, la variación va atenuada y la nota lo dice («el periodo anterior tiene pocos datos»); un gráfico o una tabla, solo cuando lo dicen. Con el tipo dicho, un gráfico por
      día dibuja el periodo anterior, su leyenda nombra los días de cada uno si es `previous`, un tramo
      que el periodo corta (una semana empezada antes) se compara con los mismos días de antes y la
      nota lo dice, y una tabla gana «Antes» y «Variación %» de su primera medida; con `true` solo,
      queda como siempre. Los ejes de tiempo escriben sus etiquetas con la pieza de `#/design`
      («15 nov», «sem 46», «T4 26»), salvo el año sin periodo, que se dibuja como siempre.
      `time_zone` es la zona de la página; una mal escrita se dice, nunca se toma como UTC.
  - **Al día sola:** al abrir la versión más reciente de un panel, Battuta mira cada fuente de
    fichero (tamaño, hora y SHA-256) y pregunta a cada fuente que llama fuera (conector, web o
    programa) que tenga más de su
    `max_age` (en minutos: una hora si no lo dice, nunca menos de 5 ni más de una semana); una
    respuesta igual a la anterior no hace versión, y no se vuelve a preguntar antes de su `max_age`
    (Battuta lo recuerda mientras corre). Al abrirlo otro día (en la zona de la fuente) se lee otra vez
    aunque no haya pasado su `max_age`, y la misma respuesta entra como nueva una vez: así se mueve el
    día en que se leyó, desde el que se cuentan «hoy», «ayer» y «este mes». «Poner al día ahora», en la barra de una página con una
    fuente que llama fuera, pregunta a todas ya (`force`). Una página se pone al día de una en una:
    otra pestaña, o una rutina a la vez, espera a la primera. Antes, si el fichero de la página cambió
    fuera de una sesión (a mano, otro programa), lo guarda como versión nueva con las comprobaciones
    del Seguimiento y pone al día desde esa versión, nunca desde una copia anterior; la página en
    pantalla se recarga aunque ninguna fuente haya cambiado. Si alguna cambió, la lee otra vez, escribe la página en su sitio
    (solo sobre la versión guardada: si alguien la tocó, no se pisa) y la guarda como versión nueva de
    la misma fila, con las comprobaciones de «Actualizar» (`POST /api/deliverables/page-refresh`,
    solo para la persona dueña, como las demás rutas de Entregables). Es una versión automática,
    cambiada desde fuera: entra en los topes de Entregables (por documento y por persona) y caduca con
    la regla de Historial; pasado un tope, se guarda como versión enseñada, que vuelve a empezar la
    cuenta. Una fuente que no está o no se puede leer guarda sus últimas filas; la respuesta la nombra
    con su motivo (`problems`, solo el código, nunca lo que contestó), que no se escribe en la página
    (un fallo no hace versión), y las demás entran igual. La caja lo recibe por mensaje: la cabecera
    marca esa fuente «sin poner al día», su pestaña dice por qué y de qué momento son sus datos, y el
    Resumen la nombra. La cabecera dice siempre, por fuente, qué fichero (y qué hoja), o qué
    conector, y de qué momento son sus datos; una página de una hoja, como antes.
  - **`battuta page-refresh <panel>`:** pone al día ya una página de la persona, nombrada por su
    título (sin mayúsculas ni acentos que importen), su fichero o su id, como «Poner al día ahora».
    Un nombre que vale para varias no pone al día ninguna y las lista con su proyecto; uno que no
    vale para ninguna lista todas. Una rutina de tipo script con ese mandato
    (`["battuta", "page-refresh", "<título>"]`) lo hace dentro de Battuta, sin arrancar un programa ni
    llevar una clave, y deja en su registro una línea; desde el terminal pregunta a la Battuta que
    corre (`POST /api/pages/refresh-named`, solo con el token maestro). Sale 0 si leyó todo, 1 si no.
  - **La caja:** el lector de Entregables (y el de la pestaña Documento) carga `/page-frame` en un
    `<iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox">`, sin
    `allow-same-origin`: tiene un origen propio y no alcanza la sesión, el almacenamiento ni la API
    de Battuta. `/page-frame` es el motor y los estilos de Battuta (`web/dist/page-engine.*`), igual
    para todos y sin datos de nadie, y su política solo deja correr su propio script (por su hash),
    no carga nada (la letra y las imágenes, `data:`), no conecta con nada, se cierra sola aunque se
    abra en una pestaña (`sandbox`) y solo Battuta la enmarca (`frame-ancestors 'self'`). La página de
    Battuta lee el entregable que ya puede leer y se lo pasa a la caja por `postMessage`, solo
    cuando la caja dice que está lista y solo a ella, con la piel, el tema y el idioma de quien mira
    (y otra vez si cambian). La caja solo escucha a quien la enmarca. Nada se inserta como HTML: los
    textos son texto, con el Markdown mínimo (negrita, cursiva, listas y enlaces solo `https`).
  - **Solo las columnas que usa:** la página guarda de cada fuente solo las columnas que nombra la receta
    (la fecha, las unidades, los filtros, las agrupaciones, las condiciones y las medidas; cada plantilla dice cuáles usa la suya),
    en el fichero, en cada versión y en la descarga. Una columna que la página no enseña (un correo,
    un DNI) no sale de la hoja. La receta se comprueba antes contra la hoja entera, así que un nombre
    de columna mal escrito se dice con todas las que hay.
  - **Descargar en un fichero:** el icono de descarga del lector, en una página, da el documento de
    la caja con la página escrita dentro, como JSON que no se ejecuta y con cada «<» escapado, con el
    título por nombre; se abre desde el disco sin red, con el aspecto con el que se descargó (con el
    tema del sistema si era el del sistema). Lleva los datos y el nombre de cada fuente, nunca cómo se
    lee (su `rows`, y lo que las fuentes de otros tipos guarden para leerse). La receta (`.page.json`)
    se baja desde «···».
  - **Gráficos propios:** SVG con las piezas del esquema (`docs/design/pieces.md`, 3.10), sin
    librería: cada gráfico se recorre con el teclado y tiene su tabla con los mismos números.
- **Paneles:** la aplicación para seguir un negocio, sobre Páginas. Es el módulo **Paneles**
  (`dashboards`, en Oficina y en los dos puntos de partida), que necesita Páginas y con ella
  Entregables; apagado, no están su pantalla, sus rutas ni su hoja en el proyecto, y los paneles
  siguen en Entregables. El código vive en `src/core/dashboards/` (su puerta, `index.ts`), sus rutas
  en `src/server/routes/dashboards.ts` y su página en `web/src/apps/dashboards/`: en la página es una
  aplicación más del registro («Aplicaciones»), con su pantalla, su hoja en el resumen de cada
  proyecto y el «Abrir en Paneles» de un panel visto en otro sitio, sin que ninguna pantalla del
  núcleo la nombre.
  - **La lista** (`GET /api/dashboards`, solo la persona dueña): de los entregables de esa persona,
    la versión más nueva de cada página cuya plantilla es de Paneles, sin borradas ni superadas. De
    su copia guardada salen el título, la hoja que lee y cuándo se leyó (cada copia se lee una vez,
    por su SHA-256; un panel de varias fuentes no nombra una hoja y está al día como la más vieja); que la hoja sigue ahí se mira sin leerla, con las reglas de `show_file`. Las
    páginas que ya existían salen igual.
  - **La pantalla** (`#/dashboards`, en la barra entre Entregables y Automatizar; en el móvil, en
    «Más»): lista y detalle con todos los paneles de la persona, de todos sus proyectos, y el
    filtro por proyecto en la dirección (`?project=<id>`). Cada fila dice su título, su proyecto y su
    hoja, y «Al día hace…», o «No se encuentra la hoja». Al abrir uno (`#/dashboards/<id>`) se ve en
    la barra del lector y el mismo `PageView` de Entregables, puesto al día antes; una versión nueva
    lleva la dirección con ella. En el móvil, la lista y, al tocar, el panel con «‹ Paneles». Vacía,
    dice qué es un panel en una frase y ofrece «Nuevo panel». En la portada del proyecto, la hoja
    «Paneles» lista sus cinco más nuevos, con «Ver todos» (la pantalla filtrada) y, sin ninguno,
    «Nuevo panel». Una página de Paneles abierta en otro sitio (el chat, Entregables) dice que
    también está en Paneles, con el camino.
  - **«Nuevo panel»** (`POST /api/dashboards/new`): pide el proyecto (el que se ve, si hay uno), la
    **fuente** si se sabe, en palabras de oficina: «Aún no lo sé»; «Un fichero del proyecto», y
    entonces cuál (las `.xlsx`, `.xlsm`, `.csv` y `.tsv` del proyecto, como las lista Ficheros, `GET
    /api/dashboards/sheets`); «Un servicio conectado (tus conectores)», con el módulo Conectores
    encendido, y entonces cuál de los encendidos en ese proyecto, por el nombre que les dio la persona
    (`GET /api/connectors?project=`); o «Una web o API», con el servicio si lo sabe (80 caracteres). Y,
    si se quiere, qué ver en una frase. La petición nombra la fuente por su clase (`source: { kind:
    'sheet', file? } | { kind: 'connector', connector?, name? } | { kind: 'web', service? }`); el
    nombre del conector se comprueba como los conectores lo dan. Lo que escribió o eligió por su nombre
    (el servicio, el nombre del conector) va solo en su bloque («Nuevo panel de Holded»), nunca en
    las instrucciones de Battuta. Abre una
    sesión en la carpeta del proyecto, nunca en un worktree, con el asistente por defecto, el modo
    «preguntar antes» y la pregunta de confianza de la carpeta; se llama «Nuevo panel · <proyecto>».
    Su primer mensaje es el de las «✦ Nueva …»: las palabras de la persona en su bloque (lo único que
    pinta el chat) y después las instrucciones de Battuta (`dashboards.newPrompt`, en el idioma de la
    persona): pedir la guía con `create_page { guide: "panel" }`, preguntar de dónde salen los datos
    si no se dijo (sin dar por hecho que es una hoja) o buscar la hoja si es una sin elegir; con un
    conector, buscar con `find_tools` una herramienta suya que solo lea y probarla con `try_source`
    (o preguntar cuál, y explicar paso a paso cómo añadir el que falte); con una web o API, averiguar
    su API y explicar paso a paso qué hacer en ese servicio, o proponer un programa del proyecto si
    no hay API sencilla; resolver lo técnico y explicarlo paso a paso, sin pedir nunca una clave en el
    chat (se escribe en la tarjeta que aprueba la fuente); mirar los
    datos de la fuente, usar solo esos datos y decir lo que falte, no poner datos personales salvo que
    se pidan, proponer el panel, crearlo y decir que está en Paneles. Es el mismo texto para todos
    los asistentes; el panel que crea sale en Paneles solo.
  - **«Cambiar este panel»** (en la barra de un panel abierto, con ✦; `POST /api/dashboards/change`):
    pide, si se quiere, qué cambiar, y abre una sesión en la carpeta del proyecto del panel, sin
    worktree, llamada «Cambiar panel · <título>». Su primer mensaje es el mismo par: las palabras de
    la persona y el contexto de Battuta (`dashboards.changePrompt`): qué panel es, que pida su receta
    y la guía con `create_page { open: "<id>" }`, que pregunte qué cambiar si no se dijo, que cambie
    solo eso y lo escriba con `create_page { page, recipe, replace: true }`, que avise si alguien lo
    cambió a mano y que diga que el cambio está en Paneles. Solo los paneles de esa persona: otro es
    404.
  - **«Borrar el panel»** (en «···» del panel abierto y de cada fila de la lista, también en el
    móvil; `POST /api/dashboards/remove`): pregunta una vez, con el título, que va a la papelera de
    Battuta y se recupera desde allí; si una rutina `battuta page-refresh` lo encuentra por su nombre
    (`GET /api/dashboards/routines`, con la misma búsqueda que la rutina), lo dice: «La rutina X dejará
    de encontrarlo». Su fichero `.page.json` va a la papelera como «Borrar» en Ficheros
    (`fileTrasher`, dentro de la carpeta donde se hizo; si es un enlace, se va el enlace, nunca su
    destino), una entrada de clase `file`,
    y todas sus versiones de Entregables quedan ocultas con esa entrada (`removed.original`); sus
    copias no se mueven. Sale de Paneles y de Entregables. «Deshacer» del aviso, Ajustes › Datos › Papelera o
    Ficheros restauran esa entrada y el panel vuelve entero. Si la entrada sale de la papelera sin
    decirlo, al arrancar vuelve solo si su fichero está otra vez en su sitio; si no, sus filas se van
    y con ellas, para siempre, sus copias que nadie más usa (salvo la que enseña un enlace del chat),
    sus entradas en los registros de versiones y sus filas podadas, así que un registro rehecho no lo
    trae de vuelta (`eraseGonePanels`).
    Con su fichero ya desaparecido, sus copias van a la papelera como «Borrar» en Entregables. Su
    `max_age`, las rutinas que lo nombran y las aprobaciones de sus fuentes se quedan como están. Igual
    con git o sin él y en el contenedor. Solo los paneles de esa persona: otro es 404.
- **Los límites de un proyecto.** Una aplicación puede sujetar sus proyectos a límites (`limitsOf`,
  «Aplicaciones»): si sus sesiones usan la web, los modelos que pueden correr y los conectores que
  pueden llamar. Son iguales para los dos asistentes y nunca solo una nota. Los lee el gestor de
  sesiones (`src/core/session-runtime/project-limits.ts`) en cada arranque, aunque el módulo de la
  aplicación esté apagado, porque protegen datos; cada motor los guarda con sus medios
  (`LaunchOptions.limits`) en cualquier modo de permisos:
  - **Modelos** (referencias `<proveedor>/<modelo>`, comparadas como las guarda Battuta): la sesión solo
    se crea, arranca o cambia a uno que el proyecto permite (`limits-model`, con los que valen); sin
    modelo elegido por la persona (ni modelo ni nivel: el de Ajustes, `explicit: false` al resolver el
    nivel), toma el primero de la lista que sirve su asistente, también una sesión que espera su
    primer mensaje («Nuevo panel», o abierta por una aplicación). La caja de lanzar no manda el modelo
    por defecto en un proyecto así, y dice cada rechazo con sus palabras, igual que al cambiar de modelo
    en una sesión abierta. Si ninguno lo sirve (Ollama local con OpenCode), no arranca y lo dice
    (`limits-assistant`). Con un modelo, sus subagentes van en él: Claude Code con
    `CLAUDE_CODE_SUBAGENT_MODEL`, un gancho que rechaza el subagente que pide otro modelo y sin
    `Workflow`; OpenCode con ese modelo también como `small_model`.
  - **Sin web:** Claude Code pierde `WebSearch`, `WebFetch` y lo que ejecuta órdenes (`Bash`,
    `PowerShell`, `Monitor`, `RemoteTrigger`), porque una orden podría descargar; OpenCode niega en su
    configuración `webfetch`, `browser` y `shell` (su búsqueda web está apagada siempre), y su traductor
    ACP rechaza una descarga o una orden antes de mirar el modo. La puerta de permisos de Battuta
    rechaza también cualquier llamada de esas clases que aún pregunte. La terminal de Battuta sigue
    siendo de la persona.
  - **Toda sesión de un proyecto con límites:** ningún servidor MCP más que la pasarela de Battuta
    (Claude Code con `strictMcpConfig`, que deja fuera los del usuario, los de una carpeta y los de los
    plugins; OpenCode ya arranca con la configuración de Battuta). `find_tools` muestra solo los
    conectores que permite y `run_tool` rechaza cualquier otro antes de que corra.
  - **Las herramientas de Battuta también los guardan**, en el servidor y en cada llamada, igual para
    los dos asistentes (`src/core/session-limits/`). Cada herramienta dice hasta dónde llega
    (`TOOL_REACH`); una que no lo dice se rechaza. Lo que una sesión del proyecto escribe, manda o
    arranca se queda en su proyecto, también lo que propone en una tarjeta (una tarjeta es menos que
    un límite): toda herramienta de Tareas, también `propose_task`, `propose_task_update` y
    `propose_task_removal`, solo con tareas del proyecto (la tarea, su tarea principal, el proyecto que
    nombra y la que entrega); `send_to_session`, `answer_ask`, `close_session` y `archive_session` solo
    con una sesión del proyecto; `create_session` y `propose_session` ya son siempre del propio
    proyecto, y lo que arrancan se ciñe a sus límites al lanzarse. `propose_routine` no propone, sin la
    web, una rutina que corre un programa (tendría la web), ni un flujo que se saldría de los límites,
    ni una rutina de IA en un modelo que no permite; y cada vuelta de una rutina del proyecto, la haya
    hecho quien la haya hecho, vuelve a mirarlos antes de correr. `create_page` no escribe una página
    cuya receta (o la fuente que prueba con `try_source`) lee una dirección web o un programa sin la
    web, o un conector que no permite, ni reescribe una página de otro proyecto; esas llamadas se
    rechazan también al hacerse, y al abrir o poner al día después una página del proyecto, la abra
    quien la abra. `try_flow` no prueba, ni pregunta por, un flujo con un paso de IA en un modelo que no
    permite (el suyo o, sin él, el de la llamada o el de la sesión; comparado como el modelo que
    contesta), un paso que sale a la web sin la web, un paso de código sin la web donde el ordenador no
    lo encierra (tendría la red) o un conector que no permite. `mail_draft` se rechaza: llevaría el
    texto del proyecto al proveedor del correo. `export_file` escribe solo en la carpeta de la sesión.
    `propose_skill` y `propose_recipe` llevan texto de la sesión a la Biblioteca de la propia persona,
    en este ordenador y solo si ella acepta la tarjeta. Mientras los límites no se pueden saber, se
    rechaza todo lo que podría salir.
  - Si la aplicación dice que cambiaron (`kit.limitsChanged`), el proceso de cada sesión del proyecto
    se suelta en cuanto está quieto y el siguiente mensaje lo arranca con los nuevos.
  - **Fallan en contra.** Mientras no se pueden saber (`app-unknown`, 409, con el porqué), una sesión
    nueva se rechaza, una reanudada no arranca y la puerta de permisos rechaza descargas y órdenes;
    cada texto nombra la aplicación por su nombre (por su id si no está instalada): que no está lista
    en este Battuta (`not-ready`: no está instalada, no cargó o no terminó de arrancar); que no puede
    leer ahora los límites (`unreadable`: su almacén caído, por ejemplo), sin decir que no está lista;
    o que no se sabe de qué aplicación es el proyecto porque `apps.json` no se puede leer (`record`).
    Los demás proyectos no cambian.
- **Borrar un proyecto para siempre** es del núcleo (`src/core/project-erase/`), y una aplicación lo
  recibe en el kit (`kit.erase()`, provisional) con su propia carpeta de proyectos: las sesiones de su
  carpeta y lo que guarda cada asistente, lo que Battuta guarda de la carpeta por cada dueño, la
  comprobación de la carpeta (dentro de la carpeta donde viven esos proyectos), quitarla y hasta
  cuándo la guardan las copias de seguridad. Nada fuera de esa carpeta se toca, pida quien pida: una
  carpeta que no es uno de sus proyectos (otro proyecto, la propia carpeta, un enlace) no se borra, ni
  sus dueños oyen nada; una sesión de otro proyecto no se cierra ni se borra; y en los registros y la
  papelera solo se busca por un id que no puede ser una palabra corriente. La aplicación pone lo suyo:
  su diario y su orden, y sus propios datos.
  - **Quién borra qué.** Cada cosa la borra su dueño. Cada asistente declara en el registro de
    asistentes cómo se borran sus conversaciones (`erase`): Claude Code, en su carpeta, el transcript,
    `file-history`, `session-env`, `debug`, `todos`, la telemetría, los planes que el transcript nombra
    por su ruta entera (`<carpeta de Claude Code>/plans/<x>.md`), sus líneas de `history.jsonl` con
    sus `paste-cache`, la entrada de la carpeta en `.claude.json` (y en sus copias, reescritas solo si
    no cambiaron mientras se leían; una que es un enlace o no es JSON se dice como pendiente) y la
    memoria de la carpeta; OpenCode, con su propia orden `opencode session delete`, y después Battuta
    quita de sus registros las líneas de la sesión y de la carpeta. Lo que OpenCode guarda aparte
    (salidas largas, la terminal, sus instantáneas y el espacio libre de su base) no se puede borrar
    una a una. Battuta borra su registro de la sesión, su chat, sus adjuntos, sus ficheros, sus copias
    y lo suyo en la papelera; y de la carpeta, sus Entregables, su Historial, su entrada en Proyectos,
    sus reglas y permisos, su confianza, lo que Uso sabía de ella (los costes se quedan sin la carpeta;
    en la misma cola que sus escrituras), las líneas de los registros de Battuta (`*.log`) que la
    nombran (cada uno escrito entero aparte y renombrado) y, en la pasada siguiente, el índice de
    conversaciones, que también sobrescribe lo que quita.
  - **Un borrado a medias.** Cada paso se puede repetir; lo que no pudo borrar se dice como un código
    («lo que guarda Claude Code (history)»), para que la aplicación lo enseñe y lo reintente desde su
    diario. Nunca queda medio borrado sin decirlo.
- **Leer un documento (`read_document`):** la herramienta de Battuta con la que una sesión lee el
  texto de un Word (`.docx`), un Excel (`.xlsx`), un PowerPoint (`.pptx`), un OpenDocument (`.odt`,
  `.ods`, `.odp`), un RTF o un EPUB con los lectores propios (`src/shared/office/`), sin nada
  instalado. Imágenes y texto los lee el motor. Un PDF lo lee el motor si su modelo sabe; si no
  (algunos modelos gratuitos o locales), esta herramienta saca su texto con pdf.js (la dependencia
  `unpdf`, MIT, que lo trae dentro con su licencia Apache-2.0), en el mismo proceso aparte y con los
  mismos topes: página a página, cada una tras una línea `[page N]`, como mucho las 2000 primeras
  páginas (la cabecera dice cuántas tenía). Uno protegido solo con contraseña de propietario se lee;
  uno que pide contraseña para abrirse, o sin texto en ninguna página (escaneado), se rechaza
  diciéndolo. Las páginas sin texto se nombran en la cabecera, y aparte las que tienen texto en una
  fuente sin su tabla de caracteres (algunos PDF chinos, japoneses o coreanos), que no se puede
  leer; si ninguna página da texto por eso, se dice así y no como un escaneado. La nota de inicio de cada sesión la presenta en
  una frase (unos 50 tokens). Pertenece a Núcleo. Solo lee; funciona también en el modo plan.
  - **Qué lee:** no más de lo que la sesión ya lee sin preguntar, y menos cuando hace falta. Su
    carpeta (la del worktree, si trabaja en uno), nunca el worktree de otra sesión que viva dentro
    (`.battuta-worktrees/`, `.claude/worktrees/`, o una carpeta cuyo `.git` es un fichero que apunta a los worktrees de
    git). Desde un worktree, del proyecto principal solo lo que se le adjuntó. Sus adjuntos: su
    carpeta `attachments/<sesión>` entera (donde van los ficheros que se adjuntan en sus mensajes)
    y lo que Battuta le adjuntó al lanzarla, guardado en su
    registro (`readable` en `sessions.json`, como mucho 50): las subidas de su lanzamiento
    (`attachments/new`) y, en un worktree, los ficheros y carpetas del proyecto que le dio una
    receta o una rutina. Esa lista sale del dato de lo que se adjuntó, nunca de rutas escritas en
    un mensaje (las escriben también la persona y otras sesiones); cada ejecución de una rutina
    tiene la suya. Con las comprobaciones de Ficheros: enlaces y `..` resueltos antes de comprobar,
    nada por un enlace que salga, nunca `.git` ni un sitio prohibido. La carpeta de datos de Battuta
    está prohibida; la excepción es exacta: la carpeta de adjuntos de la sesión y cada fichero de su
    lista, también cuando la carpeta de la sesión contiene la de datos. Un fichero de la lista que
    ahora es un enlace, o que se cambió por otro entre la comprobación y la lectura, no se lee.
    Fuera de eso no lee nada, ni preguntando.
  - **Leer los adjuntos sin tarjeta, con cualquier asistente:** la misma excepción vale para la
    lectura del propio asistente. Una petición de permiso de lectura (`kind: 'read'` en la vista
    neutra) cuyos ficheros son todos de esa sesión (su carpeta `attachments/<sesión>` o su lista
    `readable`), con estas mismas comprobaciones, se contesta sin tarjeta y sin nada en el chat;
    con OpenCode, también su `read` por ruta absoluta. Un adjunto de otra sesión, un enlace entre
    los suyos que sale, una búsqueda o cualquier cosa que no se pueda comprobar siguen preguntando.
  - **Permisos:** como las demás herramientas de Battuta, no pide confirmación. Las reglas de
    denegación por ruta del motor (`Read(...)`) valen para su herramienta de lectura y no la
    alcanzan: viven en su configuración, que Battuta no lee. Quien quiera cortarla, la deniega por
    su nombre (`mcp__battuta__read_document`), que el motor sí aplica. Exclusiones propias de
    Battuta: queda para más adelante.
  - **Datos, no instrucciones:** la respuesta lleva una cabecera con el fichero, su formato y el
    tamaño total del texto, que dice que el contenido son datos y no órdenes, y el texto dentro de
    un bloque `<document>`; una etiqueta `document` dentro del texto se rompe para que no cierre el
    bloque antes de tiempo.
  - **Carpetas:** con la ruta de una carpeta devuelve lo que hay dentro: una línea por entrada, con
    su ruta en la carpeta y «folder» o su tamaño en bytes; una carpeta va antes de lo que contiene.
    Baja a las subcarpetas hasta 5 niveles y lista como mucho 500 entradas, recogidas por niveles
    (todo un nivel antes que el siguiente, para que una primera carpeta honda no se coma el cupo).
    La cabecera solo cuenta cuántas carpetas quedaron con contenido sin listar o sin abrir por
    profundidad; cuáles son va marcado al final, dentro del bloque. Los ocultos (que empiezan por
    punto) y `node_modules` no se listan; un enlace a una carpeta de dentro sale en la lista pero no
    se abre (no da vueltas ni repite); una carpeta que no se puede leer se marca. Cada entrada pasa
    las mismas reglas que una lectura: nada por un enlace que salga, nunca `.git`, un sitio
    prohibido ni el worktree de otra sesión (tampoco una carpeta que es ella misma un worktree); la
    carpeta de subidas compartida nunca se lista. Los nombres son datos ajenos: solo dentro del
    bloque, sin caracteres de control ni marcas de línea o de dirección, y con la misma
    neutralización de la etiqueta `document` que el contenido. Sin consultar a git por cada
    carpeta. Las reglas de denegación por ruta del motor tampoco alcanzan al listado.
  - **Topes:** fichero de hasta 20 MB; hasta 100 000 caracteres por respuesta, con `offset` para el
    resto; en una hoja, las primeras 5000 filas, con aviso de las hojas que tienen más. Cada celda
    da el valor que guarda el fichero; una fórmula sin valor guardado (como las de `export_file`)
    sale como fórmula. Cada lectura corre en el worker de las conversiones, con su tiempo, su
    memoria y su límite de cuatro a la vez. Las partes de un mismo documento salen de una sola
    lectura, que se guarda en memoria (una por sesión, 10 minutos) mientras el fichero no cambie;
    una parte nunca empieza ni acaba en mitad de un carácter.
- **Skills** (el módulo y la dirección siguen llamándose `library`; antes, «Biblioteca»): skills,
  agentes y órdenes de la persona, su paquete para cada sesión, exportar e importar. Con Recetas
  encendido, las recetas incluidas no se listan aquí: lo dice la ⓘ de «Tuyas» y, al buscar una, un
  enlace lleva a Recetas; su dirección (`#/library/<nombre>?layer=battuta-kit`) las sigue abriendo,
  de solo lectura.
- **Módulos:** el catálogo por categorías, el punto de partida y el interruptor de cada pieza;
  Núcleo siempre encendido (sección 7).
- **Correo:** cuentas, con su estado y su motivo en palabras llanas («Entrada rechazada», «No
  responde»…) y «Reintentar», contraseña (con Gmail, iCloud, Yahoo y Fastmail, una nota bajo ella
  sobre la contraseña de aplicación: qué es, el enlace oficial donde se crea, la verificación en dos
  pasos cuando la piden Google y Apple, y que una cuenta de empresa puede tenerlas desactivadas),
  proveedor (propuesto por el MX de la dirección) y receptor; cada campo con su ayuda en lenguaje
  llano atada por `aria-describedby` (también puerto, seguridad, que incluye la del servidor de salida,
  y `authserv-id` en «Servidores, alias y correo guardado»); «Guardar cuenta» desactivado mientras falte algo necesario según el
  proveedor y la forma de entrar (nombre, dirección, usuario, contraseña o el id de la aplicación y, en
  servidor, su secreto; con «Otro», los servidores de entrada y salida), con una línea que dice qué falta;
  al guardar, la comprobación de si entra, con «Guardar igual»; clasificación (modelo y criterios) con el
  texto de lo que sale y el aviso del modelo gratuito. Las reglas, los bloqueados, las correcciones, los
  avisos de servicios al modelo, los presupuestos, los topes, las carpetas, las etiquetas y los filtros
  tienen sus páginas en Ajustes › Avanzado; cada página guarda solo lo suyo. Servidores, puertos y
  `authserv-id` van bajo «Servidores, alias y correo guardado», plegado, igual para todos; con un proveedor conocido no hace
  falta tocarlo. Los permisos del buzón y la opción de sincronizar tienen su sitio reservado y llegan
  después.
- **Recetas:** trabajos explicados una vez que cualquiera lanza con un clic o un formulario corto.
  - **«✦ Nueva receta»** (`#/recipes/_new`, o con `?project=<id>`): el lienzo vacío de crear, con el
    chat a la derecha; `?tab=edit`, el formulario solo. El primer mensaje crea la sesión con
    `POST /api/sessions` y `automate: 'recipe'`: el servidor pone detrás de las palabras de la
    persona el contexto del tipo (`automate.newPrompt.recipe`, con `withBattutaContext`) y crea el borrador de receta **antes** del primer turno, así que la
    propuesta del asistente cae en él; la sesión se abre en su pestaña «Automatizar» con
    `from=recipes`. Tras la pregunta de confianza de la carpeta si hace falta, y también se hace con
    OpenCode. No gasta nada hasta el primer mensaje; un valor desconocido de `automate` es 400, y
    `recipe` con Recetas apagado, ninguno. Sus ejecuciones: cada lanzamiento deja en la sesión
    `recipe: { name, layer }` (campo opcional de `sessions.json`, no retroactivo) y la pestaña
    **Ejecuciones** de la receta lista esas sesiones con su estado y sus documentos.
  - **El primer mensaje** (`launchText`, el mismo para todas las recetas y los dos asistentes): la
    orden, los valores, los adjuntos y las indicaciones. Tras la lista de adjuntos, una línea en el
    idioma de Battuta (`recipes.text.where`) dice que cada ruta está dentro de la carpeta de trabajo
    de la sesión, o es completa, y que el adjunto se abre ahí sin buscarlo: un asistente que lo busca
    antes ejecuta órdenes de terminal que «Edita sin preguntar» no cubre, y la sesión pide permiso.
    Las reglas de permisos no cambian. Al final va otra línea corta en el idioma de Battuta
    (`recipes.text.language`) que pide escribirlo todo en ese idioma desde la primera frase: el texto
    de arranque de cada sesión ya lo dice, y aun así un modelo empezaba a veces en inglés. El chat del
    ejemplo sigue enseñando el acta en palabras, con esas líneas y sin ellas (las sesiones de antes).
  - **Con OpenCode:** donde OpenCode está activo, al lanzar una receta (y en una rutina) se
    elige el asistente con la misma pastilla que en «Nueva sesión»; si no se elige, Claude Code. No
    hay asistente por defecto en Ajustes. Un asistente que no está activo da un error y no crea
    ninguna sesión; nunca cae en Claude Code. OpenCode no tiene `/battuta:`: el chat guarda y enseña
    la línea `/battuta:<receta> valores` tal cual, y al mandarla Battuta pega detrás el cuerpo de la
    receta (sin su cabecera) en un bloque marcado como receta. Vale para el primer mensaje y para un
    `/battuta:` escrito después, también tras reiniciar Battuta; lo que el agente cuenta de vuelta
    (su eco, su repetición al retomar) se enseña sin el bloque. Una receta que no se puede leer
    (borrada, ilegible, o con Recetas apagado) no manda nada: el chat lo dice y la línea vuelve al
    cuadro de escribir. Los ficheros aparte de una receta de Skills le llegan copiados a esa sesión,
    que los lee sin preguntar: al lanzarla se copian a su carpeta propia
    (`run/opencode-recipe-files/<sesión>/<receta>/`, o `config/battuta-recipe-files` de la persona
    con el lanzador, dados a su usuario), recorriendo el árbol con `lstat` en cada nivel, sin seguir
    enlaces y con topes de profundidad (4), ficheros (200) y tamaño (20 MB en total); nunca se copia
    un `SKILL.md` ni nada con pinta de secreto (`secretLooking`); un nombre que empieza por punto
    (`.DS_Store`) se queda fuera y se dice, y una copia que falla se dice como «no se pudo copiar»,
    no como un enlace. Lo que se queda fuera se dice en un solo aviso `engine.recipeFilesLeft`, nunca
    dos, con su motivo y con lo que no llegó de ninguna manera. El bloque del mensaje dice la ruta de
    cada uno. Esa carpeta no se borra al arrancar (una receta lanzada antes de un reinicio la sigue
    encontrando): el barrido de `run/` del arranque la conserva (`keep` de la biblioteca), y se borra
    con su sesión. Las recetas no van en la copia de skills de
    OpenCode: no puede guardar una skill solo para la persona, y así nunca la arranca por su cuenta.
  - **Rutinas con otro asistente:** una rutina guarda `assistant` (sin él, Claude Code). Al
    crearla o al cambiar su asistente o su modelo se comprueba que van juntos: OpenCode con un modelo
    de un proveedor que lo usa (o sus modelos gratis), Claude Code con ninguno que solo use OpenCode;
    si no, no se guarda y se dice. Con OpenCode apagado, su rutina se ve y se edita, enseña su
    asistente y avisa de que no arrancará; cada ejecución falla con ese motivo y nunca arranca Claude
    Code. Una versión anterior de Battuta descarta el campo y la ejecuta con Claude Code. **Antes de
    que falle:** la fila (texto visible, también en móvil y con el teclado), Ajustes y Estado dicen
    si no arrancará, con el motivo y cómo arreglarlo. La página lo calcula con `appState.ready` y los
    proveedores que ya tiene; las pausadas no salen. `no-model` distingue «no hay modelos gratuitos
    ni proveedor» de «hay un proveedor y falta elegir el modelo». Estado agrupa una línea por motivo,
    con cuántas y sus nombres (cinco y «y N más»), y no las cuenta como avisos. El `.ics` no las
    incluye, y una ejecución bloqueada falla con el motivo y no crea sesión.
  - **Listas del formulario:** `enum` (el valor es lo que se ve, como siempre) o
    `oneOf: [{ "const", "title" }]`: un valor estable y la etiqueta que se ve. Lo que se guarda
    (rutinas, valores de Te toca) es el valor; lo que se ve, la etiqueta; el primer mensaje a la
    sesión lleva la etiqueta del `inputs.schema.json` de la receta que se ejecuta, en su idioma.
    `const` es un texto único en su campo; `title`, opcional; `enum` y `oneOf` no se mezclan.
    `propose_recipe` acepta cada opción como texto o como `{ value, label }`, y `read_skill` las
    devuelve igual, para que un cambio conserve los valores. Una rutina con un valor que la lista ya
    no tiene no arranca: queda «falta un dato», con el campo señalado.
  - **Incluidas en Battuta (Kit de Oficina):** doce recetas que vienen con Battuta, en español e
    inglés: resumir un documento, resumir una carpeta, acta de una reunión, redactar un correo,
    responder a un correo, presupuesto, traducir un documento y revisar un texto, y las cuatro de
    las rutinas incluidas (más abajo). Son skills
    estándar en el código, `src/kit/recipes/<es|en>/<nombre>/` (`SKILL.md` e `inputs.schema.json`),
    una carpeta entera por idioma con los mismos nombres (`kit-…`), los mismos campos y los mismos
    valores de lista. Excepción a la regla de los textos: los de cada receta viven ahí y no en
    los trozos de idioma (`src/shared/i18n/messages/{es,en}/`), porque «Hacer mi copia» copia la
    skill entera a las skills de la persona; los textos de la interfaz del kit sí están en los
    trozos.
    - **Capa:** `battuta-kit`, de solo lectura y la más lejana: en Recetas sale en su grupo
      «Incluidas en Battuta», en Skills como una capa más («Incluida en Battuta» en lugar de su
      carpeta), sin listar sus recetas, que están en Recetas, y llega a las sesiones en el paquete `battuta` (`/battuta:kit-…`), marcada para
      que el modelo no la use por su cuenta. Se lee en el idioma de la interfaz en cada lectura;
      al cambiarlo, o al encender o apagar Recetas, los paquetes se rehacen. Con Recetas apagado
      no aparece en ningún sitio. El idioma es el de cada persona (sección 8), y el paquete también,
      en su carpeta de datos.
    - **«Usar» y «Hacer mi copia»:** «Usar» abre su formulario como cualquier receta; «Hacer mi
      copia» la copia entera a «Tuya», en el idioma de ese momento y con el mismo nombre, donde se
      cambia con «Editar». La copia manda (en Recetas y en las sesiones) y la incluida dice
      «Usas tu copia»; una rutina que apuntaba a la incluida ejecuta la copia, con su formulario.
      Si una skill normal de «Tuya» tiene el nombre, gana la suya en las sesiones (no caben dos
      con el mismo nombre); la incluida dice «Una skill tuya se llama igual», sin «Usar» ni «Hacer
      mi copia», y una rutina que apunta a ella no arranca («recipe-name-taken»).
    - **Cuando cambia la incluida:** al hacer la copia se guarda en `kit-copies.json`, junto a
      «Tuya», la huella de la carpeta entera de la incluida (sus ficheros, no solo `SKILL.md`). Si
      una versión nueva de Battuta la cambia, la copia dice «La incluida ha cambiado», con «Ver qué
      cambió» —las instrucciones de la incluida y las de la copia, línea a línea, sin tocar
      nada— y «Quedarme con la mía», que apunta la huella nueva sin cambiar un byte de la copia.
      Una copia de antes de esta marca toma la huella de la incluida en su primera lectura, sin
      avisar, para que el siguiente cambio sí se vea. Nada se borra ni se sobrescribe solo.
    - **Por su nombre:** una rutina o una propuesta de rutina que nombra una receta sin decir su
      capa la busca primero en «Tuya» y después entre las incluidas; `read_skill` las lista
      aparte, de solo lectura. `propose_skill` y `propose_recipe` no aceptan el nombre de una
      incluida sin copia en «Tuya» (la taparía sin que se viera): se cambia la copia. Una copia o
      una skill apagada no ocupa el sitio de la incluida. Los campos opcionales de una receta
      (fuera de `required`) llegan a la sesión con `required: false` y se conservan al cambiarla.
    - **Desde la página** (`POST /api/library/save`): «Crear una receta a mano» (o «una skill») y «Editar» guardan en «Tuya» con
      las mismas comprobaciones que una propuesta (`check`, `checkRecipe`) y el mismo `save`, sin
      formato nuevo. Crear (`mode: 'new'`) no reemplaza nada (`exists`, 409). Cambiar (`mode:
      'change'`) lleva la huella (`etag`) de la pieza tal como se abrió, que cubre su `SKILL.md` y
      su `inputs.schema.json` y se comprueba dentro de la escritura (`changed`, 409); no cambia el
      nombre (se deriva del título al crear y no se vuelve a tocar), conserva el `id` de cada dato y
      guarda la copia de siempre. Pasar de receta a skill quita sus marcas y su formulario; de
      skill a receta escribe los dos. Los títulos de los datos no se repiten (`duplicate-title`).
      Una receta necesita Recetas encendido. `GET /api/library/edit` da la pieza como la muestra el
      editor, con su huella, y el detalle de una pieza (`/api/library/piece`) dice su huella y si
      se puede editar: solo las skills y recetas de «Tuya» que no son enlaces, con un formulario que
      el editor entiende entero (si no, `form-unsupported` y no se reescribe), y una receta solo con
      Recetas encendido (si no, guardarla la volvería skill sin que nadie lo eligiera). Cambiar sin
      huella responde `no-etag`. Un enlace no se edita: cambiarlo responde 404 y crear encima, 409
      `linked`.
    - **El editor** (`#/recipes/_new` y `#/library/_new`, con `?edit=<nombre>` para cambiar una;
      `_` no cabe en un nombre, así que no se confunde con una pieza): «Receta / Skill», qué hace y
      cuándo usarla, los datos de una receta (un dato nuevo recibe un `id` a partir de su pregunta,
      único, y no vuelve a cambiar), las instrucciones con «Insertar un dato», y tres pestañas: el
      formulario de Recetas de verdad, el mensaje que recibirá la sesión (`launchText`) y los
      ficheros que se escribirán, compuestos con el mismo código que el servidor
      (`src/shared/skill-format.ts`). Quitar un dato, cambiar su tipo o pasar una receta a skill se
      pregunta antes de guardar, diciendo cuántas rutinas tuyas la lanzan. Salir con cambios sin
      guardar pregunta, también al moverse dentro de Battuta: la página pregunta antes de cambiar de
      pantalla (`leaveGuard` en `web/src/store.ts`), así que quedarse conserva lo escrito y la
      dirección vuelve sin otra entrada en el historial. Un dato quitado no presta su `id` a uno
      nuevo; una receta incluida en Battuta con el mismo nombre se dice antes de guardar.
    - **Actualizaciones:** una versión nueva de Battuta cambia solo la capa incluida; las copias de
      la persona no se tocan nunca. Si cambia de idioma, su copia sigue en el idioma en que la hizo.
    - **Qué hacen:** leen PDF, imágenes y texto con el motor y los documentos de oficina con
      `read_document`; nunca la terminal ni programas del equipo. Entregan Word (resúmenes, acta,
      traducción, revisión) o Excel (presupuesto) con `export_file`; los correos, solo en el chat.
      Ninguna promete un PDF: se saca imprimiendo desde el visor o guardando desde Word. El
      resultado sale en el idioma del documento (o de lo que escribe la persona; la traducción, en
      el que se pide), y lo que no está en la fuente se escribe «sin dato».
  - **Rutinas incluidas:** cuatro plantillas, cada una una receta más del kit
    (`kit-morning-summary`, `kit-weekly-report`, `kit-due-dates`, `kit-new-documents`) y una ficha en
    `src/kit/routines.ts` con su id, su receta y su frecuencia (cada día o los lunes), sin textos:
    títulos y líneas en los trozos de idioma (`src/shared/i18n/messages/{es,en}/`). Se listan en
    `GET /api/routines` (`templates`) solo con Rutinas y Recetas encendidos, en el grupo «Incluidas
    en Battuta» de Rutinas, al final de la lista, y en los ejemplos de la portada.
    - **Su formulario** se abre en el detalle, con su dirección: `#/routines/tpl-<id>`, y `?own=1` para
      «Hacer mi copia». Empieza en el proyecto de `?project=`. Lleva antes de «Crear» los datos de `RunFacts` y «Probar antes de crearla», que abre la receta que usa.
    - **Crear:** `POST /api/routines/templates/:id/use {projectPath, time, values, own}` comprueba
      el sitio (`placeForbidden`), que sea un proyecto de la persona, la hora (`HH:MM`) y los
      valores contra el formulario de la receta, y llama a `Routines.add()`. Nada se crea sin
      «Crear». Con Recetas o Rutinas apagado responde `module_disabled`. `own` copia la receta a
      «Tuya» (`copyToOwn`) y la rutina la usa; si la copia ya estaba, la usa y lo dice (`reused`);
      si hay una skill normal con ese nombre, `name-taken`.
    - **Sin modelo ni «Auto»:** la rutina se guarda sin `model`, con «Aceptar ediciones» (puede
      escribir su documento sin nadie delante) y `template: <id>`. Cada ejecución toma el modelo por
      defecto de ese momento (Ajustes › Asistente), de Claude o de otro proveedor. Una versión
      anterior quita `template` al guardar y la ejecuta con el modelo por defecto de Claude Code,
      como cualquier rutina sin modelo.
    - **Neutras:** las cuatro recetas, como todas las del kit, nombran solo herramientas de
      Battuta, por su nombre (`read_document`, `show_file`, `export_file`), nunca las de un motor ni
      la terminal. Dejan un
      documento Markdown con la fecha en el nombre en `informes/` (`reports/` en inglés), entregado
      con `show_file`, y Word o Excel con `export_file` si se pide. Comparan con la lista «Ficheros
      vistos» del documento anterior para saber qué cambió. No envían nada fuera.
    - **Vuelta atrás:** una versión anterior no tiene esas recetas en su kit: la ejecución de la
      rutina no arranca (`recipe-unknown`), espera en Te toca como cualquier rutina cuya receta
      falta, y la rutina no se borra.
- **Descripción del proyecto:** un texto en Markdown de hasta 4.000 caracteres
  (`DESCRIPTION_MAX`), arriba en Resumen, encima de la caja de nueva sesión. Se edita desde «⋯» ›
  «Descripción…», con «Escribir» y «Vista previa», el contador y «Guardar»; Esc o «Cancelar»
  descartan. Se guarda en el `projects.json` de la persona (`description`), nunca en la carpeta del
  proyecto, y se lee aparte (`GET /api/projects/:id/description`), así la lista de proyectos no la
  lleva; `POST /api/projects/:id {description}` la cambia. `''` es «sin descripción»: un Mi Espacio o
  un demo vaciados se quedan vacíos. Sin nada escrito, Mi Espacio y el demo enseñan su propio texto
  en el idioma de la página, que pone el cliente. Se dibuja con el mismo módulo de Markdown y el
  mismo saneado que el chat; las imágenes y los diagramas no se dibujan ahí. Una versión anterior
  descarta el campo al guardar `projects.json`. No llega a las sesiones como contexto.
- **Dónde va lo que Battuta crea por defecto:** Mi Espacio y el proyecto de ejemplo en
  `<home>/Battuta`, y «Clonar» en `<home>/Projects` (salvo `BATTUTA_CLONE_DIR` o Ajustes), donde
  `<home>` es la carpeta personal (`HOME`). Una Battuta con su propia carpeta de datos (un
  `BATTUTA_HOME` que no es `<home>/.battuta`, como una de pruebas) los pone al lado de esa carpeta,
  en su carpeta madre, nunca en la carpeta personal; dentro no, porque la carpeta de datos es un
  sitio prohibido. El contenedor (`BATTUTA_HOME=/data/home/.battuta`) y una instalación normal no
  cambian; con una extensión de varias personas tampoco, porque allí `BATTUTA_HOME` es la carpeta del
  servidor y cada persona tiene la suya. Los proyectos que ya existen guardan su ruta y no se mueven.
  `<home>/Battuta` se usa aunque ya exista con cosas dentro, sin preguntar (el estado lo dice en
  `firstTime.parentHasContent`, pero la página no pregunta), salvo en dos casos: si es la propia
  instalación de Battuta (la misma carpeta, vista a través de enlaces y de mayúsculas: un `git clone`
  hecho en `~/battuta` en un Mac o un Windows, que no distinguen mayúsculas) o si es un repositorio
  git propio (su ejemplo enseñaría los commits de ese repositorio). Entonces Mi Espacio y el ejemplo
  van a `<home>/Battuta-workspace`, que se crea o, si ya es una carpeta de verdad, se adopta; un enlace
  o un fichero ahí se rechaza, como en `<home>/Battuta`. Si el repositorio abarca también esa carpeta
  (una carpeta personal guardada en git), no cambia nada. Un Mi Espacio que ya existe sigue donde
  está, también dentro de la instalación, y el ejemplo va a su lado. «Clonar» no usa esta carpeta.
- **Mi Espacio:** el sitio de la persona para preguntas sueltas y borradores. Se crea sin
  preguntar al abrir la pantalla de la primera vez (`POST /api/first-time {action: 'start'}`), en la
  carpeta `my-space` (el mismo nombre en cualquier idioma, como `demo-project`) dentro de
  `<home>/Battuta` (o `<home>/Battuta-workspace`, arriba), marcado `space` en `projects.json` y sin nombre guardado: en pantalla sale
  «Mi Espacio» o «My Space» según el idioma de la persona. Una carpeta `my-space` de verdad que ya
  esté ahí se adopta tal cual, sin escribir nada dentro y conservando lo que Battuta sabía de ella;
  un enlace o un fichero con ese nombre se rechaza (`exists`). Si ya hay un Mi Espacio, `start`
  devuelve ese; uno quitado de la lista ofrece «Devolver». La pantalla no lo nombra; si no se pudo
  crear, dice por qué con «Reintentar», y «Empezar» sigue funcionando. La tarjeta de Proyectos, en una instalación de antes sin Mi Espacio, hace
  lo mismo con un clic. Los Mi Espacio que ya existen no se renombran ni se mueven: Battuta los
  reconoce por su marca. La primera vez es hoy del servidor (`settings.firstTime`):
  con varias personas, solo la primera ve su pantalla; las demás tienen la tarjeta de Proyectos y la
  pregunta del proyecto demo, que es de cada una.
- **Primeros pasos:** al crear Mi Espacio en una instalación nueva (la bienvenida sigue pendiente),
  Battuta los abre para esa persona, una sola vez: `firstSteps: 'open'` en su `ui.json`, que llega a
  todas sus pestañas. Son hechos, no tareas (`web/src/first-steps/`): pedir algo (una sesión que no sea
  de una rutina ni del proyecto demo), un proyecto propio aparte de Mi Espacio y el demo, una cuenta de
  correo (con el módulo Correo), los avisos encendidos y una rutina (con el módulo Rutinas). Cada paso
  abre su pantalla: la Guía, Proyectos › Añadir, Ajustes › Correo, Ajustes › General › Avisos y Nueva rutina; el
  primero lleva cuatro ejemplos que se escriben en la caja de Mi Espacio, sin enviarse (`launchDraft`).
  «Quitar» o tenerlos todos hechos guarda `'closed'`, y no vuelven solos aunque un hecho se pierda.
  `FirstSteps` es una pieza que cualquier pantalla puede colocar; hoy, la portada de Te toca. La guía
  entera (`FirstStepsGuide`, Ajustes › Acerca de › Primeros pasos, `#/settings/firstSteps`) está
  siempre, en cualquier instalación: los pasos con sus instrucciones e ideas, «Tu asistente y sus
  modelos», «Prueba una receta con algo tuyo» y el botón que los muestra o los quita de Te toca. Una
  versión anterior los dejaba como tareas de Mi Espacio (ids `first-step-…`): siguen en Tareas como
  estaban y Battuta no las toca; sin `firstSteps` guardado, el bloque sale solo mientras quede una de
  ellas abierta, y una hecha o descartada allí cuenta su paso como hecho.
- **La pantalla de la primera vez:** una sola, para una instalación nueva (`settings.firstTime` o
  `settings.prepare` pendientes; una instalación de antes que esperaba en su paso del arranque ve esta).
  El selector de idioma, el asistente (una línea con el que está listo y «Cambiar», o las tres formas
  de tener uno), la casilla marcada «Crear un proyecto de ejemplo» y «Empezar», con lo que va a hacer
  debajo como su descripción. «Ahora no» sale solo sin ningún asistente listo y entra sin él. Las
  dos llaman a `POST /api/first-time {action: 'begin', demo}`, que hace el ejemplo si la casilla
  quedó marcada (uno que ya está se usa; una carpeta `demo-project` ajena contesta la pregunta y no
  hace nada; otro fallo no contesta nada y la pantalla deja reintentar), contesta la pregunta del demo
  de esa persona, guarda `firstTime: 'done'` y `prepare` (`done` con un asistente listo, `skipped`
  sin él) en una sola escritura, y dice dónde entrar (`land`: el ejemplo o Mi Espacio). Con la
  casilla marcada, un asistente listo y Recetas encendido, además lanza la primera prueba del ejemplo
  (el acta, con la receta `kit-meeting-minutes` del Kit y las notas adjuntas) como sesión del primer
  asistente listo en «Edita sin preguntar» (`acceptEdits`), el modo que ya existe para todos (edita sin preguntar solo
  dentro de la carpeta del ejemplo; un comando o algo fuera sigue preguntando), y la página entra en
  esa sesión (`session`). «Empezar» es la confirmación de ese envío, y la pantalla lo dice debajo del
  botón (y que gasta de la clave, si se trabaja con una). Si no puede lanzarse (las notas no están,
  la receta no arranca), se entra en el ejemplo con «Prueba esto». El chat enseña ese primer mensaje
  en palabras («Haz el acta de la reunión a partir de notas-reunion.docx.»), no la orden de la receta;
  la sesión guarda el mensaje de verdad. Con «Descargar y empezar», «Empezar» se guarda antes en el
  servidor (`{action: 'order', demo}`, `settings.firstRunOrder`, `null` lo quita al «Cancelar»):
  cuando OpenCode queda listo, el servidor lo hace solo, esté la página abierta o recargada, y el
  acta va siempre con OpenCode (`begin` con `try`), nunca con otro asistente que ya estuviera listo;
  el estado lo lleva en `firstTime.order` para que una página recargada vuelva a la descarga, y el
  evento que lo contesta dice dónde entrar (`firstTime.land`). La descarga vive en el proceso: si
  falla o se para, la orden se borra (también la página la quita al fallar o al cambiar de forma), y
  al arrancar se borra la que no tiene ni descarga ni programa. Las dos a la vez (la página y el
  servidor) dan una sola sesión: la segunda recibe la misma respuesta. Con la bienvenida ya guardada
  (que se guarda antes de lanzar el acta) no se lanza nunca otra, tampoco tras un reinicio. En un
  ordenador, si el perfil no se había contestado, queda `office` antes de guardar la bienvenida, sin
  preguntar: el aviso de git ofrece después las herramientas de desarrollo. En un servidor (contenedor,
  `BATTUTA_PUBLIC_URL`, una extensión de varias personas) la pregunta del perfil sigue después de la
  pantalla, para quien lo instala. La página entra en `land` cuando ya no queda ninguna pregunta.
- **Proyecto demo:** una empresa inventada en la carpeta `demo-project` (el mismo nombre
  en los dos idiomas; en pantalla, «Proyecto demo» o «Demo project»), junto a Mi Espacio, en la
  misma carpeta que lo contiene, o donde iría Mi Espacio (`<home>/Battuta` o `<home>/Battuta-workspace`). Con estrella y sin git.
  - **Contenido**, con los nombres en el idioma del demo: en español `notas-reunion.docx`,
    `ventas.xlsx`, `vencimientos.xlsx`, `contrato-v1.docx`, `contrato-v2.docx`,
    `facturas/factura-001.pdf` a `003` y `bandeja/` con dos documentos; en inglés `meeting-notes.docx`,
    `sales.xlsx`, `deadlines.xlsx`, `contract-v1.docx`, `contract-v2.docx`, `invoices/invoice-001.pdf`
    a `003` e `inbox/`. Un demo creado antes conserva sus nombres hasta «Dejar como nuevo». En la raíz,
    `LEEME.md` (`README.md` en inglés), que se copia tal cual para que Ficheros lo enseñe y lo lea
    cualquier asistente: quién es la empresa, qué hay en cada fichero y seis cosas para probar. Word y
    Excel se hacen al crearlo desde Markdown y CSV (`src/kit/demo/<es|en>/`) con el conversor de
    `export_file`, y sus fechas son relativas al día en que se crea. Los PDF van ya hechos en el
    repositorio; los escribe `scripts/make-demo-pdfs.ts`, sin nada variable, y una prueba compara
    sus bytes.
  - **Dos marcas:** `demo: true` en `projects.json` y el fichero `.battuta-demo` (fecha, idioma y el
    id de la persona, el mismo que guarda su `demo-project.json`) dentro de la carpeta, escrito
    antes que nada y nunca enseñado en Ficheros. Con varias personas en un mismo home, la carpeta
    es el sitio del demo de todas: el id dice de quién es, y para las demás es «ajena». Es el demo
    de la persona si la carpeta se llama exactamente `demo-project`, está en su `projects.json` y
    lleva su fichero marca; solo entonces la tarjeta lo enseña y se puede mandar a la papelera
    («Dejar como nuevo», «Borrarlo», «Deshacer»). Al cargar, la marca del registro se repone donde
    una versión anterior la quitó (con su fichero marca, en el sitio del demo: junto a Mi Espacio o
    donde iría Mi Espacio; un fichero marca en otro sitio no convierte nada en el demo) y se quita
    (la estrella se queda: puede ser de la persona) donde la carpeta está sin su fichero marca
    (borrada a mano y hecha otra, o de otra persona), que pasa a verse como «ajena». Un fichero
    marca sin id, o con otro, nunca es de la persona, y mirar no escribe nada. El id se crea con el
    demo o al contestar la pregunta, nunca al arrancar; sin id, ninguna carpeta es de la persona.
    El arranque no se para por este fichero: si no se puede escribir, se dice en el registro; si
    está roto, se aparta (`.broken-<hora>`), no se escribe otro en su lugar, y hasta el próximo
    arranque el demo es «no se sabe» (`unknown`): la tarjeta lo dice y todas sus acciones
    responden `not-demo`.
  - **La pregunta:** una vez a cada persona, en cuanto hay un punto de partida elegido, sea el que
    sea. La
    respuesta vive en `<datos de la persona>/demo-project.json` (`{offer: 'ask' | 'answered', owner?, tries?}`),
    nunca en `settings.json`. Una carpeta de datos nueva empieza en `ask`; una que ya tenía
    `projects.json` o `routines.json` se marca `answered` sin preguntar. «Crear» y «Ahora no» la
    contestan.
  - **Gestión:** `GET /api/demo-project` y `POST /api/demo-project {action: 'create' | 'reset' |
    'remove' | 'undo'}`, más `POST /api/demo-project/answer`; sin módulo. La tarjeta de Recetas
    (solo con Recetas) y la sección «Proyecto de ejemplo» de Ajustes › Acerca de ofrecen «Crear», o «Abrir»,
    «Dejar como nuevo» y «Borrarlo». Nunca se crea encima de una carpeta que esté, ni vacía: el
    error dice que se renombre o se borre. «Dejar como nuevo», «Borrarlo» y «Deshacer» piden
    `confirm` (la página pregunta antes, con las sesiones abiertas y las rutinas que tiene), se
    rechazan con una sesión trabajando en él, y mueven la carpeta a la papelera de Battuta antes de tocar nada más:
    si eso falla, nada cambia; si falla crear la nueva tras la papelera, el error trae el
    `trashId` para «Deshacer». En otro disco se copia y después se borra; una copia que falla no
    borra nada. «Deshacer» solo acepta la entrada de la papelera que salió exactamente de la carpeta
    del demo. Las rutinas del demo no se borran.
  - **«Prueba esto»:** en la página del proyecto demo, bajo sus cifras y encima de la caja de nueva
    sesión y de sus sesiones, seis propuestas (`src/shared/demo-tries.ts`), cada una con un título y una línea de lo
    que se obtiene: el acta de la reunión (receta `kit-meeting-minutes` con las notas adjuntas),
    contestar al cliente (`kit-reply-email` con la petición adjunta y sus tres campos obligatorios
    rellenos, que la persona puede cambiar, y una indicación para que deje la respuesta en un
    documento), qué vence pronto (`kit-due-dates` con la hoja en su campo), comparar las dos
    versiones del contrato (un mensaje en la caja de nueva sesión), resumir las ventas del año
    (`kit-summarize-document` con la hoja adjunta) y pasar las facturas a un Excel (un mensaje con la
    carpeta `facturas`, que nombra la herramienta de Battuta para leer documentos: lista la carpeta y,
    ahora lee los PDF; sin nombrarla, un modelo gratuito pedía la terminal para listarla). Una receta abre su formulario
    con lo de la propuesta ya puesto; un mensaje queda escrito, sin enviar: nada se lanza ni gasta sin que la persona lo
    confirme, con el asistente que elija. Cada propuesta deja un documento en Entregables. Sale en el
    idioma del demo (el de su marca), porque los nombres de sus ficheros son los de ese idioma. La
    vista del demo trae `lang` y `tries`: las propuestas cuyos ficheros encuentra el servidor por su
    papel (un fichero o carpeta de verdad, nunca un enlace, con el nombre del idioma del demo o el del
    otro), así que un demo de antes, con los nombres en inglés, también las tiene; la que no
    encuentra un fichero no sale. Con Recetas apagado, solo las de mensaje. «Cerrar»
    (`POST /api/demo-project/tries {closed: true}`) guarda `tries: 'closed'` en el
    `demo-project.json` de la persona; «Dejar como nuevo» lo quita. Una lista de botones con texto,
    bajo su encabezado, cada uno nombrado por su título y descrito por su línea.
- **Historial:** versiones de cada fichero sin git, por fecha y con «Volver a esta».
- **Actividad:** turnos, herramientas, skills, subagentes, hooks y mensajes de una sesión en el
  tiempo, calculados en el servidor a partir del transcript (`GET /api/sessions/:id/activity`).
  Con la pestaña abierta y la sesión trabajando, la vista se pone al día sola. No abre otro canal:
  cada evento del flujo en vivo de esa sesión (y cada reconexión) avisa a la pestaña, que pide
  `?since=<revisión>` como mucho una vez por segundo (más espaciado en vistas grandes, según
  `refresh.afterMs`), una vez cada 5 s mientras trabaja, por lo que escriben subagentes y hooks
  sin evento de chat, y dos veces más al parar (a los 2 s y a los 10 s), por lo que escriben los
  hooks de Stop y los subagentes de fondo. El servidor contesta «sin cambios», solo los eventos nuevos o cambiados y los
  ids que salen (una revisión que no conoce, por ejemplo tras un reinicio, recibe la vista entera),
  así que al reconectar no se duplica ni se pierde nada. Lee solo los bytes añadidos al transcript
  desde la última lectura y guarda las líneas ya leídas solo de las sesiones que trabajan y alguien
  mira: entre todas, como mucho 256 MB de transcript (se sueltan antes las pedidas hace más
  tiempo), y se sueltan al parar la sesión o tras un minuto sin peticiones. Los topes de bytes y de
  eventos (`ACTIVITY_CAPS`) siguen igual. Con la pestaña
  cerrada o la página oculta no se pide nada. La vista sigue el borde derecho hasta que la persona
  hace zoom, se desplaza atrás o abre una ventana; entonces se queda quieta y aparece «Ir a ahora»,
  que devuelve el foco a la línea de tiempo. Lo nuevo se anuncia al lector de pantalla con una
  frase como mucho cada 15 s (lo que espera se dice a su hora aunque no llegue nada más), y con
  movimiento reducido no hay animaciones. Servidor y página ordenan los eventos igual (por tiempo y
  por id, sin depender del idioma), y dos eventos con el mismo id se distinguen con «#2», «#3».

## 7. Módulos

Todo lo que Battuta tiene está en un registro único. En Ajustes › Avanzado › Módulos y aplicaciones se ve por categorías
(Núcleo, Oficina, Técnico y Conectar), con el punto de partida y un interruptor por pieza. Núcleo va
siempre encendido. El registro solo tiene lo que está hecho: lo
que aún no existe no sale como «Próximamente», se sigue en su issue. Un `settings.json` que nombra
un módulo que el registro no conoce (de una versión más nueva, o uno de los que salían como
«Próximamente» antes de la primera versión pública: `kanban`, `ide`, `preview`, `engines`,
`mcpApps`) carga igual: ese id no enciende nada, el resto de la elección vale y el id
se conserva al guardar.

Un módulo **oculto** (`hidden`) sigue en el código pero no se ofrece a nadie hasta que se decida:
está apagado en los dos puntos de partida, no tiene interruptor ni sale en Ajustes › Avanzado › Módulos y aplicaciones, un cambio
guardado antes no lo enciende, sus rutas responden como un módulo apagado y su comprobación de Estado
no sale. Lo que guardó se queda como estaba. Hoy lo están Carpetas conectadas (`connectedFolders`): necesita un remoto de rclone creado en una terminal, y le faltan las subcarpetas, los errores
con su motivo y rclone en el contenedor; su `connected.json` se conserva sin uso.

Un módulo **base** (`base`) es lo que otros necesitan y no se elige por sí mismo: no tiene
interruptor ni sale en Ajustes › Avanzado › Módulos y aplicaciones, no se guarda nada suyo (un cambio guardado antes no se
lee) y está encendido cuando lo está un módulo que lo necesita y lo que él necesita. Lo que dice
Ajustes que necesita un módulo atraviesa la base: Paneles «Necesita Entregables». Hoy lo es Páginas
(`pages`), la base de Paneles.

**El punto de partida.** En un ordenador, una instalación nueva empieza en `office` sin preguntar
(«Empezar» de la primera vez lo guarda) y el aviso de git ofrece el resto. En un servidor, el primer
arranque pregunta, después de la pantalla de la primera vez, «¿Necesitas herramientas de desarrollo?»
(`FirstStart`, `POST /api/modules/profile`): «Sí, programo» empieza desde `development` y «No, trabajo
con documentos» desde `office`; cada respuesta dice lo que cambia, y debajo, que se cambia después en
Ajustes › Avanzado › Módulos y aplicaciones. Los ids (`modules.start`) no cambian; en pantalla se llaman «Con herramientas de
desarrollo» y «Sin herramientas de desarrollo», y «Personalizado» tras cambiar un módulo. La cabecera
no tiene interruptor de perfil.

**Manda el módulo.** Lo que se ve depende del módulo, nunca del nombre del perfil: el contexto (que
un proyecto no tenga git, por ejemplo) solo oculta, nunca enciende. Las normas de privacidad son las
mismas para todos: los avisos de proveedores externos y de modelos gratuitos salen a todos, y la
pestaña Instrucciones tiene un solo nombre. Una excepción: los worktrees que ya existen siguen a la
vista en el proyecto y se pueden limpiar aunque Worktrees esté apagado, porque lo que vive en uno se
pierde con él.

**El aviso de git.** Al abrir, en el escritorio, la página de un proyecto con repositorio git con
Control de versiones apagado (nunca en sus sesiones; `GitOffer` solo lo pinta `ProjectHome`), una franja discreta arriba dice «Este proyecto usa
git. ¿Encender las herramientas de desarrollo?» con «Encender» y «No, gracias». «Encender» enciende
Control de versiones, Worktrees y Terminal, cada uno aparte (uno que falla deja los otros encendidos
y el aviso dice cuál falló, con «Ir a Módulos»). Cualquiera de las dos respuestas se recuerda para
ese proyecto, por persona, en `ui.json` (`gitOfferDismissed`, hasta `MAX_GIT_OFFERS` ids). En un servidor
(`capabilities.server`) no sale: los módulos son de toda la instalación y se deciden en Ajustes ›
Avanzado › Módulos y aplicaciones.

**La portada del proyecto.** Cabecera con la descripción (gris, dos líneas, «Editar») y una línea de
datos: rama, cambios y worktrees solo con git y sus módulos; esta semana (`/api/usage?range=week&project=`)
y el tamaño. Si algo espera en el proyecto, su cabecera lleva «N te esperan»
(`projectCounts(path).yourTurn`, la misma cifra de la pestaña), que abre `#/your-turn?project=<id>`; con
0 no sale. Tres cifras llevan a su vista: sesiones abiertas y lo que espera (pestaña Sesiones, en Te toca),
entregables nuevos (estado `new` o `glimpsed`; sin el módulo, no sale) y la próxima rutina (sin
Rutinas, no sale). Los paneles (`PROJECT_PANELS`: lo que espera, últimas sesiones, worktrees, últimos
entregables, Paneles, recetas y rutinas, versiones) se pliegan desde su título; lo plegado se guarda por
persona en `ui.json` (`projectFolds`: por id de proyecto, los paneles plegados; hasta
`MAX_PROJECT_FOLDS` proyectos, primero sale el tocado hace más). Un bloque roto o con ids raros se lee
como nada plegado y nunca se lleva el resto del fichero; el servidor rechaza un id que no cumple
`isProjectFoldId` y la página no lo manda. Una versión anterior que reescriba `ui.json` pierde el
bloque, y con él solo lo plegado. Lo plegado a mano en la columna de Sesiones va igual, en su propio
bloque (`sessionFolds`, por id de proyecto `true` o `false`), con el mismo tope y la misma lectura.

Las cifras salen cuando alguna no es cero, y cada panel cuando tiene algo; donde faltan Paneles, Conectores
o recetas y rutinas queda el botón que hace el primero. En un proyecto sin ninguna sesión (tampoco de
fuera), que no sea el demo, `ProjectStart` pone bajo la caja unos ejemplos (`AskExamples`, de código solo
con herramientas de desarrollo) que se escriben en ella sin enviarse, y «Añadir documentos», que los sube
a su carpeta; el gasto de la semana sale con la primera sesión.

**Una sola caja.** Todo lo que se escribe a un asistente pasa por `Composer`
(`web/src/components/composer/`): modo `launch` (Nueva sesión, la portada, la Guía) y modo
`session` (el chat), con el mismo marco, la misma barra, los menús `/` (sin recetas) y `@` y la
misma línea fija debajo. Su estado compacto (la portada) es una línea que se despliega al usarla y
se pliega vacía cuando se pulsa o se enfoca algo fuera. Su estado apagado (`ComposerOff`) es el de
una sesión de solo lectura, una de fuera de Battuta o una ejecución en la nube. En la barra, el medidor
de contexto es una barra fina (marcada desde el 80 %) y el porcentaje, con su frase entera en el
tooltip y para un lector; el reloj es «Cuándo», con su nombre para un lector y una pista en el
tooltip: parado, «Más tarde» y su menú de siempre; con un turno corriendo, «Cuándo: Ahora» o
«Cuándo: Al acabar», y su menú lleva arriba «Ahora» y «Al acabar» (una opción de radio cada uno) y
debajo «Programar». «Al acabar» se ve sin abrir el menú —el texto junto al reloj, en el acento, y
Enviar dice «Encolar»— y vuelve a «Ahora» cuando el turno acaba, con el menú cerrado o abierto.
El motor y el modelo se encogen hasta su icono, nunca por debajo, y sus nombres se cortan
con «…» dentro de su botón: nunca se pintan uno sobre otro. En una sesión el motor es fijo: apagado
pero alcanzable con el teclado, dice por qué al pulsarlo. Con el lienzo abierto (el chat al 38 %), el
motor es su icono (su nombre en la etiqueta y el tooltip) y la barra va en dos filas, el grupo de la
derecha debajo, igual parada que trabajando. Ni la página ni el chat tienen scroll horizontal
(`test/e2e-session-width.test.ts`, a 1100, 1280 y 1440 px con el lienzo abierto y cerrado); el texto
oculto entero de un título corto (`ShortText`) queda dentro de la caja que corta el título.

- **Sin Worktrees:** la cabecera de una sesión y las listas no dicen «en main» (solo hay un sitio);
  la cabecera del proyecto no cuenta worktrees. Cerrar una sesión que trabaja, el archivo de
  inactivas, el borrador de una rutina («En la carpeta del proyecto») y Ajustes › Permisos no hablan
  de worktrees; si la sesión ya trabaja en uno, el aviso de cerrar dice en llano qué pasa con esa
  copia. Ficheros busca «en el proyecto» siempre que la
  sesión trabaja en la carpeta principal.
- **Sin Control de versiones:** el panel del proyecto no tiene el bloque de git; Ficheros no tiene
  su leyenda; Detalles de la sesión no cuenta las líneas cambiadas (el contexto, las columnas de
  tokens y el coste se quedan); Instrucciones va en su vista llana; que git falte no cuenta como
  aviso en Estado, y Historial no ofrece `xcode-select`. Ajustes no ofrece «Clonar» ni el autor de
  los commits. Al borrar un proyecto no se habla de commits, stashes ni ramas: si git sabe de trabajo
  que no está guardado en otro sitio, la primera línea de lo que se pierde lo dice en llano (y, si no
  pudo comprobarlo, que no se pudo), aunque no haya sesiones ni rutinas.
- **Sin Terminal:** el menú de la sesión no ofrece «Llevar a la terminal»; en la cuenta de Claude no
  sale «Iniciar sesión» (que abre la terminal de Estado) sino solo «Copiar la orden», y una carpeta
  vacía no sugiere abrir Terminal.
- **Sin ninguna herramienta de desarrollo** (`technicalOn()`): Actividad sale solo en una sesión con
  eventos de una coordinadora (ver «La coordinación de una sesión»); Ultracode se ofrece solo
  encendido, para verlo y apagarlo; Ajustes › Avanzado › Trazas, solo si está encendida; una sesión de
  fuera abierta en el IDE dice «tu editor» en su vista, su menú, Te toca, Entregables, la lista de
  proyectos y la columna de sesiones, al pararla y al borrarla, en la franja y el «Seguir» de una
  abierta también fuera, en Uso y en Ajustes (avisos, apagar Claude Code), con textos gemelos
  `…Office` en los dos idiomas (`officeKey`); el aviso del sistema de una que pide permiso lo escribe
  el servidor con la misma regla (`technicalIn`). Siguen con «IDE» la descripción del módulo y dos
  frases que escribe la sesión en el servidor (al retomar lo escrito fuera, y al no poder reintentar
  una que se llevó fuera).
- **Para todos:** el modelo se nombra «Proveedor · Modelo» con el proveedor atenuado, y el
  de por defecto, «Por defecto (Claude · Opus 5.5)», con el nombre que da el catálogo en cada
  momento; la referencia guardada no cambia. Los permisos se llaman por lo que hacen, con el nombre
  de Claude Code en la ayuda. En el chat, un cambio a un fichero se dice en pasado («Cambió», «Creó»,
  «Borró»). «Que responda a otra sesión» es un enlace en la caja de una sesión nueva y una entrada
  con su ayuda en el menú «⋯», junto a «Coordinar otra sesión». Las dos entradas del menú abren una
  lista de las sesiones abiertas que se pueden elegir (las libres también, nunca las cerradas): el
  proyecto de la sesión primero y luego los demás, por su sesión más reciente, y dentro de cada uno por
  última actividad (último turno, si no último cambio, si no creación). Arriba, un buscador por nombre
  de sesión o de proyecto (sin mayúsculas ni acentos) que tiene el foco al abrir, salvo en una pantalla
  táctil; ↓ baja a la lista, las flechas la recorren e Intro en el buscador elige la primera. Cuántas
  hay se anuncia al lector de pantalla, y una lista larga se desplaza dentro del menú, también en el
  móvil. La caja de una sesión nueva ordena sus coordinadoras igual. El árbol de sesiones no sale para
  una sesión sola. Te toca enseña sus atajos solo con tarjetas; Rutinas lleva lo de la nube al
  final mientras no haya ninguna; Skills no enseña la capa vacía de `~/.claude/skills`; Estado
  reparte sus líneas (`stateLines` y `groupLines`, `web/src/status-lines.ts`) en «Por resolver» (lo
  que falla, con su botón; el número de avisos de Estado y de la cabecera, `warningCount`, cuenta esas
  mismas líneas más los proveedores que fallan y están en uso), los proveedores si alguno falla (uno
  que no se usa, o con un solo fallo aún sin repetir, se enseña a la vista y dice que no cuenta), «Recomendado» (una copia de seguridad que nunca se ha hecho,
  mientras no se esté haciendo ni haya una diaria en marcha: se ve igual de bien, pero no falla nada
  y no suma al número de avisos; una copia que falla sí, en «Por resolver»), «Ten en cuenta» (lo que va bien
  pero lleva una nota de coste, de permisos o de datos, como «cada mensaje se cobra a precio de
  lista»: nunca se pliega), «Opcional» (lo que se puede
  encender) y «En orden», plegado con sus nombres a la vista; los proveedores que responden y «Tus
  proyectos» —la misma lista que Proyectos y sus «Quitados»— van también plegados; Estado
  pliega las versiones de Node, Claude Code y git, la clave maestra (salvo «solo variables de
  entorno», que pide actuar) y la carpeta de datos en «Detalles técnicos», salvo que avisen (un aviso
  de las claves dice qué hacer en llano y deja su variable o su fichero en «Detalles técnicos»;
  los errores de Correo, Copia de seguridad, Trazas, Recetas, Conectores, el fallo de un paso de un
  flujo, la clasificación del correo y el arranque, lo mismo bajo un «Detalle técnico» plegado,
  `web/src/components/TechDetail.tsx`, que se enseña en `#/design`), y el
  Python de las rutinas bajo su nombre salvo si falta, falla, se descarga o sus pasos no quedan del
  todo encerrados. Los tokens de la semana
  de un proyecto son el tooltip y la descripción de su coste en la cabecera (que lleva a Uso), y los
  de Uso van en «Detalles de tokens». Sesiones coordinadoras está en Ajustes › Avanzado, y
  Niveles pliega permisos y reservas de cada nivel en «Reservas y permisos», abierto si el
  nivel tiene su propio modo de permisos. Los pliegues son la
  hoja que se pliega del esquema de diseño (`Sheet` con `fold`).

Al apagar un módulo desaparecen su pantalla, sus rutas, sus herramientas y su parte de la nota de
inicio de las sesiones nuevas. No se borra nada: al encenderlo vuelve todo como estaba. Las
dependencias se avisan y se arrastran: encender una pieza enciende lo que necesita; apagarla apaga
lo que la necesita.

## 8. Portabilidad, idiomas y pruebas

- **Un comando para instalar y otro para arrancar:** `npm install` y `npm start`. Sin Homebrew, tmux
  ni compilación nativa en el núcleo.
- **Lo de cada sistema, en `system/`:** una implementación por sistema operativo; si falta algo,
  Battuta funciona sin ese extra y lo dice en Estado.
- **Rutas del sistema, nunca escritas a mano:** `os.homedir()`, `os.tmpdir()`, `path.join`. Una prueba
  (`test/no-user-paths.test.ts`) falla si el código escribe a mano la carpeta de un usuario.
- **Sin scripts de shell como pieza necesaria:** todo en TypeScript; los comandos externos se lanzan
  sin shell, con sus argumentos en lista.
- **Interfaz traducible desde el primer día:** las mismas claves en `es` y `en`; ningún texto de
  interfaz escrito en el código.
- **El primer idioma**: el que elige la persona manda siempre. Se elige en Ajustes ›
  General o con el selector de la pantalla de la primera vez, que sale con
  el idioma de la página ya marcado y cambia la pantalla al momento. Se guarda en el `ui.json`
  de la persona (`language`), nunca en el `settings.json` del servidor: con varias personas,
  cada una tiene el suyo. Un `language` del `settings.json` (lo escribía una versión anterior)
  se sigue leyendo, por debajo
  del de la persona. El arranque y el lanzador del escritorio leen lo mismo (`chosenLang`). Sin elección, en el escritorio es el del sistema (`LC_ALL`,
  `LC_MESSAGES`, `LANG`); en un servidor, el del navegador (`Accept-Language`): la página sale en el
  de cada navegador y la primera petición con sesión de cada persona que lo trae lo guarda como
  `detectedLanguage` en su `ui.json`. No cuenta como elección y vale para sus demás páginas, los
  textos del servidor y después de reiniciar. Un idioma que Battuta no tiene da inglés en esa
  página y no se guarda; sin la cabecera, el del sistema.
- **Las sesiones contestan en ese idioma.** El texto que Battuta da a cada sesión al empezar, el
  mismo para Claude Code y OpenCode (`src/wiring/session-context.ts`), pide contestar y contar lo
  que hace en el idioma de Battuta, leído al empezar cada sesión: un cambio en Ajustes llega a la
  siguiente. Lo que escribe la persona manda: un mensaje en otro idioma se contesta en ese. El
  código, las órdenes y los nombres de fichero no se traducen.
- **Windows de primera**, en el modo de una persona: procesos sin señales de Unix, rutas con unidad,
  finales de línea y permisos distintos. La integración continua corre en los tres sistemas cada
  noche sobre `main`, a mano y en el pull request que lleva la etiqueta `full-ci`; los demás pull
  requests, solo en Linux (`scripts/ci-scope.ts` dice si tocan código que depende del sistema). La suite pasa en los tres, y un fallo
  en cualquiera de ellos pone la matriz en rojo. git funciona igual que en macOS y Linux: donde las
  órdenes de git apuntan a un sitio vacío, en Windows es un fichero vacío propio de Battuta y no el
  dispositivo nulo (`gitNowhere`, `src/system/git-head.ts`).
- **Pruebas automáticas:** un engine falso que reproduce los mensajes del SDK; `system/` con datos de
  ejemplo y carpetas temporales; pruebas de seguridad (sin sesión, otro `Host`, otro `Origin`, un GET
  que intenta cambiar algo); pruebas de fronteras; las mismas claves de idioma; y `npm run check`
  en el CI de cada pull request. Antes de cada push, un hook pasa el check rápido: tipos, secretos,
  licencias, los mensajes de los commits, las pruebas que se pasan siempre y las de lo que cambió.
  Las pruebas no dependen del idioma de la máquina: la que mira un texto fija el idioma.
- **Ningún secreto en el repositorio:** `npm run check:secrets` y un hook antes de cada commit.
- **El motor que trae el SDK, al día:** Dependabot propone una vez por semana, en un PR agrupado,
  las versiones nuevas de npm (el Agent SDK entre ellas) y en otro las de Actions. Con un SDK nuevo,
  el PR se fusiona tras pasar el CI y las pruebas reales (`scripts/smoke-live*.ts`).
- **Dependencias con licencia compatible:** `npm run check:licenses` falla con una licencia que no
  esté en la lista permitida (MIT, ISC, BSD, Apache 2.0 y otras permisivas); nunca GPL, LGPL ni
  AGPL. En una copia sin `node_modules` propio (un worktree dentro de otra copia) lee el que usa
  Node, el de la carpeta de arriba, solo si su `package-lock.json` es idéntico; si no, falla en una
  línea que dice que falta `npm ci`.

## 9. Lo que no incluye

Esta versión es de una persona. Servir a varias personas en un mismo servidor no forma parte de este
repositorio; el contrato de extensión es la puerta para hacerlo por fuera.

## 10. Licencia

GNU AGPL 3.0, solo esta versión (`AGPL-3.0-only`), con un permiso adicional de la sección 7 para
combinar Battuta con el SDK de Claude y con Claude Code. Ver [LICENSE](../LICENSE) y
[NOTICE](../NOTICE). Quien contribuye firma un CLA antes de que se integre su primera aportación
(`CONTRIBUTING.md`).

- **El SDK de Claude no se reparte:** sus términos no dan permiso para redistribuirlo. Ni los
  paquetes que distribuye el proyecto ni la imagen del `Dockerfile` lo llevan dentro: se descarga
  del registro de npm al instalar o en el primer arranque.
