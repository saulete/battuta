# Battuta

[English](README.md) · **Español**

Battuta corre en tu ordenador o en un servidor y sirve para lanzar, seguir y contestar las sesiones
de tus asistentes de IA (Claude Code u OpenCode) de todos tus proyectos, desde un solo sitio en el
navegador, en el ordenador o en el móvil. Ninguno de los dos es obligatorio: usas los que tengas
listos.

![Un recorrido por Battuta: Te toca, el menú «/» en el chat de una sesión, Ficheros, Automatizar, Entregables y Recetas](docs/images/tour.es.gif)

> Battuta es una herramienta independiente. No está afiliada a Anthropic ni al proyecto OpenCode, ni
> respaldada o patrocinada por ellos. Claude y Claude Code son marcas de Anthropic; los demás
> nombres son de sus dueños.

## Para quién es

- **Quien usa un asistente de IA para programar en varios proyectos.** Varias sesiones a la vez y a
  la vista la que te espera, sin ir saltando de terminal en terminal. Es el perfil **Desarrollo**:
  terminal, git y worktrees junto al chat.
- **Quien no usa terminal ni git.** Pides un informe, una hoja de cálculo o una carta y te llega
  un Word o un Excel. Es el perfil **Oficina**: ficheros, recetas y entregables, con lo técnico
  apagado.

El perfil se elige la primera vez, y cada pieza se enciende o se apaga después en Ajustes ›
Módulos.

## Qué hace

**Te toca** reúne lo que espera por ti en cada sesión: un permiso, una pregunta, un plan que
aprobar o una propuesta (una sesión nueva, una rutina, una skill o una receta). Lo contestas o lo
abres ahí y la sesión sigue.

![Te toca, con permisos, preguntas y planes de varias sesiones](docs/images/your-turn.es.png)

**Cada sesión tiene su chat**, con su cola, sus permisos, su coste y los ficheros que escribió.

![El chat de una sesión con una pregunta pendiente y el contexto de la sesión al lado](docs/images/session-chat.es.png)

**Trabajo de oficina sin terminal.** Las sesiones te entregan gráficas, PDF, Word y Excel, que se
quedan en Entregables. Las recetas son trabajos explicados una vez que cualquiera lanza con un
formulario corto; Battuta trae varias, como el acta de una reunión, responder un correo o traducir
un documento.

![Una sesión que entregó una gráfica y un PDF, con el tema claro](docs/images/office-deliverable.es.png)

![La pantalla Recetas con el formulario del acta de una reunión](docs/images/office-recipe.es.png)

Además:

- **En marcha:** lo que está trabajando ahora, de todos los proyectos, con un botón para parar el
  turno (en la barra lateral, la línea «N trabajando» bajo Te toca).
- **Ficheros:** árbol, editor y visor de PDF, imágenes, CSV, Markdown, Word, Excel y PowerPoint, y
  el historial de versiones de cada fichero.
- **Buscar:** dentro de las conversaciones y de los documentos de tus proyectos.
- **Rutinas:** trabajos que corren solos con su horario (con IA o con un script), con su calendario
  y sus ejecuciones.
- **Skills** (bajo «Automatizar», con Recetas y Rutinas): tus skills, agentes y
  órdenes, en formatos abiertos, que se exportan e importan en zip.
- **Terminal, git y worktrees:** para quien programa, en el mismo sitio que el chat.
- **Asistentes y proveedores:** Claude Code y OpenCode (en pruebas), cada uno se enciende o se apaga
  en Ajustes › Asistentes y proveedores (en un servidor, OpenCode solo si quien lo administra lo
  permite), con los proveedores que sirven a cada uno: OpenRouter, DeepSeek, Kimi, Z.ai y
  Ollama Cloud sirven a los dos; un Ollama local, a Claude Code; OpenCode Go, OpenAI, Google
  Gemini, Groq, Mistral y xAI, a OpenCode. Los modelos gratuitos de OpenCode van apagados hasta que
  los enciendes.
- **Instrucciones:** el `AGENTS.md` y el `CLAUDE.md` de un proyecto, las reglas que leen los
  asistentes, desde el menú del proyecto.
- Interfaz en **español e inglés**, con tema claro y oscuro.

## Instalar

### Requisitos

- **Node 24 o posterior.**
- **Un asistente de IA, al menos uno:**
  - **Claude Code**, al menos la versión que pide Battuta (Estado dice cuál), con una forma de
    entrar: una clave de API, un proveedor compatible o una cuenta.
  - **OpenCode** (en pruebas), que Battuta descarga al encenderlo en Ajustes, con un proveedor o
    sus modelos gratuitos.

  Si no hay ninguno listo, el primer arranque ofrece, donde se puede (en un servidor, lo decide
  quien lo administra), **Probar sin cuenta ni clave**: OpenCode con sus modelos gratuitos, en un
  paso, después de decir qué se envía y a quién. Cada persona usa sus propios asistentes y es
  responsable de cumplir las condiciones de su plan o de su proveedor.
- **git**, para los proyectos que lo usen. Opcional: `gh` (clonar desde tus repositorios de
  GitHub). La terminal integrada necesita `node-pty`, que
  `npm install` compila si tu sistema lo permite. Sin ellos esas piezas quedan apagadas, y la
  pantalla Estado lo dice.

Battuta está probado en macOS y Linux, y en un servidor dentro de un contenedor. Windows está en
pruebas (beta): Battuta arranca, pero sus funciones de git (Control de versiones, «Traer» y «Subir»)
no funcionan aún ahí.

### Pasos

```sh
git clone https://github.com/saulete/battuta.git
cd battuta
npm install
npm start
```

`npm start` abre la página en el navegador, ya dentro, e imprime la dirección en la que escucha:
`http://127.0.0.1:8790` si no la cambias. Para arrancarla sin abrir el navegador (por SSH o en un
equipo sin pantalla), ejecuta `BATTUTA_NO_BROWSER=1 npm start`: imprime la dirección en vez de
abrirla.

La primera vez, Battuta recoge los proyectos y las skills que ya usas con Claude Code, si los hay,
y te da una bienvenida corta. Después pulsa **Nueva sesión**, elige una carpeta y escribe.

- `npm run open`, en la carpeta de Battuta, vuelve a abrir la página sin detenerla.
- Para pararla, pulsa Ctrl+C en su terminal o ejecuta `npx battuta stop` en la carpeta de Battuta
  (la forma de hacerlo en Windows).
- Si el puerto 8790 está ocupado, cámbialo en Ajustes o arranca con otro: `BATTUTA_PORT=8791 npm
  start` en macOS y Linux, `$env:BATTUTA_PORT=8791; npm start` en PowerShell de Windows.

Está en camino un instalador para macOS que no necesita terminal.

### En un servidor

El [`Dockerfile`](Dockerfile) arranca Battuta en un contenedor con un volumen persistente en
`/data`; entonces todo se hace desde el navegador, detrás de HTTPS. Cómo construirlo, arrancarlo,
ponerlo detrás de HTTPS y actualizarlo: [En un servidor](docs/guide.md#en-un-servidor), en la guía.

## Privacidad

Battuta corre en tu ordenador y solo escucha en `127.0.0.1` si no se cambia. No hay cuentas ni nube
de Battuta. Lo que guarda se queda en tu disco, en su carpeta de datos (`~/.battuta`). Lee tu
carpeta de Claude Code (`~/.claude`) y solo escribe en ella cuando borras una sesión (a su papelera)
o le cambias el nombre; nunca abre el `settings.json` ni el `.credentials.json` de Claude Code. Las
claves de los proveedores nunca se guardan en claro: van al almacén de secretos del sistema (el
llavero de macOS, libsecret en Linux, DPAPI en Windows) o, donde no lo hay (un contenedor, un Linux
sin Secret Service), cifradas en la carpeta de datos de Battuta. Lo que escribes a una sesión va al
proveedor del modelo que uses. Con los modelos gratuitos de OpenCode, lo que escribes y los ficheros
que lee la sesión van a OpenCode y a los proveedores de esos modelos; algunos lo guardan o lo usan
para mejorar sus modelos.

## Estado

Battuta está en desarrollo. Lo que se describe aquí funciona hoy. Puede haber cambios entre
versiones.

## Documentación

- [Guía](docs/guide.md): instalación, primera sesión, ficheros, rutinas, recetas y problemas
  habituales.
- [Especificación](docs/spec.md): qué es Battuta, sus reglas, su arquitectura y cada área.

## Contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md) (en inglés) antes de abrir un cambio. En corto: primero una incidencia,
el código en inglés, los textos de la interfaz en `src/shared/i18n/`, pruebas primero y
`npm run check` en verde.

## Seguridad

No informes de un problema de seguridad en una incidencia pública. Mira [SECURITY.md](SECURITY.md).

## Licencia

GNU AGPL 3.0, solo esta versión, con un permiso adicional para combinar Battuta con el SDK de
Claude y con Claude Code. Ver [LICENSE](LICENSE) y [NOTICE](NOTICE). Quien contribuye acepta el
[CLA](CLA.md) antes de que se integre su primera aportación (ver [CONTRIBUTING](CONTRIBUTING.md)).
