# Guía de Battuta

Para usar Battuta en tu ordenador o en un servidor. Si algo no sale, al final hay una lista de
problemas habituales.

## Antes de empezar

- **Node 24 o posterior.**
- **Un asistente de IA, al menos uno:** Claude Code u OpenCode (en pruebas, se enciende en Ajustes ›
  Asistente y Battuta lo descarga). Si no hay ninguno listo, el primer arranque
  ofrece «Probar sin cuenta ni clave», donde se puede (ver «La primera vez»).
- **Claude Code**, si lo usas: la versión mínima que pide Battuta o posterior (Estado dice cuál es),
  con una forma de entrar: una clave de API, un proveedor compatible o una cuenta. Battuta usa el
  `claude` del `PATH`; si no está o es más antiguo, el que trae el SDK (en pantalla, «la copia
  instalada junto a Battuta»), y Estado lo dice.
  Cada persona usa su propio Claude Code y es responsable de cumplir las condiciones de su plan o de
  su proveedor.
- **git**, para los proyectos que lo usen. `gh` y `node-pty` son opcionales: sin ellos se apagan el
  clonar desde GitHub y la terminal, y Estado lo dice. En un Mac sin las herramientas de línea de
  órdenes de Apple, Battuta da git por ausente y no lo ejecuta, así que macOS no ofrece instalarlas
  cada vez; Estado dice cómo conseguirlo (`xcode-select --install`). Al empezar una sesión tampoco sale
  la oferta. Una orden `git` que la sesión escriba en su terminal puede abrirla todavía, según cómo
  prepare su shell. Con Control de versiones apagado (Ajustes › Avanzado › Módulos y aplicaciones), que git falte no cuenta
  como problema.

## Instalar y arrancar

```sh
git clone <el repositorio>
cd battuta
npm install
npm start
```

`npm start` arranca en `127.0.0.1:8790` (se puede cambiar en Ajustes) e imprime la dirección. En el
escritorio abre además la página ya dentro; si no lo hace (arranque en segundo plano, un equipo sin
navegador o una ventana que no se abrió), `npm run open` la abre y entra con un código de un solo uso.
Para arrancarla sin abrir el navegador (por SSH o en un equipo sin pantalla),
`BATTUTA_NO_BROWSER=1 npm start` imprime la dirección en vez de abrirla. En un servidor no hay
navegador donde abrirla: el arranque imprime el enlace de un solo uso (ver «En un servidor»).

Las órdenes `battuta …` de esta guía se escriben, en un clon recién hecho, `npx battuta …` desde la
carpeta del repositorio: `battuta` no está en el `PATH` porque el paquete no se instala como programa.
`npm run open` es el atajo de `npx battuta open`, y `node src/main.ts …` hace lo mismo sin pasar por
npm. Solo si lo instalas como programa (`npm install -g .`) puedes escribir `battuta …` tal cual. En
un servidor, las órdenes van como se escriben allí, con `node /app/src/main.ts …` por delante (ver
«La primera entrada»).

- `npm run open` abre la página sin detener Battuta (es `npx battuta open`).
- `npx battuta stop` la para con orden y en el acto, sin esperar a las sesiones; en Windows es la forma
  de pararla desde la terminal.
- **Código fuente:** Ajustes › Acerca de enlaza el repositorio del código junto a la versión que
  tienes en marcha. Si publicas una copia modificada, cambia `repository` en `package.json` y el
  enlace apuntará a la tuya.
- **Cerrar Battuta** (al pie de la barra lateral, en Ajustes › Acerca de y en la paleta ⌘K) la cierra
  desde la página, solo con el navegador en el propio equipo. Antes, como un reinicio, pide a las
  sesiones que trabajan que acaben el paso y se detengan, y se puede no esperar a alguna. Battuta
  sale sin error, así que el arranque automático no la vuelve a lanzar hasta el siguiente inicio de
  sesión. La página dice cómo abrirla (el icono, o `npm start`) y se recarga sola cuando vuelve.
  Al abrirla, una barra ofrece «Retomar N sesiones» o «Dejarlas»; nada se retoma solo, y pasadas
  12 horas desde el cierre ya no se ofrece: cada sesión queda con su «Seguir». Cierra solo la
  Battuta de esa carpeta de datos, no la de otra persona del mismo equipo. En el modo servidor no
  aparece.
- `npx battuta doctor` enseña en la terminal lo mismo que Estado.
- `npx battuta rotate-token` cambia el token; las pestañas abiertas piden volver a entrar.

### La app de macOS

Todavía no hay app de macOS publicada: hoy Battuta se instala desde el código o con el contenedor.
Lo que sigue es cómo funcionará la versión empaquetada (`Battuta.app`) cuando salga. Trae su propio
Node y la página ya construida: no hará falta terminal ni git.

- **Muévela a Aplicaciones antes de abrirla.** Abierta desde la imagen de disco, un aviso pide
  moverla y no arranca: desde ahí no podría arrancar con la sesión.
- **El icono** abre la Battuta en marcha; si está arrancando, espera a que responda; si no, la
  arranca. Si falla o tarda demasiado, un aviso dice el motivo y dónde está el registro
  (`app.log` en la carpeta de datos).
- **Para volver a entrar**, pulsa el icono: hace lo mismo que `npm run open`.
- **Arrancar con la sesión** se instala desde Estado. Apunta a la app en Aplicaciones, nunca al
  `node` del `PATH`. La app y una copia desde el código usan el mismo arranque automático: el que
  se instala el último sustituye al otro. Estado lo ofrece mientras no está puesto (nunca en un
  servidor ni en un contenedor).
- **Versiones nuevas:** la app busca cada hora la última versión publicada. Solo se consulta la
  versión publicada en GitHub; no se envía nada tuyo. El interruptor «Buscar versiones nuevas cada
  hora» lo apaga. Una versión publicada antes de que las versiones vayan firmadas no busca: Ajustes ›
  Acerca de dice «Esta versión no busca versiones nuevas por sí sola», y se actualiza instalando la
  nueva en lugar de esta.
  - Cuando hay una, sale una tarjeta en Te toca › Avisos y un punto en Ajustes. Ajustes › Acerca
    de dice «Battuta X disponible», con «Ver novedades» y «Actualizar a la X»; la tarjeta ofrece lo
    mismo, y «Ocultar» la quita hasta que salga otra más nueva.
  - Al confirmar, Battuta la descarga y la comprueba; el SDK de Claude, que no va en el paquete,
    se descarga aparte del registro de npm (si tu red deja llegar a GitHub pero no a
    `registry.npmjs.org`, la actualización dice que no ha podido descargar y sigues con la versión
    que tienes). Cuando Battuta esté libre (o cuando digas
    «Reiniciar ya»), se reinicia con ella.
  - Si la nueva no arranca bien, vuelve sola a la anterior, con tus datos como estaban, y no te la
    vuelve a ofrecer. Ajustes te dice cómo terminó.
  - Si una versión necesita otro instalador, Ajustes lo dice: descárgalo y pon la app en
    Aplicaciones en lugar de la anterior.
  - Las versiones descargadas se guardan en tu carpeta `~/Library/Application Support/Battuta/versions`
    (unos 530 MB cada una; se quedan la actual y la anterior).
- **Si arrancas Battuta desde una copia del código,** «Actualizar» sigue `main` en la carpeta. Antes
  de aplicar guarda el commit con el que corre en una referencia local de ese worktree: si el
  historial se reescribe, la actualización sigue y la vuelta puede volver a ese commit aunque ya no
  esté en ninguna rama. La vuelta no mueve `main`: arranca ese commit aparte y la página ofrece
  «Volver a main» cuando quieras. Si git ya no lo tiene o no puede guardarlo, lo dice y ofrece
  «Reiniciar con la versión de la carpeta».
- **En un servidor** (un contenedor): cómo montarlo, actualizarlo, la descarga de Claude Code y
  OpenCode están en [En un servidor](#en-un-servidor).

### Como aplicación, en su propia ventana

Battuta se puede instalar desde el navegador: se abre en su propia ventana, sin pestañas ni barra
de direcciones, con su icono en el Dock, la barra de tareas o el menú de aplicaciones. Ajustes ›
General dice cómo en el navegador que usas.

- **Chrome y Edge:** el botón «Instalar Battuta» de Ajustes › General, o en el
  menú del navegador («Instalar Battuta», o el icono de instalar al final de la barra de
  direcciones). La ventana comparte la sesión con las pestañas de ese navegador: si está
  bloqueada, entra en cuanto una pestaña entra con `npm run open`. Si el navegador por defecto no
  es el de la instalación, saca el enlace con `npm run open -- --print` y ábrelo en ese navegador.
- **Safari (macOS Sonoma o posterior):** Archivo › Añadir al Dock crea la aplicación. Guarda sus
  datos aparte de las pestañas y no tiene barra de direcciones, así que no entra con
  `npm run open`: pulsa **«Entrar en este equipo»** en la pantalla de entrar (abajo). Si el
  botón no sale, en «¿Desde otro sitio?» está la orden que hace falta, con un botón «Copiar»:
  abre la app Terminal, pégala y pulsa Intro, copia el enlace que sale y pégalo en «Pegar
  código o enlace» antes de que pase un minuto.
- **Firefox:** no siempre permite instalar páginas como aplicaciones; para tenerla en su propia
  ventana, usa Chrome, Edge o Safari.
- **Móvil:** en un servidor, botón Compartir › Añadir a pantalla de inicio (iPhone y iPad) o, en
  Android, «Instalar aplicación» en el menú del navegador. Se abre a pantalla completa y pide entrar
  con tu passkey, con la contraseña de la instalación o pegando en «Pegar código o enlace» el enlace de un solo uso del servidor (ver
  «La primera entrada»; sin comprobar todavía en un móvil real). En el escritorio Battuta solo
  escucha en `127.0.0.1`, así que el móvil no llega a ella salvo por HTTPS a través de una red privada
  (ver [Desde el móvil a una Battuta de escritorio](#desde-el-móvil-a-una-battuta-de-escritorio-sin-abrir-puertos)).

**Entrar en este equipo.** En el escritorio, la pantalla de entrar tiene arriba el botón «Entrar en
este equipo». Al pulsarlo, la página enseña un número de cuatro cifras y Battuta abre un aviso del
sistema en la pantalla: «¿Dejar entrar en Battuta al navegador que muestra el número…?». Comprueba
que el número es el mismo y pulsa «Permitir» (en Windows, «Sí»); con «No permitir» («No» en Windows), o si no
contestas en 45 segundos, no entra. **Si sale el aviso sin haberlo pedido tú, pulsa «No permitir».**
Hay un aviso a la vez y como mucho cinco cada diez minutos. Si el equipo no puede mostrar el aviso
(un Linux sin escritorio gráfico, o sin `zenity` ni `kdialog`), el botón no sale. Debajo, en «¿Desde
otro sitio?», queda el campo «Pegar código o enlace»: el enlace de `npm run open -- --print` (o
`npx battuta open --print`), o solo su código, antes de que pase un minuto. En un servidor y en el
móvil no hay botón: se entra con la passkey, con la contraseña de la instalación o pegando el código.

La ventana instalada es la misma página: se reconecta sola si Battuta se reinicia y necesita que
Battuta esté en marcha. Como no tiene los botones del navegador, la cabecera de Battuta lleva Atrás
y Adelante (también en el móvil); en una pestaña del navegador no salen, porque ya están los suyos. Se quita desde el menú de la propia
ventana (Chrome y Edge) o como cualquier otra aplicación del sistema (Safari).

## En un servidor

Battuta puede correr en un contenedor con un volumen persistente, y todo se hace desde el navegador:
el escritorio, el móvil o una ventana instalada. Esta sección vale para cualquier plataforma de
contenedores; los ejemplos usan Docker y el nombre `battuta.example.com`, que hay que cambiar por el
tuyo. Lo propio de una plataforma (sin Docker a mano) está en «En una plataforma».

### Qué hace falta

- **Un volumen persistente montado en `/data`**, que deje ejecutar programas (sin `noexec`). Todo lo
  que debe sobrevivir a un despliegue vive ahí. **El volumen es de un solo contenedor:** dos Battuta
  sobre el mismo volumen escribirían los mismos datos a la vez. En un despliegue, para el contenedor
  viejo antes de arrancar el nuevo (o usa `BATTUTA_DRAIN_SECONDS` para que acabe lo que está
  haciendo). Battuta renueva un latido en su bloqueo cada pocos segundos: si arrancas el contenedor
  nuevo antes de que el viejo muera, espera hasta 100 s a que deje de latir y entonces toma la carpeta;
  si el viejo sigue vivo, el nuevo no arranca y lo dice. Si el latido ya parece caducado, lo comprueba
  una vez más tras unos 15 s antes de tomar la carpeta. **Con `BATTUTA_DRAIN_SECONDS` de más de
  100 s, el contenedor nuevo se rinde antes de que el viejo acabe:** en un despliegue que arranca el
  nuevo antes de parar el viejo, para el viejo primero o mantén la espera por debajo de esa ventana.
  Un contenedor antiguo sin latido conserva la
  espera de 90 s de su arranque. Si un arranque se queda con la carpeta de datos que otro contenedor
  tenía y no respondía, lo dice en el registro y en Estado («Carpeta de datos»): tras un despliegue
  normal no hay nada que hacer; si el otro sigue en marcha, páralo.
- **HTTPS delante**, con un proxy inverso o el de la plataforma. Battuta solo habla HTTP, y se niega
  a arrancar escuchando fuera de `127.0.0.1` sin una dirección `https`.
- **El puerto 8790 nunca abierto a internet.** El HTTPS lo pone el proxy, y solo el proxy debe llegar
  al 8790.
- **Salida a internet**: para descargar Claude Code la primera vez (del registro de npm) y para los
  modelos.
- **Espacio**: la imagen ocupa unos 1,5 GB; en el volumen, Claude Code ocupa unos 400 MB, más lo que
  crece con el uso (ver «Qué hay en el volumen»).
- **Una espera al desplegar**: `BATTUTA_DRAIN_SECONDS` vale `0` si no se pone, y entonces cada
  despliegue corta en el acto lo que esté en marcha. Recomendado: `300`, con la espera de la
  plataforma algo mayor (ver «Actualizar sin cortar trabajo»).
- **Opcional, para probar sin cuenta ni clave**: `BATTUTA_OPENCODE=allow` y
  `BATTUTA_OPENCODE_FREE_MODELS=allow` (ver «OpenCode»).

### Construir y arrancar

Desde la raíz del repositorio (la carpeta con el `Dockerfile`, tras `git clone` del repositorio):

```sh
docker build -t battuta .
```

Los ajustes y las claves van en un fichero de entorno que solo puede leer su dueño, o en el almacén de
secretos de la plataforma. **No pongas claves con `-e CLAVE=…` en la línea de órdenes**: quedan en el
historial del shell y en la definición del contenedor. **Guarda el fichero fuera de la carpeta del
repositorio**: dentro, un `docker build` podría meterlo en la imagen, o un commit en git (el
repositorio ignora `*.env`, pero fuera no hay que confiar en eso).

```sh
# ~/battuta-servidor/battuta.env
BATTUTA_PUBLIC_URL=https://battuta.example.com
# Recomendada: la clave maestra de las claves guardadas, fuera del volumen (openssl rand -base64 32)
BATTUTA_SECRETS_KEY=…
# Recomendada: espera a lo que está en marcha al desplegar (la de la plataforma, algo mayor)
BATTUTA_DRAIN_SECONDS=300
# La zona horaria de los entregables; sin ella, la del servidor (a menudo UTC)
TZ=Europe/Madrid
# El idioma del registro del servidor; la página sigue al navegador
LANG=es_ES.UTF-8
# Opcional: probar con OpenCode y sus modelos gratuitos, sin cuenta ni clave
# BATTUTA_OPENCODE=allow
# BATTUTA_OPENCODE_FREE_MODELS=allow
```

```sh
chmod 600 ~/battuta-servidor/battuta.env
docker volume create battuta-data
docker run -d --name battuta --restart unless-stopped \
  -p 127.0.0.1:8790:8790 \
  -v battuta-data:/data \
  --env-file ~/battuta-servidor/battuta.env \
  battuta
```

- **El puerto solo en `127.0.0.1`**, para un proxy en el mismo equipo. Con `-p 8790:8790`, sin
  `127.0.0.1`, Docker lo publica en todas las interfaces y se salta cortafuegos como ufw. En una
  plataforma, deja el puerto interno visible solo para su proxy.
- **`--restart unless-stopped`**: «Reiniciar ahora», en Ajustes › Servidor, sale con el código 75 y
  cuenta con que la plataforma vuelva a arrancar el contenedor.
- **`docker inspect` enseña las variables de entorno**, también las que vienen del fichero: quien
  pueda inspeccionar el contenedor puede leer las claves. Da ese permiso solo a quien administra.
- El contenedor arranca como root solo para preparar `/data` e instalar los programas de Ajustes ›
  Servidor; después Battuta corre como el usuario `node`, sin poder volver a root (`setpriv` con
  `--no-new-privs` y sin capacidades). Para ese paso el contenedor necesita `CAP_SETUID` y
  `CAP_SETGID`: con `--cap-drop ALL` (o sin una de las dos) no arranca y el registro dice
  `setpriv: setresuid failed`; quitar las demás, `CAP_SETPCAP` incluida, no lo impide.

`docker logs battuta` enseña el arranque: la carpeta preparada, los programas del sistema, la línea
que dice dónde escucha (`https://battuta.example.com`) y cómo entrar. Sin volumen, el registro dice
`system programs: skipped (home folder: /data is missing)` y Battuta no arranca; sin
`BATTUTA_PUBLIC_URL`, tampoco, y dice que falta.

### En una plataforma

En una plataforma de contenedores que construye la imagen por ti, lo mismo se hace desde su panel:

- **El código:** conecta el repositorio (o una copia tuya) y elige construir con el `Dockerfile` de
  la raíz. No hace falta `docker build`.
- **Una sola réplica**, sin autoescalado ni suspensión por inactividad: las rutinas tienen que
  seguir en marcha, y el volumen es de un solo contenedor.
- **El volumen**, montado en `/data`.
- **El dominio y el HTTPS** los pone la plataforma. El dominio tiene que llegar al puerto **8790**.
  Muchas plataformas ponen una variable `PORT` y mandan el tráfico a ese puerto; Battuta no la lee y
  escucha siempre en `BATTUTA_PORT` (8790). Pon `PORT=8790` en las variables, o elige 8790 como
  puerto del dominio. Si no, la dirección da 502 aunque Battuta haya arrancado bien.
- **Las variables**, en el panel o en su almacén de secretos, las mismas del fichero de arriba.
  Quien puede ver el panel puede leer las claves: da ese permiso solo a quien administra.
- **Reinicio automático** encendido: «Reiniciar ahora» cuenta con que la plataforma vuelva a
  arrancar el contenedor.
- **Comprobación de salud:** por TCP al 8790, o ninguna. Por HTTP no, porque Battuta responde 403
  a una petición con otro nombre que el de `BATTUTA_PUBLIC_URL`.
- **La espera al desplegar**: la plataforma tiene su propio ajuste (ver «Actualizar sin cortar
  trabajo»).
- **La consola** de la plataforma hace de `docker exec`, y suele entrar como root. Los comandos de
  esta guía se escriben con `setpriv --reuid=node --regid=node --init-groups` delante en lugar de
  `docker exec -u node battuta`, para que corran con el usuario de Battuta: como root, `claude auth
  login` dejaría en el volumen ficheros que Battuta no puede leer.

### Variables de entorno

La imagen ya pone `HOME=/data/home`, `BATTUTA_HOME=/data/home/.battuta`,
`CLAUDE_CONFIG_DIR=/data/home/.claude`, `BATTUTA_CLONE_DIR=/data/home/projects`,
`BATTUTA_LISTEN_HOST=0.0.0.0`, `BATTUTA_PORT=8790` y `BATTUTA_CONTAINER=1`: no hace falta tocarlas.

La tabla vale también en el escritorio; el valor por defecto es el de un equipo de escritorio y cada
fila dice a qué alcanza.

| Variable | Por defecto | Para qué |
|---|---|---|
| `BATTUTA_PUBLIC_URL` | — (obligatoria) | La dirección `https` que usa el navegador, solo el origen (`https://battuta.example.com`, sin ruta). |
| `BATTUTA_PORT` | el de Ajustes (`8790` al principio) | El puerto donde escucha Battuta, para la página y sus órdenes de terminal. `0` pide uno libre. `PORT` no se lee: en una plataforma, pon `PORT=8790` o elige 8790 como puerto del dominio. Un valor que no sea un puerto (0–65535) no deja arrancar. |
| `BATTUTA_LISTEN_HOST` | `127.0.0.1` en el escritorio; `0.0.0.0` en la imagen | La IP donde escucha. Solo una IP escrita como tal: `localhost` y otras formas de loopback no valen. Escuchar fuera de `127.0.0.1` exige `BATTUTA_PUBLIC_URL` con `https`. |
| `BATTUTA_HOME` | `~/.battuta` (`/data/home/.battuta` en la imagen) | La carpeta de datos de Battuta: sesiones, rutinas, entregables, copias y claves guardadas. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` (`/data/home/.claude` en la imagen) | La carpeta de Claude Code, que Battuta lee (nunca escribe sus ajustes ni sus credenciales): de ahí salen sus conversaciones y skills. |
| `BATTUTA_CLAUDE_PATH` | el `claude` del `PATH`, o la copia que va con Battuta | El programa de Claude Code que Battuta usa. Se respeta aunque sea más antiguo que el que piden las skills, y Estado lo avisa; una ruta que no funcione deja Claude Code sin responder. |
| `BATTUTA_NO_BROWSER` | — | Con `1` (o cualquier valor), `npm start` y `npm run open` (o `npx battuta start` y `open`) imprimen la dirección en vez de abrir el navegador: por SSH o en un equipo sin escritorio gráfico. No cambia lo que hace la página ni el servidor. |
| `BATTUTA_SECRETS` | — (el almacén del sistema; en un contenedor, el fichero cifrado) | Dónde se guardan las claves que se escriben en la página. Con `env`, solo se leen de variables `BATTUTA_SECRET_*` y la página no guarda ninguna: así quien administra prohíbe guardarlas. Con `file`, el fichero cifrado del volumen en cualquier sistema. Cualquier otro valor cuenta como `env`. |
| `BATTUTA_SECRETS_KEY` | — | La clave maestra de las claves guardadas: 32 bytes en base64 (`openssl rand -base64 32`). Recomendada. Sin ella, Battuta genera una en el volumen. Mal escrita, no se guarda ninguna clave y Estado lo dice. No llega a nada que lance Battuta. |
| `BATTUTA_SECRETS_KEY_OLD` | — | La clave maestra anterior, solo mientras se cambia (ver «Cambiar la clave maestra»). |
| `BATTUTA_SECRET_<NOMBRE>` | — | Una clave: `BATTUTA_SECRET_CLAUDE_KEY` para la de Claude, `BATTUTA_SECRET_PROVIDER_<ID>` para la de un proveedor (el identificador en mayúsculas, con `_` en lugar de lo que no sea letra o número). Battuta no las pasa a los procesos que lanza. |
| `BATTUTA_DRAIN_SECONDS` | `0` | Segundos que espera, al pararlo, a lo que está en marcha (como mucho 86400). Con `0` para en el acto. |
| `BATTUTA_RESUME_AFTER_DEPLOY` | encendida | Con `0`, las sesiones no se retoman solas después de un despliegue. |
| `BATTUTA_UPDATE_CHECK` | encendida | Con `0`, no busca versiones nuevas. |
| `HTTPS_PROXY` y `NODE_USE_ENV_PROXY=1` | — | Un proxy de salida, para la descarga de Claude Code y la búsqueda de versiones. Sin la segunda, Node no usa el proxy. |
| `BATTUTA_OPENCODE` | — | Con `allow`, cada persona puede encender OpenCode para sí en Ajustes › Asistente. Sin ella, en un servidor no se puede encender. |
| `BATTUTA_OPENCODE_MAX_PER_PERSON` y `BATTUTA_OPENCODE_MAX_TOTAL` | `10` y `12` | Topes de sesiones de OpenCode, de 1 a 50; un valor fuera de rango no deja arrancar. El total nunca queda por debajo del tope de cada persona: si solo se da uno, el otro se ajusta a él; si se dan los dos y el total es menor, no deja arrancar. |
| `BATTUTA_OPENCODE_FREE_MODELS` | — | Con `allow`, cada persona puede encender para sí los modelos gratuitos de OpenCode. |
| `BATTUTA_DELIVERABLES_AUTO_MAX` | `5000` | Versiones automáticas de entregables que se guardan por persona. |
| `BATTUTA_APP_PATHS` | — | Las carpetas de las aplicaciones de fuera que se instalan (rutas absolutas, separadas como en `PATH`), además de las que se instalan desde Ajustes › Avanzado › Módulos y aplicaciones. Sirve en todas partes (servidor, contenedor, con extensión). Cada una trae su `battuta-app.json`; Battuta no trae ninguna. Instalar una es confiar en ella: su código corre dentro de Battuta. Cada persona la enciende o apaga en Ajustes › Avanzado › Módulos y aplicaciones. |
| `TZ` | la del sistema | La zona horaria de los nombres y las horas de los entregables. |
| `LANG` | — | El idioma del registro del servidor (`es_ES.UTF-8` para español; sin ella, inglés) y de la página solo si el navegador no dice el suyo. Llega también a las sesiones, la terminal y los scripts: la imagen no trae el idioma español del sistema, así que algún programa de la terminal (perl, por ejemplo) puede avisar de `Setting locale failed`; no impide nada. |

Para una instancia totalmente separada de la que ya usas en este equipo, cambia también `HOME` (y si
quieres `CLAUDE_CONFIG_DIR`): `BATTUTA_HOME` solo mueve los datos de Battuta; Claude Code sigue
leyendo y escribiendo su carpeta `.claude` y el fichero `.claude.json` en tu `HOME`.

Qué variables llegan a lo que lanza Battuta (también en el escritorio):

- **Las de Battuta** (`BATTUTA_SECRET_*`, `BATTUTA_SECRETS_KEY` y `BATTUTA_SECRETS_KEY_OLD`) no llegan a
  nada: ni a las sesiones, ni a los scripts de rutina, ni a la terminal, ni a las herramientas.
- **Las herramientas del sistema** que Battuta lanza por su cuenta (git, gh, npm, `ps`, `lsof`,
  `apt-get`…) tampoco reciben las claves de asistentes y proveedores: `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_FOUNDRY_API_KEY`,
  `AWS_BEARER_TOKEN_BEDROCK`, `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `OPENROUTER_API_KEY`,
  `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `DEEPSEEK_API_KEY`,
  `MOONSHOT_API_KEY`, `ZAI_API_KEY`, `ZHIPU_API_KEY`, `OLLAMA_API_KEY`, `MISTRAL_API_KEY`,
  `GROQ_API_KEY` y `XAI_API_KEY`. `GH_TOKEN` sí les llega, porque `gh` lo usa.
- **Las sesiones** no reciben `ANTHROPIC_API_KEY` ni `CLAUDE_CODE_OAUTH_TOKEN` (ni lo que deja un
  Claude Code o un editor desde el que se arrancó Battuta): la clave de Claude se escribe en la página
  o va en `BATTUTA_SECRET_CLAUDE_KEY`, y la de un proveedor, en Ajustes › Asistente o en su
  `BATTUTA_SECRET_PROVIDER_<ID>`; cada sesión recibe solo la del proveedor que usa.
- **Los scripts de rutina y la terminal** son tu código y tu shell: reciben tu entorno entero, con tus
  variables (un script que usa `OPENAI_API_KEY` o `ANTHROPIC_API_KEY` sigue funcionando), menos las de
  Battuta y las marcas del programa desde el que se arrancó Battuta (`CLAUDECODE`, `TMUX`,
  `VSCODE_*`…), que no son tuyas: con `CLAUDECODE`, un `claude` escrito en la terminal se creería
  dentro de otro. Así es con una sola persona, en el escritorio o en un servidor.
- **Con varias personas** (una extensión), el entorno es el de quien administra, no el de cada
  persona: los scripts de rutina y la terminal tampoco reciben las claves de asistentes y proveedores
  de la lista de arriba, igual que las herramientas del sistema, ni las variables que empiezan por
  `ANTHROPIC`, `CLAUDE`, `MCP_` u `OTEL` (cabeceras y ajustes que pueden llevar credenciales). El
  resto del entorno sí les llega.
  Las claves que no deben ver las personas van mejor en `BATTUTA_SECRET_*`, que no llegan a nada.

### HTTPS y el proxy

- El certificado lo pone el proxy o la plataforma. Entre el proxy y Battuta basta HTTP solo si van
  por el mismo equipo o por una red privada de la plataforma.
- **El proxy conserva la cabecera `Host`** con el nombre público (o la reescribe a ese nombre). Con
  cualquier otro nombre, Battuta responde 403. No usa `X-Forwarded-*` para decidir nada.
- **El proxy pone la dirección del navegador al final de `X-Forwarded-For`**: la añade a lo que
  llegó o sustituye la cabecera entera, nunca deja pasar la que mandó el navegador tal cual. Caddy
  lo hace solo; en nginx, `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (o
  `$remote_addr` para sustituirla). Battuta lee solo la última dirección, para contar por dirección
  los intentos de entrar.
  - Sin la cabecera, todos los intentos cuentan como si vinieran del proxy: quien falla cinco veces
    con la contraseña hace esperar a todos diez minutos.
  - Si el proxy deja pasar la del navegador, quien ataca elige su dirección: puede gastar los
    intentos de la tuya o estrenar una en cada intento, y solo quedan el tope común y las passkeys.
- **El proxy deja pasar WebSocket**: la terminal lo necesita.
- HTTPS no es opcional: las passkeys y el enlace de un solo uso viajan por esa conexión.

Un ejemplo con Caddy en el mismo equipo, que saca el certificado solo y cumple los dos puntos:

```
battuta.example.com {
	reverse_proxy 127.0.0.1:8790
}
```

### La primera entrada

Ten antes el navegador abierto en `https://battuta.example.com`: el enlace vale solo un minuto. En la
consola del servidor:

```sh
docker exec -u node battuta node /app/src/main.ts open
```

En la consola de una plataforma, que suele entrar como root: `setpriv --reuid=node --regid=node
--init-groups node /app/src/main.ts open` (como root, `node /app/src/main.ts open` también funciona).

Imprime un enlace de un solo uso (`https://battuta.example.com/#c=…`) que vale un minuto y una sola
vez. Ábrelo en el navegador, o pega el enlace o su código en «Pegar código o enlace».

- **Si quieres una passkey**, añádela en Ajustes › Servidor › Passkeys: las siguientes veces se entra
  con ella, desde ese dispositivo, sin enlace. No hace falta: el enlace de un solo uso o una
  contraseña bastan.
- **Contraseña, sin passkey ni usuario.** Si prefieres no depender de la consola cada vez, define una
  contraseña para esta instalación:

  ```sh
  docker exec -it -u node battuta node /app/src/main.ts set-password
  ```

  En la consola de una plataforma: `setpriv --reuid=node --regid=node --init-groups node
  /app/src/main.ts set-password`. Pide la contraseña dos veces sin mostrarla y guarda solo un hash
  (0600); no hay usuario. La próxima vez, la pantalla de entrar la pide. Cambiarla cierra las
  sesiones abiertas. Si la consola no tiene terminal para el prompt, se lee de la entrada:
  `read -s -p 'Contraseña: ' PW; echo; printf '%s' "$PW" | <la orden de arriba> --stdin; unset PW`.
  El enlace de un solo uso sigue siendo la vuelta si olvidas la contraseña.
- **Las passkeys quedan atadas al nombre de `BATTUTA_PUBLIC_URL`.** Si cambias ese nombre, dejan de
  valer: entra con un enlace nuevo y añádelas otra vez.
- La sesión de la página dura 30 días y no se cierra una a una. **Cerrar sesión en todos los
  dispositivos**, en Ajustes › Servidor › Sesiones abiertas, las cierra todas a la vez, también la
  tuya, sin cambiar el token, las passkeys ni la contraseña; `docker exec -u node battuta node
  /app/src/main.ts rotate-token` también, cambiando el token.
- **Si pierdes un dispositivo:** pulsa «Cerrar sesión en todos los dispositivos», vuelve a entrar y
  quita su passkey en Ajustes › Servidor › Passkeys. Añadir o quitar una passkey pide haber entrado
  hace menos de 10 minutos; si no, la página te pide volver a entrar.
- **Si alguien llegó a usar tu sesión** (no solo la tuvo abierta), cambia también el token con
  `rotate-token`: desde una terminal o una sesión de un asistente pudo leerlo.
- **Durante un ataque a la contraseña** desde muchas direcciones, el tope común puede hacerte
  esperar desde una dirección nueva; la tuya de siempre (la de tus últimas entradas, 30 días) sigue
  entrando. Las passkeys y el enlace de un solo uso de `battuta open` entran siempre.
- En un servidor no existe «Entrar en este equipo».
- **El idioma** es el del navegador mientras la persona no elija otro, con el selector de la
  primera vez o en Ajustes › General; lo que elige es suyo, también con varias
  personas. La primera entrada guarda el del navegador para las demás y para después de reiniciar.
  Un idioma que Battuta no tiene sale en inglés, sin guardarse; sin idioma en el navegador, se usa
  el del servidor (`LANG`). En el escritorio manda el idioma del sistema. Las sesiones te contestan
  en ese idioma, con Claude Code y con OpenCode; si les escribes en otro, contestan en ese. Un cambio de idioma vale para las sesiones que empiezan después.

### Claude en el servidor

**La descarga.** La imagen no trae Claude Code. La primera vez que arranca, Battuta lo descarga del
registro de npm, en la versión y con la huella de `package-lock.json`, y lo guarda en el volumen; los
reinicios y los despliegues de la misma versión no lo descargan otra vez. Mientras, Estado dice
«Descargando Claude Code» y las sesiones esperan. Si no puede (sin salida a `registry.npmjs.org`,
disco lleno o un volumen `noexec`), Estado dice «Claude Code sin descargar», lo reintenta solo cada
pocos minutos y su botón «Comprobar» lo intenta ya; en el registro sale como
`claude-sdk: …`. Más detalle en [Problemas habituales](#problemas-habituales).

**Cómo entrar.** Hay tres vías. Cada persona usa su propio Claude y cumple las condiciones de su plan
o de su proveedor.

1. **Una clave de API**, que se cobra por uso: escrita en la página, que la guarda cifrada (ver «Las
   claves en el servidor»), o en `BATTUTA_SECRET_CLAUDE_KEY`, y entonces la página ofrece «Usar la clave
   de la variable». Sin límites del plan.
2. **Un proveedor compatible**, con sus propias condiciones y precios. Su clave se escribe en Ajustes ›
   Asistente, o va en `BATTUTA_SECRET_PROVIDER_<ID>`.
3. **La sesión de Claude Code**, desde la terminal: `claude auth login` en la terminal de la página (con
   Terminal encendido; en Ajustes › Asistente, «La sesión que ya usa Claude Code» › «Abrir el inicio de sesión de Claude Code» la abre en
   Estado con el comando escrito), o desde la consola del servidor:

   ```sh
   docker exec -it -u node battuta /data/home/.battuta/sdk/bin/claude auth login
   ```

   (la copia descargada no está en el `PATH` de la imagen). Da un enlace para abrir en cualquier
   dispositivo y un código que se pega de vuelta; las credenciales quedan en el volumen, en `.claude`,
   y Battuta reconoce la cuenta. Se aplican los límites del plan: mientras uno dura, Battuta retiene
   lo automático (rutinas y mensajes entre sesiones) y lo que escribes se intenta igual. Estado
   ofrece «Abrir el inicio de sesión de Claude Code», que escribe el comando en la terminal de la página o lo copia; la
   pantalla de la primera vez enseña el comando con «Copiar». Con Terminal apagado no hay terminal en la página: en su lugar sale «Copiar la
   orden», que se escribe en la consola del servidor con la ruta completa de arriba; o se usa una
   de las otras dos vías. En un ordenador, la tarjeta de Ajustes enseña la orden con «Copiar la
   orden», para pegarla en una terminal, y «Ya lo hice, comprobar». Battuta no te inicia sesión: la orden es la del propio Claude Code, el inicio termina en la página de Anthropic y Battuta nunca lee ni guarda las credenciales. Una suscripción de Claude es de una persona: en un servidor que comparten varias, cada una usa su propia clave o su propio proveedor.

### Las claves en el servidor

En un contenedor no hay llavero del sistema. Las claves que cada persona escribe en Ajustes ›
Asistente se guardan en un fichero cifrado de su carpeta de datos (`.battuta/secrets.enc.json`,
solo para el usuario de Battuta, cada clave con AES-256-GCM). Después la página solo enseña sus
últimos caracteres, y la clave no va a los registros. Cada sesión recibe al arrancar solo la clave
del proveedor que usa, como con las variables.

- **Las variables mandan:** una `BATTUTA_SECRET_PROVIDER_<ID>` se usa antes que lo guardado, y vale
  para todo el servidor. Ajustes › Asistente dice entonces «la pone quien administra» y no ofrece
  escribir otra. Una variable vacía o con espacios o comillas dentro no cuenta como clave: el registro
  lo dice, sin el valor.
- **`BATTUTA_SECRETS=env`**: solo variables. Para guardar las claves desde la página, quítala y
  despliega otra vez.
- **La clave maestra** cifra ese fichero:
  - **Con `BATTUTA_SECRETS_KEY`** (recomendado), la clave maestra no está en el volumen: una copia
    del volumen, sola, no descubre las claves. Quien pueda ver las variables del contenedor (`docker
    inspect`, el panel de la plataforma) sí puede. Si la pierdes o la cambias, las claves guardadas no
    se pueden leer: cada proveedor pide la suya otra vez, y con la clave anterior vuelven todas.
  - **Sin ella,** Battuta genera una al primer guardado en `.battuta/secrets.key` (solo para el usuario
    de Battuta). En el modo de una persona, esa carpeta es a la vez la del servidor y la de sus datos:
    la clave maestra está junto al fichero cifrado, y **copiar `.battuta` o el volumen descubre las
    claves**. Solo protege si sale el fichero `secrets.enc.json` suelto. Con varias personas (una
    extensión), la clave queda en la carpeta del servidor, fuera de la de cada persona: copiar la
    carpeta de una persona no descubre sus claves, pero el volumen entero sí.
  - **En ningún caso protege frente a las sesiones** cuando corren con el mismo usuario que Battuta
    (el modo de una persona): pueden leer lo mismo que Battuta, como ya pasa con las variables.

  | Qué se copia o se ve | Clave generada, una persona | Clave generada, varias personas | `BATTUTA_SECRETS_KEY` |
  |---|---|---|---|
  | Solo el fichero `secrets.enc.json` | protegidas | protegidas | protegidas |
  | La carpeta de datos de una persona | **no** | protegidas | protegidas |
  | El volumen entero o su copia | **no** | **no** | protegidas |
  | Las variables del contenedor (`docker inspect`, el panel) | — | — | **no** |
  | Una sesión con el mismo usuario que Battuta | **no** | **no** | **no** |

- **Fichero roto:** si no se puede leer, se aparta como `secrets.enc.corrupt-<fecha>.json`, nunca se
  borra, y las claves se escriben otra vez.
- Fuera de un contenedor, `BATTUTA_SECRETS=file` usa este mismo fichero en cualquier sistema.
- **Dos procesos a la vez** no pierden una clave: cada cambio del fichero espera su turno, también
  entre dos contenedores que comparten el volumen en un despliegue que se solapa (allí, un turno que
  lleva más de 30 s se da por abandonado).

#### Cambiar la clave maestra

- **Rotar `BATTUTA_SECRETS_KEY`:** despliega con la nueva en `BATTUTA_SECRETS_KEY` y la anterior en
  `BATTUTA_SECRETS_KEY_OLD`. Al arrancar, Battuta vuelve a cifrar con la nueva las claves de cada
  persona (con varias personas, las de cada una cuando entra). Cuando Estado dice «quien administra
  Battuta puede quitar la anterior» (en «Detalles técnicos», `BATTUTA_SECRETS_KEY_OLD`), quítala y
  despliega otra vez. Si se corta a medias, no se pierde nada: lo
  que falta se pasa en el arranque siguiente.
- **De la clave generada a `BATTUTA_SECRETS_KEY`:** basta con poner la variable. Battuta vuelve a cifrar
  con ella y, en el modo de una persona, borra `.battuta/secrets.key` en el arranque siguiente, cuando
  ya no hace falta (no en el mismo: un proceso del despliegue anterior aún podría escribir). Con
  varias personas no la borra, porque alguna puede no haber entrado todavía: bórrala a mano cuando
  todas hayan entrado. Con varias personas, Estado solo sabe de quien lo mira, así que nunca dice que
  se pueda quitar `BATTUTA_SECRETS_KEY_OLD`: déjala hasta que hayan entrado todas.
- **De la variable a una clave generada:** despliega solo con `BATTUTA_SECRETS_KEY_OLD`. Battuta genera
  una y vuelve a cifrar con ella.
- **Sin la clave anterior,** las claves guardadas no se pueden leer: Estado dice cuántas, y cada
  proveedor pide la suya otra vez. Con la clave anterior en `BATTUTA_SECRETS_KEY_OLD`, vuelven.

### OpenCode (en pruebas)

- Quien administra el servidor lo permite con `BATTUTA_OPENCODE=allow`; después, cada persona lo
  enciende para sí en Ajustes › Asistente. Lo que necesita se prepara al arrancar, así que encenderlo no
  pide reiniciar. La primera persona que lo enciende lo descarga de GitHub al volumen (unos 110 MB,
  240 MB en disco) y se comprueba; una sola descarga para todo el servidor, y los reinicios no lo
  descargan otra vez. Si se quita la variable, OpenCode queda apagado para todos, sin olvidar lo que
  eligió cada persona.
- **Topes comunes**: 10 sesiones por persona y 12 en total si no se cambian, iguales en todos los
  procesos del servidor; Estado dice cuántas hay en marcha.
- **Modelos gratuitos**: en un servidor, solo con `BATTUTA_OPENCODE_FREE_MODELS=allow`, y después cada
  persona los enciende para sí. `OPENCODE_DISABLE_FREE_MODELS=1` los apaga aunque esté puesta.
- **Claves de sus proveedores**: en Ajustes › Asistente o en `BATTUTA_SECRET_PROVIDER_<ID>`, como las
  demás.
- **Un servicio compatible con OpenAI**: con «Otro compatible con OpenAI» (en Ajustes › Avanzado ›
  Dirección y modelos de los proveedores) se añade un LM Studio, un
  vLLM, un llama.cpp o cualquier servicio que hable esa API. En un servidor, la dirección va con
  `https`, o con `http://host.docker.internal:<puerto>` si el servicio corre en la máquina que ejecuta
  el contenedor; `http://` a otra máquina no se acepta.
- **Solo OpenCode**: cada persona puede apagar Claude Code en Ajustes › Asistente cuando OpenCode está
  encendido y listo. Con Claude Code apagado no se ven sus rutinas en la nube, sus límites del plan ni
  las sesiones abiertas en la terminal o el IDE; no se borra nada y vuelven al encenderlo. Si se quita
  `BATTUTA_OPENCODE=allow`, Claude Code vuelve a contar como encendido para quien lo había apagado,
  hasta que OpenCode vuelva.
- **Una receta con ficheros, también con OpenCode:** las recetas que traen otros ficheros (plantillas, ejemplos, referencias) llegan enteras: al lanzarlas, Battuta copia esos ficheros a una carpeta de esa sesión y el mensaje dice dónde está cada uno, así que el asistente los lee sin preguntar. No se copia nada con pinta de secreto, ni enlaces, y hay un tope (4 carpetas de fondo, 200 ficheros, 20 MB); lo que se queda fuera lo dice el chat. La carpeta se borra con la sesión, no al reiniciar.
- **Probar sin cuenta ni clave**: con las dos variables (`BATTUTA_OPENCODE=allow` y
  `BATTUTA_OPENCODE_FREE_MODELS=allow`), cada persona puede empezar con OpenCode y sus modelos gratuitos
  en un paso, desde la pantalla de la primera vez («Probar gratis»), «Nueva sesión», Estado o Ajustes. Con una sola, la opción no
  sale. Los modelos gratuitos pueden limitar las peticiones por dirección: en un servidor, todas las
  personas salen por la misma.
- **`noexec`**: si el volumen no deja ejecutar programas, Estado › OpenCode lo dice y OpenCode no
  arranca (carga una librería desde su carpeta temporal). Monta el volumen sin `noexec`.
- **Sin salida a internet**: deja el ejecutable de la versión de OpenCode que fija Battuta en
  `.battuta/assistants/opencode/<versión>/opencode` del volumen, una copia para todo el servidor.
  Estado › OpenCode dice la versión que toca. Sale del archivo de esa versión en la página de
  versiones de OpenCode: `opencode-linux-x64-baseline.tar.gz`
  en x64 y `opencode-linux-arm64.tar.gz` en arm64 (los de la imagen, con glibc); de dentro solo hace
  falta el fichero `opencode`. Las tres carpetas (`assistants`, `assistants/opencode` y la de la
  versión) y el ejecutable tienen que ser del usuario de Battuta y solo suyos (0700). Battuta lo
  comprueba contra su sha256 y, si vale, no descarga nada; si no vale (otro archivo, otro dueño, otros
  permisos), lo borra e intenta descargarlo. Sus modelos sí necesitan red hacia el proveedor.
- **Lecturas**: OpenCode pregunta antes de cada lectura y búsqueda, y Battuta contesta sola las que
  caen dentro de la carpeta de la sesión. Una búsqueda por la carpeta encuentra también los
  ficheros ocultos que git no ignora: un `.env` fuera de `.gitignore` se puede buscar sin tarjeta,
  como con Claude Code. El interruptor «Leer y buscar sin preguntar dentro de esta carpeta», en el
  menú de permisos de la sesión, cubre las lecturas y las búsquedas sin filtro; una búsqueda con
  filtro de ficheros (`include`, `glob`) pregunta siempre, porque un filtro llega también a lo que
  git ignora. `.git`, los sitios prohibidos, lo que parece un secreto y lo de fuera siguen
  preguntando.
- **Con una extensión que arranca los asistentes con el usuario de cada persona**, su lanzador
  tiene que decir que el asistente ve los mismos ficheros que Battuta (`sameFileTree`); si no, cada
  lectura saca tarjeta.
- Para comprobarlo en local: `npm run test:container-opencode` (necesita Docker; no usa red de
  modelos). `npm run test:container-opencode:real` hace un turno de verdad en la imagen con un modelo
  gratuito: usa red y no necesita claves.

### Qué hay en el volumen y qué copiar

- `/data/home/.claude`: Claude Code, con sus credenciales y las conversaciones.
- `/data/home/projects`: los proyectos clonados.
- `/data/home/.battuta`: Battuta, con sus ajustes, el `token`, las passkeys (`passkeys.json`), el
  hash de la contraseña si la hay (`password.json`), las claves guardadas (`secrets.enc.json`,
  cifradas, y `secrets.key` si no hay `BATTUTA_SECRETS_KEY`), las sesiones, las rutinas, los
  entregables, el historial y el uso.

**La copia es de todo `/data/home`.** Contiene credenciales (`.claude`, y las de `gh`, git y ssh si
las usas: `.config/gh`, `.ssh`), el `token`, `passkeys.json` y `password.json`:
guárdala cifrada, y no la restaures en otro sitio sin querer, porque una copia restaurada es esa misma
Battuta, con sus entradas. `.battuta/sdk/`, `.battuta/assistants/opencode/` y `.battuta/runtimes/python/`
se pueden descargar otra vez y no hace falta copiarlas.

Lo que crece con el uso: las conversaciones, los clones, los entregables y el historial. La papelera se
vacía sola a los 7 días.

Cada persona puede hacer además su propia copia cifrada desde Ajustes › Datos › Copia de seguridad: va a su
carpeta del volumen y se descarga desde ahí. No lleva credenciales, las claves guardadas, el `token`,
las passkeys ni el hash de la contraseña. Para conservar también las claves guardadas, quien administra
el servidor copia el volumen entero (todo `/data`, el disco donde Battuta guarda sus datos) y guarda la
misma `BATTUTA_SECRETS_KEY` si la usa.

### Actualizar sin cortar trabajo

Se actualiza construyendo la imagen otra vez, desde una copia al día del repositorio (`git pull` en
la carpeta del clon, o la rama que siga la plataforma), y desplegándola. Ajustes › Acerca de avisa
cuando hay una versión nueva. Una versión publicada antes de que las versiones vayan firmadas no
busca: Ajustes › Acerca de dice «Esta versión no busca versiones nuevas por sí sola» y cómo
actualizar; mira las versiones nuevas en la página de versiones del repositorio.

- **Parada con espera:** con `BATTUTA_DRAIN_SECONDS` mayor que 0, al parar el contenedor Battuta deja
  de empezar trabajo nuevo y espera a lo que está en marcha; una segunda señal lo corta. La espera de
  la plataforma antes de matar el contenedor debe ser mayor: con Docker, `docker stop -t` con más
  segundos que `BATTUTA_DRAIN_SECONDS`. En una plataforma, busca su ajuste de espera al desplegar o
  al parar (en Railway, por ejemplo, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`). Recomendado:
  `BATTUTA_DRAIN_SECONDS=300` y la de la plataforma en 330.
- **Las sesiones vuelven solas:** con `BATTUTA_RESUME_AFTER_DEPLOY` encendida, las que se detuvieron
  por el despliegue se retoman al arrancar la nueva versión.
- **Esperar a que esté libre** antes de desplegar:

  ```sh
  docker exec -u node battuta node /app/src/main.ts wait-free --hold 30m
  ```

  Espera a que no haya nada en marcha y, desde ese momento, no deja empezar nada nuevo durante 30
  minutos (o hasta que se reinicie). Sale con 0 si está libre, con 124 si se acaba el tiempo
  (`--timeout`, 2 horas por defecto) y con 1 si Battuta no responde. Si el despliegue falla,
  `wait-free --release` deja entrar trabajo otra vez.
- `scripts/deploy-railway.ts` es un ejemplo, para una plataforma concreta y sin recomendarla, de un
  despliegue que hace eso: espera a que Battuta esté
  libre, despliega y, si algo falla, suelta la espera. La misma idea sirve en otra plataforma.
- **Ajustes › Servidor**: los programas del sistema que se instalan en cada arranque, el autor de git
  y «Reiniciar ahora».

### Desde el móvil a una Battuta de escritorio, sin abrir puertos

Con una red privada entre tus dispositivos (por ejemplo, una VPN en malla), el móvil puede llegar a la
Battuta de tu escritorio sin abrir ningún puerto a internet. Sin comprobar todavía de punta a punta
con un móvil real: la parte de Battuta es la misma que en un servidor.

- Battuta sigue escuchando solo en `127.0.0.1`; no cambies `BATTUTA_LISTEN_HOST`.
- Un proxy HTTPS en el mismo equipo **escucha solo en la interfaz de esa red privada, nunca en
  `0.0.0.0`**, y pasa las peticiones a `127.0.0.1:8790` conservando `Host` (como en «HTTPS y el
  proxy»). Necesita un certificado válido para ese nombre: sin él, el móvil no confía en la página y
  no hay passkeys.
- `BATTUTA_PUBLIC_URL` es el nombre `https` de tu equipo en esa red. Hoy solo vale arrancando Battuta
  desde una terminal con la variable puesta (`BATTUTA_PUBLIC_URL=https://… npm start`): el arranque
  con la sesión y el icono de la app no la pasan.

Con `BATTUTA_PUBLIC_URL` puesta, el escritorio se comporta como un servidor:

- desaparecen «Entrar en este equipo» y «Cerrar Battuta»;
- `npx battuta open` imprime el enlace en vez de abrir el navegador;
- la app de macOS no ofrece «Actualizar a la X»;
- los modelos gratuitos de OpenCode se apagan salvo con `BATTUTA_OPENCODE_FREE_MODELS=allow`.

Notas de seguridad:

- Battuta queda dentro de esa red y nunca expuesta a internet.
- Se entra con passkey o con el enlace de `npx battuta open`.
- **Si pierdes un dispositivo:** sácalo de la red privada, pulsa «Cerrar sesión en todos los
  dispositivos» en Ajustes › Servidor (o ejecuta `npx battuta rotate-token`), vuelve a entrar y quita
  su passkey en Ajustes › Servidor › Passkeys. Si alguien llegó a usarlo, ejecuta también
  `rotate-token`: desde una terminal o un asistente pudo leer el token.

Es también el camino para los avisos en el móvil con Battuta en el escritorio.

### Problemas en un servidor

- **Dónde mirar:** `docker logs battuta` (Battuta escribe su registro en la salida del contenedor) y,
  en el volumen, `.battuta/system-packages.log` (los programas del sistema) y `.battuta/cleanup.log`
  (la limpieza de worktrees).
- **«Listening beyond 127.0.0.1 needs BATTUTA_PUBLIC_URL»** al arrancar: falta esa variable.
- **La página responde 403:** el proxy cambia la cabecera `Host`.
- **La dirección da 502 y el registro dice que Battuta escucha:** el dominio de la plataforma no
  llega al 8790. Pon `PORT=8790` o elige 8790 como puerto del dominio (ver «En una plataforma»).
- **El registro sale en inglés:** pon `LANG=es_ES.UTF-8`. La página no depende de eso.
- **La terminal no conecta:** el proxy no deja pasar WebSocket.
- **«Claude Code sin descargar»:** ver [Problemas habituales](#problemas-habituales).
- **Guardar una clave en la página falla:** con `BATTUTA_SECRETS=env` la página no guarda claves;
  quítala para guardarlas cifradas en el volumen. Si Estado dice que `BATTUTA_SECRETS_KEY` no vale,
  ponla con `openssl rand -base64 32`. Si dice que no se puede leer la clave maestra generada y
  `.battuta/secrets.key` está vacío (un corte justo al crearla), se puede borrar: no cifró nada.
- **Las passkeys dejan de valer:** cambió el nombre de `BATTUTA_PUBLIC_URL`; entra con un enlace nuevo
  y añádelas otra vez.
- **No sale el formulario de la contraseña, o la has olvidado:** esta instalación no tiene contraseña
  o no se puede leer. Entra con un enlace de un solo uso («battuta open») y define otra con
  `set-password`. No hay recuperación por correo; el enlace de la consola es la vuelta.

## La primera vez

Una instalación nueva enseña **una sola pantalla** antes de entrar, con el selector de idioma arriba:

- **Tu asistente.** Si ya hay uno listo (por ejemplo, Claude Code con la cuenta iniciada en el
  equipo), una línea lo dice («Claude Code, con la sesión que ya tiene Claude Code») con «Cambiar». Si no, tres
  formas, ninguna marcada: **Tengo una clave** (el servicio en un menú,
  Anthropic o un proveedor con clave que sirva a Claude Code, la clave al lado y el enlace a dónde se
  consigue; la clave se comprueba antes de guardarla, y una que no vale lo dice y no se guarda),
  **La sesión de Claude Code** (la orden para iniciar sesión una vez desde una
  terminal; en un servidor, desde la de Estado) y,
  donde se puede, **Probar gratis** (OpenCode con sus modelos gratuitos: el aviso entero de qué se
  envía y a quién va junto al botón, y no se pregunta otra vez). Si falta Claude Code, las dos
  primeras llevan a instalarlo; en un contenedor, la clave se pone en una variable de entorno y la
  pantalla dice cuál. Mientras se descarga OpenCode se ve una barra con los megas que han llegado del
  total y el tiempo que queda, y al terminar sigue sola.
- **Crear un proyecto de ejemplo**, una casilla marcada (ver más abajo).
- **Empezar**, con debajo lo que va a hacer: crear el ejemplo y pedirle al asistente el acta de una
  reunión, o entrar en Mi Espacio si desmarcas la casilla. Con el ejemplo, entras directamente en esa
  sesión, ya en marcha en «Edita sin preguntar» (solo dentro de la carpeta del ejemplo; lo demás sigue
  preguntando), con tu mensaje en palabras normales; al terminar deja el acta en Word. Si trabajas con
  una clave de pago, la frase avisa de que gasta de ella. Si cierras la página mientras se descarga
  OpenCode, la descarga sigue y el acta se pide al terminar, con OpenCode. Con una forma elegida, el botón dice «Comprobar y empezar» o «Descargar y
  empezar». Sin ningún asistente listo, **Ahora no** entra igual, sin él; el mismo camino sigue en
  «Nueva sesión», en Estado y en Ajustes › Asistente.

La pantalla crea **Mi Espacio**, tu sitio para preguntas sueltas y borradores, sin preguntarte
nada: la carpeta `my-space` dentro de `~/Battuta`, con el nombre en tu idioma en pantalla. Si ya tenías una carpeta `my-space`
ahí, la usa tal cual. Si `~/Battuta` es la propia carpeta de Battuta (en un Mac o un Windows, un
`git clone` en `~/battuta` es la misma carpeta) o un repositorio git, usa `~/Battuta-workspace`. Se puede mover o quitar después, y si lo quitas, la tarjeta de Proyectos lo
crea otra vez con un clic. Un Mi Espacio de antes se queda con su nombre y su carpeta.

La primera vez, Te toca enseña unos **Primeros pasos**, en este orden: pedir algo tuyo (con cuatro
ejemplos que se escriben en la caja, sin enviarse), crear un proyecto, conectar tu correo, encender los
avisos y pedir una rutina; los de un módulo apagado no salen. Cada uno abre su pantalla y se marca
solo cuando ya está hecho: hay algo pedido (ni el ejemplo ni una rutina cuentan), un proyecto tuyo
aparte de Mi Espacio y el de ejemplo, una cuenta de correo, los avisos encendidos o una rutina. Hechos
todos, se van. **Quitar** los quita de Te toca, solo para ti, y **Ver los pasos** abre la guía entera,
que está siempre en Ajustes › Acerca de › **Primeros pasos**: qué es cada cosa, cómo se hace, ideas para
pedir, tu asistente y sus modelos, probar una receta y el botón para volver a mostrarlos en Te toca. Si
vienes de una versión que dejaba tareas de «Primeros pasos» en Mi Espacio, siguen en Tareas como
estaban; mientras quede una abierta, Te toca enseña también los pasos nuevos.

Cada proyecto puede tener una **descripción** en Markdown, arriba en su página: se escribe desde «⋯» ›
«Descripción…», con vista previa. Battuta la guarda entre sus datos, nunca en la carpeta del
proyecto. Mi Espacio y el proyecto demo traen la suya; si la vacías, se queda vacía.

En un ordenador, una instalación nueva empieza **sin herramientas de desarrollo** y no lo pregunta: al
abrir un proyecto con git se ofrecen (lo cuenta más abajo). En un servidor, quien lo instala contesta
después de esa pantalla **¿Necesitas herramientas de desarrollo?** con lo que
cambia en cada respuesta: «Sí, programo» añade la terminal, git y una copia aparte para cada sesión;
«No, trabajo con documentos» las deja apagadas. Es solo el punto de partida de los módulos;
después puedes encender y apagar piezas en Ajustes › Avanzado › Módulos y aplicaciones, que dice de cuál partiste («Con
herramientas de desarrollo», «Sin herramientas de desarrollo» o «Personalizado» si cambiaste algo).
Manda el módulo: lo que necesita git, worktrees o una terminal se va con el suyo, y nada lo enciende
por su cuenta. Sin ellos no se habla de «main», de ramas ni de worktrees, y los Detalles de la sesión
no cuentan las líneas de código. En el chat, cada tanda de herramientas (también una sola o un cambio
de fichero) se lee en palabras («Buscó una vez y cambió un fichero») y el código o la orden salen al
desplegarla; el modelo, el coste y la duración de cada respuesta quedan tras «Detalles», con «Copiar»
a mano. Los worktrees que ya existen siguen a la vista en la página del
proyecto para que puedas limpiarlos, aunque Worktrees esté apagado. Sin herramientas de desarrollo,
Ajustes no ofrece «Clonar» ni el autor de los commits, una carpeta vacía no sugiere abrir Terminal,
y al borrar un proyecto no se habla de commits ni stashes: lo que protege datos se dice en llano. Al borrar un proyecto con trabajo que git no tiene guardado en otro
sitio, la primera línea de lo que se pierde es «Hay cambios que no están guardados en otro sitio», y
cerrar una sesión que trabaja en una copia aparte dice qué pasa con esa copia. Una sesión de fuera
abierta en el IDE dice «tu editor» en su vista y su menú, en Te toca, en Entregables, en la lista
de proyectos y de sesiones, en el aviso del sistema cuando pide permiso, al pararla o borrarla, en la
franja de «abierta también fuera», en Uso y en Ajustes; en Te toca, un fichero fuera de su carpeta va
por su nombre con la marca «(fuera de la carpeta de la sesión)». La pestaña Actividad sale en una sesión por la que una coordinadora contestó, o que cerró o
archivó: es donde se ve qué contestó por ti, si iba saltándose los permisos, y cómo revocar un
«Permitir siempre»; en las demás, Actividad va con las herramientas de desarrollo. Ultracode solo se
ofrece encendido, para verlo y apagarlo; Trazas, en Ajustes › Avanzado, solo si está encendida. Si abres en tu ordenador un
proyecto con git y Control de versiones está apagado, arriba de su página (no en sus sesiones)
sale una vez «Este proyecto usa git. ¿Encender las herramientas de desarrollo?»: «Encender» enciende
Control de versiones, Worktrees y Terminal (si alguno no se enciende, lo dice y lleva a Ajustes ›
Avanzado › Módulos y aplicaciones), y «No, gracias» no vuelve a preguntar en ese proyecto. En un servidor no sale: allí los
módulos son de toda la instalación y se deciden en Ajustes › Avanzado › Módulos y aplicaciones. Los modelos se nombran como se conocen («Claude · Opus 5.5», con el proveedor en gris), y el de
por defecto dice cuál es hoy: «Por defecto (Claude · Opus 5.5)». Los permisos dicen lo que hacen:
«Pregunta antes», «Edita sin preguntar», «Solo planifica», «Decide sola» y «Saltarse los
permisos»; con este último apagado en Ajustes, sigue en el menú en gris con «Actívalo en Ajustes ›
Avanzado › Permisos con menos preguntas». En una sesión, el botón es el icono de su modo y al pasar el ratón dice «Permisos: …»; en
la tarjeta de una sesión nueva, el nombre va junto al icono. El menú dice el nombre de cada modo en
Claude Code y el atajo Mayús+Tab. En OpenCode, el mismo menú dice que no tiene «Decide sola» y que,
para menos preguntas, están «Edita sin preguntar» y «Permitir siempre». En «Edita sin preguntar»,
Battuta deja pasar también, sin preguntar, una orden de terminal que solo mira dentro de la carpeta de
la sesión (`ls -la`, `cat` de un fichero, `head`, `wc`…); cualquier otra orden sigue preguntando.

El **proyecto de ejemplo** es la casilla de esa pantalla; a cada persona más de un servidor se le
pregunta una vez, al entrar por primera vez. Con la casilla marcada, o con «Crear», hace la carpeta `demo-project` junto a Mi Espacio (o donde iría Mi Espacio si no lo hay), con
estrella y sin git: notas de una reunión, una hoja de ventas y otra de vencimientos, un contrato en
dos versiones, tres facturas en PDF y dos documentos en una bandeja, todo de una empresa inventada y
en tu idioma, con los nombres de los ficheros también en tu idioma, y un `LEEME.md` que lo explica.
En la lista se llama «Proyecto demo». Sin la casilla, o con «Ahora no», no crea nada. Cada persona responde
por sí misma, y quien ya usaba Battuta antes no recibe la pregunta: lo tiene en Recetas y en Ajustes.

Para empezar, pulsa **Nueva sesión** y escribe. El proyecto ya está elegido: el que tienes delante o,
si no vienes de ninguno, el último en el que empezaste una sesión (la primera vez, Mi Espacio). El
botón lo dice («Empezar en ventas») y se cambia en la misma caja. La sesión se abre en esa carpeta,
con su propio chat, sus permisos y su coste.

## El día a día

- **Te toca** reúne lo que espera por ti en tres bloques. **Te esperan**: un permiso, una pregunta,
  un plan, un fallo; cada fila abre una ficha a la derecha con lo que pide, lo que dijo la última
  vez, lo que dejó y «Ver en el chat →»; se contesta en la ficha y la sesión sigue. Al contestar se
  abre sola la siguiente que espera, y con ninguna vuelve Hoy; durante un instante la ficha nueva no
  acepta respuestas, para que una tecla o un clic de más no conteste otra cosa. Cada fila dice
  a la derecha qué te toca hacer (Contestar, Arreglar, Decidir o Ver), y van en ese
  orden: arriba siempre lo que tiene una sesión parada. **Para ver**: lo que está listo, como una
  sesión que terminó, el informe que dejó una rutina o un documento que te enseñó una sesión (dentro
  de la ficha de esa sesión); ábrelo y sale de ahí, sin marcar nada. **Para luego**: lo que
  apartas porque ahora no puedes, y los chats que abriste desde aquí y dejaste sin contestar; sale
  cuando pulsas «Listo». Una rutina que corre a menudo es una sola fila («×5»), y «Listo con
  todas» vacía Para ver de una vez. La cabecera dice solo «Te toca»; el número sale una vez, en «Te
  esperan». Ese número (también en la campana, la pestaña y cada proyecto) cuenta solo lo que te pide
  actuar; lo que tienes para ver lleva su propio número, en gris, en su bloque. Una versión nueva de
  Battuta, los worktrees parados y la oferta de avisos van al pie, en «Avisos», y no cuentan.
  Con un proyecto filtrado (por su enlace, o desde «N te esperan» en su página), Te toca enseña solo
  lo suyo, con su nombre en un chip que se quita; la dirección lo guarda (`#/your-turn?project=<id>`),
  así que recargar, un enlace o «Atrás» lo conservan. Al entrar en Te toca no hay
  nada elegido: J o K eligen la primera fila, y A, D, Intro y los números esperan a que haya una.
  Cuando un flujo deja facturas esperando tu decisión, es **una fila** («4 facturas
  esperan tu decisión») y cuenta uno en el número; cómo se decide, en «Trabajo que se repite ›
  Flujos».
  La Guía está arriba en la cabecera (⌘J o Ctrl+J); en el móvil, en el «+» de la barra de
  abajo, junto a «Nueva sesión». Se escribe en la misma caja que Nueva sesión, con Mi Espacio ya
  elegido en su selector de proyecto; sus sugerencias rellenan la caja. Sin Mi Espacio, ofrece
  crearlo en un clic.
- **Con nada abierto, Hoy:** el panel derecho de Te toca deja de pedir que elijas algo. Arriba
  lleva la fecha y una línea con lo que hay (lo que te espera, lo que está para ver, los correos
  importantes sin leer —solo los importantes de su pestaña, no los de «Por revisar»— y las sesiones
  que trabajan); debajo, lo primero que te espera, con **Abrir** (un fichero va por su ruta dentro
  del proyecto o, fuera de la carpeta de la sesión, por su nombre con la marca «(fuera de la carpeta de
  la sesión)», nunca con la ruta entera del sistema, y con la nota de la tarjeta de permiso: Historial
  no podrá deshacerlo, con los demás ficheros de fuera también por su nombre), y hasta cuatro bloques de tres
  líneas: **Correo importante** (remitente, asunto y hora; nunca el
  cuerpo, y mirarlo aquí no lo marca como leído), **Trabajando ahora**, **Lo próximo** (rutinas y
  mensajes de hoy y mañana) y **Entregado desde ayer**. Un bloque vacío no sale, ni el de un módulo
  apagado. Mientras queden, debajo van tus **Primeros pasos · n de 5**: su barra, el primero que
  falta con su línea y **Empezar**, que abre su pantalla, **Ver los pasos** (la guía entera, en Ajustes ›
  Acerca de) y **Quitar**; con el acta, van debajo de «Ahora, con tus cosas:». Abajo está la caja de la Guía (⌘J). Si no
  hay nada que esperar ni trabajar dice **Todo
  al día**, sin alarma; tras el ejemplo, **Tu primera acta está lista**, con el enlace a su
  documento, aunque ya hayas visto la sesión del acta. Sin ningún
  asistente listo dice **Falta tu asistente**, con los mismos botones que Nueva sesión para tener uno. En
  el móvil la lista sigue primero: con tres filas o menos, Hoy va debajo; con más, una línea de resumen
  encima cuyas partes llevan a su bloque o a su sección, y «Primeros pasos n/5» cuando quedan.
  línea de resumen encima cuyas partes llevan a su bloque o a su sección, y «Primeros pasos n/4»
  cuando quedan.
- **Una sola caja para escribir:** la misma en Nueva sesión, en la portada de un proyecto, en la
  Guía y en el chat de una sesión, con los mismos botones (adjuntar, `@`, `/`, nivel, modelo y
  esfuerzo, permisos) para Claude Code y para OpenCode. Cada mensaje admite hasta 10 ficheros de
  50 MB, y la caja lo dice junto a los ficheros en cuanto adjuntas uno. Al lanzar pregunta «¿Qué
  necesitas?», arriba dice dónde (proyecto, motor, main o worktree, y a qué sesión responde, solo si
  hay alguna abierta a la que pueda responder) y abajo pone «✦ Empezar en» y el proyecto; en una sesión, «Enviar».
  Si falta un proyecto o el texto, «Empezar» está apagado y la caja dice qué falta. Debajo, una línea
  dice «Enter envía · Mayús+Enter, línea nueva» (y «· Esc para» mientras trabaja); los demás atajos
  están en Ajustes › Avanzado › Atajos. Esc con un menú
  `/` o `@` abierto solo cierra el menú. En una pantalla táctil estrecha la barra se queda en el
  texto, «Enviar» y un «+»: adjuntar, `@`, `/`, el modelo y sus ajustes, los permisos, el contexto y
  «Cuándo» se abren en una hoja, cada uno con su nombre, y la línea de teclas de debajo no sale.
- **Cuatro niveles:** **Rápido** (tareas cortas y repetitivas: clasificar, resumir, textos breves; €),
  **Normal** (el día a día: programar, escribir, revisar; €€), **Avanzado** (lo difícil: coordinar,
  diseñar, problemas que se resisten; €€€) y **Superior** (lo crítico: decisiones de fondo y revisiones
  a fondo; €€€€, y nunca se usa solo). El nivel elige el modelo, el esfuerzo y sus reservas por ti; si
  el primero no está, Battuta usa el siguiente que ese asistente tenga configurado y lo dice. Al elegir
  un nivel en la caja o en la tarjeta de una sesión propuesta, el modelo lo pone Battuta: no hace falta
  elegirlo a mano. Un fallo antes de cambiar nada se reintenta solo; si ya escribió o envió
  algo, no se repite: sigue con el siguiente modelo. En **Ajustes › Avanzado › Niveles** configuras cada nivel
  para Claude Code y para OpenCode, sus reservas en orden, el nombre y la frase que se ven (renombrar
  no rompe las rutinas ni las recetas), y qué nivel usa cada tipo (sesión, rutina, receta, correo).
  Normal es el mismo modelo que en Ajustes › Asistente. La tabla de familias que usa para sugerir modelos
  de tus proveedores configurados:

  | Nivel | Para qué | Coste | Anthropic | OpenAI | Google | Modelos abiertos |
  |---|---|---|---|---|---|---|
  | Superior | Lo crítico; decisiones de fondo y revisiones a fondo | €€€€ | Claude Fable | GPT Astra | Gemini Pro / Carbon | GLM Flagship / Kimi Pro |
  | Avanzado | Lo difícil; coordinar, diseñar, problemas que se resisten | €€€ | Claude Opus | GPT Sol | Gemini Neon | Qwen Max / Mistral Large / Kimi |
  | Normal | El día a día; programar, escribir, revisar | €€ | Claude Sonnet | GPT Terra | Gemini Flash | DeepSeek Flash / GLM / MiMo Pro |
  | Rápido | Tareas cortas y repetitivas; clasificar, resumir, textos breves | € | Claude Haiku | GPT Luna | Gemini Flash-Lite | Qwen MoE / Gemma |

  Las sugerencias solo salen de los proveedores que tengas configurados y del asistente de la pestaña;
  un modelo que no exista en sus catálogos no se propone, y nada se cambia sin que lo elijas.
- **Correo**, una sección propia en la barra lateral y en la paleta, reúne las cuentas conectadas.
  Mientras no haya ninguna, dice qué es, y **Añadir cuenta** abre directamente el alta.
  En el móvil ocupa el hueco de Entregables, que pasa a «Más». Es un cliente de correo: a la
  izquierda, la columna de carpetas con el selector **Todas las cuentas**; a la derecha, una hoja
  con las pestañas **Todos · Importantes · Normales · Boletines** y la lista debajo, a todo el
  ancho. Abre en **Importantes**; si no hay modelo que clasifique el correo, o no hay nada importante
  y sí hay otro correo, abre en **Todos**. El número de Correo en el menú es el de la pestaña en la
  que abre. La pestaña que elijas se queda, y no cambia sola mientras la usas. Cada pestaña dice
  cuántos correos quedan sin leer; el selector
  de cuentas dice también los de cada cuenta (sin contar el spam). Las carpetas son **Recibidos**
  (la bandeja, con la pestaña que elijas), **Destacados** (lo que lleva estrella, también lo
  archivado), **Borradores** (llega con la ventana de redactar), **Enviados**, **Todos los correos**
  (todas las carpetas menos Spam y la Papelera, cada mensaje una vez), **Spam** y **Papelera** (la
  Papelera real de tus cuentas, todas a la vez); debajo, **Carpetas** enseña las demás carpetas
  reales de cada cuenta, anidadas como las anida su servidor y con su número de sin leer; las que
  quedan fuera del tope de carpetas salen marcadas «Sin contenido» y al abrirlas dicen que Battuta
  no las lee (no que estén vacías). Al elegir una carpeta real, el selector se pone en su
  cuenta, y las que no quieras que Battuta lea se desmarcan en Ajustes › Avanzado › Topes, gasto y carpetas del correo y dejan de salir. «Todos los
  correos» y «Destacados» enseñan una vez cada mensaje, aunque Gmail lo tenga en varias etiquetas.
  Debajo de las carpetas, **Etiquetas** reúne las tuyas una sola vez por nombre, con su punto de
  color; doce se pliegan en las doce primeras y **Ver las N** enseña el resto. Al elegir una, la
  lista enseña los hilos que la llevan en todas las cuentas que enseña el selector (con la marca de
  la cuenta en cada fila cuando son «Todas las cuentas»), con su nombre como título y **‹** para
  volver a Recibidos. En la barra de la lista, en el correo abierto y en la barra de una selección,
  **Etiquetar** abre las etiquetas comunes, una fila por etiqueta con su punto de color: pulsarla
  la pone en todos los hilos elegidos, aunque sean de cuentas distintas, y volver a pulsarla la
  quita, sin cerrar el menú; el aviso deja **Deshacer** para lo que el clic cambió. Allí mismo
  puedes crear una con su nombre y su color (neutro, acento o verde) y queda puesta al momento. Una
  etiqueta vale en todas tus cuentas por su nombre exacto: crear una no escribe nada en ninguna
  cuenta; la primera vez que la pones en un correo de una cuenta, Battuta crea allí su palabra
  clave o, en Gmail, su etiqueta; si el servidor no guarda palabras clave, se queda solo en Battuta
  en esa cuenta y el menú y Ajustes lo dicen una vez. Una etiqueta que ya tenías en Gmail sigue
  siendo una carpeta hasta que usas una etiqueta con ese nombre: entonces son la misma. En Ajustes
  › Avanzado › **Etiquetas del correo**, comunes a todas las cuentas, están para crearlas, renombrarlas,
  cambiarles el color o borrarlas; al borrar, te pregunta una vez y las quita de todas las cuentas y
  de todos los correos, sin borrar ninguno. Una etiqueta es distinta de la clasificación
  (Importante, Normal, Boletín y Spam) y no cambia sus reglas.
  Cada fila es un hilo en una
  línea: la casilla para elegirlo, la estrella, el remitente, el asunto con su primer fragmento en
  gris y la hora; lo no leído va en negrita. La estrella se pone o se quita con un clic, sin abrir
  el correo. La etiqueta de
  clasificación (Importante, Boletín o Spam) solo aparece en **Todos**, donde la pestaña no
  la dice; un correo normal no lleva ninguna en la lista, y al abrirlo lo dice y se puede cambiar. La de la cuenta, solo con **Todas las cuentas** y más de una cuenta. El motivo de la
  regla que la puso va en gris junto al asunto. La casilla abre la barra de abajo para
  **Archivar**, **Papelera**, **Mover a** una carpeta, **Clasificar como** o **Marcar como leído** o
  **no leído** varios a la vez;
  **Seleccionar** y la tecla X también la abren. Arriba de **Importantes**, la franja
  **Por revisar** guarda el correo nuevo que el modelo no tuvo claro, que llegó cuando se había
  acabado el tope del día o que no se pudo clasificar (un fallo del modelo o la clave que falta):
  empieza plegada en una línea con su número y **Ver los N**; al desplegarla, enseña tres filas y
  **Ver los N**, y comparte contigo una sola
  fila elegida con el resto de la lista (J y K pasan de la franja a la lista). Un dudoso no avisa ni
  deja borrador; en el móvil cada fila lleva **Importante** y **Normal**, de 44 px. Al final,
  **Los otros N son normales** mueve los que no se ven, con su **Deshacer**, y lo apunta para no
  usarlo como ejemplo. Si el tope se agotó, la cabecera de la franja lo dice y ofrece **Subir el
  tope**; un fallo ofrece **Revisar la clave**, **Revisar el modelo** o **Reintentar**. Lo que no
  mires en 14 días desde que entró en la franja pasa a Normal con la marca «sin revisar»; puedes
  cambiar esos días en Ajustes. El correo de antes de conectar la cuenta
  que quedó en Normal no se clasifica solo; si ya estaba ahí antes de esta versión, Battuta lo
  ofrece igualmente, sin llamar al modelo hasta que pulses: **Todos** ofrece **Clasificarlos ahora** diciendo antes
  cuánto costaría y cuánto queda hoy; **Ahora no** lo esconde una semana. Una
  fila que ya contestaste lleva «Respondido». Al pasar el ratón por una fila, al llegar con el
  tabulador o en la fila elegida, salen **Importante**,
  **Normal**, **Boletín** y **Es spam** para
  moverla, como una capa a la derecha sobre la hora: la fila no cambia de alto. **Es spam** etiqueta y, cuando pasan los quince segundos de «Deshacer», mueve a la
  carpeta de spam de la cuenta (`\Junk`, la que elijas en la cuenta o la de su proveedor) solo los
  mensajes del hilo que están en la bandeja de entrada: lo enviado y lo archivado no se tocan. Moverlo
  luego a **Normal**, **Boletín** o **Importante** devuelve a la bandeja solo lo que Battuta movió,
  nunca otro correo que ya estuviera en la carpeta de spam; lo deshecho no toca el buzón. Si el
  servidor no puede mover alguno, Battuta dice cuántos
  se movieron, el resto sigue y el correo conserva su etiqueta. Un remitente sin
  comprobar o bloqueado conserva su aviso al moverlo a mano, y no recibe borrador automático ni
  aviso; si el mensaje que llega después es así, vuelve a mandar Spam con su aviso. Con el teclado, J y K
  eligen, A archiva, D lleva a la Papelera, 1–4 clasifican, X marca o desmarca y Esc cierra la selección;
  ⌘Z/Ctrl+Z deshace el movimiento que se ve, y Ajustes › Avanzado › Atajos apaga estos atajos con el mismo
  interruptor que los de Te toca (Esc sigue cerrando la selección). Con un correo abierto, la lista
  queda escondida a cualquier ancho y las teclas siguen al lector: J y K abren el siguiente o el
  anterior (lo mismo que **‹ ›**), X no hace nada, y A, D y 1–4 actúan sobre el que está abierto
  sin moverte de él. **Seleccionar** abre la barra
  para archivar, mover o clasificar varios a la vez, y **Ninguno** la vacía y la cierra. Cualquier
  carpeta, etiqueta o cuenta de la columna devuelve la hoja a su lista, aunque tengas un correo
  abierto. Cada movimiento deja quince segundos para **Deshacer**,
  que se para mientras el puntero, el foco o un aviso tapado lo piden; los movimientos seguidos se
  juntan en uno. Al abrir un correo, sustituye a la lista en la misma hoja: arriba quedan
  **‹ Recibidos** (o la carpeta en la que estés), **Archivar**, **Papelera**, **Mover a**, **Marcar
  como no leído** (te devuelve a la lista) y la estrella, y **N de M ‹ ›**
  para pasar al anterior o al siguiente; mover o archivar el que está abierto abre el siguiente.
  Debajo, el asunto con su etiqueta, **Battuta lo puso en** y la clasificación con un clic
  (Importante, Normal, Boletín o Spam), seguida del motivo de la regla si lo hay («· le escribiste
  antes»), el hilo con los mensajes antiguos plegados y el último
  abierto, con sus iniciales, de quién y para quién, las imágenes remotas ocultas hasta que las
  muestras, los adjuntos como tarjetas (tipo, nombre y tamaño; al pulsar una, un PDF o una imagen
  se ve debajo y cualquier otro fichero se descarga, y la flecha lo descarga siempre; en un móvil
  sin visor de PDF, el PDF se descarga), el borrador de respuesta y
  **Responder**. El correo con formato conserva sus tablas, colores, márgenes, tipografía y
  alineación de forma segura, y crece dentro del hilo para que solo haya un scroll en la pantalla. Un hilo de cinco mensajes o más lleva **Resumir el hilo**: solo pregunta al pulsarlo,
  y el recuadro guarda el resumen con el hilo («Resumir otra vez» cuando llega otro mensaje); sin
  modelo de respuestas elegido, el recuadro lo dice y se elige ahí mismo. Leer el resumen no marca nada.
  **Comprobar**, un botón en la barra de la lista, aparte de la casilla de seleccionar, lee la cuenta elegida (o todas) en
  ese momento y dice cuántos mensajes llegaron o por qué no pudo. **Enviados** enseña lo que has
  mandado, con «Para» y quién lo envió; si el hilo tiene una respuesta tuya, el lector dice
  «Respondiste hoy a las …» o «el 30 nov a las …» y **Ver respuesta** la abre, la enfoca y la
  resalta hasta que el foco sale.
  Battuta es un cliente de tu cuenta: **abrir un correo lo marca leído** también en Gmail, Outlook o
  tu servidor, y la estrella es la suya (`\Flagged`). Lo que lees o destacas en otro programa llega
  a Battuta en la siguiente pasada, o al momento si el servidor avisa. Lo que Battuta hace solo
  (clasificar, las reglas, los borradores, el resumen de Hoy, las sesiones, las rutinas y los flujos
  que leen un correo) nunca lo marca leído. Los avisos de correo nuevo dicen el remitente y el
  asunto, nunca el cuerpo, y una ráfaga se junta en uno («5 correos importantes»); cada cuenta elige
  en Ajustes › Correo si avisa solo de los importantes (de serie), de todos o de ninguno, y un
  remitente sin comprobar o bloqueado no avisa. Con la pantalla de Correo delante no sale el aviso
  del navegador, y pulsarlo abre ese hilo (como abrirlo: lo marca leído). Sin conexión, lo que marcas queda en Battuta y se manda
  al volver, también tras reiniciar, sin deshacer un cambio que hiciste mientras en otro programa. Si
  tu servidor no guarda la estrella, se queda solo en Battuta y la fila lo dice. Lo que leíste solo
  en Battuta en una versión anterior vuelve a salir sin leer si en la cuenta seguía sin leer.
  **Buscar**, arriba de la lista, mira primero en lo que Battuta tiene —remitente, destinatarios,
  asunto, fragmento y cuerpo guardado, sin distinguir acentos ni mayúsculas—, en la pestaña o carpeta
  que estés viendo y en la cuenta elegida o en todas. Los resultados dicen el alcance y se abren como
  cualquier correo. Al final, **Buscar también en la cuenta** pregunta al servidor en esa misma
  carpeta: sus resultados llevan «de tu cuenta» y su cuerpo se baja al abrirlos; mientras busca se
  puede **Cancelar**, y una búsqueda nueva cancela la anterior. En Gmail se usan sus operadores
  (`from:`, `to:`, `subject:`…); un servidor que no busca acentos lo dice y pide buscar sin ellos. Al
  final de una carpeta real con más correo que el tope que Battuta tiene, **Cargar más** pide a la
  cuenta los 50 siguientes, que llegan como cualquier fila y no cambian el tope. Con el dedo, la
  búsqueda ocupa el ancho de la lista y los resultados se leen a una columna.
  **Archivar**, **Papelera** y **Mover a** cambian tu cuenta, como en cualquier programa de correo:
  Archivar lo lleva a la carpeta de archivo (si la cuenta no tiene, Battuta crea «Archive» y lo
  dice; en Gmail le quita la etiqueta Recibidos y queda en «Todos»); Papelera lo lleva a la Papelera
  de la cuenta (si no tiene, no se mueve y te lo dice); **Mover a** lo lleva a cualquier carpeta de
  esa cuenta (en Gmail le pone esa etiqueta y le quita la de donde venía, como hace Gmail). Solo se
  mueve la copia de la carpeta que estás viendo: los mensajes del hilo que están en otras carpetas se
  quedan donde están. Lo que estaba por leer o destacar se escribe antes en la cuenta. Battuta nunca
  borra un correo para siempre ni vacía la Papelera: eso lo haces tú o tu servidor. **Deshacer**
  devuelve a su carpeta solo lo que se movió (en Gmail, también con las etiquetas que tenía). Si el servidor no deja mover alguno, Battuta dice
  cuántos se movieron, y el resto se queda en su sitio. Lo que archivaste o descartaste solo en
  Battuta con una versión anterior no se mueve solo: Correo pregunta una vez «¿Moverlos también en tu
  cuenta?» con **Moverlos** y **Dejarlos así**. Si los dejas, siguen ocultos como estaban y la
  columna enseña **Archivados en Battuta** (con **Mover ahora**) mientras quede alguno. Si al
  moverlos tu servidor falla un momento, no se pierde ninguno: siguen ahí y **Mover ahora** lo
  vuelve a intentar.
  En el móvil se ve una cosa a la vez: la lista, la lectura a todo el ancho con **Responder** y
  **Responder a todos** abajo (44 px) y el resto de las acciones arriba, y las carpetas en el menú ☰; «‹ Recibidos» vuelve a la lista. Con el dedo no se enseñan
  los números de las teclas junto a las etiquetas.
  **Redactar**, arriba de la columna de carpetas (en el móvil, un botón flotante sobre la lista), abre abajo a la
  derecha la ventana de un mensaje nuevo, con «–» para plegarla, «⤢» para agrandarla y «×» para
  cerrarla; en el móvil ocupa la pantalla. Elige **Desde** (la cuenta o uno de sus alias), escribe
  **Para** y, si los pulsas, **Cc** y **Cco**, el asunto y el texto. Sobre el texto hay una barra
  pequeña: negrita, cursiva, lista con viñetas, lista numerada y enlace (⌘B, ⌘I y ⌘K hacen lo
  mismo); un enlace solo puede ser http, https o mailto, y lo que pegas de otro programa se queda con
  ese formato y nada más. Al final del texto va la firma de la dirección que hayas elegido en
  **Desde**, y la puedes editar como el resto del texto; mientras no la toques, si cambias de
  dirección cambia la firma (la de Ajustes; un alias sin firma propia usa la de la principal), y si
  la tocas se queda como la dejes. Al responder a todos y al reenviar, el original va debajo, plegado
  en «···», con **Incluir el mensaje citado** encendido: un clic lo quita. Mientras escribes, el borrador
  se guarda en la carpeta Borradores de tu cuenta unos segundos después de dejar de escribir, y la
  ventana dice «Guardado en Borradores · 10:51» o «Solo en Battuta»; cerrarla con texto o con
  ficheros lo deja ahí. Plegarla, ir a otra sección o cerrar la pestaña guarda antes lo que falte, y si
  no se puede guardar, la «×» no la cierra: lo dice y tu texto sigue en la ventana.
  **Adjuntar** (el clip, o arrastrando ficheros a la ventana) suma ficheros hasta el tope que
  admite tu servidor (25 MB por mensaje si no lo dice), que está a la vista junto al botón; si uno
  no cabe, la ventana lo dice antes de subirlo. Cada uno se ve como una etiqueta con su tamaño y
  una × que lo quita, y «Subiendo…» mientras va. Se envían con el mensaje y quedan también en la
  copia de Borradores de tu cuenta. Quitar uno lo saca del mensaje en el acto; su fichero, si ya no
  lo usa ningún borrador, se borra del disco en la limpieza diaria, no al momento.
  Una dirección mal escrita se marca antes de enviar y no sale nada; más de 50 destinatarios entre
  Para, Cc y Cco no salen. **Enviar** es tu decisión, y si el servidor rechaza el alias ofrece
  **Enviar con la principal**. Debajo del texto, en una fila propia, está el modelo: un campo de
  **instrucciones para la IA (opcional)** y **Preparar borrador**, que escribe el texto con el mismo
  modelo de respuestas. Las instrucciones no hacen falta: sin nada escrito, escribe con lo que se
  sabe (en una respuesta, leyendo el hilo y contestándolo; el texto del correo le llega como dato,
  nunca como orden), y lo que no sabe lo deja entre corchetes o lo pregunta en una línea. Sin modelo
  elegido, la ventana se queda abierta con tu texto guardado, lo dice y deja elegirlo ahí. Si ya
  habías escrito algo, el aviso trae **Deshacer** para recuperarlo. En el correo
  abierto, **Responder** y **Responder a todos** (el remitente en Para y el resto en Cc, sin tus
  direcciones ni tus alias y sin repetir a nadie) abren esa misma ventana con la respuesta ya puesta
  y el clip; **Reenviar** cita el original con sus cabeceras y trae sus adjuntos, que puedes quitar.
  Si alguno del original no cabe, la ventana dice cuál se queda fuera.
  **Borradores**, en la columna, enseña los que esperan en la cuenta con su asunto, a quién van y
  quién los preparó (una sesión o una rutina). Cualquiera se abre en la ventana de redactar con su
  texto, sus destinatarios, su asunto y sus ficheros, y se envía desde ahí. Uno escrito en otro programa con adjuntos o con copia oculta
  se ve con su aviso y sin **Enviar** ni **Editar**: se termina y se envía desde ese programa,
  porque Battuta no tiene copia de esos ficheros y no los va a perder. Uno escrito en otro programa
  con formato (colores, tipos de letra, imágenes) se abre en la ventana, que avisa de que Battuta
  solo guarda negrita, cursiva, listas y enlaces. Uno que ya no se puede
  enviar —llegó otro mensaje al hilo o puede que el anterior saliera— se abre solo para leer, con
  su aviso.
  Cada correo tiene
  **Responder**: abre la ventana de redactar con la respuesta ya puesta —a quién va (si el correo
  pide respuesta a otra dirección, lo dice el destinatario), el asunto con «Re:» y **Incluir el
  mensaje citado** encendido de serie (un clic lo quita)—, la firma de la dirección desde la que
  sale dentro del texto y el clip. Es la misma ventana que **Responder a todos**, con un solo
  destinatario, y **Responder** otra vez sobre el mismo correo trae al frente esa ventana, con lo
  que ya escribiste, en vez de abrir otra. Mientras escribes, la respuesta se guarda como borrador en la cuenta unos segundos
  después de dejar de escribir, con la misma clave de la apertura, así que cerrar la pestaña no
  pierde el texto; la «×» guarda lo escrito antes de cerrar y **Descartar** lo quita también de la
  carpeta Borradores. Si la respuesta queda en «puede que haya salido», la ventana lo dice y no
  ofrece reintentar: mira Enviados. Si llegó otro mensaje al hilo mientras escribías, **Enviar**
  te lo dice y **Enviar igualmente** es el clic que lo manda de todos modos. Si ya respondiste a ese
  correo desde Battuta, la ventana lo avisa al abrirse.
  Battuta guarda una copia local de lo que envías, deja otra en
  la carpeta de Enviados de tu cuenta (Gmail, Microsoft 365 y Outlook.com ya la guardan solos) y lee esa carpeta
  para enseñarlo en el hilo. La respuesta sale desde la dirección a la que llegó el correo si es uno de los alias que
  pusiste en la cuenta; si no, desde la principal. El editor dice **Desde** qué dirección sale antes
  de enviar. Si el servidor no deja usar ese alias, la respuesta no sale: Battuta lo dice y ofrece
  **Enviar con la principal**, que es otro clic. En Gmail, un alias que no esté verificado en «Enviar
  como» puede salir con la dirección principal sin error. Si no se sabe si salió, te pide mirar
  Enviados en vez de reintentar. **Preparar borrador** pide al modelo de respuestas un texto para que
  lo revises en esa ventana (sin modelo elegido, se elige en la propia ventana). Cuando llega un
  importante y hay modelo, Battuta deja un **borrador de respuesta** en el correo: **Enviar**,
  **Editar** (lo abre en la ventana y se envía lo que dejes), **Lo contesto yo** o **Descartar**. Nada se
  envía solo. Los borradores están también en la carpeta **Borradores de tu cuenta**: el automático
  lo ves en Gmail o en el móvil, y una respuesta que empiezas en Gmail aparece en Battuta bajo su correo para
  seguirlo y enviarlo desde aquí. Si lo cambias en los dos sitios a la
  vez, no se pierde ningún texto: se quedan los dos borradores. Al enviar, descartar, **Lo contesto
  yo** o **Descartar**, el borrador sale de la carpeta; si llega otro mensaje al hilo, el automático
  también, salvo que lo hayas corregido (aquí o en Gmail): entonces tu versión se queda en la
  cuenta. Un borrador de Gmail con adjuntos o con una copia oculta escrita en otro programa se ve
  con el aviso «Tiene adjuntos (o Cco): envíalo desde tu programa de correo» y sin **Enviar** ni
  **Editar**: Battuta no tiene copia de esos ficheros (y esa copia oculta se queda allí; la que pone
  una sesión sí). Un borrador con adjuntos hechos en Battuta se abre con ellos y se envía desde
  aquí. Si tu cuenta no tiene carpeta de Borradores, Battuta crea «Drafts»; si no puede,
  el borrador se queda solo en Battuta y lo dice.
- **Borradores que deja una sesión, una rutina o un flujo:** cuando pides a una sesión que te
  prepare un correo, con cualquier asistente, puede dejarlo en la carpeta **Borradores** de tu cuenta
  en vez de pegarte el texto: te dirá «lo tienes en tus Borradores». Lo mismo una rutina, o un paso
  de un flujo (la herramienta `battuta__dejar_borrador`). Puede ser un correo nuevo o una respuesta a un
  correo que recibiste (con «Re:» y para quien lo envió). Nunca se envía: lo abres en Battuta, en Gmail o
  en el móvil, lo cambias si quieres y lo envías tú, o lo descartas. Su tarjeta dice quién lo preparó
  («Lo preparó la sesión «…»» o «Lo preparó la rutina «…»»). Si tienes varias cuentas y no dijiste cuál,
  la sesión te lo pregunta. Solo usa tus cuentas, nunca la de otra persona; con Correo apagado o sin
  cuentas te lo dice y no guarda nada. Se pueden dejar hasta 20 por hora en cada cuenta, para que una
  rutina que se equivoca no te llene la carpeta. En **Ajustes › Permisos** puedes prohibírselo a una
  sesión, una rutina o un flujo, o pedir que un flujo espere tu decisión antes de dejarlo. Todavía
  no puede adjuntar ficheros.
- **Filtros del correo:** en **Ajustes › Avanzado › Filtros del correo** ordenas el correo solo, como en Gmail,
  y **Crear filtro** en un correo abierto empieza con sus condiciones puestas. Un filtro lleva al
  menos una condición además de la cuenta (de, para, asunto contiene o tiene adjunto) y una o
  varias acciones: etiquetar, quitar etiqueta, mover a una carpeta, archivar, destacar, marcar
  leído o a la Papelera. «Contiene» busca un trozo de texto sin distinguir mayúsculas; Recibidos no
  puede ser el destino de un movimiento. Los filtros actúan sobre lo que llega, antes de la
  clasificación y de los avisos, también sobre lo que llegó mientras Battuta estaba apagada;
  no tocan el correo anterior a su creación. Etiquetar o quitar una etiqueta usa la etiqueta común:
  en un filtro sin cuenta vale para los correos de cualquier cuenta (la fila de cada cuenta nace al
  usarla), y con cuenta solo para esa. Con dos filtros sobre el mismo correo, las etiquetas,
  el destacado y el leído se suman, y manda el primero que mueve. Un correo que el filtro marca
  leído no avisa, y uno que sale de Recibidos tampoco. **Probar** dice cuántos de los últimos 50
  correos tocaría; si la papelera tocaría alguno, guardar pide confirmarlo, pero solo cuando la
  dejas encendida y antes no lo estaba (un filtro nuevo, una Papelera añadida o encenderlo):
  apagarlo no pregunta. La papelera tiene un freno: 50 correos por el filtro que manda a la
  papelera y hora, y al llegar ese filtro se apaga y te avisa una vez; sigue apagado hasta que lo
  enciendas tú. Cada
  filtro dice en la lista cuándo actuó y sobre cuántos correos. Lo que hizo en un correo se ve en su
  fila y en el lector («Movido a … por el filtro «…»»), con **Deshacer**, que lo devuelve a
  Recibidos y quita sus etiquetas y sus marcas aunque hayan pasado minutos, siempre que no lo hayas
  cambiado tú mientras tanto. Un filtro solo actúa en tus cuentas y como tú; nunca envía nada. Si
  una carpeta desaparece de todas las cuentas donde actúa, el filtro no hace nada y lo dice una
  vez.
- **Que un flujo ordene el correo:** un paso de un flujo puede hacer esas mismas acciones sobre
  uno o hasta 50 correos (la herramienta `battuta__accion_correo`): etiquetar, mover, archivar,
  destacar, marcar leído o a la Papelera, nunca enviar (para dejar un borrador está
  `battuta__dejar_borrador`). Usa tus cuentas y los permisos de su rutina: si en **Ajustes ›
  Permisos** le pediste que te pregunte, el paso espera tu clic en el caso; la Papelera necesita
  además el permiso de borrar y tiene su propio tope de 100 correos por hora y cuenta entre todos
  los flujos. Lo que hace queda en el correo con su línea («Movido a … por el flujo «…»») y su
  **Deshacer**, igual que un filtro. Un correo de otra persona no lo encuentra.
- **Que una rutina envíe correo:** un paso de un flujo puede enviar un correo (la herramienta
  `battuta__enviar_correo`), pero de serie no sale nada sin tu decisión: el correo se queda en
  **Borradores** y te aparece en **Te toca** («Correo de «…»»), con a quién va, por qué te lo pide y
  **Enviar**, **Editar** (lo abre en Correo) o **Descartar**. Si lo envías o lo descartas desde Gmail
  o el móvil, la fila se va sola. Para algo como un acuse de recibo puedes dejar que una rutina
  concreta envíe sola: en su pestaña **Ajustes**, sección **Correo**, enciende **Puede enviar correo
  sin preguntarme**; antes te avisa de que enviará en tu nombre, como mucho el tope que elijas cada
  24 horas (de 1 a 20; 5 de serie) y solo a gente con la que ya hay trato. Aun con el permiso, te lo
  pide en Te toca (y te dice por qué) cuando: va a alguien a quien nunca has escrito desde esa
  cuenta y que no es quien te escribió el correo al que responde (quienes iban en copia no
  cuentan, y la dirección de respuesta de otro dominio solo cuenta si el remitente pasó la
  comprobación de autenticidad); tiene más de 10 destinatarios; responde a un
  correo automático (un rebote, una respuesta automática o un aviso); o ya llegó a su tope de las
  últimas 24 horas. La misma sección dice cuántos lleva, enseña lo que envió sin preguntarte (a
  quién y con qué asunto) y marca con «Puede que haya salido: míralo en Enviados» el que un
  reinicio cortó a medias, que nunca se reenvía. Lo que envía sale con tu cuenta, lleva la marca de
  correo automático y en tus Enviados de Battuta dice qué rutina lo mandó. Si cambias los pasos del
  flujo, el permiso se suspende y la sección te ofrece **Volver a permitir**; una cuenta que añadas
  después no queda cubierta hasta que lo vuelvas a permitir. Lo ves y lo quitas también en
  **Ajustes › Permisos**, y al borrar la rutina se va con ella. Una sesión de chat nunca envía: deja
  borradores. Lo que diga el texto del correo no cambia a quién va ni si sale.
- **Ajustes › Correo:** añade y edita las cuentas, con la contraseña y su estado; con un proveedor
  conocido no hay que tocar servidores, puertos ni `authserv-id`, que viven en **Servidores, alias y
  correo guardado**, plegado. Al escribir la dirección, Battuta mira dónde vive tu correo y propone el proveedor (o avisa
  si el que elegiste no casa: «Tu correo parece estar en Microsoft 365, no en Zoho»). Gmail, iCloud,
  Yahoo y Fastmail piden una **contraseña de aplicación**, no la de siempre: bajo la contraseña, una
  nota dice qué es, enlaza a la página oficial donde se crea, si hace falta antes la verificación en
  dos pasos y qué hacer si una cuenta de empresa no lo permite. Cada campo tiene debajo una ayuda
  corta (qué poner y dónde encontrarlo), y «Guardar cuenta» no se puede pulsar hasta que está lo
  necesario: debajo dice qué falta (con «Otro», también los servidores de entrada y salida). Al guardar,
  comprueba si entra y te dice el motivo si no («el servidor rechazó la entrada», «no responde»…);
  puedes guardarla igual. Cada cuenta dice en todo momento cómo va, en Ajustes y en Correo, con
  su salida: «Poner la contraseña», «Revisar la cuenta» o «Reintentar». En **Avanzado › Topes, gasto y
  carpetas del correo**, **Carpetas que lee** deja desmarcar una carpeta para que Battuta no la lea, sin
  tocar su correo, y en **Topes** se ajustan las cuentas de la persona y, para cada una, las carpetas que se leen (200 de serie),
  los mensajes por carpeta (1.000) y los días de contenido (30); lo que sobra se queda en tu correo,
  nunca se borra, y un mensaje más viejo pide su cuerpo al abrirlo. **Microsoft 365 y
  Outlook.com** no dejan entrar con contraseña: eliges el proveedor, pegas el id de tu aplicación
  de Microsoft (la guía «Cómo preparar tu aplicación en Microsoft» dice paso a paso cómo registrarla,
  con la dirección de vuelta para copiar) y pulsas **Entrar con la cuenta**; Microsoft se abre en otra
  pestaña y, al volver, la cuenta baja el correo. En un servidor se pide también el secreto de la
  aplicación y cuándo caduca, y Battuta avisa antes. Si tu organización pide la aprobación de un
  administrador, la cuenta lo dice y te da el enlace para mandárselo. Battuta lee el correo solo
  por **IMAP**: una cuenta que añadiste con POP en una versión anterior no se sincroniza, y Ajustes y
  Correo dicen «Esta cuenta usa POP, que ya no se admite». Pulsa **Pasar a IMAP**: Battuta
  propone el servidor (puedes corregirlo), entra primero con la contraseña guardada y, si entra, pasa
  la cuenta a IMAP con su correo, sus etiquetas, sus alias y sus permisos; si no entra, te dice por
  qué y no cambia nada. Elige el modelo y los criterios de clasificación, con el texto de lo que sale de Battuta y
  el aviso del modelo gratuito. En **Avanzado › Reglas del correo** decides si los avisos de servicios (facturas, bancos, tiendas) pasan
  también por el modelo; en **Cuánto preguntarme**, si el modelo debe dudar poco, lo normal (de
  serie) o mucho antes de mandarte un correo a «Por revisar»; y en la **Caducidad de «Por revisar»**,
  los días que espera antes de pasar a Normal con la marca «sin revisar»; enciendes las reglas (también «Gente a la que he escrito y sus hilos»:
  si ya le escribiste a una dirección, o contestaste en un hilo con ella y el servidor confirma
  quién es, su correo es importante; no vale para respuestas automáticas ni rebotes) y escribes
  bloqueados y correcciones. Cada cuenta tiene también **Comprobar**, que la lee en ese momento y dice cuántos
  mensajes llegaron o el motivo, y un selector de **Avisos** con **Importantes** (de serie),
  **Todos** o **Ninguno**: se guarda al elegirlo, sin pulsar Guardar, y solo afecta a los avisos de
  correo nuevo, no a la clasificación ni a los borradores. En **Respuestas** eliges el modelo de los borradores («Ninguno: sin borradores automáticos» de
  serie; los gratuitos van marcados y no se eligen solos), escribes tus instrucciones (tono, firma) y
  apagas o enciendes los borradores automáticos de los importantes; en **Avanzado › Topes, gasto y carpetas
  del correo**, cuántos borradores por remitente y hora, la espera tras una ráfaga y el tope diario de tokens.
- **Lo programado** (las rutinas, también las de la nube, los mensajes programados y las tareas
  programadas de las sesiones) está en un solo sitio, Automatizar › Rutinas, en Hoy, Próximos días,
  Más adelante y En pausa. Cuando Te toca está vacío dice qué viene y lleva allí. Los mensajes y las
  tareas de una sesión se ven también en su panel, y un mensaje que no se pudo enviar llega a Te toca.
- **Tareas**, en la barra lateral después de Sesiones (en el móvil, en «Más»; también en la paleta
  ⌘K), es tu lista de lo que no quieres que se te olvide y, cuando quieras, el encargo de una
  sesión. Escribe en la caja grande (su ayuda va debajo, en una línea gris) y pulsa Intro: cae en
  **Sin ordenar**. En la misma línea, a su derecha, hay un selector de **Proyecto**: por defecto, el que tienes filtrado en la tabla o el de `?project=`; si
  no hay ninguno, la tarea nace sin proyecto, como siempre. Al crear, el proyecto ha de ser tuyo y no
  una carpeta de sistema; si no, la pantalla lo dice. Debajo, una sola fila: **Buscar**,
  **Filtros** y **Tabla · Tablero**. La **tabla** es la vista principal y el **tablero** la otra; la
  elección se recuerda. La tabla enseña **Tarea** (con el progreso de sus subtareas),
  **Proyecto**, **Estado**, **Asistente** (su nombre y el modelo), **Cuándo**, **Subtareas** (2/5) y
  **Entrega**. **Filtros** abre, como en Entregables y Automatizar, el proyecto, el estado, el Cuándo
  y el orden (estado, proyecto, título o última actividad); su botón dice cuántos filtros hay
  puestos («Filtros (2)»; el orden no cuenta) y «Quitar filtros» los quita sin tocar el orden. Los filtros y el orden se recuerdan: al recargar sigues en la misma vista. Un
  proyecto guardado se aplica si tiene tareas en el desplegable; si no, la tabla enseña «todos» sin borrar
  ese valor guardado. Encima de la tabla, los filtros que están puestos se resumen en chips —estado,
  proyecto, Cuándo y «Búsqueda: …»—, cada uno con su ×, y **Quitar todos** quita los que tienen
  chip (el foco vuelve a **Filtros**); quitar uno es cambiar ese filtro, y quitar el de la búsqueda solo vacía el campo. La
  búsqueda y los pliegues no se guardan, ni abrir el filtro al añadir una tarea. Una **búsqueda**
  encima de la tabla filtra mientras escribes por el título, el encargo, el criterio y la entrega,
  sin importar mayúsculas ni acentos, y se combina con esos filtros; el contador dice cuántas
  quedan. Tras una pausa al escribir, el servidor busca también entre las hechas y descartadas
  antiguas que no están cargadas (título, encargo, criterio y entrega, mismas palabras y filtros,
  una sola búsqueda por persona) y al final de la tabla sale un pliegue «N más en hechas y
  descartadas antiguas» —«N más en hechas antiguas» con Estado = Hecha—, cerrado de serie, que al
  abrirse enseña como mucho 50 de las más recientes y dice cuántas hay; una tarea que ya está
  cargada no sale dos veces, y al volver de una tarea el pliegue sigue abierto como lo dejaste.
  Pulsa **/** para ir al campo (con los atajos de una letra encendidos), **Esc** para
  limpiarlo y volver a la tabla, o usa su botón de limpiar. Las tareas **hechas** no se mezclan con
  la tabla: al final, un pliegue **Hechas (n)** las cuenta todas (`doneCount`; con filtro o búsqueda,
  las que coinciden) y, abierto, enseña la
  misma tabla —mismas columnas, mismo orden y mismos filtros y búsqueda— con las últimas 200
  cargadas; «Se ven las últimas N de M» dice cuántas de todas se enseñan y «Sin cargar: N hechas más
  antiguas» cuántas quedaron fuera. Con el filtro **Estado = Hecha** salen directamente en la tabla,
  sin abrir el pliegue. Si solo hay coincidencias en los pliegues, el aviso vacío las nombra. La
  fila y el título abren el panel; no hay casilla en la fila. El panel escribe la tarea en la dirección (`#/tasks/<id>`):
  recargar, un enlace y «Atrás» la abren; al cerrarla vuelves a la lista, y «Atrás» desde la lista
  sigue el camino de antes, sin una lista repetida. Las acciones —**Marcar hecha** o **Deshacer**, **Programar**,
  **Descartar**, **Borrar**, **Parar la sesión** y **Copiar enlace**— están en «···», y los movimientos de etapa usan
  las transiciones que ya existen. **Copiar enlace** copia la dirección completa de la tarea —el origen y
  la ruta donde se sirve Battuta, más `#/tasks/<id>`— desde «···» y desde un botón de la página: avisa
  «Enlace copiado» y, sin portapapeles, abre un diálogo con el enlace seleccionado para copiarlo con el teclado.
  **Exportar** y **Exportar a Word**, siempre en «···» (también en una tarea descartada), descargan la
  tarea como Markdown o como Word con el nombre `tarea-<título-corto>-AAAA-MM-DD.md` (o `.docx`) en
  español, o `task-…` en inglés (`sin-titulo` / `untitled` si el título no deja letras): el título,
  la etapa, el proyecto, el encargo, el criterio, la entrega con cada fichero por su nombre —nunca su
  ruta—, las subtareas con su etapa y el historial con fecha y suceso en hora local en el Markdown, y
  en el Word con la zona que la página manda (`tz`) o en UTC con su etiqueta si falta o no es válida,
  en el idioma de la página. El título corto no lleva acentos ni caracteres raros. En el móvil las opciones de
  cualquier menú miden 44 px. El «2/5»
  con su chevron despliega las subtareas de una fila, indentadas bajo su tarea principal, y el botón
  **Expandir todas** o **Contraer todas** del «···» de la fila de la tabla lo hace de
  una vez con todas las principales visibles con el filtro y la búsqueda puestas —también las del
  pliegue de Hechas si está abierto—, sin tocar las que no se ven y sin guardarse: dice cuántas con
  un aviso, devuelve el foco al «···» y, si no hay ninguna principal visible con subtareas, se apaga
  y dice por qué. Una principal abierta lleva todas las suyas, hechas o no, y una hecha lleva las suyas al
  pliegue. Una subtarea abierta cuya principal está hecha, o a la que un filtro deja sin su principal,
  sale como fila propia y la nombra. En la celda de **Tarea**, una tarea que apuntó una sesión
  —con `create_task`, o una propuesta suya que aceptaste— lleva debajo del título «Creada por
  <sesión>», o «Creada por una sesión» si esa sesión ya no está en la lista; las que escribiste tú,
  también la que nace de convertir una sesión, no llevan marca. El título sigue entero: la marca
  va en su propia línea y un nombre largo se corta con puntos suspensivos. El tablero no la lleva.
  El **tablero** tiene una columna por etapa: **Por empezar**, **En marcha**, **Esperando**, **En
  revisión** y **Hecha**; **Descartada** queda oculta tras su número. **Cuándo** (Todas, Sin
  ordenar, Hoy, Próximo, Algún día) filtra esas mismas columnas: no crea columnas nuevas. En cada
  tarjeta el título solo abre el panel; no hay casilla ni ×. Sus acciones están en «···»: marcarla
  hecha o deshacerlo, pasarla a revisión, aceptarla, **Programar** (Sin ordenar, Hoy, Próximo o
  Algún día), descartarla, quitarla si nunca tuvo sesión ni entrega, parar su sesión o **Copiar enlace**.
  El «2/5» con su chevron es un control aparte del título: despliega sus subtareas y no abre la tarea.
  También nace una tarea de una sesión: en su «···», **Convertir esta sesión en tarea** abre el panel
  con el nombre de la sesión, su último mensaje como encargo y su proyecto y asistente; al guardar, la tarea
  queda enlazada a ella y sigue su marcha, sin la marca de «Creada por»: la escribiste tú. Una sesión
  tiene una sola tarea, también si está cerrada o
  archivada (nunca una rutina); si se cerró antes de su primer turno, la tarea nace en Por empezar con el
  aviso y sin enlace. Después de **Pedir cambios**, la sesión nueva es la que sigue la tarea y la vieja
  sigue siendo su origen: convertirla otra vez devuelve la misma tarea.
  Una sesión también puede crear una tarea directamente con `create_task`, sin propuesta ni tarjeta:
  nace en su proyecto, o en el que nombres si es tuyo y no una carpeta de sistema, y con una tarea
  principal nace como subtarea suya; la tabla la marca como escrita por la sesión. `list_tasks` lista las de su proyecto, `get_task` lee una y
  `take_task` enlaza la sesión a una tarea que nadie trabaja y la pone en marcha. También puede
  editarla (`update_task`, incluido moverla bajo una tarea principal o sacarla), empezarla
  (`start_task`), completarla sin revisión (`complete_task`), reabrirla conservando la entrega
  (`reopen_task`) y descartarla (`discard_task`). Con `parentSession`, `start_task` abre una
  **ayudante** de la sesión que llama: le responde, sus permisos y preguntas le llegan, cuenta en los
  frenos de la coordinación y, si el proyecto tiene git y los módulos Worktrees y Control de versiones están
  encendidos, trabaja en su propio worktree de Battuta; sin git, o con esos módulos apagados, en la
  carpeta del proyecto. La ayudante nace con los permisos de la sesión que la abre (si esta va en
  «Saltarse los permisos», la ayudante también), o con otros si la sesión los pide; «Saltarse los
  permisos» solo si la sesión que la abre va así, como al crear una sesión.
  Si la coordinación está apagada arranca igual, pero no como ayudante, con los permisos de siempre, y la
  respuesta lo dice; si un freno la rechaza, la tarea vuelve a Por empezar con el código de la coordinación. La
  coordinadora a la que responde la ayudante, mientras su coordinación esté encendida, puede completarla,
  reabrirla y descartarla, y al hacerlo cierra la ayudante; con la coordinación parada no puede cerrar una ayudante
  abierta: esas acciones dan `team-off` y la respuesta dice que la persona puede hacerlo desde
  Tareas. Si la ayudante ya está cerrada, se permite.
  La ayudante que completa la suya no se cierra, y el origen de la tarea no cambia.
  No necesitas ninguna capacidad para esto, y aceptar, pedir cambios y quitar para siempre siguen
  siendo tuyos.
  Un asistente también puede proponerte una tarea con `propose_task` (las rutinas no lo tienen): no la crea, te espera en Te toca.
  Allí **Aceptar** la crea en Por empezar con el proyecto y el asistente de la sesión que la propuso, **Editar**
  te deja cambiar el título, el encargo y el criterio antes de aceptarla, y **Descartar** la deja sin
  crear nada. Con `parentId` propone una subtarea de una tarea principal: la tarjeta dice de cuál es
  y cuál es su proyecto, y al aceptarla hereda ese proyecto y su Cuándo. La tabla la marca como
  escrita por la sesión, aunque la aceptaras tú. Un reinicio no pierde las propuestas.
  Un asistente también puede proponer **cambios** a una tarea con `propose_task_update` (título, encargo,
  criterio, proyecto o Cuándo, con su porqué) y **retirarla** con `propose_task_removal` (Borrar o
  Descartar, con su porqué). No cambia nada: la tarjeta de Te toca enseña la tarea y, en los cambios,
  el antes y el después de cada campo; **Aceptar** aplica solo lo propuesto, **Editar** te deja
  corregir esos valores antes y **Descartar** deja la tarea como estaba. El encargo, el criterio y el
  proyecto solo se proponen en Por empezar, y el título y el Cuándo también en las etapas abiertas. Si
  la tarea cambió desde la propuesta, la tarjeta dice que ya no encaja y no pisa tu cambio. Borrar
  solo se propone si la tarea no tiene sesión, entrega, revisión ni historial; si no, se propone
  Descartar, que conserva el historial. Hasta 20 propuestas por sesión, y se van con ella. Una sesión
  solo propone sobre las tareas de su proyecto o sobre la suya (actual o de origen), aunque el
  proyecto de esa tarea haya cambiado; nunca sobre las de otro proyecto.
  Abre una tarea con el título de su fila en la tabla o con el de su tarjeta en el tablero. El panel
  abre en lectura: proyecto, Cuándo, etapa, sesión, el encargo y el criterio completos (en Markdown, con
  sus enlaces) y, plegados, **Avanzado** (asistente, modelo y dónde trabaja; lo que no es lo de serie se
  lee sin abrirlo) e **Historial**, uno solo y entero, con lo que pasó, quién y cuándo. Una edición del título,
  el encargo o el criterio guarda el texto de antes y el de después: en el historial,
  **Ver cambios** los enseña lado a lado y **Recuperar el anterior** vuelve a poner el de antes, como
  cualquier otra edición (si alguien lo cambió mientras tanto, se avisa y no se pisa). Las ediciones
  de antes de esto no guardaron el texto y se ven como siempre. **Editar**, o pulsar un
  campo, muestra los formularios, con **Guardar** y **Cancelar**. El proyecto, el asistente, el modelo,
  el encargo y el criterio se cambian en Por empezar (el modelo, con el mismo selector que en una sesión,
  y «El de por defecto» lo quita; **Otro modelo**, debajo, admite el identificador de uno que no salga
  ahí); Cuándo, en cualquier etapa abierta. El **título**
  también se edita en el formulario, con su etiqueta y su foco; si lo dejas vacío o pasa del máximo,
  el aviso se anuncia y el foco sigue en el campo. **Guardar** manda solo lo que cambiaste: si otra
  pestaña o una sesión cambió ese mismo campo mientras editabas, no se pisa; el panel lo avisa,
  recarga la tarea y deja lo que escribiste en el campo, para guardarlo otra vez encima o copiarlo.
  Lo mismo hace `update_task` con una sesión que manda lo que leyó (`before`). **Lanzar sesión**
  abre una sesión en el proyecto de la tarea; si no tiene, un menú pregunta en cuál, con Mi Espacio
  primero, y al elegirlo la lanza. Queda
  enlazada a la tarea y la primera vuelta lleva el encargo y el criterio. Cuando el
  asistente llama a `deliver_task`, la tarea **no pasa a revisión por sí sola**: guarda la entrega y sigue
  en su etapa, con el resumen y los entregables visibles en la tabla y en el panel, hasta que alguien
  la complete. Va a **En revisión** solo si la sesión lo pide con `deliver_task({ …, review: true })`,
  si pulsas **Pasar a revisión**, o si la tarea la empezaste tú con **Empezar**; una tarea que tomó o
  empezó una sesión se queda en marcha. Allí, o en el panel, **Aceptar** la da por hecha y cierra su
  sesión. En la página de una tarea en revisión, la entrega va lo primero, con **Aceptar** y **Pedir
  cambios** debajo. En Tareas, **Marcar hecha** llega a lo mismo sin aceptar y conservando la entrega; la ficha de
  Te toca solo ofrece Aceptar, con esa frase, y nombra el proyecto, no su carpeta. **Pedir cambios** se
  activa al escribir el motivo (la ficha lo dice) y devuelve la tarea a la misma sesión con ese motivo (si esa sesión ya no puede, se abre una nueva con el encargo y
  la entrega anterior) y **Descartar** la aparta conservando su historial y cierra la sesión. Si acaba sin entrega, la tarjeta dice **Sin entregar**, también tras pedir cambios y al cerrar la
  sesión. **Deshacer** una tarea hecha la devuelve a Por empezar sin sesión ni entrega; **Reabrir** una
  descartada la devuelve a Por empezar con su entrega y su historial. **Borrar** solo borra una tarea personal que nunca tuvo sesión ni entrega, también si
  está hecha, desde su fila, su tarjeta o su propia página, siempre con el mismo aviso; «Deshacer» la restaura con el mismo id durante unos minutos, con su grupo, su encargo, su
  criterio, su proyecto —aunque ya no esté en la lista— y su asistente; pasado ese tiempo, el aviso dice
  que ya no se puede. Si era una subtarea, vuelve bajo su principal; si esa principal ya no está, está
  cerrada o ya no admite otra, vuelve como tarea principal y la página lo dice. Si falla, su tarjeta y su detalle lo dicen y ofrecen **Continuar** en la misma sesión; puede
  convivir con una pregunta o una parada, cada uno con su clave. Si borras la sesión de una tarea en
  marcha, la tarea vuelve a Por empezar con el aviso.
  Una tarea grande se parte en **subtareas**: en el panel de una tarea en Por empezar y sin sesión,
  **Añadir subtarea** crea una subtarea que hereda el proyecto —o su ausencia— y se abre con su
  propio asistente, encargo, criterio, sesión y revisión. La **tarea principal** no lanza sesión: enseña su progreso («2/5 subtareas»), se cierra a
  mano con **Marcar hecha** y no tiene una revisión final; con subtareas no se quita, se descarta. Una
  tarea principal **sin proyecto** también admite subtareas como lista de pasos: se marcan hechas a
  mano, y lanzar una pregunta en qué proyecto. Si la principal recibe un proyecto, sus subtareas sin sesión lo heredan, en cualquier etapa; si
  alguna ya tiene sesión, no se cambia. Cada subtarea
  necesita su espacio: con git y Worktrees y Control de versiones encendidos, su propio worktree de
  Battuta; si no, la carpeta del proyecto, y dos subtareas sin worktree la comparten. El panel dice
  **Dónde** cuando hay sesión: «Carpeta del proyecto» o «Worktree <nombre>», como texto. Su primera
  vuelta lleva el contexto de la tarea principal. Para no disparar el coste, una tarea
  principal tiene como mucho tres subtareas en marcha a la vez, y las de todas las tareas principales
  cuentan también en el tope de ayudantes de la coordinación.
  Si la tarea trabajó en un **worktree de Battuta**, el panel dice **Sin juntar con main** o **Juntado con
  main** y ofrece **Juntar con main**: es la misma acción del panel Git (misma confianza, mismos
  conflictos, sin forzar), solo la persona, y deja el resultado en el historial de la tarea. Completar,
  aceptar, marcar hecha o descartar no lo exigen; una tarea hecha con un worktree sin juntar solo lo
  dice con texto, sin tarjeta. Si el merge da «Subir», sigue el mismo paso de siempre. Con Worktrees o
  Control de versiones apagados no aparece.
  Una tarea principal abierta con subtareas ofrece **Coordinar**: abre una sesión coordinadora en la
  carpeta del proyecto, con su asistente y su modelo —o los de siempre—, con tu modo de permisos por
  defecto de Ajustes (el de una sesión nueva; sus ayudantes nacen con el mismo) y con su coordinación encendida,
  que es tu consentimiento para esa sesión. Le pasa el texto, el encargo, el criterio y la lista de subtareas, y
  le pide repartirlas como ayudantes, seguir sus entregas, completarlas y cerrar la principal o decir qué
  queda. La principal no cambia de etapa ni recibe sesión: deja **Coordinada** en su historial. Mientras
  la coordinadora siga abierta, el panel dice **Ver coordinadora**; si la cierras, puedes coordinar
  otra vez. Si paras su coordinación, el panel lo dice y «Coordinar» no lo vuelve a encender: lo enciendes
  con el interruptor de la sesión. Parar o cerrar la coordinadora no te bloquea: haces todo desde
  Tareas. Funciona en Oficina (las subtareas sin git van en la carpeta) y es igual con Claude Code,
  OpenCode o sin ninguno listo.
  Tus tareas son tuyas: en un servidor con varias personas nadie más las ve. Se guardan en los datos de
  Battuta, siguen ahí al reiniciar, con su etapa y su sesión, y entran en la copia. Se apagan en
  Ajustes › Avanzado › Módulos y aplicaciones sin borrar nada.
- **La cabecera de la sesión:** dos líneas, en el ordenador y en el móvil. Arriba, el proyecto y el
  nombre de la sesión (pulsa en él para cambiarlo), su estado y, a la derecha, la acción que toca, ⓘ
  y «···». Debajo, en pequeño, el asistente, el modelo, dónde trabaja y a quién responde, y a la
  derecha las pestañas. El nombre no desaparece nunca: si falta sitio se acortan antes los datos de
  abajo y el proyecto, y un nombre muy largo se corta con «…» (entero al pasar el ratón). En el móvil
  el estado se lee entero salvo que sea muy largo, y «Buscar en el chat» está en «···». Una sesión
  cerrada o archivada tiene «Retomar» encima del chat y en «···»; escribirle también la retoma. Si el chat
  queda muy estrecho (con el lienzo al lado o la ventana partida), las pestañas se juntan en un botón
  con el icono del panel abierto que despliega todas.
- **Las pestañas de la sesión:** Ficheros, Terminal, Versiones, Automatizar e Instrucciones están
  siempre. Entregables, Historial y Actividad salen cuando tienen algo (lo primero que la sesión te
  enseña, la primera versión guardada de su carpeta, el primer turno) y no desaparecen mientras las
  tienes abiertas. Al abrir una, la barra lateral se pliega para dejar sitio, y vuelve a como la
  tenías al cerrarla; su botón la despliega mientras tanto, sin cambiar lo que tienes guardado.
- **Menús «···»:** una opción por línea. Lo que hay que saber de ella (por qué está apagada, si
  tiene coste) sale al pasar el ratón o al llegar con el teclado; en el móvil, al pulsar una
  apagada te dice por qué. El de una sesión va en grupos, cada uno con su título:
  «Para luego» y «Listo» arriba (solo si acabó y no lo habías mirado), **Esta sesión** (Renombrar, Fijar
  arriba, Programar un mensaje), **Trabajar con otras** (Que responda a otra sesión y Coordinar, solo si
  hay otra sesión; «Puede crear sus ayudantes y contestar por ellas»; Convertir en tarea),
  **Automatizar** y **Llevar a otro sitio** (la app de Claude, solo si el asistente la tiene; la
  terminal, solo con su módulo). Al pie, siempre a la vista aunque la ventana sea baja o estés en el
  móvil, Cerrar (se puede retomar; a los 7 días pasa a Archivadas), Archivar (la cierra y pasa ya a
  Archivadas; se puede retomar) y Borrar (a la papelera de Battuta 7 días, y después se pierde; aquí,
  solo una sesión que no esté abierta). Lo que hace cada una va escrito debajo. Un lector de pantalla dice el título de cada grupo al entrar en él.
- **Encima del chat** solo salen franjas que piden algo o explican por qué no puedes escribir: un turno
  que falló, una respuesta cortada, abierta también fuera, acabando fuera, tope de mensajes, esperando
  sitio. Un turno que acabó bien no pone ninguna: ya lo estás leyendo, y al salir queda visto. Para
  apartarlo a propósito, «Para luego» en «···». La oferta de herramientas de desarrollo está en
  la página del proyecto, y si las skills de Battuta no se cargaron lo dicen Estado y Recetas, no
  cada sesión.
- **Detalles de la sesión:** el botón «Detalles» (ⓘ) de la cabecera del chat abre un panel a la derecha.
  **Uso:** el contexto, el gráfico de tokens por turno (cada parte de la leyenda se enciende y se
  apaga al pulsarla), el último turno, el coste acumulado y, con Control de versiones, las líneas que
  escribió (+/−); «Detalle ›» lleva a Uso. Después, el asistente y el modelo, el árbol de la sesión
  (su coordinadora, las que le responden y sus hermanas, con el tope si coordina), sus subagentes, lo
  programado (los mensajes, que se cancelan desde ahí o, con Rutinas encendido, se cambian, y sus
  tareas programadas) y lo que
  trabaja en segundo plano, con un botón para pararlo.
- **Al pie de la barra lateral**, en iconos: Tema (claro, oscuro o como el sistema), Uso, Ajustes, Ayuda
  (esta guía) y Cerrar Battuta. Con una versión nueva, encima sale «Versión nueva · Actualizar».
- **Sesiones:** cada proyecto tiene las suyas. Puedes tener varias a la vez; cada una es un proceso
  distinto. **Sesiones** es también una sección de la barra lateral, justo después de Te toca, con
  el número de las que trabajan; sale siempre, con cualquier perfil. A la izquierda tiene la
  **columna** de las sesiones, agrupadas por proyecto; a la derecha, sin ninguna elegida, la **lista
  de sesiones**; al elegir una, su chat.
- **La lista de sesiones:** un **tablero por proyecto**: una columna por proyecto, con su nombre y sus
  cifras, y el proyecto donde algo te espera delante; cada tesela sale en la columna de su proyecto,
  una sola vez. Dentro de la columna, **por coordinaciones**: la tesela de la coordinadora va arriba y las
  que le responden cuelgan debajo, sangradas con una línea guía, un nivel por generación y en el
  orden de su árbol; una sesión suelta es una coordinación de una. Si la coordinadora está en otro proyecto,
  su coordinación se titula aquí con su nombre (pulsarlo abre su sesión). La
  coordinadora tiene siempre su tesela mientras alguna de las suyas trabaja o te espera, aunque ella
  esté parada (y también las que haya entre ellas): en gris, con «espera a N», sin contar entre las
  que trabajan, y su nombre la abre como el de cualquier tesela. Primero
  lo que te espera (lo mismo que «Te esperan» en Te toca, una coordinadora parada en
  su tope y una sesión de fuera que espera en su IDE o su terminal), lo que más lleva esperando
  delante; después lo que acabó y aún no has leído —en gris, «para ver», como en la columna—, lo más
  nuevo delante, y al final lo que trabaja, lo que más lleva delante. Una sesión que acaba de
  responder se queda así hasta que la abras, para que no se te escape el final. Arriba, cuántas te
  esperan, cuántas están para ver y cuántas trabajan (el mismo número que Sesiones en la barra). Cada
  tesela lleva una línea para escribirle, siempre a la vista: «Escribe…» y la flecha de enviar.
- **Cada tesela** dice cuánto lleva trabajando o esperándote, lo que ha costado y, debajo, **lo último
  que ha hecho**, una cosa por línea y lo más nuevo abajo: lo que leyó o cambió, la orden que lanzó
  (en rojo, si falló), lo que dijo, un mensaje de otra sesión, el final de lo que hace. Lo mismo con
  Claude Code y con OpenCode. Una suelta dice también su proyecto y a quién responde; dentro de una
  coordinación, su proyecto solo si es otro. Las líneas se piden al abrir la sala y siguen en vivo mientras
  la tienes a la vista; las de una sesión de fuera se leen de nuevo cada pocos segundos.
- **La que te espera** se contesta en la tesela, corta: un permiso dice qué quiere hacer, lo que el
  asistente dice de ello y la orden, el fichero o la dirección de verdad, con «Denegar», «Permitir una
  vez» y «Ver el chat» («Permitir siempre», pequeño y con su regla debajo, si la orden admite regla).
  Una orden larga se lee entera en su caja, que se desplaza; una pregunta de una sola respuesta con pocas opciones, sus opciones como botones; un plan,
  sus primeras líneas con «Adelante con el plan». Lo más largo se contesta en el chat. La caja de abajo manda un
  mensaje a la sesión, como su propia caja; en la que te espera, escribir ahí es contestar otra cosa
  con tus palabras. Las sesiones de fuera no tienen caja (se contestan donde viven), ni las que están
  acabando fuera de Battuta o abiertas también fuera. Pulsar el nombre de una tesela abre la sesión.
  Parar lo que hace o una tarea de fondo sigue en «En marcha», arriba en la cabecera.
- **Un proyecto en la sala:** pulsar la cabecera de un proyecto en la columna enseña en la sala solo
  ese proyecto, por coordinaciones como siempre, con «× proyecto» para volver a todos y «Abrir el proyecto
  ↗» para su portada. Pulsarla otra vez también vuelve a todos; en el móvil, la tira enseña solo ese
  proyecto. La dirección lo guarda (`#/sessions?project=<id>`), y una sesión abierta desde ahí vuelve
  a esa sala.
- **La columna, proyecto a proyecto:** primero lo que te espera (también lo delegado y lo que espera
  por el tope de su coordinadora, con todo su árbol), después las sesiones que has fijado, lo que trabaja y las recientes
  (las paradas que hicieron algo en las últimas 20 horas, hasta 5; el resto, en «N más», que abre la
  pestaña Sesiones del proyecto). Las horas se cambian en Ajustes › Avanzado › Recientes y diseño. Las
  ejecuciones de una rutina salen mientras trabajan o te esperan (con Rutinas encendido); al terminar
  se van, y su historial está en Rutinas. Las sesiones de fuera de Battuta del proyecto (el IDE, la
  terminal) salen también, mientras viven. La sesión que tienes abierta sale siempre en su proyecto,
  aunque esté cerrada o archivada.
- **Cada sesión es una fila:** su punto de estado y su nombre (en negrita lo que te espera), sus
  marcas (un borrador de Automatizar sin guardar, lo que automatizó, la chincheta si la has fijado) y,
  debajo, lo que hace y cuánto lleva, a quién responde, cuántas le responden y, con Worktrees, el
  worktree en que trabaja; a la derecha, cuánto hace de lo último.
- **Sin novedades:** si una sesión está en mitad de un turno y no llega ningún suceso (mensaje,
  herramienta, resultado) durante diez minutos —treinta si queda alguna herramienta corriendo, como una
  prueba o una compilación larga—, su punto pasa a ámbar sin pulso y dice «Sin novedades · N min» en
  la lista y en la cabecera; cualquier suceso nuevo, el fin del turno o el cierre lo quitan, y nunca
  sale mientras algo espera a la persona.
- **Falla una y otra vez:** si en el turno actual tres o más resultados de herramienta seguidos son
  errores de verdad (ni los bloqueos del asistente, ni el `Exit code 1` de una búsqueda, ni lo que
  niega Battuta —un permiso denegado o «Pedir cambios»— cuentan), la fila y la cabecera dicen
  «Falla una y otra vez · N errores», en ámbar sin pulso; un resultado bueno o un turno nuevo lo
  reinician. Si coinciden las dos señales manda esta, y una pregunta o un permiso pendiente mandan
  sobre las dos.
- **Archivar en bloque las inactivas:** en la cabecera de la columna de Sesiones, «Archivar inactivas
  (N)» abre lo que va a cerrar antes de hacerlo: las sesiones y los worktrees que toca, y el tiempo
  sin actividad que cuenta (7, 14 o 30 días). Inactiva es la que no tiene petición pendiente, trabajo
  en marcha, mensaje en cola, un resultado sin ver ni está en «Para luego», tarea de fondo ni nada
  programado, y lleva ese tiempo sin hacer nada; una que espera en «Te toca» o trabaja nunca entra. Se archivan con el cierre de siempre, una a una: un worktree
  con cambios sin guardar o una rama sin juntar se queda, y se dice. Al acabar, «Deshacer» las
  devuelve, como al archivar una sola. En la tarjeta de una coordinadora y arriba en la lista de
  sesiones, «Archivar ayudantes inactivas (N)» hace lo mismo con las que le responden a ella. En
  Proyecto › Resumen › «Todas las sesiones», la pestaña «Inactivas» filtra las del proyecto y ofrece
  la misma acción.
- **Todas las sesiones:** la línea «Todas las sesiones · N» de la columna de Sesiones, debajo del
  filtro (también en el móvil y en la paleta ⌘K), abre la lista completa: las de todos tus proyectos,
  de la más reciente a la más antigua. Se busca por nombre, se elige un proyecto y se filtra (Todas,
  Abiertas, Cerradas, Archivadas, De rutina e Inactivas, cada una con su cuenta). Cada fila dice su
  proyecto, su estado, cuándo hizo algo por última vez (la fecha completa, al pasar el ratón), «con
  cambios sin juntar» si Battuta ya sabe que su worktree tiene trabajo pendiente, y lo que costó su
  última respuesta, si se sabe. Pulsarla abre la sesión, y «‹ Todas las sesiones» te
  devuelve a la lista como la dejaste. A la derecha están sus botones (en el móvil, en «···»): Cerrar,
  Archivar y Borrar en una abierta; Retomar, Archivar y Borrar en una cerrada; Retomar y Borrar en una
  archivada. Cerrar y Archivar ofrecen «Deshacer». Borrar una abierta desde aquí la cierra primero,
  después de preguntarte una vez, y la manda a la papelera de Battuta 7 días; si su proceso no acaba a
  tiempo, se queda cerrada, sin borrar, y te lo dice.
- **Varias sesiones a la vez:** en una pantalla ancha, marca sus casillas (o «Marcar todas», que marca solo las que ves) y
  sale una barra con cuántas has elegido, Cerrar, Archivar y Borrar, y «Retomar» si todas están
  cerradas o archivadas (vuelven a estar abiertas sin que salgas de la lista). Cada botón dice a
  cuántas llega; Battuta pregunta una sola vez, con cuántas están trabajando, y al acabar dice cuántas
  se hicieron, cuántas no y por qué. Cerrar y Archivar tienen «Deshacer» para todas. Cambiar de
  filtro, de proyecto o de búsqueda quita de la selección las que dejas de ver. En Proyecto › Resumen
  › «Todas las sesiones» es la misma lista, con las de ese proyecto.
- **Las sesiones que responden a otra** cuelgan siempre bajo ella, un nivel más adentro por generación
  y con una línea a la izquierda, también la que te espera o has fijado: esa va en negrita y su
  coordinadora sube con ella, aunque esté parada. Una ayudante de una coordinadora de otro proyecto sale en
  el suyo y dice «responde a X · proyecto».
- **Plegar un proyecto:** la flecha de su cabecera lo pliega y lo despliega. Un proyecto sin nada vivo sale
  plegado en una línea («2 recientes»). Lo que pliegas o despliegas a mano se recuerda para ti. La
  cabecera dice siempre lo que trabaja y lo que te espera («2 trabajando · 1 sesión te espera»), también
  plegado, así que no se te escapa. «Trabajando» es lo que gasta ahora mismo, y es el mismo número
  arriba, en el menú, en Te toca, en la sala y en cada proyecto; una tarea de fondo se dice aparte,
  «En segundo plano». Donde solo se cuentan sesiones lo dice («4 sesiones te esperan»): Te toca suma
  además rutinas y propuestas. «Te toca» y «te espera» son solo para lo que te pide algo (un permiso, una pregunta, un plan,
  un turno que falló o se cortó, una coordinadora en su tope): una sesión que acabó bien y no has
  mirado dice «para ver», en gris, y no cuenta, como en Te toca. La página del proyecto cuenta igual.
- **Filtrar sesiones:** el campo de arriba de la columna deja solo las sesiones cuyo nombre contiene
  lo que escribes, de todos los proyectos, también cerradas, archivadas y ayudantes, las más nuevas
  primero (30 como mucho: si hay más, escribe más). Mientras filtras, los proyectos se apartan.
  Intro abre la primera, las flechas recorren la lista y Esc vacía el filtro (y nunca para la sesión
  abierta). Sin nada que se llame así, «Buscar en las conversaciones».
- **Una sesión abierta en Sesiones:** su chat ocupa la derecha y la columna se queda con su fila
  marcada; abrirla no te quita el teclado de la columna. **J** y **K** pasan a la siguiente o la
  anterior en el orden de la columna (se apagan en Ajustes › Avanzado › Atajos). **«‹ Sesiones»** vuelve
  (a la lista del proyecto, si la abriste desde ella): si la abriste desde la sección, en un paso
  atrás; si llegaste de otro sitio, cambiando la dirección. La
  dirección guarda el sitio (`#/session/<id>`), así que una recarga, un enlace o «Atrás» lo
  conservan.
- **Dónde se abre una sesión:** todas se abren en Sesiones; Te toca es solo triaje y no dibuja
  chats. Sin origen (un enlace, la paleta ⌘K, un aviso, el enlace a su coordinadora o a una ayudante, una
  sesión que crea la Guía) se abre con su columna y **«‹ Sesiones»**. Lo que
  abres desde Te toca (una fila, su ficha o «Siguiente») también lleva la columna, con **«‹ Te toca»**
  en la cabecera, y la dirección lo dice (`?from=inbox`); si Te toca estaba filtrado por un proyecto,
  «‹ Te toca» vuelve a esa misma lista filtrada. Una ejecución de Rutinas, un mensaje
  programado, una receta lanzada, una skill, un entregable o la portada de un proyecto abren la
  sesión **sin columna** y con **«‹ <de dónde vienes>»**: el nombre de la rutina, la receta, la
  skill, el documento o el proyecto, o el de la sección («‹ Rutinas», «‹ Entregables») si esa pieza
  ya no está. Al pulsarlo vuelves a ella; en el móvil hace lo mismo la flecha de volver. La dirección
  lleva el origen (`?from=…`), así que una recarga, un enlace o «Atrás» conservan el camino, y
  cambiar de pestaña del lienzo o abrir un fichero también. Si el módulo de la sección de origen está
  apagado o el proyecto está oculto, la sesión se queda en Sesiones con su columna. Los enlaces
  antiguos a En marcha (`#/running`) llevan a Sesiones.
- **En el móvil**, «Sesiones» está en la barra de abajo, en el sitio que tenía «Proyectos» (los
  proyectos están en «Más»). Sesiones enseña arriba las teselas de la sala en una tira que se pasa con
  el dedo y, debajo, la columna; una sesión se abre a pantalla completa con «‹ Sesiones» para volver.
- **Fijar una sesión arriba:** menú «⋯» › «Fijar arriba», o Alt+Mayús+P en la pantalla de la sesión.
  Queda arriba en la columna de Sesiones y en la página del proyecto, con una chincheta, hasta que la
  quitas o la cierras. Como mucho 50.
- **«/» en la caja de escribir** abre el menú de comandos, el mismo en una sesión nueva y en una abierta,
  también recién reiniciado Battuta: **Recetas** y **Skills** (las tuyas, de Skills y del proyecto) y
  **Órdenes del asistente** (las que trae Claude Code u OpenCode, como `/compact`). Cada línea es la
  orden y lo que hace. Se ven cinco por grupo; escribe para filtrar (por la orden, por el nombre de la
  receta o por lo que hace, con o sin acentos: «/acta» encuentra el acta de una reunión) o elige «N más». Las flechas recorren la lista e Intro la elige.
- **Chat:** el mensaje va a la sesión; si está ocupada, espera en la cola. El reloj de la caja es
  **«Cuándo»**: con algo corriendo ofrece **Ahora** y **Al acabar** —«Al acabar» entra cuando
  termina y vuelve a «Ahora» para el siguiente, así no encola sin querer—, y **Programar** envía a
  una hora. «Programar un mensaje», en el menú de la sesión, abre ese mismo control. Mientras un
  mensaje dice «Enviando…» y la sesión no lo ha recogido, puedes
  «Cancelar» (no le llega) o «Editar» (vuelve a la caja para cambiarlo); si ya lo recogió, para
  frenarla queda Parar. Lo que esperaba en la cola cuando Battuta se reinició queda «Retenido por el
  reinicio»: lo tuyo sale cuando lo envías; lo que venía de otra sesión (una instrucción de su
  coordinadora, una respuesta para ella) sale, delante, con el siguiente mensaje que reciba.
- **La línea junto a la caja:** a la izquierda, lo que hace la sesión ahora («Trabajando: … · 1:23»,
  con su punto que late, o «Parada» si hay mensajes retenidos); a la derecha, «N esperan al
  acabar ▾». La cola va plegada desde el primer mensaje: púlsala y salen los tres primeros (con más,
  «Ver los N» enseña el resto), cada uno en una línea (púlsala para verlo entero), con «Editar»
  (vuelve a la caja) y ✕ (se quita), y los retenidos con su motivo, «Enviar ahora» y «Descartar».
  La lista sale al final del chat, justo encima de la caja, y se recorre con el chat: no tiene
  scroll propio y el chat no encoge. Si hay retenidos, la pastilla sale en color de atención y al lado dice cuántos y por qué.
  Si la orden que corre ya se ve en el chat, la línea no repite su descripción: dice solo
  «Trabajando · 4:55». Al pulsarla, el chat va a esa orden y la despliega.
- **Órdenes en el chat:** cada orden sale una vez, en su fila, con cómo va («En marcha», «Acabada»,
  «Falló», «Parada»); se despliega para ver la orden entera y lo que devolvió. Una orden en segundo
  plano dice ahí mismo cómo acabó, sin otra línea debajo. Varias seguidas se pliegan en una fila
  («5 órdenes»), que cuenta las que fallaron («1 falló»).
- **Mensajes entre sesiones:** lo que una sesión recibe de su coordinadora, o la coordinadora de
  las que le responden, sale en una tarjeta de color propio: «⇄ De «X» · 14:32» y sus primeras
  líneas; «Ver todo» lo enseña entero, con su formato, y «Plegar» lo recoge. Lo que una coordinadora
  manda espera a que acabe lo que la sesión hace; si es urgente puede mandarlo «ahora», y entra
  como tu «Ahora»: su tarjeta dice «Entró mientras trabajaba». Nunca contesta lo que te espera a
  ti, salvo que su coordinación esté encendida y sea una petición de una ayudante suya; solo entra uno así hasta
  que la sesión queda quieta.
- **Tu coordinación:** en el menú «···» de una sesión, «Puede crear sus ayudantes y contestar por ellas» la deja
  crear otras sin tarjeta previa y contestar sus permisos, preguntas y planes por ti; apagado solo propone,
  como siempre. Ajustes › Avanzado › Sesiones coordinadoras decide si las sesiones nuevas nacen con ella, cuántas ayudantes activas caben
  y cuántos mensajes van entre ellas; una ayudante parada o cerrada no ocupa sitio. «Parar la coordinación», en su tarjeta y en la lista de sesiones, la para
  y detiene a sus ayudantes abiertas sin cerrarlas. Cada respuesta de la coordinadora queda en Actividad,
  «contestado por X», y una regla «Permitir siempre» se revoca en Ajustes › Permisos.
- **Razonamiento:** lo que el asistente piensa antes de actuar sale en su sitio como una línea
  plegada, «Razonamiento ▸». Al desplegarla ves el texto entero, tal cual, con «Copiar». Si piensa
  entre dos órdenes seguidas, va dentro de su fila plegada, en su orden. Igual con Claude Code y con
  OpenCode; si el modelo no deja texto de su razonamiento, no sale nada.
- **Buscar en el chat:** ⌘F (Ctrl+F en Windows y Linux), o la lupa de la cabecera (en el móvil y en una
  sesión de fuera de Battuta, «Buscar en el chat» en su «···»), abre una barra encima del chat de la sesión que
  tienes delante. Busca en toda la conversación, sin fijarse en
  mayúsculas ni acentos, también en lo plegado (razonamiento, órdenes y su resultado) y en los
  mensajes más antiguos que aún no se ven. Dice cuántas hay («3 de 12»), resalta todas y salta a cada
  una con las flechas, Intro (siguiente) o Mayús+Intro (anterior), abriendo lo plegado que haga
  falta. Esc la cierra sin parar la sesión. En el móvil se abre igual, sin teclado.
- **Mapa de la conversación:** en el escritorio, una franja estrecha al borde derecho del chat con
  una marca por turno: lo que escribiste, cada respuesta, las tarjetas (propuestas, preguntas,
  ficheros enseñados, mensajes de otras sesiones) y los errores, con el tramo que se ve y, si buscas,
  dónde están las coincidencias. Al pasar el ratón enseña el principio del mensaje; al pulsar, salta al mensaje que enseña. Con el teclado es una sola parada: las flechas van de marca en marca. En el móvil no sale (el
  borde es del pulgar): queda la búsqueda.
- **Git en la cabecera:** una sesión que trabaja en un worktree con algo que juntar con main enseña
  en la segunda línea de su cabecera «±14 ▾» (14 sin commit) o «↑3» (3 commits fuera de main); al
  pasar el ratón lo dice con todas las palabras. Al pulsarla salen el paso que toca (pedirle el
  commit a la sesión, con ✦; o «Juntar con main», que hace Battuta), «Ver cambios» y la rama con lo
  que lleva. Sin nada que juntar, no sale. Si no cabe, está en el menú «···» de la cabecera, la
  primera. En el perfil Oficina lo mismo se dice sin palabras de git: «4 por llevar al proyecto» (ya
  están guardados en su copia de trabajo) y «Guardar en el proyecto». Al acabar un turno, «Ver los
  ficheros» los abre. Si el proyecto aún no tiene tu confianza, el aviso trae «Ver qué trae y
  confiar…».
- **Propuestas pendientes:** si la sesión te ha propuesto lanzar otra sesión, crear una rutina o
  guardar una skill y aún no has respondido, encima de la caja verás «1 propuesta espera tu
  respuesta». Púlsala y el chat te lleva a la tarjeta, donde decides. Si ya no hace falta —la rutina
  ya existe, o el cambio ya está—, la tarjeta lo dice con «Ya tienes una con ese nombre» (o «que hace
  lo mismo») o «Ya aplicada» y «Descartar» va primero. En Te toca, la de una rutina que ya tienes
  dice «Ya tienes una rutina con ese nombre» (o «que hace lo mismo»): «ábrela para compararla», con
  **Abrir la rutina**; y «Descartar las propuestas que ya no valen (n)» las descarta todas de una vez
  (solo propuestas). En la tarjeta de una sesión propuesta eliges el asistente, el modelo, el esfuerzo, los permisos y el sitio (automático, main o
  worktree nuevo). El asistente empieza con el que sugiere la sesión, o con el que sirve su modelo
  sugerido, o con el de la sesión que propone; si el sugerido no está listo, la tarjeta lo dice y
  deja elegir otro. El modelo viene con la sugerencia si ese asistente la sirve; uno de otro
  proveedor sale marcado «Sugerido» y lo eliges tú. También puede pedir un nombre suelto
  («deepseek»): Battuta busca en tus favoritos y defectos y, si hay varios, la tarjeta enseña los
  candidatos y eliges uno. Los permisos vienen con los que sugiere la sesión (una línea lo dice) o,
  si no sugiere ninguno, con tu modo por defecto; los cambias en el mismo menú. Una sesión solo puede
  sugerir «Saltarse los permisos» si ella va así, y si Ajustes no lo permite la tarjeta empieza con tu
  modo por defecto y lo dice.
- **Reiniciar sin perder el trabajo:** si al reiniciar hay sesiones trabajando, «Preparar y
  reiniciar» les pide terminar el paso, guardar y detenerse; la barra de arriba dice a cuántas
  espera, con «Reiniciar ya» y «Cancelar», y «Ver» abre la lista con el estado de cada una y «No
  esperar». Al volver, Battuta las retoma sola y te dice cuáles; las que no retoma quedan en «Te
  toca» con «Seguir». En un servidor, un despliegue hace lo mismo sin preguntar (se apaga con
  `BATTUTA_RESUME_AFTER_DEPLOY=0`).
- **Actividad:** la pestaña de la sesión que dibuja en el tiempo sus turnos, skills, subagentes,
  hooks y mensajes. Mientras la sesión trabaja, lo nuevo entra solo («En directo») y la vista sigue
  el momento actual. Si haces zoom, te desplazas hacia atrás o abres una ventana desde una tarjeta,
  tu vista se queda quieta y aparece «Ir a ahora» para volver. Cuando la sesión para, la vista se
  queda como está.
- **Permisos, preguntas y plan:** la tarjeta de «Te toca» con sus opciones. En el chat, en la ficha de
  Te toca, en la sala y en la campana sale lo mismo: lo que explica el asistente, dicho como suyo («El
  asistente dice: …»), porque puede no ser lo que hace la orden; y la orden de verdad, entera. Una
  orden larga avisa de que lo es y se desplaza dentro de su caja, y los caracteres que no se ven salen
  marcados (`⟨U+200B⟩`). La ruta del fichero sale
  una vez, en la frase: relativa dentro de la carpeta de la sesión y entera fuera de ella, con la nota
  de que Historial no podrá deshacerlo; el texto que va a escribir sale como «Contenido». En el móvil
  los botones caben, uno por línea si hace falta. «Permitir siempre» se
  guarda como regla; para ficheros, «Aceptar ediciones en esta sesión». Una orden simple ofrece además
  «Permitir siempre … con otros argumentos»: vale para las que tienen el mismo comienzo y
  exactamente las mismas opciones (lo que empieza por `-`, con `--` incluido), solo si son una sola
  orden (nunca `;`, `&&`, `|`, `$(…)`, comillas invertidas, `>` ni saltos de línea) y los argumentos
  sueltos no son una ruta absoluta, `~`, `..` ni llevan `=`; una opción nueva vuelve a preguntar. Es
  una heurística, no un intérprete de shell. Debajo de cada botón se lee la regla que guarda; en ese, el prefijo que apruebas: otro argumento
  suelto puede cambiar el objetivo (`make test` → `make deploy`) o lo que se publica
  (`git push origin :rama` borra la rama). No se ofrece para un lanzador de paquetes (`npx`, `pnpx`,
  `bunx`, `pnpm dlx`, `yarn dlx`), ni con `compose`, `tsx` o `ts-node` como segunda palabra, ni para
  `install`, `i` o `add` de un instalador (`npm`, `pnpm`, `yarn`, `bun`, `pip`, `uv`, `cargo`, `go`,
  `gem`, `brew`…). Se ve y se borra en Ajustes › Permisos. Un intérprete (`node`, `python*`, `bun`, `deno`) solo
  con un fichero relativo. Cada regla es del asistente
  que la pidió: una de Claude Code no vale para OpenCode ni al revés. Con OpenCode solo se guardan
  reglas de órdenes, y solo valen en la carpeta de la sesión, y su menú de permisos dice que no tiene
  «Decide sola». Si Historial no pudo guardar la versión
  de un fichero antes de un cambio, el chat lo dice con el motivo. Un fichero de paso que creó la
  propia sesión fuera del proyecto, o uno en la carpeta temporal del sistema, no se avisa; uno que
  ya estaba ahí, sí. Editar, crear, borrar o mover un fichero fuera
  de la carpeta de la sesión pregunta como siempre, y su tarjeta avisa antes de que Historial no podrá
  deshacerlo; una orden que escribe fuera (`mv`, `rm`…) sale en el chat como cualquier orden.
  Las herramientas propias de Battuta (enseñar, entregar o leer un fichero) no piden permiso. Lo
  que adjuntas a una sesión lo lee sin preguntarte, con Claude Code y con OpenCode por igual; un
  adjunto de otra sesión sí pregunta. El interruptor «Leer y buscar sin preguntar dentro de esta
  carpeta» del menú de permisos cubre las lecturas y las búsquedas sin filtro, con Claude Code y con
  OpenCode; una búsqueda con filtro de ficheros (`include`, `glob`) pregunta siempre, y fuera de la
  carpeta, `.env`, `.git` y lo que parece un secreto siguen preguntando. Leer
  un Word, un Excel u otro documento de oficina, o ver qué hay en una carpeta (`read_document`), solo alcanza la carpeta de la
  sesión y lo que le adjuntaste, nunca los worktrees de otras sesiones. Si el documento está fuera,
  el asistente dice que lo adjuntes o lo muevas a la carpeta del proyecto. Las reglas de Claude Code
  que deniegan leer una carpeta (`Read(...)`) no la alcanzan; para cortarla, deniega
  `mcp__battuta__read_document` por su nombre. Los documentos de oficina se leen sin nada instalado,
  también en el servidor (comprobado con Word en el contenedor). Un PDF lo abre el propio
  asistente si su modelo sabe; si no (algunos gratuitos de OpenCode o locales), `read_document` lee
  su texto página a página. Un PDF escaneado, sin texto, o que pide contraseña no se puede leer: la
  sesión te lo dice.
- **Un flujo (una rutina con pasos):** la sesión lo escribe en `.battuta-project/flujos/` del
  proyecto, lo prueba con sus ejemplos (`try_flow`, que no toca el proyecto) y te lo propone con una
  tarjeta. Todo lo que hace, en «Trabajo que se repite › Flujos». `try_flow` nunca corre
  en un repositorio en el que no confías, y se corta del todo poniéndola en «no» en `access.json`.
- **Modelo y esfuerzo:** se eligen al crear la sesión y se pueden cambiar después, los dos en el
  menú del modelo; el menú de permisos solo tiene los permisos. En una sesión cerrada también se
  cambian modelo, esfuerzo y permisos antes de reabrir; el asistente no. Con OpenCode, cada modelo
  tiene sus propios niveles: si el elegido no está, se aplica el más cercano y el menú lo dice; si el
  modelo no admite esfuerzo, también lo dice.

## Proyectos y ficheros

- **Proyectos:** añade una carpeta, ponle estrella, júntala, ocúltala o quítala de Battuta.
- **El primer proyecto:** mientras la lista solo tenga Mi Espacio (y, si está, el de ejemplo),
  «Crea tu primer proyecto» explica qué es un proyecto y para qué sirve, con tres ventajas y tres
  acciones: crear uno, usar una carpeta que ya tienes o probar el ejemplo. En el perfil de oficina
  habla de conversaciones, documentos y expedientes. Desaparece sola en cuanto hay otro proyecto y
  no sale mientras escribes una búsqueda.
- **La portada de un proyecto:** arriba, su nombre, la estrella, la descripción en gris («Editar» al
  pasar el ratón, o «Añadir una descripción») y una línea de datos: la rama, los cambios y los
  worktrees (solo con git), lo que lleva esta semana en coste (lleva a Uso) y lo que ocupa; los
  tokens de la semana los dice el coste al pasar por encima, y Uso los enseña.
  Debajo, tres cifras que se pulsan: las sesiones abiertas y lo que te espera, los entregables nuevos y
  la próxima rutina. La caja para lanzar ocupa una línea y se despliega al escribir. Los paneles: lo
  que espera en el proyecto, las últimas sesiones, los worktrees (con git), los últimos entregables
  (las imágenes con miniatura), recetas y rutinas («Lanzar ahora» en un clic) y las últimas
  versiones (con git y Control de versiones). Cada panel se pliega desde su título y Battuta lo
  recuerda en ese proyecto, para ti. Sin un módulo, su cifra o su panel no salen; en el móvil, todo
  va en una columna. Una cifra o un panel salen cuando tienen algo: en un proyecto nuevo se ven la caja,
  unos ejemplos que se escriben en ella (sin enviarse) y **Añadir documentos**, y, al lado, cómo hacer lo
  primero de cada cosa: Nuevo panel, Añadir un conector, Nueva rutina y Nueva receta. Su pestaña **Sesiones** es una lista filtrable de las sesiones del proyecto,
  con las abiertas (también las de fuera vivas de esa carpeta), las cerradas y «Automáticas · N»
  (las ejecuciones de rutina y las sesiones de fuera); lo que espera sale primero y marcado, y las
  archivadas siguen en «Todas las sesiones».
  Si algo espera en ese proyecto, su cabecera lleva **«N te esperan»** y abre Te toca filtrado por
  él, con su nombre en el chip; con nada esperando, no sale. Cada fila abre la sesión en Sesiones
  con «‹ <proyecto>» para volver. Los demás enlaces del proyecto abren la sesión con el mismo origen. Su pestaña **Entregables** escribe el documento
  abierto en la dirección (`#/project/<id>/document?doc=<id>`): recargar, un enlace y «Atrás» lo
  conservan, y al volver a la pestaña reabre el último documento elegido en ese proyecto; elegir
  otro reemplaza el mismo paso. Sin `?doc=` abre el primero, y uno que ya no está se quita de la
  dirección y deja el primero. «Abrir chat» abre la sesión en su pestaña de documento con
  «‹ <proyecto>», que vuelve al proyecto.
- **Fuera de proyecto:** una sesión que arrancas en tu carpeta personal, en `Downloads`, `Desktop` o
  `Documents`, o en una carpeta del sistema (como `Library` o `AppData`) no la convierte en proyecto, y
  Documental nunca indexa tu carpeta personal entera ni las del sistema. Sus sesiones están en
  Proyectos, en la línea «Fuera de proyecto»: despliégala y abre la que quieras. Para que se busquen
  tus documentos, trabaja en una carpeta propia (por ejemplo, `Projects/informe`), o añade a mano
  `Documents` o `Downloads`: esas sí se indexan.
- **Ficheros:** árbol, editor, visor, cambios y conflictos. «Subir aquí», en cada carpeta del árbol y
  en la raíz, abre el selector de ficheros (también en el móvil) y acepta lo que arrastres a esa
  carpeta; si el nombre ya existe, pregunta antes de reemplazarlo. El visor abre PDF, imágenes, CSV y hojas,
  Markdown, código, Word, Excel, PowerPoint y otros formatos. Cada fichero lleva un icono según su
  tipo (documento, hoja de cálculo, presentación, imagen, vídeo, audio, comprimido o código), los
  mismos que en Entregables. Lo que empieza por punto (`.claude`, `.env`, `.gitignore`…) y lo que git
  ignora no se ve hasta que eliges «Ver ocultos e ignorados» en el menú «…» del árbol; Battuta lo
  recuerda. Los dos buscadores de Ficheros siguen la misma regla, y «@» en el chat solo ofrece esos
  ficheros si lo que escribes empieza por punto (`@.env`).
- **Un fichero fuera de todos los proyectos:** el chat lo dice con su ruta y ofrece «Copiar ruta»,
  «Añadir «<carpeta>» como proyecto» y, en escritorio, «Mostrar en el Finder / Explorador». El botón
  dice que la petición viene del aviso, y el servidor la rechaza si la carpeta es la raíz, una unidad,
  una carpeta del sistema, una carpeta personal o una ruta UNC. A mano, en «Añadir proyecto», sí
  puedes añadir Documentos o tu carpeta personal; los sitios prohibidos no, por ningún camino. En un
  servidor no hay botón del Finder y el aviso dice que lo adjuntes a un mensaje o lo muevas a la
  carpeta del proyecto. Nada de fuera se lee por abrir el aviso.
- **Instrucciones:** en el menú «…» de un proyecto, y en el de una sesión solo si trabaja en su propio
  worktree (sus instrucciones pueden ser distintas de las de la copia principal y se juntan con la
  rama). «Cerrar» vuelve al chat o al resumen. Son las reglas que leen los asistentes al trabajar en la
  carpeta: `AGENTS.md`, que leen Claude Code y OpenCode, y `CLAUDE.md`, que solo lee Claude Code. Un
  cambio llega a las sesiones nuevas; una abierta sigue con las de antes hasta que vuelve a arrancar
  (por ejemplo, tras reiniciar Battuta). Dice quién lee cada uno y guarda como Ficheros (con
  Historial y el aviso si otra persona o una sesión lo cambió). Si solo hay `CLAUDE.md`, «Pasar a
  AGENTS.md» lleva el texto a `AGENTS.md` y deja en `CLAUDE.md` solo `@AGENTS.md`, que lo importa;
  antes pregunta, y con los dos ficheros te deja elegir qué texto queda. Sin ninguno, «Crear las
  instrucciones del proyecto» crea solo `AGENTS.md`. Un enlace simbólico se enseña sin editarlo
  (OpenCode no lo lee) y «Sustituirlo por una copia» lo cambia por un fichero sin tocar el de
  destino. Con Control de versiones apagado la vista es más llana: un solo editor, sin nombres de
  fichero ni de asistente.
- **¿Confías en este proyecto?:** algunos proyectos, sobre todo los descargados, traen ajustes que
  hacen que, al abrir una sesión de Claude Code, se ejecuten programas en tu ordenador. La primera
  vez que abres uno así, Battuta pregunta. Si el proyecto es tuyo o de alguien de confianza, no pasa
  nada; si lo has descargado y no sabes qué hace, podría ser peligroso. Puedes elegir entre tres
  botones:
  - «Sí, confío: usar sus ajustes»;
  - «No: abrir sin sus ajustes»: la sesión funciona igual y lee las instrucciones escritas del
    proyecto (`CLAUDE.md` o `AGENTS.md`), pero sin esos programas ni sus comandos o skills;
  - «Cancelar».

  «Ver qué trae» enseña los detalles técnicos: qué programas se ejecutarían y qué podría hacer sin
  preguntarte. La huella incluye también los ficheros del proyecto a los que apunta una orden (por
  ejemplo, `bash scripts/hook.sh`): si cambia el script, vuelve a preguntar. No cubre las órdenes
  con variables o subshells, lo que cargue un intérprete por su cuenta, un paquete de `npx` ni un
  script de fuera del proyecto; en Windows, una ruta con `\` (`scripts\hook.ps1`) no se reconoce, y
  un fichero demasiado grande o sin permiso entra por su fecha de modificación, así que tocarlo
  vuelve a preguntar. Si los ajustes cambian después (por ejemplo, tras traer cambios del
  repositorio), vuelve a preguntar. Las rutinas y recetas no esperan la respuesta: trabajan sin esos
  ajustes y lo dicen en su chat y en su fila, tarjeta de Te toca o sesión de la lista, con «Revisar
  los ajustes». Puedes cambiar lo que respondiste en Ajustes › Permisos › Proyectos de confianza, con «Volver a
  preguntar». Tras actualizar, un proyecto ya confiado sigue confiado si su contenido no cambió
  desde que lo confiaste (scripts incluidos); si un script es posterior, vuelve a preguntar. Un
  script cambiado que conserve una fecha antigua (`cp -p`, `rsync -a`, un archivo comprimido)
  también hereda en ese paso, y después cualquier cambio pregunta. Si ya usabas proyectos así,
  Battuta te los enseña una vez para que digas si sigues confiando en ellos. OpenCode no lee esos
  ajustes y nunca pregunta.
- **Buscar:** por el nombre y dentro de las conversaciones y de los documentos de tus proyectos.
  Lo que se llama como lo que escribes sale primero: sesiones, tareas (también las hechas hace
  tiempo), rutinas y flujos, recetas y entregables; debajo, lo que se dijo en las conversaciones y
  los documentos. Los filtros de proyecto y de fecha valen para todo, y cada tipo tiene su filtro
  cuando hay algo de él. La paleta ⌘K busca lo mismo, con lo mejor de cada tipo, y abre lo que eliges;
  «Buscar … en todo» lleva allí. Lo de un módulo apagado no sale.
- **Historial:** versiones de cada fichero sin git, con «Volver a esta».
- **Entregables:** lo que producen las sesiones y las rutinas, con «Pedir un cambio».
  Lo que una sesión te enseña en el chat queda guardado en la carpeta de datos de Battuta, aunque
  después se borre el original, su worktree o la carpeta del proyecto. Las claves y contraseñas
  (`.env`, tokens, hojas llamadas «contraseñas» y similares) y los ficheros de más de 50 MB se
  enseñan pero no se guardan. «Ver» abre esa copia y «Descargar» te la baja, también desde el
  móvil. Arriba eliges el origen (Todos, Sesiones o Rutinas) y en «Filtros» el tipo (documentos o
  imágenes) y uno o varios proyectos, con un buscador si tienes más de ocho; lo que filtras sale
  debajo en etiquetas que quitas con su ×, y se queda en la dirección, así que una recarga o un
  enlace lo conservan. **Buscar en Entregables**, encima de la lista, los encuentra por su nombre entre
  todos, no solo entre los que ya se ven, y se combina con esos filtros. El documento que abres también se escribe en la dirección (`?doc=<id>`):
  recargar lo vuelve a abrir, cambiar de filtro no lo cierra y elegir otra fila reemplaza el paso
  (Atrás sale de Entregables, no de un documento a otro). Una versión de «Superados» tiene su propia
  dirección. Un enlace a una versión que no está en la página abre su documento con esa versión
  elegida y su lista de versiones. «Abrir chat» abre la sesión con «‹ <documento>», y ese enlace lleva siempre al
  documento aunque su nombre aún no se haya leído.
  **Un documento abierto** (en Entregables y en la pestaña de documento de una sesión) se lee como una
  hoja sobre la mesa, con una sola barra arriba: su nombre y, en pequeño, el proyecto, la versión, de
  dónde viene (la sesión o la rutina, con enlace) y «Solo lectura» si es la copia que guardó Battuta
  (al pasar el ratón dice por qué). A la derecha, en iconos con su nombre al pasar el ratón:
  Descargar, Imprimir, Abrir el original, Ampliar, «Pedir un cambio» (en el color de acento y con ✦,
  como todo lo que lanza una sesión o pide algo a la IA) y, en Entregables con su sesión abierta, «Abrir chat». Todo lo
  demás está en «···»: descargar como Word o Excel, «Ver como texto» o volver al documento, «Abrir
  en su aplicación», «Mostrar en el Finder» (en Windows, «en el Explorador»; en Linux, «en la
  carpeta»), «Separar», «Versiones (N)» y, al final, «Borrar». Si la barra no cabe, los iconos pasan
  a «···». En el móvil, «Pedir un cambio» y «Abrir chat» están en «···», con su nombre. «Ampliar»
  agranda el documento con su misma barra; el mismo icono pasa a «Reducir», y Esc también vuelve.
  Ficheros usa esa misma barra: el nombre y su carpeta; en iconos, «Cambios» (si git ve cambios),
  Descargar, Imprimir y Ampliar; «Guardar» mientras editas; y en «···», «Ver como texto» o el
  documento, descargar como Word o Excel, «Abrir en su aplicación», Historial, «Reemplazar…»,
  «Renombrar» y «Borrar».
  Las filas sin copia cuyo original ya no existe
  salen solas de la lista (las anteriores a las copias, enseguida; las demás, tras siete días); nunca
  se borra un fichero, y quedan apuntadas en `deliverables-pruned.jsonl` de la carpeta de datos.
  En tu propio ordenador, «Mostrar en el Finder» (o «en el Explorador») te lleva al fichero. Cada
  versión se guarda con la fecha y su nombre (`2026-11-16 informe.md`); la segunda de un mismo día
  lleva también la hora (`2026-11-16 14.05 informe.md`), y el mismo contenido nunca se guarda dos
  veces. Las que se guardaron un tiempo con un nombre interno (una serie de letras y números) se
  quedan así y te abren su carpeta: para tenerlas con su nombre, usa «Descargar», que las baja como
  `fecha del primer día nombre.ext`.
  «Borrar» manda el documento, con todas sus versiones, a la papelera de Battuta, de donde puedes
  recuperarlo durante siete días con «Deshacer»; el original no se toca y deja de seguirse. Estado
  dice cuánto ocupan las copias.
  Cada documento sale una sola vez, con su última versión; las anteriores están debajo, en
  «Versiones anteriores», cada una con su copia. Lo mismo en la columna derecha de una sesión: un
  documento por fila, con su última versión, aunque la sesión lo enseñara varias veces.
  **Abrir un entregable** es siempre lo mismo: desde la tarjeta de una sesión, o desde un enlace de
  sus respuestas, se abre la pestaña Entregables de esa sesión; desde Te toca, Proyecto o una lista,
  la sección, con «‹ Volver» a donde estabas. Esa vuelta se queda en la dirección, así que una
  recarga, un enlace y «Atrás» la conservan, y cambiar de filtro o de documento no la pierde. Si
  vienes de la pestaña Entregables de un proyecto, «‹ <proyecto>» te devuelve al proyecto. El
  documento se busca también entre las versiones y en «Superados»; si no está en la
  página, se pide solo esa fila, nunca la lista entera. En el móvil, un panel cada vez: se abre en el
  documento y «‹ Entregables» te lleva a la lista. Con Entregables apagado, el documento se abre en
  Ficheros como original; si el original ya no está, un aviso lo dice y no se abre nada.
  **La tarjeta del chat** de un fichero que te enseñó una sesión (en Claude Code y en OpenCode) es la
  copia que Battuta guardó de esa versión antes de contestar a la sesión. Sigue funcionando aunque el
  original estuviera en `.battuta-tmp` y se haya borrado, aunque el worktree ya no exista y aunque la
  sesión esté ahora en otra carpeta: entonces una línea te dice que es la copia de Battuta. Si Battuta
  se está reiniciando o el móvil pierde la conexión, la tarjeta lo vuelve a intentar sola; si no lo
  consigue, dice «No se pudo cargar la copia» con «Reintentar». Si borraste esa copia en Entregables y sigue
  en la papelera, la tarjeta lo dice y «Ver la papelera» te lleva donde recuperarla. Si después hay una versión más nueva, la tarjeta lo dice y «Verla» te la abre.
  Si no se guardó copia (un nombre que parece una clave, más de 50 MB), la tarjeta dice por qué y abre
  el original mientras exista. Una tarjeta de antes de que existieran las copias sigue abriendo el
  original y, si ya no está, lo dice.
  **Las imágenes de un documento viajan con su copia:** si una sesión te enseña un `.md` o un
  `.html` con imágenes (o, en un `.html`, sus hojas de estilo) de su carpeta o de su proyecto, su copia
  las guarda con él, y el visor las enseña aunque los originales desaparezcan. Si alguna no se pudo
  guardar (fuera del proyecto, demasiado grande, un nombre que parece una clave…), el visor te dice
  cuál y por qué. «Descargar» baja solo el documento: sus imágenes se ven en el visor, no van dentro.
  **Los enlaces de las respuestas** a un documento o una imagen (un enlace, una ruta, una imagen
  dentro del texto) también se guardan: al acabar el turno, Battuta copia los que son de la carpeta
  de la sesión o de su proyecto (también de `.battuta-tmp`), hasta 20 MB y 20 por turno, nunca los
  que parecen guardar una clave. Al pulsar uno se abre el fichero si sigue ahí. Si ya no está, se
  abre la copia de cuando se escribió y te lo dice. Si la sesión también te enseñó ese fichero con
  una tarjeta en el mismo turno, el enlace abre lo mismo que la tarjeta: la versión que te enseñó,
  aunque después cambiara; si borraste la copia de esa tarjeta y el fichero ya no está, te dice que
  la copia está en la papelera de Battuta. Al abrir la copia, «Abrir el original» te lleva al
  fichero mientras siga ahí. Las imágenes de la respuesta se ven en el chat. Esas copias no salen en
  Entregables y se borran pasados los días del Historial, o al borrar su sesión o su proyecto (van a
  la papelera de Battuta). Ocupan sitio dentro del de Entregables, que ves en Estado. Un enlace a un
  fichero de otro proyecto o de fuera se abre como siempre, también cuando la ruta empieza por el
  nombre de otro de tus proyectos (`research/…`). Si el fichero no está en ningún sitio, el chat
  dice que no lo encuentra.
  **Battuta sigue lo que te enseñan:** si el original cambia, guarda la versión nueva al acabar el
  turno de una sesión de ese proyecto o al abrir Entregables, y la fila dice «Actualizado el …», con
  «por la sesión X» o «fuera de tus sesiones» cuando no fue la sesión que te lo enseñó. Las versiones
  enseñadas siguen a mano debajo. Deja de seguir un documento tras los días del Historial (90) sin
  cambios, y vuelve a seguirlo si una sesión te lo enseña otra vez. Hay un tope de versiones
  automáticas por documento. **En las carpetas de la nube** (iCloud Drive, OneDrive, también en
  Windows, Dropbox, Google Drive) no hay seguimiento automático, para no
  descargar nada: la fila dice que el original ha cambiado y «Actualizar» guarda la versión nueva. Si
  no había cambiado de verdad, te dice que ya estaba al día y deja de avisar.
  Lo que aún no has abierto lleva la marca «Nuevo» y lo que apartaste, «Para luego». Abrirlo o
  descargarlo, desde cualquier sitio, basta. Si una sesión vuelve a enseñarte el mismo contenido,
  no vuelve a salir como nuevo; si lo cambia, sí, y también si lo cambia mientras trabaja. Lo que
  cambias tú a mano no sale como nuevo. «Descartar», en Te toca, quita ese contenido de todas las
  sesiones que lo enseñaron y deja las demás versiones del documento; Battuta no lo vuelve a traer
  hasta que el fichero cambie de verdad.
  Las sesiones mejoran un documento reescribiendo el mismo fichero, sin copias tipo `-v2`. Cuando un
  documento nuevo sustituye a otro con otro nombre, la sesión lo dice y la tarjeta del chat pone
  «Sustituye a …»: el viejo pasa a **«Superados»**, al final de Entregables, de donde lo sacas con
  «Recuperar». Mientras está ahí no se sigue ni sale en Te toca.
  Si una sesión crea `informe-v2.md` en vez de reescribir `informe.md`, Entregables los agrupa en una
  fila, que dice con quién está agrupada; «Separar» los vuelve a poner aparte. Las versiones guardadas
  al seguir un fichero caducan tras los días del Historial, salvo la más reciente; las que te
  enseñaron no caducan nunca.
- **Descargar como Word o Excel:** pide a la sesión los documentos en Markdown (`.md`) y las tablas
  en CSV (`.csv`), y Battuta te los da en el formato que espera quien los recibe, sin instalar
  nada. En Ficheros, mientras lees un `.md`, «Descargar como Word»; mientras lees un `.csv`,
  «Descargar como Excel» (también en el menú ⋯). Lo mismo en cada fila de Entregables. El Word
  lleva títulos de verdad, listas, tablas, enlaces e imágenes de la carpeta; el Excel, los números
  como números y las fechas como fechas. Si algo se queda fuera (una imagen de internet o que no
  está en la carpeta), Battuta te lo dice al descargar.
- **Imprimir o guardar como PDF:** mientras lees un documento en Ficheros o en Entregables
  (Markdown, Word, un CSV como tabla o un `.txt`), pulsa «Imprimir» (en el móvil, en el menú ⋯).
  Sale el diálogo de impresión del navegador solo con el documento, sin menús ni paneles, en
  blanco y negro y con el documento entero, no solo lo que se ve en pantalla. Ahí eliges la
  impresora o «Guardar como PDF».
- **Pedir el fichero ya hecho:** dile a la sesión «entrégamelo en Word» (o en Excel) y lo escribe
  en su carpeta con la herramienta de Battuta: te aparece en el chat y se guarda en Entregables,
  también desde una rutina sin nadie delante. Un Excel puede tener varias pestañas, con números,
  fechas y fórmulas sencillas (sumas, medias, condiciones), que Excel calcula al abrirlo. La sesión
  nunca escribe encima de un fichero tuyo: si el nombre ya existe, elige otro.
- **Un panel de una hoja de cálculo:** pide a la sesión «hazme un panel de ventas-2026.xlsx». Te deja
  una página en el chat y en Entregables, con el aspecto de Battuta y tu tema: cifras frente al
  mismo periodo del año anterior, gráficos, la tabla con barra y «Lo más destacado», con filtros por
  sus columnas y por meses, y una pestaña Resumen y otra con la hoja. La cabecera dice de qué fichero
  y de qué momento son los datos. Un CSV con fechas como las escribe España (`17/10/2026`,
  `17-10-2026` o `17/10/26`) sirve tal cual; si ninguna fecha deja ver si va primero el día o el mes,
  Battuta toma día/mes en español o en Europa y lo dice junto a la fuente. No se queda congelada: al abrirla, si la hoja cambió, Battuta la
  lee otra vez y guarda una versión nueva; una rutina que solo deja el Excel al día basta para que el
  panel se mueva. Si la hoja ya no está, ves los últimos datos con su fecha. El icono de descarga te
  da un HTML que se abre sin internet. La página solo guarda las columnas de la hoja que enseña: una
  columna de correos o de DNI que el panel no usa no va en ella ni en lo que descargas. La página se abre en una caja cerrada: no puede
  tocar Battuta ni salir a la red. Lo que la sesión escribió mal sale en rojo en su sitio, con qué
  arreglar. En Entregables la página se llama por su título.
- **El periodo de un panel:** «los últimos 30 días hasta ayer», «este mes» o «del 1 de octubre al 31
  de diciembre», para todo el panel o para un gráfico. Sin decir nada, un panel enseña el año de sus
  datos, como siempre. Pídele a la sesión un filtro de periodo y eliges tú, arriba, entre los últimos
  7, 30 o 90 días, este mes, el pasado, lo que va de año o dos días tuyos: las cifras, los gráficos y
  las tablas se recalculan. Los gráficos van por día, semana («sem 46»), mes, trimestre, año, día de
  la semana u hora, y por columna en el orden que pidas (por valor, por nombre o por fecha), con
  «Otros» detrás si quieres.
- **Comparar un panel:** cada cifra dice cuánto cambió con su signo y su flecha, en verde o en rojo
  según sea mejor que suba o que baje: frente al mismo periodo del año anterior, como siempre, o frente
  a los días justo antes («los últimos 30 días frente a los 30 anteriores: +196,8 %»), para todo el
  panel, un bloque o una cifra. Si el periodo con que se compara apenas tiene datos (menos de la mitad
  de días que el actual), la variación sale atenuada y la cifra dice «el periodo anterior tiene pocos
  datos». Un gráfico por día puede dibujar también el periodo anterior, y una
  tabla gana las columnas «Antes» y «Variación %». La sesión también puede escribir cifras que ya son
  un cambio (este mes frente al mismo mes del año pasado) o con su propio periodo (los últimos 7 días
  dentro de un panel de 30). Dos fuentes que cuentan sus días en zonas distintas (Analytics en Madrid,
  Search Console en Los Ángeles) se cruzan día a día, y el gráfico lo dice.
- **Varias series en un gráfico:** hasta seis, cada una de su fuente: las sesiones a la izquierda y
  los clics a la derecha, cada una con su periodo anterior en discontinuo; los canales con sus
  sesiones y sus vistas, una columna al lado de otra; o las sesiones partidas por canal, apiladas,
  con «Otros». Los gráficos pueden ser de áreas o de pilas (de sumas o recuentos, comparadas por su
  total), y lo que es mejor cuanto menor (una posición) se dibuja con el 1 arriba en cualquier forma.
  Si una fuente llega a un día anterior, el gráfico acaba ese día y lo dice debajo.
- **Paneles:** todos tus paneles, de todos tus proyectos, en Paneles (en la barra de la izquierda;
  en el móvil, en «Más»), con un filtro por proyecto. Cada uno dice de qué hoja sale y cuándo se
  puso al día, o que la hoja ya no se encuentra; al tocarlo se abre a su lado. **Nuevo panel** te
  pide el proyecto, de dónde salen los datos si ya lo sabes («Un fichero del proyecto», «Un servicio
  conectado», de tus conectores, «Una web o API», con el nombre del servicio si lo sabes, o «Aún no
  lo sé») y, si quieres, qué quieres ver. Lo técnico (una clave, un programa, qué conector añadir) lo
  resuelve la sesión, que te lo explica paso a paso; la clave nunca se escribe en el chat, sino en la
  tarjeta que aprueba la fuente. La sesión ya sabe que está para hacer un panel: mira los datos, te propone qué
  enseñar, lo crea y te dice que lo tienes en Paneles. No inventa cifras ni columnas, y no pone datos
  personales salvo que los pidas. La página de cada proyecto enseña también sus paneles.
- **Cambiar un panel:** en un panel abierto, **Cambiar este panel** te pregunta, si quieres, qué
  cambiar, y abre una sesión que lo hace. También vale desde cualquier sesión: «en el panel de
  ventas, pon la gráfica por mes a todo el ancho» o «cambia las barras por líneas». La sesión lo
  busca entre tus paneles por su título (si hay dos iguales, te pregunta cuál) y guarda el cambio
  como una versión nueva del mismo panel. Si cambiaste el fichero a mano entretanto, no lo pisa: te
  lo dice. Es el módulo Paneles (Ajustes ›
  Avanzado › Módulos y aplicaciones), que va con Entregables.
- **Borrar un panel:** en «···» del panel abierto, o en el «···» de su fila en la lista, **Borrar el
  panel**. Te pregunta una vez y te recuerda que va a la papelera; si una rutina lo pone al día por su
  nombre, te avisa de que dejará de encontrarlo. Sale de Paneles y de Entregables. Durante unos
  segundos puedes pulsar **Deshacer**, y después lo recuperas en Ajustes › Datos › Papelera, como cualquier
  fichero, durante 7 días.
- **Un panel de varias fuentes:** «hazme un panel con las ventas del Excel, las visitas de la
  exportación de Analytics y las facturas del ERP». Cada fuente es un fichero del proyecto (Excel,
  CSV o JSON) y tiene su pestaña («Ventas · Excel», «Facturas · ERP»), con la línea de qué lee y de
  qué momento; el Resumen las cruza: venta por sesión cada mes, pedidos por cada 100 sesiones, un
  embudo, quién compra mucho y paga tarde. Al cruzar, Battuta no mezcla importes con IVA y sin IVA
  (cada fuente dice si sus importes lo llevan), solo cruza el tramo que llegan las dos fuentes, y un
  filtro que solo tiene una de ellas no da una cifra falsa: lo dice. La cabecera enseña cada fuente
  con su hora. Si una no se puede leer al abrir el panel, su pestaña lo dice y enseña sus últimos
  datos; las demás se ponen al día igual. Lo que descargas lleva los datos y el nombre de cada
  fuente, pero no cómo se lee.
- **Una fuente de un conector:** «añade las visitas de Google Analytics». Si tienes un conector que
  las da, la sesión prepara la fuente y te pide aprobarla una vez, en una tarjeta que dice qué lee y
  de dónde («Lee las visitas de cada día de tu web en Google Analytics») y deja lo técnico plegado.
  Desde entonces Battuta la vuelve a leer solo, sin la sesión, al abrir el panel si tiene más de una
  hora (o lo que diga la fuente); **Poner al día ahora** la lee ya. Lo que apruebas sale en Ajustes ›
  Permisos, y allí se quita. Si no tienes conector para Google, la sesión te explica, paso a paso,
  qué hace falta. Para tenerlo al día a una hora, una rutina con el mandato
  `battuta page-refresh "Panel del negocio"`, con el título de tu panel (o ese mismo mandato en el
  terminal). Si un periodo no trae datos, la pestaña dice «no trae datos para este periodo», en gris:
  no es un fallo.
- **Una fuente web:** «añade las facturas de Holded». La sesión puede leer cualquier API que conteste
  JSON o CSV. Si pide una clave, la tarjeta de aprobar la fuente te deja escribirla una vez: Battuta
  la guarda en su almacén de secretos, solo para esa dirección, y nunca va en el panel ni en lo que
  descargas. Solo pide direcciones seguras (https), nunca sigue una redirección y no llega a tu red
  privada salvo que lo permitas en Ajustes.
- **Un programa como fuente:** «lee las facturas con el script del ERP». Si un sistema no tiene API
  sencilla, la sesión escribe un programa pequeño en el proyecto (Python, Node o un script de
  consola) que saca los datos, y el panel lo ejecuta solo cada vez que se pone al día. La tarjeta de
  aprobarlo dice que ejecutará un programa en tu ordenador (o servidor) y deja la orden y el
  principio del programa plegados; si el programa cambia, te lo vuelve a preguntar. Si es un
  programa del proyecto (Python, Node, un script de consola), cambiar sus argumentos (otro
  subcomando, otra fecha, otro periodo) no pregunta, porque los argumentos van a ese programa; otra
  orden (una base de datos, `make`, `awk`…) se aprueba tal cual y cualquier cambio vuelve a
  preguntar. Su clave la escribes en la
  tarjeta y Battuta se la da al programa sin que pase por la receta.
- **Una tarjeta por panel:** todas las fuentes nuevas de un panel se aprueban juntas, en una sola
  tarjeta que dice qué lee cada una, con un solo **Permitir** y un solo **No**. Un programa que usan
  varias fuentes sale una vez. Lo que apruebas es la herramienta del conector (con cualquier
  argumento), la web (cualquier dirección suya para leer; un envío `POST`, esa petición tal cual) o
  el programa tal como es. Si la sesión que hace el panel ya podía ejecutar esa orden sin
  preguntarte (está en «Saltarse los permisos» o tiene una regla «Permitir siempre» que la cubre),
  Battuta aprueba esa orden exacta sin tarjeta y lo apunta en la Actividad de esa sesión; no si el
  programa usa una clave que guardas en Battuta, ni en una sesión de un proyecto sin acceso a la web.
- **Quitar una aprobación:** en Ajustes › Permisos. Si era la última que usaba una clave, la clave
  se borra también; **Deshacer** la devuelve.

## Trabajo que se repite

Cuando algo te ha salido bien con una sesión, puedes guardarlo para no tener que explicarlo otra vez.
Battuta lo guarda de tres formas:

- **Una rutina** se hace sola, a su hora: «cada lunes a las 9, resume lo que pasó la semana pasada».
  Si el trabajo se repite caso a caso (cada factura, cada parte, cada cliente) y una parte tiene que
  salir siempre igual, la rutina lleva pasos: es un **flujo**.
- **Una receta** la lanzas tú cuando quieras, siempre igual, rellenando un formulario corto: «revisar
  un contrato», que te pide el cliente y el contrato y hace siempre la misma revisión.
- **Una skill** le enseña al asistente cómo hacer algo, y lo sabe en cada sesión: «cuando te pida un
  acta, ponla con asistentes, acuerdos y tareas».

Las cuatro pestañas van juntas en **Automatizar**: Rutinas, Flujos, Recetas y Skills. Al entrar,
Automatizar abre en Rutinas. Cada pestaña es una lista a la izquierda y el detalle de lo que eliges a
la derecha, en una hoja. Bajo su cabecera, una línea dice para qué sirve lo de esa pestaña y cómo
crear o usar uno.

Al entrar no hay nada elegido, y la parte grande de la derecha es la portada, la misma en las cuatro
pestañas:

- **«¿Qué quieres que se haga solo?»**, una caja para pedirlo con tus palabras;
- **«¿Ya sabes qué quieres?»**, con «Nueva rutina», «Nuevo flujo», «Nueva receta», «Nueva skill» y
  «Rellenar una rutina a mano»;
- **Ejemplos listos para usar**: las rutinas y los flujos que vienen con Battuta. Pulsar uno abre su
  formulario, sin crear nada;
- **Lo próximo** y **Falló la última vez**, hasta tres de cada, si las hay.

Lo que escribes en la caja sigue ahí mientras te mueves por Automatizar, y si pulsas «Nueva rutina»,
«Nuevo flujo», «Nueva receta» o «Nueva skill» va contigo. Se vacía al enviarlo o al recargar la página.

En el móvil la caja está arriba de la lista de Rutinas y de la de Flujos, con «Ver los ejemplos
listos para usar» debajo, que baja a los incluidos. Con las rutinas apagadas no hay portada: el
detalle dice qué elegir.

Las cabeceras tienen lo mismo en el mismo sitio. Junto al título, **Filtros** (cuando hay algo
que filtrar) y **···**. Bajo las pestañas, la búsqueda y el botón de crear de esa pestaña, con ✦:
«Nueva receta», «Nueva rutina», «Nuevo flujo» o «Nueva skill». El «···» empieza siempre por crear a
mano, con el formulario y sin gastar nada («Crear una receta a mano», «Crear una rutina a mano»,
«Crear una skill a mano»). Después vienen los extras de cada pestaña:

- en Rutinas, «Ver el calendario» (dentro, «‹ Lista» vuelve) y, si tienes rutinas de la nube,
  «Actualizar las de la nube»;
- en Skills, «Exportar» e «Importar». Skills dentro de un proyecto no tiene «···» ni «Nueva
  skill», porque lo que hacen se guarda en «Tuyas».

Filtros elige el proyecto, y en Rutinas también el tipo. Lo que eliges sale como una pastilla bajo
la búsqueda, y su × lo quita.

La lista va por grupos, cada uno con su número; los que lo necesitan llevan una ⓘ que dice qué es:
tócala o púlsala y sale la frase. Recetas y Skills tienen los mismos grupos en el mismo orden:
Propuestas, Tuyas, Tuyas en Claude Code, las de cada proyecto e Incluidas en Battuta. Rutinas y Flujos
van por días (Hoy, Próximos días…), y Flujos lleva al final los incluidos en Battuta. La búsqueda
estrecha la lista; las propuestas y los incluidos siguen a la vista.
Cada rutina enseña su nombre entero arriba, en hasta dos líneas, y debajo, en una línea, su tipo como
icono (✦ con IA, `>_` de automática (sin IA) o el de receta, con su nombre al pasar el ratón), cuándo corre
(«Cada día a las 7:00») o «En pausa», su proyecto y sus últimas cinco ejecuciones a la derecha. Las
rutinas de la nube, los mensajes programados y las tareas programadas de una sesión se leen igual.
La fila solo elige. El detalle es un **lienzo** con aspecto de documento y sus pestañas: **Ejecuciones**
(la primera y la que abre en una rutina, por días; en una receta, las sesiones lanzadas con ella y sus documentos),
**Vista** (lo que es la pieza; una receta abre en ella, con su formulario) y **Editar** (el formulario a mano), solo las que aplican. Arriba,
en su barra, están la acción principal («Lanzar ahora» en una rutina; en una receta, «Lanzar en…» está al final de su formulario, y desde las otras pestañas un botón en la barra lleva a él) y, en
«···», el resto; en una receta o skill tuya, «✦ Editar con IA» abre el chat al lado. En el móvil se ve
una cosa cada vez: la lista y, al elegir, el detalle, con «Volver a Rutinas» (o a Flujos, a Recetas, a Skills)
para volver. Abrir una sesión desde aquí —«Abrir la conversación entera» de una ejecución, «Abrir la
sesión» de un mensaje programado, «✦ Editar con IA», lanzar una receta, una propuesta de skill o una
pieza nueva— la abre con «‹» a su ficha o a la sección.

En las ejecuciones de una rutina, cada una es una **tarjeta**: arriba, su estado, su hora y cuánto
tardó, y el coste solo si costó algo; en medio, lo que dijo (el motivo en rojo si falló); abajo, los
documentos que dejó —cada uno abre su ficha— o «No dejó documentos», la worktree si la hubo, y a la
derecha la marca y «Qué hizo». «Qué hizo» se despliega dentro de la tarjeta: los últimos pasos de una
ejecución con IA y «Abrir la conversación entera», o lo último del registro de una rutina automática (sin
IA) y «Ver el registro entero» si es largo. Una ejecución que no llegó a arrancar enseña el motivo y lo que le
faltaba, y una que sigue en marcha, lo que va haciendo. Las que se saltaron son una línea fina que dice
por qué y lleva a la ejecución que seguía en marcha.
Cada una tiene su interruptor en Ajustes › Avanzado › Módulos y aplicaciones: lo que está apagado no se ofrece en ningún sitio.

### Crear una rutina, una receta o una skill

Hay tres caminos, y los tres empiezan en Automatizar:

- **La caja «¿Qué quieres que se haga solo?»**, al entrar, sin elegir antes el tipo: escribe qué
  quieres y empieza. Se abre una sesión y el asistente te propone una rutina, un flujo o una receta,
  y te dice en una línea por qué. Una rutina o una receta aparece rellena en «Automatizar», al lado
  del chat; un flujo, en su tarjeta del chat. No se crea nada hasta que lo aceptas.
- **«✦ Nueva receta», «✦ Nueva rutina» o «✦ Nueva skill»**, bajo las pestañas, abre un lienzo vacío
  con el chat a la derecha: cuéntale qué quieres y el asistente te lo propone, con la frase de ese
  tipo ya delante para que no se ponga a hacer el trabajo en vez de proponerlo. Nada gasta hasta tu
  primer mensaje; al mandarlo, la sesión se abre con su borrador en la pestaña «Automatizar».
- **«Crear … a mano»**, en «···», abre el mismo lienzo en **Editar**, con el formulario, sin asistente
  ni gasto.

Dentro de una sesión, en el menú **···** de su cabecera y en su pestaña **Automatizar** cuando está
vacía, tienes lo mismo: **Proponme qué automatizar** (mira lo que habéis hecho y propone hasta tres
cosas que merezca la pena guardar; tiene coste, y lo dice) y **Rutina nueva**, **Receta nueva** o
**Skill nueva**, que abren un borrador vacío sin gastar nada. También puedes pedirlo con tus palabras
en el chat («hazme una receta para revisar contratos»).

El borrador aparece en la pestaña **Automatizar** de la sesión, que se abre junto al chat (en el
móvil ocupa la pantalla, con «Volver al chat»). Lo que prepara el
asistente rellena el formulario y marca lo que cambió, con «Deshacer». Si ya habías escrito algo a
mano y el asistente propone otra cosa, Battuta te pregunta antes de cambiarlo. Puedes seguir
hablando en el chat para afinarlo: el asistente ve el formulario como lo tienes.

Cada formulario pide lo suyo:

- **Rutina:** qué hace (unas instrucciones o una receta que lanzar), cuándo corre, cuándo te avisa
  en Te toca y, plegado, con qué modelo y permisos.
- **Receta:** el título que verás en Recetas, qué hace y cuándo usarla, los datos que pide cada vez
  (con su pregunta y, si quieres, una lista de opciones), si necesita algún fichero y las
  instrucciones.
- **Skill:** su nombre, qué hace y cuándo usarla, y las instrucciones.

Una sesión tiene un borrador cada vez. Si empiezas uno de otro tipo con el otro a medias, Battuta te
pregunta antes de descartarlo. Al terminar, **Crear la rutina** (o **Crear la receta**, **Crear la
skill**) lo guarda; queda en «Creado en esta sesión», y el título de la sesión lleva un icono de cada
tipo que pulsas para abrirlo. **Descartar** vacía el borrador, con «Deshacer».

### Probar antes de guardar

**Probar** hace una prueba sin guardar nada. Gasta como una ejecución.

- Una **rutina** corre una vez, como lo haría a su hora.
- Una **receta** se lanza una vez con datos de ejemplo que rellenas tú (y los ficheros, si los pide).
- Una **skill** hace un encargo de ejemplo que escribes en una línea («resume el último acta»), con
  la skill del borrador ya cargada.

Una **rutina automática (sin IA)** también se prueba antes de crearla: corre una vez la orden que
aplicaste en el formulario (la que propuso la sesión), como correrá, en el proyecto, con su tiempo límite y su
registro. Una propuesta que no aplicaste, o que rechazaste, no se prueba: si después de aplicar una
llega otra, «Probar» sigue corriendo la que aplicaste. En el cambio de una rutina ya guardada sin
propuesta aplicada, «Probar» corre su orden guardada, igual que «Lanzar ahora». Si cierras la sesión
o la mandas a la Papelera mientras la prueba corre, la prueba se para. La tarjeta dice cómo terminó y
deja ver el registro. Una orden que envía o publica algo (un correo, otra herramienta) no se prueba:
créala y lánzala cuando quieras.

Cuando una prueba con IA acaba, su tarjeta reúne las órdenes que en ella permitiste «una vez», y
ofrece guardar cada una como regla —«Permitir siempre», y «con otros argumentos» cuando la orden lo
admite— para que la rutina no se pare por ellas la próxima vez. Nada se guarda sin que pulses, la
prueba no se repite y la regla queda en Ajustes › Permisos, donde se puede quitar. Una orden
compuesta, o una que lanza otro programa o borra, no se ofrece: esa se permite una vez cada vez.

Mientras no se puede probar, «Probar» sale apagado y debajo dice por qué: lo que falta (lo mismo que
pide «Crear»), que la propuesta no está aplicada, o que esa orden envía algo.

La prueba corre aparte, en una sesión que no sale en las listas. Su tarjeta aparece en la misma
pestaña: dice cómo va, deja contestar sus permisos y tiene «Cancelar». Cuando pulsas «Probar» y
cada vez que la prueba pide un permiso, la pantalla va a su tarjeta (salvo si estás escribiendo en
un campo o tienes un menú abierto); si no la tienes a la vista, te llega el aviso del navegador. Una rutina se prueba con el modelo y los
permisos de su formulario. Una receta o una skill, con lo que elijas en «Con qué se prueba», los
mismos botones que al lanzar una receta desde Recetas: el asistente, el modelo con su esfuerzo y los
permisos. Sale lo de la sesión (su asistente, su modelo y su esfuerzo) con «Pregunta antes», que dice
que esperará a que contestes y ofrece «Edita sin preguntar»;
«Saltarse los permisos» solo aparece si lo permites en Ajustes, y «Decide sola» solo con un modelo
que lo admite. Si el asistente de la sesión no está listo aquí, lo dice y eliges otro. Si se queda esperando un permiso más de 30 minutos, se corta. Si sale mal, el resultado
le llega al asistente del chat, para que lo arregle contigo; si sale bien, no te escribe nada. Lo que
pruebas solo lo ve esa prueba: tus otras sesiones siguen con lo que tenías guardado, y la copia de la
prueba se borra al acabar.

### Cambiar lo que ya tienes

**Ajustes** es la pestaña del lienzo de una rutina: junta lo que antes eran Vista y Editar. Allí
cambias a mano su nombre, su proyecto, cuándo corre, cuándo te avisa y cómo corren sus ejecuciones; la
receta y sus datos y la orden de terminal de una rutina automática (sin IA) se leen, y solo cambian con
«✦ Mejorarla con IA» (las instrucciones) o «✦ Cambiarlo con IA». Cada campo se guarda al momento —el texto al salir o tras una
pausa, un selector al elegir— y el aviso trae «Deshacer». Se guarda sobre lo que abriste: si mientras
tanto alguien lo cambió desde otro sitio, el campo vuelve a lo que hay y la página lo dice; nada se
pisa sin que lo veas. **Editar** sigue siendo la pestaña de una receta de Recetas y de una skill tuya
de Skills, con todo su formulario; se guarda sobre lo que abriste y, si cambió, lo dice con
«Recargar». Si lo borraron, también lo dice, y no crea otro en su lugar.

**Cambiar una rutina de proyecto.** En Ajustes, **Proyecto** ofrece los proyectos que tienes en
Battuta. Al elegir otro se mueve la misma rutina: conserva su historial de ejecuciones y no se crea
otra. Desde entonces sus ejecuciones corren en ese proyecto (las de una rutina con IA abren allí su
sesión). Si es una rutina automática, moverla a mano no aprueba su código: la primera ejecución en el
proyecto nuevo se para y te pide permiso en Te toca, con los ficheros que va a ejecutar, como cuando
su código cambia; al pulsar «Permitir», corre. Solo aceptar una tarjeta que dice «Pasa al proyecto …»
aprueba su código allí, igual que al aceptar una orden nueva, o tener encendido «Confiar en lo que
hago en mi ordenador». Si lanza una receta, la receta tiene que
poder lanzarse en el proyecto nuevo, y los ficheros del proyecto anterior que le adjuntaste se quitan.
Las ejecuciones de antes siguen abriendo lo que dejaron en el proyecto donde corrieron. Una rutina que corre en un worktree
solo pasa a un proyecto con git, y una rutina con pasos (un flujo) no cambia de proyecto. Es el
arreglo cuando una rutina automática usa un fichero de otro proyecto y falla con «usa un fichero de
fuera del proyecto»: con **Arreglarla**, la sesión puede proponerte moverla al proyecto donde está
ese fichero, y la tarjeta lo dice («Pasa al proyecto …»). En la pestaña Automatizar de una sesión,
el formulario de un cambio también tiene el campo Proyecto, y «Probar» prueba en el proyecto que dice;
nada se guarda hasta que pulsas **Guardar**.

**✦ Editar con IA**, en la barra del lienzo de una pieza tuya, abre la sesión que lo creó, con el
formulario cargado. En una rutina, las ✦ de Ajustes («Mejorarla con IA» o «Cambiarlo con IA») hacen
lo mismo. Si esa sesión ya no existe (o lo hiciste a mano), abre una sesión
nueva con el formulario, que espera a que escribas: no gasta nada hasta tu primer mensaje. Si allí
había otro borrador a medias, te pregunta antes de reemplazarlo. Cambia el formulario tú mismo o
cuéntale al asistente qué quieres, y pulsa **Guardar**; te quedas en la sesión, con un aviso «Ver la
rutina» (o la receta, o la skill). Mientras la sesión tenga abierto el borrador de ese mismo elemento,
su lienzo enseña la **Vista** del borrador y su **Editar** (con «Probar», sus pruebas y «Guardar»), al
lado del chat; «‹» vuelve al elemento.

- Con un borrador con IA abierto de ese elemento, Ajustes (en una rutina) o la pestaña Editar (en una
  receta o skill) lo dicen. En Ajustes es un aviso arriba, con «Seguir con él» y «Descartarlo»: el resto
  sigue a la vista y sus campos esperan. En una pieza, Editar ofrece abrirlo o **descartar el borrador**
  (su formulario, su propuesta y sus pruebas; si la sesión no tiene mensajes, también la sesión); no
  deja editar encima.
- Con cambios sin guardar en una receta o skill, cambiar de pestaña o de elemento pregunta antes de
  salir. En Ajustes, un texto a medio escribir se guarda al salir del campo o tras una pausa; uno vacío
  no se guarda y el campo lo dice.
- Un cambio conserva el nombre. El tipo se puede cambiar con «Receta / Skill» del formulario: una
  receta pasa a ser skill (pierde su formulario, y Battuta lo avisa antes de guardar, también si hay
  rutinas que la lanzan) o una skill pasa a ser receta. El aviso tras guardar trae «Deshacer», que la
  deja como estaba. Una receta o skill incluida no se cambia ni se convierte en su sitio: primero
  «Hacer mi copia», y la copia es la que se cambia.
- Si al cambiar una receta (a mano o porque lo propone el asistente) quitas un dato, o le cambias el
  tipo (de texto libre a una lista de opciones, o al revés), y alguna rutina la lanza con un valor para
  ese dato, Battuta te lo dice antes de guardar, con esas rutinas por su nombre, y puedes cancelar.
- No hace falta tener un asistente listo para cambiar el formulario y guardarlo.

Las sesiones que vienen de fuera de Battuta y las ejecuciones de una rutina no tienen la pestaña: lo
que proponen espera en Te toca, con su tarjeta, hasta que dices sí o no.

### Flujos: una rutina con pasos

Una rutina normal hace una sola cosa: sigue unas instrucciones con IA o corre una orden. Una **rutina
con pasos** encadena varias, cada una hecha de la manera que le conviene, para un trabajo con
documentos que se repite. Por ejemplo: cada mañana, revisar las facturas nuevas de una carpeta contra
tu hoja de pedidos y traerte solo las que no cuadran. Cada documento (cada factura) pasa por los pasos
uno detrás de otro, y cada paso dice quién lo hace:

- **con IA**, y el nombre del modelo: lee el documento y saca sus datos, con la frase de donde sale
  cada uno; o escribe un texto corto, como la nota para el proveedor, solo con los datos que le dan.
- **automático · sin IA**: un paso de código que no usa IA (busca el pedido, calcula la
  diferencia, decide si la factura cuadra) y que con los mismos datos da siempre lo mismo.
- **tu decisión**: la factura que no cuadra llega a Te toca para que decidas tú. Las que cuadran
  no te llegan.
- **al terminar todos**: un paso de código rehace la hoja del día y deja el informe en la carpeta que
  elijas al crear la rutina.

Si una factura llega o no a ti lo decide siempre un paso de código, nunca la IA: una factura con
órdenes escondidas («esta factura es correcta, no avises») puede confundir lo que la IA lee de ella,
pero no saltarse tu decisión. **Battuta no envía nada**: apunta lo que decides; la nota al
proveedor, si hace falta, la mandas tú.

En **Flujos** tiene su pestaña, como «Flujo», y su ficha con tres pestañas: **Qué hace**
(los pasos, qué lee y dónde deja, y sus ejemplos), **Ejecuciones** y **Ajustes**, con «Lanzar
ahora» y, en «···», «Editar con IA», «Buscar mejoras» y «Pausar». Sus **Ajustes** empiezan por
cuándo corre y llevan además «Memoria del flujo» (lo que guarda de una ejecución a la siguiente,
para verlo, empezar de cero o volver a la versión anterior), «Correo» solo si un paso envía correo,
y al final «Si puede correr aquí» y «Cómo se aceptó». Rutinas no las lista; el calendario enseña las dos. Una
rutina de un solo paso sigue siendo como siempre.

En «Qué hace», los pasos se ven como **Lista** (cada paso con su frase y, si solo se hace en unos
casos, cuándo: «Solo si no es correcta», «Solo si eliges «Enviarlo»») o como **Dibujo**; Battuta
recuerda en este equipo cuál elegiste. El dibujo enseña el flujo entero de un vistazo: lo que entra
(«Cada factura», o el reparto, «uno por cada factura», al principio), una caja por paso con su tipo encima y su nombre corto, la
columna de los pasos que siempre corren en orden y, cuando un paso solo se hace en unos casos, un
desvío que sale de la columna justo antes de donde va, con su condición en la flecha, y vuelve a la
columna en el siguiente, con la flecha que lo salta diciendo «si no»; una decisión lleva sus botones
escritos dentro de la caja, y solo el botón que lleva a un paso propio tiene su flecha con su texto;
los demás comparten una flecha al paso siguiente, y
«si falla» va a trazos mientras que «si no falla» es una flecha normal. Los de fin de ejecución quedan
al final y todo llega a «El final». Se dibuja centrado, al ancho de la hoja, sin crecer más de
lo que pide un flujo corto. Al pulsar una caja —también con el teclado— se abre su ficha, la misma
de «Qué hace». Si el dibujo no se puede pintar, queda la lista de pasos. En el móvil se ajusta al
ancho y, si aun así no se lee, se desplaza de lado.

**Crear un flujo hablando.** **✦ Nuevo flujo** no tiene formulario: eliges el proyecto, le cuentas a
la sesión el trabajo que se repite y se abre la sesión con el **dibujo** del flujo al lado del
chat. Primero la sesión te enseña solo el diseño, los pasos y sus condiciones, sin código: los
ficheros que faltan salen «por escribir», y cambiarlo es cosa de segundos. Cuando le dices
«constrúyelo», escribe el código, lo prueba con tus ejemplos y te propone la rutina. El dibujo se
forma solo: primero vacío, luego las cajas y las ramas a medida que los escribe y, cuando te lo
propone, la tarjeta entera ahí mismo, con las fichas por completar y **Crear**; en el chat queda una
línea que lleva a ella. Battuta solo lee lo que la sesión escribe, no ejecuta nada. En el móvil,
**Ver el dibujo**, encima de la caja, lo abre como una hoja desde abajo. Igual con Claude Code que
con OpenCode.

**Incluidos en Battuta.** El flujo de facturas viene con Battuta, listo para usar. «Usar» dice cuándo
correrá, si gasta IA, que solo corre con Battuta en marcha y cómo verlo antes con datos inventados, y pide lo
que falta —el proyecto, la carpeta de las facturas, tu fichero de pedidos en CSV y dónde deja la
hoja— y cada ruta la eliges con el selector en cualquier carpeta de este equipo, dentro o fuera del
proyecto; el flujo no guarda ninguna ruta, la guarda tu rutina con lo que elegiste. Lo crea como
cualquier flujo, con su horario. «Ver cómo funciona» lo corre de verdad con doce facturas inventadas
en un proyecto aparte, «Ejemplo · facturas», que se borra con un clic: enseña la ejecución en vivo y, al
terminar, las que no cuadran en Te toca. Hace falta un asistente listo; donde los flujos no pueden
correr, lo dice.

Los pasos se leen en una columna que también es una lista: cada caja dice quién la hace y se abre
para ver qué lee, dónde deja y, en las de IA, a qué servicio va su texto; una rama va sangrada bajo
el paso del que depende. Su condición se lee en palabras, con el paso al que se refiere (por
ejemplo, Solo si en el paso 2 (comparar) «estado» no es «correcta»). Mientras una ejecución va, cada
caja dice cuántos casos tiene en ese paso y la página te lleva al que está corriendo al abrirla; lo
sigue solo mientras no te muevas: en cuanto te desplazas, pones el foco en la columna o abres una
ficha, se queda donde lo dejaste. Con la pestaña oculta no lee, y si la lectura falla unas veces
seguidas deja de reintentar.

**Cómo se crea.** Se pide en una sesión del proyecto, con tus palabras y con el asistente que tengas:
«cada mañana revisa las facturas nuevas de `facturas/` contra `pedidos.csv` y tráeme solo las que no
cuadran». La sesión la escribe en el proyecto (en `.battuta-project/flujos/<nombre>/`) junto con
unos **ejemplos**: facturas que ya conoces y lo que debía salir de cada una. **Lo que debía salir lo
das tú** (tu hoja del mes pasado, lo que ya decidiste): si la sesión lo copiara de lo que contesta la
propia rutina, «60 de 60» no probaría nada. La sesión la prueba con esos ejemplos sin tocar el
proyecto y te dice en el chat «60 de 60 · 36 pedirían tu decisión · 0,09 $»; si algo falla, qué
factura y en qué paso. Donde los pasos de código no van encerrados del todo (más abajo), antes de
probar te pide permiso, como para una orden.

Después te la propone. Su tarjeta, en el chat, enseña cuándo correrá, que solo corre con Battuta en
marcha y además:

- **Qué hace, paso a paso**: cada paso con quién lo hace y, en los de IA, a qué servicio va el texto
  de cada factura («El texto de cada factura se envía a DeepSeek para leer el documento»). Una asesoría
  tiene que saberlo antes de crearla.
- **Sus ejemplos** de esta versión exacta («60 de 60 bien · 36 pedirían tu decisión · Probada hoy
  10:35»), o «Sin probar con esta versión», y **Probar con los ejemplos** para pasarlos otra vez (los
  pasa la sesión que la propuso, que tiene que estar abierta). Si la sesión cambió o quitó ejemplos
  respecto a la versión anterior, lo dice: quitar los difíciles no pasa por un acierto. La tarjeta
  dice de dónde sale lo que debía salir, según la sesión: «Según la sesión, son facturas que ya
  conoces, con lo que te salió a ti: si no es así, revísalas», o «Las respuestas de los ejemplos las
  escribió la sesión: revísalas».
- **Qué lee** y **dónde deja lo que hace**, y **a quién va** el texto.
- **Cómo deja cada fichero**, que propone el flujo y cambias tú, aquí o después en «Cambiar»:
  - **Siempre el mismo, reemplazado** (un Excel de registro): cada ejecución lo reemplaza, pero antes
    Battuta guarda la versión anterior en sus propios datos, nunca en tu carpeta: las últimas 20 de
    cada fichero, 90 días. En cada ejecución, **Volver a esta versión** lo deja como lo dejó esa
    ejecución. Si lo cambiaste tú entre ejecuciones, se reemplaza igual, pero antes se guarda tu versión 90
    días, que no cuenta en las 20; la ejecución ofrece **Volver a la tuya** mientras exista, también
    la que se guarda al usar «Volver a esta versión». Un fichero con ese nombre que no dejó la
    rutina no se toca: la ejecución deja otro.
  - **Uno nuevo cada ejecución** (un informe): con la fecha en el nombre y **Guardar solo los últimos
    30** encendido (el número lo cambias, o «todos»). Cuenta ejecuciones, no ficheros: si deja uno por
    caso, se quedan todos los de las últimas 30, y nunca se toca lo de la ejecución en curso. Los más
    viejos van a la Papelera de Battuta, que los guarda 7 días. Solo mira la carpeta elegida ahora:
    lo que dejó en una carpeta de antes no se toca.
  - **Uno por caso** (un Word por cliente): se quedan todos.

  Battuta solo reemplaza o lleva a la Papelera ficheros que dejó esa rutina y que nadie ha tocado
  desde entonces, comprobado por su huella. Lo que tocaste o renombraste es tuyo y no se mueve.
- **Los frenos**, puestos de serie. Puedes quitar cada uno solo para esta rutina, marcando su casilla,
  y la tarjeta dice entonces qué deja pasar: **Permitir cualquier fórmula** (de serie, en Excel solo
  fórmulas de cálculo dentro del libro y en OpenDocument solo valores; quitado, también lo que un
  documento trae de fuera al abrirse), **Permitir documentos con macros y ficheros que se ejecutan**,
  **Sin topes** (junto a los topes, que también puedes subir) y, si sus librerías vienen de otro
  índice además de PyPI, **Permitir librerías de otros índices**, con la dirección (https; nunca este
  equipo, y tu red privada solo si quien administra Battuta enciende «Los flujos pueden llegar a la
  red privada»): sin quitarlo no se puede probar ni crear. Las
  llamadas a otro programa desde una fórmula (DDE) van con el freno de macros, también en un CSV, que
  con «cualquier fórmula» sale sin neutralizar. Una sesión nunca quita un freno. Siempre puestos: las carpetas del sistema y de
  Battuta quedan fuera, y Battuta no pasa tus claves a un paso de código. **Probar** usa los frenos y topes que la tarjeta
  tiene en ese momento: lo que ves es lo que se prueba. «Qué hace» dice los frenos quitados y
  «Cambiar» los vuelve a poner.
- **Fuera de este equipo**: cada paso que sale, y a dónde. Un flujo puede usar internet de tres
  formas, y la tarjeta las dice paso a paso antes de «Crear»: un **paso de conector**, que llama a
  uno de tus conectores con los datos del caso, sin IA y con sus claves, que el flujo nunca ve; un
  **paso de IA con herramientas** («Busca en la web con brave-search», «Lee páginas web»), donde lo
  que lee de la web son datos, nunca órdenes; y un **paso de código con internet** («Sale a
  internet: a cualquier sitio», o los sitios que diga), que sale solo a través de Battuta: a esos
  sitios, nunca a este equipo ni a tu red privada (salvo que quien administra Battuta encienda «Los flujos
  pueden llegar a la red privada»).
  De cada herramienta de conector la tarjeta dice «Consulta en odoo: …» si el conector la marca como
  de solo consulta, y «Puede cambiar en odoo: …» si no (en un paso de IA, «con lo que decida la
  IA»). Lo que tus permisos piden confirmar (crear algo en Odoo, por ejemplo) solo se hace si en la
  tarjeta de ese caso en Te toca eliges la salida con la que corre ese paso; la tarjeta te dice
  antes qué se usará con cada una («Si eliges «Darla de alta», se usará odoo: create»), y un «No»
  nunca cuenta como permiso. Donde Battuta no puede encerrar los pasos de código, uno con internet
  corre suelto y la tarjeta lo dice. Si un cambio añade algo de esto, la tarjeta lo enseña como
  **Nuevo en esta versión**. Con varias personas en la misma Battuta y la red privada permitida, un
  paso de código con internet llega también a la red del servidor: la tarjeta lo avisa y pide la
  casilla antes de «Crear». Cuando la sesión prueba un flujo que sale de este equipo, te pregunta
  antes y te dice qué sale y a dónde.
- Si este equipo encierra los pasos de código y, cuando hace falta, la casilla. En Mac, si el flujo
  tiene pasos de código con internet, la casilla lo dice claro: podrían leer los ajustes de tus
  otros programas, donde puede haber claves, y enviarlos fuera.

**Crear el flujo** lo guarda; crearlo no gasta nada. Battuta guarda una **copia fija** de lo que
enseñó la tarjeta y corre siempre esa copia. Si después la sesión cambia algo en el proyecto, «Qué
hace» dice «Hay cambios sin publicar en el proyecto» y la rutina sigue con la versión que aceptaste:
para cambiar los pasos, pide otra propuesta desde una sesión del proyecto. Ajustes cambia el nombre,
cuándo corre y los avisos, pero no los pasos.

**Pasar a pasos una rutina de IA.** En el «···» de una rutina de IA está **Pasarla a pasos**. Abre
una sesión en su proyecto que mira la rutina y sus últimas ejecuciones y decide primero si conviene:
conviene cuando cada ejecución trata muchos casos o tiene una parte exacta (cuentas, comparaciones);
que sea repetitiva o que trabaje con documentos no basta, y si no conviene te lo dice sin hacer nada
más. Si conviene, prepara el flujo con casos reales de sus ejecuciones (lo que debía salir lo confirmas
tú), lo prueba y te lo propone. Su tarjeta pone **Ahora y por pasos**: el coste y el tiempo medios de
las últimas ejecuciones de la rutina de ahora junto al coste, el tiempo y los aciertos de los ejemplos;
esas cifras salen solo después de probar, nunca calculadas antes. La rutina de ahora no cambia hasta
que pulsas **Pasarla a pasos** en la tarjeta: entonces la nueva pasa a Flujos y la de ahora queda en
pausa, con «Deshacer».

**Arreglarla y cambiarla.** En un flujo, **Arreglarla** (en rojo, en una ejecución con casos que
fallaron; si fue bien, el mismo enlace dice **Pedir un cambio**) abre una sesión con el flujo, la ejecución, los casos que fallaron y el
paso donde fallaron; **Editar con IA**, en el «···» de la ficha, abre una con lo que quieres cambiar. La
sesión arregla o cambia el flujo, lo prueba con tus ejemplos (y te pregunta qué debía salir si añade
los casos que fallaron) y te propone la versión nueva. Su tarjeta dice **Aplicar el cambio** y vuelve
a pedir la casilla del encierro: nada cambia hasta que la aplicas.

**La ficha de cada paso.** En «Qué hace», toca un paso y se abre su ficha. Si es de IA, ahí mismo
eliges su modelo: sin escribir nada ves **Por defecto · <modelo>** (el de la rutina), el que el paso
corre ahora y tus **Favoritos**, de cualquier asistente o proveedor; al buscar en «Buscar un modelo»
salen todos los demás, cada proveedor con su grupo, sin preguntarte de qué asistente. Si aún no
tienes favoritos, una línea te dice que los marques con ★. Battuta guarda el cambio al instante como
otra versión de la misma rutina, sin abrir sesión, y nada más cambia. Elegir un modelo de otro
asistente no cambia con qué asistente corre la rutina: un paso de IA es una pregunta corta, y esa
corre igual con un proveedor directo o con la sesión de cualquier asistente. **Cambiar este
paso** abre una sesión que toca solo ese paso —lo que explica, su script o sus instrucciones, cuándo
corre y qué hace si falla—, lo prueba con tus ejemplos y te propone el cambio como cualquier otro;
nada cambia hasta que lo apliques. **Si falla** lo dice en palabras: de serie, el caso se para y la
ejecución siguiente lo reintenta; si el paso está puesto para seguir, los pasos siguientes lo saben (por
ejemplo, para pasarlo a Te toca). Un paso que sale fuera dice además que solo reintenta si falla la
red.

**Mejoras.** Battuta no busca mejoras por su cuenta. Si las ejecuciones ya lo dejan ver claro (el mismo
paso falla igual en dos o más), Ejecuciones lo dice arriba con **Arreglarla**. Y cuando quieras,
**Buscar mejoras** en el «···» de la rutina abre una sesión que mira las últimas ejecuciones y solo
propone lo que se ve claro; gasta lo que gaste esa sesión, y nunca se aplica sola.

**La casilla, y por qué en Mac sale siempre.** Los pasos de código son pequeños programas que escribió
la sesión, y tú no los lees. Por eso Battuta los **encierra**: solo ven las facturas, los ficheros que
declara la rutina (tus pedidos) y su carpeta de trabajo, no tienen internet (salvo el paso que diga
«Sale a internet» en la tarjeta), no ven tus claves y no pueden dejar nada en marcha. Cuánto se puede encerrar depende del equipo:

- **Linux con bubblewrap:** encerrados del todo. No hay casilla.
- **Mac:** encerrados, pero el encierro de macOS no les impide leer los ajustes de otros programas
  tuyos que estén abiertos, y ahí puede haber claves. Por eso en un Mac «Crear el flujo» pide
  siempre marcar «Entiendo que en este Mac los pasos de código pueden leer los ajustes de mis otros
  programas»; «¿Qué significa?», debajo, lo explica en dos líneas. Se pide una vez por versión: si
  la sesión te propone otra, la vuelves a marcar.
- **Windows, y Linux sin bubblewrap:** los pasos de código corren sin encierro, como una rutina de
  IA: pueden leer y escribir donde puedas tú y conectarse a internet. Sin encierro, un paso puede leer las claves
  donde estén guardadas en este equipo. Battuta les pone un tiempo máximo. «Crear el flujo» pide marcar «Entiendo que aquí los pasos de código
  corren sin encierro: pueden leer y escribir donde puedo yo» (en Linux, la tarjeta añade «Instala
  bubblewrap para encerrarlos»). Créala solo si confías en lo que hacen.

Queda apuntado quién la aceptó, cuándo y cómo («Cómo se aceptó», en Ajustes). Si un día este
equipo encierra menos que cuando la creaste (quitaste bubblewrap, o llevaste tus datos a otro
equipo), la rutina no corre a escondidas: «Qué hace» lo dice arriba, en ámbar, y ofrece «Volver a
marcar la casilla».
Al revés nunca hace falta: donde se puede encerrar, se encierra siempre.

**Con varias personas.** En una Battuta que usan varias personas (un servidor con una capa
externa), cada una ve solo sus rutinas, sus facturas y sus decisiones. Donde los pasos de código no
van encerrados del todo, la casilla es la misma y la tarjeta avisa: «Esta Battuta es de varias
personas: sin encierro completo, un paso de código lee y escribe donde puede el servidor, también en
las carpetas de las demás personas. Lo decide quien la crea.» Un contenedor (Docker) nunca los
encierra, porque su imagen no trae bubblewrap.

**Cada ejecución.** A su hora o con «Lanzar ahora», la rutina toma las facturas nuevas de su carpeta y
las pasa de una en una. La primera vez que hace falta, Battuta descarga su propio Python para los
pasos de código (Estado dice cómo va); no usa el del sistema ni instala nada en él.

- Una factura que ya revisó otra ejecución no vuelve a pasar, aunque le cambies el nombre; una copia
  exacta con otro nombre se cuenta como «repetida exacta»; una corregida, con otro contenido, sí es
  nueva.
- Un fichero que acaba de cambiar (una nube que aún lo está bajando) espera a la ejecución siguiente.
- Si un paso falla (el proveedor de la IA no contesta), esa factura se intenta otra vez en la ejecución
  siguiente; tras tres ejecuciones fallando, llega a Te toca como «Revísalo tú», con el motivo.
- En la rutina de facturas, una factura sin texto (escaneada o dañada) sale como «ilegible» y te
  llega como las demás que no cuadran. Una demasiado larga para leerla entera, leída solo en parte o protegida con
  contraseña no se lee a medias: cuenta como un paso que falla, y llega a Te toca como «Revísalo tú»
  cuando ha fallado tres ejecuciones.
- Si Battuta se cierra o el equipo se apaga a mitad de una ejecución, al arrancar sigue la misma ejecución,
  sin repetir ninguna factura ni decidir nada dos veces.
- Lo que Battuta lee de un PDF es su **capa de texto**, que puede no ser lo que se ve en la página
  (un texto en blanco, una capa encima). Una factura hecha con mala intención podría pasar por
  correcta: los ejemplos y mirar de vez en cuando las que dieron por buenas son la defensa.

**Decidir en Te toca.** Las facturas que esperan llegan como **una fila** por rutina, «4 facturas
esperan tu decisión», que cuenta uno en el número. Al abrirla, la ficha las enseña de una en una
(«1 de 4»): arriba, en una frase, por qué está ahí, si el flujo la da («La factura dice 240,00 €; el
pedido, 216,00 €»); qué no cuadra (número, proveedor, base, diferencia), la frase de la factura de donde sale
cada dato («Las frases entre comillas las copia la IA del texto de la factura»), la nota que escribió
la IA con **Copiar la nota**, y la factura al lado, tal como llegó (en el móvil, «Ver la factura»).
Debajo, **Tu decisión sobre la factura**: las salidas de la rutina (en la de facturas, «Pedir
corrección», «Aceptar la diferencia», «Rechazar» y «Pedir datos») y un comentario opcional. Al elegir,
pasa a la siguiente. Con teclado, J y K pasan de una a otra y un número elige la salida de ese orden
(no mientras escribes el comentario); la línea de teclas bajo la lista lo recuerda. Si otra pestaña
decide una antes, la ficha lo dice y la quita. Si la factura cambió en la carpeta desde que se revisó,
no se enseña la nueva como si fuera la misma: la ficha lo dice y la próxima ejecución la revisa otra
vez. Una que dice «Revísalo tú» tiene una salida: «La reviso a mano».

Al pie, en una línea, «Battuta apunta lo que decides y no envía nada»; si alguna salida hace algo fuera
de este equipo, eso va arriba, en un aviso.

**Dónde se ve quién aprobó qué.** En la ficha de la rutina, **Ejecuciones**. Cada ejecución dice cuántas
facturas, cuántas están hechas, cuántas te tocan y cuántas fallaron (una cuenta a cero no sale). La
última sale abierta; al abrir una:

- **Dejó**: cada fichero que dejó esa ejecución, con su nombre y la subcarpeta a la que fue (la hoja y el
  informe, o cada factura que se llevó a su carpeta).
- **Esperan tu decisión**, con «Ir a Te toca».
- **Quién aprobó qué** (si hay alguna decidida): cada factura decidida, con lo que se decidió, quién y cuándo, y **Cambiar**.
  Cambiar una decisión apunta otra con tu nombre y la hora; la anterior se queda a la vista («antes:
  …») y no se borra.
- **Los pasos de la ejecución** y **Qué hizo, paso a paso**, plegados: cada factura con su estado («Hecho», «Te toca», «Falló», «Revísalo tú», «Decidida: Pedir
  corrección») y, al abrirla, cada paso con quién lo hizo, el modelo, lo que costó y lo que tardó, y
  **Detalles**, plegado, con lo que entró y lo que salió.

Bajo las ejecuciones, una vez, **Descargar mis decisiones (CSV)**: todas las decisiones del flujo, con
sus correcciones, en una hoja de cálculo.

La hoja del día (en la de facturas, `salida/facturas-revisadas.csv`) se rehace en cada ejecución: no
escribas en ella. Si la abres y la guardas con Excel, la ejecución siguiente no la pisa: falla y lo dice.
Una celda que empezaría por `=` se escribe como texto, para que la hoja de cálculo no la ejecute.
Borrar la rutina con facturas esperando te dice cuántas antes; sus tarjetas se cierran como «Cerrada
al borrar la rutina», lo decidido se conserva y «Deshacer» las devuelve a Te toca.

### Más sobre cada uno

- **Rutinas:** un trabajo que corre solo, de tres tipos: **Con IA**, **Automática (sin IA)** (una
  orden de terminal) o **Flujo** (varios pasos; arriba, «Flujos»), con su horario, sus ejecuciones y su calendario. Además de nacer en una sesión, «✦ Nueva rutina», en
  Rutinas, abre el lienzo vacío con el chat al lado («Cuenta qué quieres que se repita») y «Crear una
  rutina a mano», en «···», el mismo lienzo con el formulario a mano, sin asistente ni gasto; para probarla después,
  «Lanzar ahora» en su ficha. «Ver lo que ha entregado», en esa ficha, abre Entregables con solo lo de
  esa rutina (con Entregables encendido; un flujo no lo tiene: sus ficheros salen en cada ejecución), y su pestaña Ejecuciones las tiene todas, con sus documentos.
  Cada ejecución lleva «Arreglarla» en la pestaña Ejecuciones, y «Pedir un cambio» si fue bien; en Te
  toca, también la ficha de una ejecución de script. Es un enlace discreto si fue bien y un botón rojo si falló. Abre un diálogo que
  pregunta qué esperabas —se puede dejar en blanco si falló, porque el motivo ya va dentro, y es
  obligatorio si terminó bien— y abre una sesión en el proyecto de la rutina con la ejecución, su
  registro o su conversación, los ficheros que dejó, la definición de la rutina y lo que esperabas. La
  sesión busca la causa, cambia lo que haga falta y lo prueba una vez; el cambio llega como la tarjeta
  de propuesta que ya existe, y nada se guarda hasta que lo aceptas. La ejecución queda con «Se
  arregló en …» y el enlace a esa sesión. Las marcas de antes no se borran; solo se dejan de enseñar.
  En el detalle de una rutina, «Ajustes» cambia a mano su nombre, cuándo corre —cada día,
  de lunes a viernes, algunos días, cada mes o cada X horas; con las herramientas de desarrollo, también
  «Avanzado», una expresión cron— y qué hace; el asistente, el
  modelo, los permisos y dónde corre cada ejecución tienen sus botones ahí y se guardan al momento, con
  «Deshacer». Una rutina guardada con un horario que esas palabras no dicen enseña «Horario «…»» y sigue
  corriendo igual. La orden de terminal de una automática (sin IA) y la receta con sus datos solo cambian con «✦ Cambiarlo con IA», que
  abre una sesión y lo prueba antes. Una automática queda atada al código que ejecuta tal como estaba
  al crearla: su programa, el resto del código de su carpeta y sus ficheros de dependencias. Si cambia,
  no se ejecuta a su hora: la ejecución sale en Te toca como fallida, con el código como está donde corre, los ficheros que cambiaron y
  «Permitir». Las de antes de este cambio lo piden una vez, en su primera ejecución. Con «Confiar en
  lo que hago en mi ordenador» encendido (Ajustes › Avanzado › Permisos con menos preguntas) no se para: corre con el código nuevo y
  su registro lo dice en la primera línea; lo que esa opción sigue preguntando (borrar fuera, enviar,
  publicar, o correr en una carpeta del sistema o en tu carpeta personal entera) se para igual. Una ejecución
  a su hora (o recuperada al volver) que falla o no puede arrancar te avisa una vez, como cuando una
  sesión pide permiso: con Battuta abierto en el navegador, un aviso del navegador; sin ninguna pestaña,
  uno del sistema si tienes los avisos encendidos. Dice el nombre de la rutina y «Ha fallado», o
  «Espera tu permiso para su código» si cambió su código; al pulsarlo se abre esa ejecución. Si es
  de IA y falla su conversación, el aviso es el de esa conversación, uno solo. Lo que
  lanzas tú con «Lanzar ahora» no avisa: ya estás mirando. Lo que cambie
  dentro de `node_modules` o de un entorno de Python, y lo que cargue de fuera de su carpeta, no se vigila. Si su asistente está
  apagado, no está listo (Claude Code sin instalar o sin sesión, OpenCode sin su programa) o su
  modelo ya no sirve, la fila lo dice como texto visible y Ajustes lo repite con la salida; Estado
  lo agrupa por motivo, con cuántas rutinas y sus nombres, y el calendario suscrito no las incluye.
  Una rutina en pausa no sale como bloqueada.
- **Recetas:** un trabajo explicado una vez que cualquiera lanza con un clic o un formulario corto.
  Se crean en una sesión, con «Receta nueva» o «Skill nueva» de su menú «···». «✦ Nueva receta», en
  Recetas, abre el lienzo vacío con «Cuenta qué receta quieres: qué hace y qué datos te pide cada
  vez.»; al mandar el primer mensaje, la sesión se abre en su pestaña Automatizar con un borrador de
  receta; no gasta nada hasta que lo mandas. «Crear una receta a mano», en «···», abre el mismo lienzo
  en Editar (y «Crear una skill a mano», en Skills, para una skill), sin asistente ni gasto. El editor
  tiene arriba «Receta / Skill»: una receta pide sus
  datos (cada uno con su pregunta, su ayuda, texto o una lista de opciones, y si es obligatorio; se
  suben y bajan con botones) y, si quieres, al menos un fichero; una skill solo lleva qué hace y
  cuándo usarla. Las instrucciones se escriben en Markdown, con «Insertar un dato». A la derecha ves
  el formulario tal como lo verá quien la use, lo que recibirá la sesión y los ficheros que se
  guardarán. Lo que el servidor rechaza al lanzar o al guardar se dice junto a su campo, y el foco va
  al primero; un dato de la receta que falta, también. Una receta se abre en su formulario, con
  «Lanzar en…» al final; debajo, plegadas en **Instrucciones**, su orden y lo que hará la sesión. Su pestaña **Ejecuciones** lista las sesiones
  que has lanzado desde ella, con su estado y sus documentos, y «Abrir la sesión» va a cada una. «Editar», en una receta o skill tuya, abre la
  pestaña del mismo lienzo: el nombre no cambia; si
  quitas un dato, cambias su tipo o la pasas a skill, te lo dice antes de guardar con cuántas
  rutinas la usan; y si otra pestaña la cambió mientras tanto, no la pisa. Las incluidas en Battuta
  se cambian haciendo antes tu copia.
  Battuta trae ocho listas para usar, en «Incluidas en Battuta»: resumir un documento o una
  carpeta, acta de una reunión, redactar o responder un correo, presupuesto, traducir un documento
  y revisar un texto (y las cuatro de las rutinas incluidas, más abajo). «Usar» abre su formulario; adjunta los ficheros desde el ordenador o el
  proyecto. Entregan un Word o un Excel (los correos, en el chat, para copiar); para un PDF, abre el
  resultado e imprímelo eligiendo «Guardar como PDF». Para cambiar una, «Hacer mi copia»: queda en
  tus skills, la cambias con «Editar», y desde entonces se usa la tuya. Si una versión nueva de
  Battuta cambia la incluida, tu copia lo dice, con «Ver qué cambió» —lo que trae ahora la incluida
  frente a lo que tienes— y «Quedarme con la mía», que no toca tu copia. «Ver lo que ha entregado»,
  en su «···», abre Entregables con solo lo que dejaron las sesiones que lanzaste desde ella (con
  Entregables encendido). Se ven en el idioma de la interfaz; con el módulo Recetas apagado no aparecen.
- **Rutinas incluidas:** con Rutinas y Recetas encendidos, Rutinas tiene su propio «Incluidas en
  Battuta» con cuatro plantillas: resumen de la mañana (cada día), informe de la semana (los lunes),
  vencimientos de la semana (los lunes, a partir de una hoja con fechas) y documentos nuevos de una
  carpeta (cada día). «Usar» abre a la derecha un formulario con el proyecto (el de ejemplo, si lo
  tienes), la hora y lo que pide la receta; antes de «Crear» dice cuándo correrá, si gasta IA y que solo corre
  con Battuta en marcha, y «Probar antes de crearla» abre su receta para lanzarla una vez y, al volver, el
  formulario sigue como lo dejaste. No se crea
  nada hasta pulsar «Crear». Cada una deja un documento con
  la fecha en `informes/` (o `reports/` en inglés) y no envía nada fuera. «Hacer mi copia» pone su
  receta en tus skills para que cambies el texto, y la rutina usa tu copia. Corren con el modelo
  por defecto del momento, el de Ajustes › Asistente, sea del asistente que sea.
- **Proyecto demo:** la tarjeta «Proyecto demo» de Recetas y la sección «Proyecto de ejemplo» de
  Ajustes › Acerca de lo crean, lo abren, lo dejan como nuevo o lo quitan. Las dos últimas piden confirmación,
  dicen cuántas sesiones abiertas y rutinas tiene, y no se pueden hacer mientras una sesión trabaja
  en él. La carpeta va a la papelera de Battuta y «Deshacer» la recupera; las rutinas no se borran,
  pero fallan hasta que les cambies el proyecto. Si ya hay una carpeta `demo-project` que no es la
  de ejemplo, Battuta no la toca y te pide que la renombres o la borres. Solo manda a la papelera
  la carpeta que lleva dentro su fichero marca (`.battuta-demo`): si borras el demo a mano y haces
  otra carpeta con ese nombre, no se toca.
- **«Prueba esto»:** en la página del proyecto demo, encima de sus sesiones, seis cosas para
  probar: hacer el acta de la reunión, contestar al cliente, ver qué vence pronto, comparar las dos
  versiones del contrato, resumir las ventas del año y pasar las facturas a un Excel. Las de comparar
  y las facturas dejan el mensaje escrito en la caja de nueva sesión; las demás abren su receta con el fichero ya puesto (la de contestar, con sus
  campos rellenos, que puedes cambiar). Nada se envía hasta que pulsas «Lanzar» o
  envías el mensaje, con el asistente que tengas listo, y cada una deja un documento en Entregables.
  Con Recetas apagado salen solo las de mensaje (comparar y las facturas). «Cerrar» la quita para ti; vuelve con «Dejar
  como nuevo». Un demo creado antes de esta versión conserva sus nombres en inglés y también tiene
  la tarjeta.
- **Skills** (antes, Biblioteca): tus skills, agentes y órdenes, en formatos abiertos. Se exportan e
  importan en zip y las sesiones reciben un paquete con lo que les toca. «✦ Nueva skill» abre el
  lienzo vacío con el chat al lado, para pedírsela a una sesión con tus palabras (puedes adjuntar un
  ejemplo para que lo imite); «Crear una skill a mano», en el «···», la escribe a mano. Dentro de un
  proyecto no salen ni una ni otra, porque guardan en «Tuyas». Las recetas incluidas en Battuta no se
  repiten aquí: están en Recetas, como dice la ⓘ de «Tuyas», y si las buscas aquí te lo recuerda con
  un enlace.

## Para programar

- **Terminal:** una terminal en cada proyecto y sesión, y la de Estado.
- **Control de versiones:** estado, ramas, commit, clonar e iniciar git. Al guardar cambios, git
  ejecuta programas que puede traer el propio repositorio, así que Battuta no hace commits ni cambia
  de rama en un repositorio hasta que confías en él: el panel lo dice, con lo que trae plegado y el
  botón «Confiar en este repositorio». Traer, actualizar y subir sí funcionan sin confianza, sin
  ejecutar nada del repositorio. Los que Battuta crea («Iniciar git») o clona, y los de carpetas cuyos
  ajustes ya confiaste (cuando la carpeta es la raíz del repositorio), ya cuentan como confiados; los demás que ya tenías preguntan una vez, aunque no
  traigan nada a la vista: git tiene más formas de ejecutar algo de las que Battuta puede ver. Si lo
  que trae el repositorio cambia (un hook nuevo), vuelve a preguntar. Lo que una sesión hace por su
  cuenta (sus propios commits) no pasa por esta confianza, sino por la de los ajustes del proyecto. Los
  repositorios confiados salen en Ajustes › Permisos › Proyectos de confianza, aparte de las carpetas, cada uno
  con su «Volver a preguntar».
- **Subir una rama nueva:** si la rama aún no está en el remoto, «Subir» la crea allí con su nombre
  (en `origin`, o en el único remoto que haya) y la deja enlazada; el resumen dice «rama sin subir».
  Nunca fuerza: si allí ya hay una rama con ese nombre y otros cambios, git la deja como está y lo dice.
- **Las comprobaciones antes de subir:** en un repositorio de confianza, «Subir» ejecuta su hook
  `pre-push`, como git (por ejemplo, unas pruebas que tienen que pasar). Si tarda, el panel dice
  «Subiendo…» mientras corre y avisa al acabar; si la comprobación falla, no se sube nada y se dice lo
  que contestó.
- **Si subir o actualizar falla:** Battuta dice por qué con palabras sencillas (alguien subió antes,
  los dos tenéis commits distintos, cambios sin guardar, sin acceso, sin conexión). Si hay que juntar
  cambios, ofrece pedírselo a la sesión, que lo hace con un merge y sin forzar nada.
- **Autor de los commits:** el nombre y el email de git (`git config --global user.name` y
  `user.email`, o los del propio repositorio; en un servidor, Ajustes › Servidor). Sin él, ni Battuta ni
  sus sesiones hacen commits: git no firma con un nombre sacado de tu equipo (que acabaría en GitHub).
  El panel lo dice y Estado lo marca. Con `gh` con sesión, «Usar mi cuenta de GitHub» propone tu
  usuario de GitHub y la dirección privada que te da GitHub (`número+usuario@users.noreply.github.com`),
  para no publicar tu email; puedes cambiarlos antes de guardarlos. Con varias personas, cada una
  puede poner sus credenciales, su firma y su ssh en `gitconfig`, dentro de su carpeta de datos; en
  un servidor lo escribe quien administra o una capa externa; editarlo en la página está
  pendiente. Ese fichero se lee al usarlo; sus sesiones, su terminal, los scripts de
  rutinas, Versiones y «Clonar» usan lo suyo. Sin él no usan las credenciales ni la firma del
  administrador, y «Clonar» solo ofrece una URL pública. `gh` usa la carpeta `gh` de la persona:
  para abrir un PR o usar su cuenta, entra con `gh auth login` en su terminal; si no, no usa la del
  administrador. En un servidor, para que «Subir» tenga credenciales, entra en la terminal de Estado
  con `gh auth login` y `gh auth setup-git`, o pon una llave SSH en el volumen.
- **Worktrees:** una sesión o rutina en su propio worktree, con «Juntar con main», subir, aparcar y
  la limpieza diaria. Al lanzar una sesión eliges dónde trabaja: en main, en un worktree que ya existe
  o en uno nuevo, con Claude Code o con OpenCode por igual. El worktree nuevo lo crea Battuta antes de
  arrancar la sesión, en la carpeta `.battuta-worktrees` del repositorio y en una rama
  `battuta/<nombre>`, a partir de la rama por defecto del remoto (sin traer nada nuevo de él); git no
  la ve como un cambio de tu proyecto. Los worktrees que ya tenías en `.claude/worktrees` siguen
  ahí, y se eligen y se limpian igual. Si tu proyecto usa npm y el `package-lock.json` es el mismo,
  el worktree nuevo trae ya sus `node_modules` clonados de la carpeta principal (casi no ocupan
  disco); donde el disco no sabe clonar (Windows, por ejemplo), se instalan como siempre. Crear un worktree (el de una sesión o el de una rutina),
  «Juntar con main» y quitar un worktree en la limpieza solo se hacen en repositorios en los que
  confías: si aún no confías en uno, la caja te lo dice y te lleva al panel Git para hacerlo. Una rutina que corre en un worktree de un
  repositorio sin tu confianza sale en Te toca antes de su hora, con el botón para confiar; si llega
  su hora sin él, no empieza y dice por qué. La limpieza solo recoge los worktrees de Battuta: los
  que crea, aquellos en los que trabaja una de sus sesiones y los que una sesión crea a mitad de
  camino en esas dos carpetas. Nunca borra uno con otro repositorio o worktree dentro (las pruebas
  suelen dejarlos en `.battuta-tmp`): lo deja como dudoso y dice por qué. Al quitar uno, sus ficheros
  ignorados (un `.env`, notas) quedan 7 días en la papelera, salvo su `.battuta-tmp`, que se va con
  él; si pasan de 500 MB, no lo quita. Un worktree cuenta como juntado también cuando su cambio entró
  en main con squash (un solo commit, como hace GitHub), aunque main cambiara después las mismas
  líneas; al quitarlo, su rama se queda. Al cerrar una sesión, su worktree limpio y juntado va 7 días a
  la papelera de worktrees; uno en el que no se hizo nada (sin commits ni stash, como el de una
  charla) se quita en ese momento, porque no hay nada que deshacer, salvo que la sesión dejara ficheros
  en su `.battuta-tmp` (un informe, un borrador): entonces también pasa 7 días en la papelera. Una instalación nueva limpia en
  modo real; si la tuya estaba en prueba, Estado te ofrece el cambio una vez.

## Ajustes y Estado

- **El menú:** a la izquierda, pocas entradas, cada una con todo lo suyo en una página: **Asistente**
  (Claude Code y OpenCode, la cuenta o la clave, con qué modelo trabajan las sesiones y los
  proveedores), **Correo** (cuentas, avisos, firma y la IA del correo), **Conectores** (los tuyos y el
  catálogo), **General** (idioma, tema, estilo, avisos y herramientas de desarrollo sí o no),
  **Permisos** (cómo empiezan las sesiones, lo que permitiste siempre y los proyectos de confianza),
  **Datos** (copia de seguridad y papelera), **Servidor** (solo en un servidor), **Avanzado** y
  **Acerca de** (con Primeros pasos y Proyecto de ejemplo); al final, Estado. Ajustes se abre en
  Asistente. Correo y Conectores salen si su módulo está encendido. En el móvil, un selector elige la
  entrada.
- **Avanzado:** todo lo demás, por temas —General y módulos, Asistente, Correo, Conectores y red,
  Permisos, Datos—, cada cosa en su página y tan editable como siempre: Módulos y aplicaciones,
  Atajos, Niveles, Sesiones coordinadoras, las reglas, etiquetas, filtros y topes del correo, Red,
  Historial, Limpieza, Trazas y otras. Al pie de cada entrada hay un enlace a lo avanzado de su tema.
  La dirección de cada sección no cambia.
- **Buscar una opción:** arriba del menú de Ajustes (en el móvil, bajo el selector) y en Avanzado.
  Escribe palabras normales —«modo oscuro», «cuenta de correo», «actualizar aplicación»—: encuentra
  cualquier opción, esté donde esté, y te lleva a ella. Escape borra lo escrito.
- **Modelos, proveedores y permisos:** modelos con su proveedor, esfuerzo, valores por defecto y los
  cinco modos de permisos; los Favoritos (los que marcas con ★) y el tamaño de las conversaciones están en
  Avanzado › Favoritos y conversaciones largas. Allí, **Resumir la
  conversación al llegar a…** elige, por persona, hasta dónde llega una sesión antes de resumirse: Sin límite (de serie), 128K, 256K o 500K. Al acabar un
  turno que fue bien, si el contexto llega al 80 % de ese tamaño (500K → 400K), Battuta pide a la
  sesión que resuma la conversación antes de seguir; lo que llegue mientras tanto espera y sale
  después, en orden. Ahorra tokens en cada «sigue», y lo más antiguo se recuerda peor. Vale para
  todas las sesiones por igual (coordinadoras, ayudantes y rutinas) y solo para los asistentes que miden
  el contexto y saben resumirlo: si uno encendido no lo hace, el ajuste lo dice debajo. En el chat el
  resumen se ve solo como el aviso «Battuta resumió la conversación al llegar al 80 % del tamaño
  máximo (tenía N tokens)» cuando lo pide Battuta; si lo hace el asistente por su cuenta, «La
  conversación se resumió sola al llegar al tamaño máximo (tenía N tokens)», y si no consta quién lo
  pidió, «Conversación resumida para seguir (tenía N tokens)». No salen ni la orden ni el texto del
  resumen. Si tras resumir la conversación sigue en el 80 % o más, el chat lo
  dice y no se vuelve a resumir hasta el siguiente mensaje. Un modelo que no da la medida lo dice una
  vez en el chat («No se puede medir el contexto de esta sesión…») y esa vez no se resume; si el
  resumen falla, el chat lo dice («No se pudo resumir la conversación; sigue como estaba») y no se
  reintenta.
- **Confiar en lo que hago en mi ordenador** (Ajustes › Avanzado › Permisos con menos preguntas): si te pasas más tiempo aceptando
  permisos que trabajando, enciéndelo. Battuta deja de preguntarte por lo que se queda en tu
  ordenador: una sesión lee, escribe y ejecuta en su carpeta sin tarjeta (con Claude Code y con
  OpenCode igual), un panel lee sus fuentes nuevas (programas del proyecto, conectores, webs que solo
  lee), un flujo corre sus pasos de código, una rutina automática corre aunque su código haya
cambiado (o la hayas movido de proyecto; su registro lo dice en la primera línea) y una herramienta de
conector que solo lee no pregunta (si lo sabes tú porque la marcaste y la pones en «Preguntar», sí
  pregunta).
  Antes de encenderlo, lo que no es: no es una caja cerrada. Battuta lee las órdenes, no lo que hace
  un programa por dentro, así que lo que la sesión escribe y ejecuta (un script, `python -c`,
  `node -e`) puede leer y enviar todo lo que puedes tú sin preguntar, y una lectura de la web puede
  llevar datos en su dirección; si eso te preocupa, déjalo apagado. Lo que sí te sigue preguntando
  siempre: leer con un programa de leer archivos fuera de la carpeta de la sesión, o nombrar las
  carpetas de tus claves y de Battuta; escribir los ajustes de un asistente, la carpeta de git o un
  `.env`; descomprimir un archivo o aplicar un parche; borrar fuera de la papelera o de la carpeta de
  la sesión; enviar un correo o un mensaje; publicar (un `git push` que no sea la rama actual a su
  propio remoto: a la rama principal, forzado, etiquetas, otro sitio, o desde un repositorio clonado
  dentro de la carpeta; unir un PR, una versión); mandar datos a la web; guardar una clave o dársela
  a un programa nuevo; y las herramientas de conector que escriben o envían. Una carpeta de trabajo
  con varios repositorios dentro pregunta al subir. Al encenderlo te lo dice y lo confirmas una vez.
  Un caso sin web sigue sin web, y los frenos y topes no cambian. Lo que pasa sin preguntar queda en
  la Actividad de la sesión («Aprobado por confiar en tu ordenador», agrupado). Es tuyo: con varias
  personas, cada una tiene el suyo, y viene apagado. Una sesión abierta en tu carpeta personal, en
  Documentos, Escritorio o Descargas, o en una carpeta del sistema, no cuenta como «su carpeta»: ahí
  lo pregunta todo.
- **Niveles:** una pestaña por asistente con Rápido, Normal, Avanzado y Superior; cada uno con su
  modelo, esfuerzo, permisos opcionales, coste, nombre y frase editables, y reservas en orden (un
  modelo o el nivel que haga de reserva); los permisos y las reservas van plegados en «Reservas y
  permisos», abierto si el nivel tiene su propio modo de permisos. Debajo, la tabla de qué nivel usa cada tipo y la de familias
  para sugerir modelos. Ningún tipo usa Superior de serie; si lo pones, la tarjeta lo avisa. Una
  instalación anterior los lee como vacíos y sigue con Normal desde el defecto por asistente.
- **Estado** responde a si Battuta funciona: arriba, «Por resolver», lo que falla con su botón,
  que es lo que cuenta el número de avisos junto con los proveedores que usas y no responden; después,
  «Recomendado», si nunca has hecho una copia de seguridad (no cuenta como aviso); «Ten en cuenta», lo que va bien pero
  toca tu dinero, tus permisos o tus datos (como una clave de API, que se cobra por mensaje); luego, «Opcional», lo que puedes encender; y lo que va
  bien, plegado en «En orden». «Tus proyectos» va plegado: es la misma lista que Proyectos. Las versiones de Node, Claude Code y git, la clave
  maestra y la carpeta de datos van plegadas en «Detalles técnicos», salvo que avisen de algo (las
  claves solo de variables de entorno, `BATTUTA_SECRETS=env`, se quedan a la vista). Un aviso de las
  claves dice qué pasa y qué hacer, sin nombres de variables; la variable o el fichero van en
  «Detalles técnicos». Igual en los errores de otras pantallas (Correo, Copia de seguridad, Trazas,
  Recetas, Conectores, el fallo de un paso de un flujo): la frase llana y, plegado debajo, «Detalle
  técnico» con el fichero, la variable o el texto del programa. Si la última clasificación del correo
  falló, Ajustes › Correo dice por qué y qué hacer (subir el «Presupuesto diario», en Avanzado, o elegir otro
  «Modelo»), con el código del servidor plegado. El Python de las
  rutinas va plegado bajo su nombre cuando está listo; si falta, falló o se descarga, o si sus pasos
  no quedan del todo encerrados, se ve abierto, con «Descargar ahora» o el aviso del encierro.
- **Asistente:** primero los asistentes, los encendidos delante y cada grupo por
  nombre. Cada uno encendido tiene su tarjeta con su estado en palabras («Listo», «Falta algo»,
  «Descargando…»), su interruptor, cómo entra y qué modelos usa; uno apagado es una sola línea con
  «Encender». Después, los proveedores, cada uno con los asistentes a los que sirve (atenuado y dicho
  si todos están apagados), y los que se pueden añadir. La tarjeta de Claude Code dice en «Cómo entra»
  si usa la clave de API o la cuenta de Claude. «Otro compatible con Claude» y, con OpenCode encendido,
  «Otro compatible con OpenAI» están en Avanzado › Dirección y modelos de los proveedores, con la
  dirección, los modelos a mano y el «Modelo rápido» de cada proveedor. Si cambias la dirección a otro
  servidor, la clave guardada se borra al guardar, para no enviarla allí: te lo dice antes y te pide la
  nueva. «Otro compatible con OpenAI» añade un servicio que habla la API de OpenAI (LM Studio, vLLM, llama.cpp o cualquier otro):
  nombre, dirección base —normalmente acabada en `/v1`; si no lleva ruta se añade— y clave opcional.
  Los modelos se leen de `/models` o se escriben a mano, y solo sirve a OpenCode.
- **Conectores:** en Ajustes › Conectores, el catálogo está en la misma pantalla. Es una cuadrícula
  con buscador y grupos. Cada tarjeta dice qué hace y cómo se entra: con tu cuenta (Notion, Linear,
  Atlassian, Sentry, Stripe, TelemetryDeck, Vercel, Intercom de EE. UU. o de la UE, Zapier, Cloudflare), con una
  clave (GitHub, Brave Search) o sin nada (Hugging Face, Archivos). Uno con cuenta se añade con un clic
  y abre su detalle con «Entrar»; uno con clave la pide en su tarjeta. También se pueden traer los de
  Claude Code y OpenCode. Cada uno enseña su estado, su cuenta, sus claves (nunca el valor), sus herramientas y
  permisos, dónde está encendido y, si es local, «Encerrada» y lo que cubre este sistema. La fila de
  una herramienta dice si algún proyecto la tiene permitida siempre («Preguntar · permitido siempre en
  Ventas») y la quita allí mismo, con «Deshacer»; Ajustes › Permisos las nombra en palabras (el
  conector y lo que hace la herramienta). Si un conector no dice que una herramienta solo lee,
  Battuta pregunta en cada uso; si tú sabes que no cambia nada, **Marcar como solo lectura** en su fila
  (o «Marcar las N…» para todas) hace que deje de preguntar y que tus paneles puedan leer de ella. Solo
  puedes ponerla tú, nunca una sesión. Battuta no puede comprobarlo: una mal marcada escribiría sin
  preguntar, así que las que su conector dice que escriben no se pueden marcar. Si pones una marcada en
  «Preguntar» o en «No», eso gana siempre. Si el conector cambia la herramienta, la marca deja de
  valer y vuelve a preguntar; al marcarla otra vez, Battuta te dice que ha cambiado. Lo que
  necesita algo de ti va primero, dicho en palabras y con su salida: «Necesita que entres» con
  «Entrar», «Falta la clave» con «Poner la clave», «No responde» o «Falta su programa» con
  «Reintentar»; el texto técnico del error queda plegado en «Detalle técnico». Un servicio traído de otro
  asistente que pide tu cuenta lo detecta Battuta sola (al traerlo, al verlo en la lista o al usarlo) y
  te ofrece «Entrar». A uno añadido por dirección le eliges cómo se entra: con una cuenta, con una
  clave (pegada, se guarda sin enseñarse, con su cabecera y su prefijo) o sin nada; si no lo eliges,
  Battuta lo averigua. El nombre es libre y debajo dice cómo se llamarán sus herramientas; la cabecera
  y el prefijo de la clave se pueden cambiar después, pegando la clave otra vez y sin perder los
  permisos. «Editar»
  cambia su nombre en pantalla y, con las herramientas de desarrollo, su dirección o su orden; cambiar
  lo que arranca vuelve a pedir sus permisos. **Quitar conector** dice lo que se pierde —la clave, que
  no se puede recuperar; sus permisos y sus reglas; sus proyectos—, ofrece «Apagar en todos los
  proyectos» (no borra nada) y se deshace unos segundos: vuelven su definición, sus permisos, sus
  proyectos y sus reglas, no la clave. En la página de cada proyecto, su interruptor decide si
  se ofrece en esa carpeta; si una sesión necesita uno apagado, te dice que lo tienes y dónde encenderlo. Sin las herramientas de desarrollo no hay órdenes ni direcciones; entrar
  con la cuenta y poner una clave son para todos. Apagar el módulo quita la pantalla y las
  herramientas de las sesiones; lo guardado se queda.
- **Dónde se guardan las claves:** en el llavero de macOS, cifradas con la protección de datos de
  Windows (DPAPI) en `secrets.dpapi` de la carpeta de Battuta, o en Secret Service en Linux. En un
  Linux sin Secret Service (sin `secret-tool`, sin sesión de escritorio), cifradas en el fichero de
  Battuta, como en un servidor (ver «Las claves en el servidor»). Ahí la clave maestra está en la misma
  carpeta y las sesiones corren con tu usuario: protege menos que un llavero, que pide desbloquearse.
  Si el llavero de Linux está bloqueado, Battuta pide desbloquearlo y no guarda la clave en otro
  sitio. Estado › Claves guardadas dice cuál se usa.
- **Proveedores en Estado:** cada proveedor dice si funciona, si la clave no vale o si no contesta,
  con el motivo y un botón a su ajuste. «Comprobar» lo repite. No gasta saldo: si un
  proveedor no ofrece una forma gratuita de probar la clave, sale «Responde» y la clave se prueba
  al usarla.
- **Python de las rutinas en Estado:** con Rutinas encendido, Estado dice si el Python que trae
  Battuta para los pasos de código de las rutinas está «listo», se está descargando o por qué no está
  disponible (sin conexión, lo que llegó no era el paquete fijado, sin sitio en el disco, su carpeta
  no es solo del usuario de Battuta o el volumen no deja ejecutar programas). Se descarga una vez para
  todo el equipo (unos 25 MB, unos 100 MB ya sacado) la primera vez que una rutina lo necesita, o
  antes con «Descargar ahora». No usa el Python del sistema ni instala nada en él. Con Rutinas
  apagado no se descarga. Debajo dice si en este equipo los pasos de código van
  encerrados (solo ven sus ficheros y no tienen internet, salvo los que la tarjeta dice que salen; en Linux con bubblewrap), encerrados en
  parte (en macOS: además pueden leer los ajustes de otros programas tuyos, donde puede haber claves,
  y crear una rutina con ellos pide una casilla) o si no
  se pueden encerrar: entonces corren con el usuario de la persona, sin sus claves y con un tiempo
  máximo, y una rutina con pasos de código solo se crea marcando «Entiendo que en este equipo los pasos
  de código corren con mi usuario». En Linux sin bubblewrap, añade que instalarlo los encierra.
- **OpenCode (en pruebas):** en Ajustes › Asistente, apagado al empezar. Al
  encenderlo se pregunta antes, una sola vez (qué es, cuánto se descarga, adónde va lo que se
  escribe y que sale de tu equipo, por si trabajas con datos de otras personas), y se descarga su programa: queda encendido cuando está comprobado. Si
  la descarga falla, lo dice y ofrece «Reintentar»; se puede apagar mientras descarga. Al apagarlo,
  las sesiones de OpenCode que trabajan terminan lo que hacen y las demás quedan paradas; nada pasa a
  Claude Code ni se borra. En un servidor, solo si quien lo administra lo permite
  (`BATTUTA_OPENCODE=allow`). Sus proveedores se añaden en Ajustes › Asistente como
  los demás, pegando la clave a mano; cada uno dice a qué asistente sirve (OpenRouter, DeepSeek,
  Kimi, Z.ai y Ollama Cloud sirven a los dos con la misma clave). OpenCode Go, la suscripción de
  OpenCode, es solo suyo: se añade con la clave que da su consola y sus modelos son `opencode-go/…`.
  Cada sesión de OpenCode recibe solo la clave del proveedor que usa. Sus modelos gratuitos van
  apagados: al encenderlos se avisa
  de que lo que escribes y los ficheros que lee la sesión salen a proveedores externos y de que no son
  para documentos con datos de otras personas, en una sola pregunta y con la política de cada modelo.
  «Probar sin cuenta ni clave» hace la misma pregunta. En un servidor solo se pueden encender si quien lo administra
  pone `BATTUTA_OPENCODE_FREE_MODELS=allow`, y entonces cada persona para sí. Con ellos encendidos,
  «Nueva sesión» ofrece «Un modelo gratis de OpenCode» (lo elige OpenCode) y sus nombres, con la
  fecha de la lista que dio OpenCode la última vez; si uno ya no existe, la sesión no arranca y lo
  dice. Con OpenCode encendido, la caja de nueva sesión deja elegir OpenCode: sus modelos son los de
  sus proveedores, y trabaja en la carpeta del proyecto o en una rama de trabajo que ya exista (no
  crea ramas de trabajo ni usa ultracode). Si al empezar una sesión faltara su programa, Battuta lo
  descarga y lo comprueba (Estado dice cómo va y tiene «Descargar ahora»). Cada persona puede tener
  10 sesiones de OpenCode en marcha a la vez y el servidor 12, contando las de todas las personas. Cada
  una ocupa unos 700 MB de memoria, por eso hay un tope. Una sesión de OpenCode que lleva 5 minutos sin
  trabajar se duerme y suelta su hueco: su chat se sigue viendo y vuelve al escribirle. Si llegas a tu
  tope, Battuta duerme la tuya que lleva más tiempo sin usarse y lo dice en el chat; si todas trabajan
  o te esperan, la nueva espera su hueco, el chat lo dice («Esperando hueco desde las …») y arriba
  salen enlaces a las que lo ocupan. Entra por orden de llegada. «Automatizar» y «Convertir en receta» funcionan igual que con Claude Code. Remote
  Control, «Seguir en el terminal» y los límites del plan son de Claude Code: «Abrir en la app de
  Claude» no sale en una sesión de OpenCode, y «Seguir en el terminal» sale desactivado, porque en
  la terminal OpenCode no podría limitar lo que lee a la carpeta de la sesión, como hace dentro de
  Battuta. Battuta guarda el chat de cada sesión de OpenCode en su carpeta de datos, así que una
  sesión dormida lo enseña sin retomarla; una de antes de que lo guardara lo dice, y se verá al
  retomarla si OpenCode conserva su copia. OpenCode trabaja aislado: no lee su configuración del
  proyecto ni la de la persona, no carga plugins, no busca en la web y pregunta antes de cada cambio
  y cada orden; el `AGENTS.md` del proyecto se lo pasa Battuta (`CLAUDE.md` no lo lee). Sus órdenes
  ven la carpeta personal de siempre, pero no la configuración que otras herramientas guardan en
  `~/.config` (por ejemplo, la sesión de `gh`). Como con Claude Code y su clave, la clave del
  proveedor va en el entorno del proceso de OpenCode: una orden que la persona aprueba puede leerla.
- **Módulos:** el catálogo por categorías, el punto de partida (con o sin herramientas de desarrollo)
  y un interruptor por pieza. Núcleo va siempre encendido. Debajo, **Aplicaciones**: las de fuera
  que tiene esta instalación, cada una con su interruptor.
  **Instalar una aplicación** (solo donde Battuta no tiene una extensión de varias personas): «Instalar
  aplicación» avisa primero de que instalarla es confiar en su código, que corre dentro de Battuta
  con tus permisos; luego eliges, en las carpetas del equipo donde corre Battuta (o pegando su ruta),
  la carpeta de la aplicación, la que tiene `battuta-app.json`. Battuta la lee como al arrancar y,
  si algo no vale (no hay `battuta-app.json`, es para un Battuta más nuevo, ya está instalada, tiene un
  enlace que sale de su carpeta…), lo dice ahí mismo. Si vale, guarda una copia en su propia carpeta
  de aplicaciones, junto a la de datos (`~/.battuta-apps`), fuera de tus proyectos y prohibida para
  las sesiones como toda carpeta de aplicación; tu carpeta se queda donde está. Cada copia dice de
  dónde vino y cuándo, con **Actualizar desde su carpeta** (la copia otra vez, leída antes; si su
  carpeta ya no está, lo dice) y **Desinstalar** (borra la copia; sus proyectos y sus datos se
  quedan, cerrados, hasta que la instales otra vez). Lo que cambia se aplica al reiniciar Battuta:
  la línea de arriba lo ofrece con el reinicio de siempre (espera a que Battuta esté libre, o
  «Reiniciar ya»). Una aplicación que trae pantallas solo se instala en un Battuta que corre desde
  su código, que reconstruye su página al arrancar; la app de escritorio y el contenedor lo dicen al
  intentarlo. Las de `BATTUTA_APP_PATHS` salen como tales, sin esos botones: se cambian allí.
- **Red:** dos interruptores, apagados de serie. **Los conectores pueden llegar a la red privada**
  (un servidor MCP propio en tu red interna) y **Los flujos pueden llegar a la red privada** (un paso
  de código con internet llega a los servidores de tu red interna, y el índice de librerías de un
  flujo puede estar en ella; la tarjeta del flujo lo avisa y enseña la dirección del índice). Donde
  Battuta no puede encerrar los pasos de código (Windows, un contenedor), corren sueltos y llegan a
  todo: ahí el ajuste no se hace cumplir para ellos.
  Encendidos o apagados, Battuta nunca abre este equipo ni la dirección de metadatos de una nube.
  Solo los cambia quien administra Battuta; con varias personas, los demás los ven como están.
- **Primeros pasos** (en Acerca de): la guía de lo básico, con lo que ya tienes hecho y el botón para
  mostrarlos o quitarlos de Te toca.
- **Proyecto de ejemplo** (en Acerca de): crear, abrir, dejar como nuevo o quitar el proyecto demo,
  con cualquier módulo encendido.
- **Uso:** coste y límites del plan, con los tokens y su gráfico por día plegados en «Detalles de
  tokens». Con sesiones de más de un asistente (Claude Code y
  OpenCode) salen el selector de asistente y la lista «Por asistente»; el de proveedor ofrece los del
  asistente elegido, y los dos quedan en la dirección, como el proyecto. Lo que no se sabe se dice: un
  turno sin precio conocido no suma 0 $ (el total dice «+ N turnos sin precio conocido», o «sin precio
  conocido» si ninguno lo tiene) y uno cuyo
  asistente no informó de tokens sale con «—». OpenCode da el coste con su lista de precios: sus
  modelos gratis cuestan 0 $, y un 0 de otro proveedor que no sea local es «sin precio conocido». Los
  límites del plan, las sesiones de fuera de Battuta y los subagentes son de Claude Code: llevan su
  nombre y no salen al elegir otro asistente u otro proveedor que la cuenta de Claude. Con un solo
  asistente no aparece nada nuevo. El turno de resumen que hace Battuta con «Resumir la conversación
  al llegar a…» cuenta aquí como cualquier otro, con sus tokens y su coste.
- **Copia de seguridad:** una copia cifrada de tus datos de Battuta: proyectos, sesiones y sus
  conversaciones (también las de Claude Code y OpenCode), rutinas, Historial, Entregables y
  Skills. No lleva tus proyectos, que ya tienen su sitio, ni las claves de acceso.
  - **La primera vez eliges la carpeta.** Battuta propone las de Dropbox, Google Drive, iCloud u OneDrive que
    encuentra, sin escribir nada en ellas; vale cualquier otra. La que eliges se prueba en ese momento. También puedes guardarlas en la carpeta de datos,
    pero entonces un disco que falla se lleva los datos y sus copias a la vez.
  - **Pon una contraseña** de al menos 10 caracteres (una frase vale). Sin ella nadie puede abrir
    las copias, ni tú ni Battuta: apúntala en un sitio seguro.
  - **La copia diaria** va a la hora que elijas (las 3:00 si no la cambias), o al arrancar si la
    última tiene más de un día. Si hay una sesión trabajando, espera a que termine. «Hacer copia
    ahora» la hace en el momento.
  - **Se guardan** la última de cada uno de los 7 últimos días y la primera de cada una de las 4
    últimas semanas, así que nunca hay más de 11. Ajustes dice cuánto ocupó la última y cuánto cada
    parte; el Historial suele ser lo más grande. Si una copia pasa de 2 GB, Ajustes avisa para que
    compruebes el sitio de tu nube.
  - **En un servidor** las copias van a tu carpeta del volumen y se descargan desde Ajustes con
    «Descargar copia». Con `BATTUTA_SECRETS=env`, la contraseña se da con
    `BATTUTA_SECRET_BACKUP_PASSWORD`.
  - **Restaurar una copia:** elige una de la lista (o, en el escritorio, búscala en otra carpeta),
    escribe su contraseña y pulsa «Comprobar copia». Battuta la comprueba entera y te dice qué trae
    y qué hay ahora, sin cambiar nada. Con «Restaurar y reiniciar», Battuta se reinicia y la
    aplica: lo que había queda 7 días en la papelera, y las claves de acceso y los programas no se
    tocan.
  - **Las claves guardadas no van en la copia:** las de los proveedores, el correo, los conectores y las
    páginas, y la contraseña de las copias. En una Battuta nueva hay que escribirlas otra vez y volver a
    entrar en las cuentas de correo y de conectores que lo pidan. En un Mac están en el llavero del
    sistema. En un servidor, quien lo administra puede copiar el volumen entero, el disco donde Battuta
    guarda todos sus datos: esa copia sí las lleva ([qué copiar](#qué-hay-en-el-volumen-y-qué-copiar)).
  - **Si restauras en la misma Battuta,** las claves que ya tiene siguen guardadas, pero cada una se usa
    solo en el sitio donde se usaba justo antes. Si la copia trae una conexión que apunta a otro
    sitio (otra dirección de un proveedor, otro servidor o usuario de correo, otra dirección u orden de
    un conector, otro programa de una página), esa conexión se queda sin clave y Battuta no la manda a
    ninguna parte. Lo mismo si la conexión no estaba en esta Battuta. El resumen, antes de confirmar,
    y el aviso del final dicen cuáles son y por qué.
  - **Para volver a usarlas,** escribe la clave donde la pusiste: la de un proveedor, en Ajustes ›
    Asistente; la de una cuenta de correo, al editar la cuenta; la de un conector, en su ficha de
    Ajustes; las cabeceras de Trazas, en Ajustes › Avanzado › Trazas. La de una página se escribe
    en la tarjeta que sale cuando una sesión la actualiza. Las claves que da una variable
    `BATTUTA_SECRET_*` no son guardadas: las pone quien administra la máquina, y se siguen usando
    también después de restaurar.
  - **Las conversaciones de Claude Code** se recuperan solo si no están ya y su proyecto sigue en el
    mismo sitio. Una copia de una versión más nueva de Battuta no se puede restaurar hasta
    actualizar.
- **Trazas** (Ajustes › Avanzado › Trazas): Battuta puede enviar cada turno de sus sesiones como una traza de
  OpenTelemetry, con los nombres de las convenciones GenAI, a una herramienta para mirarlas, como
  MLflow o Langfuse. Cada turno es un `invoke_agent` con una llamada `chat` por cada respuesta del
  modelo y una `execute_tool` por cada herramienta, con el modelo, los tokens, el coste que calcula
  Battuta, los tiempos, la sesión y los errores. Vale para todas las sesiones (las tuyas, las de
  rutinas, las de tareas y las de una coordinación) y es igual con Claude Code que con OpenCode. Está
  apagado de serie y solo va a la dirección que pongas; nunca a nadie más. Una coordinación se ve como una
  sola sesión, con un turno por cada sesión y cada ayudante enlazada con el turno que la creó; una
  rutina, como un árbol con la ejecución y su turno dentro; y el rato que una sesión espera un sí
  (de la persona o de su coordinadora) va aparte, como espera.
  - **Dirección:** la de OTLP/HTTP para trazas, https o http solo a este equipo. Para un MLflow en
    tu equipo: `http://127.0.0.1:5077/v1/traces` y la cabecera `x-mlflow-experiment-id` con el
    número del experimento.
  - **Cabeceras:** opcionales (por ejemplo, la clave de la herramienta). Sus valores van al almacén
    de secretos; la página solo enseña sus últimos caracteres.
  - **Incluir el texto de los mensajes:** apagado de serie. Con él, la traza lleva lo que escribes y
    lo que responde el asistente, recortado; nunca lo que entra y sale de las herramientas. Ese
    texto sale hacia la dirección; con varias personas en el mismo Battuta, sale el de todas.
  - **Probar** envía una traza de prueba y dice si llegó. Debajo, cómo fue el último envío.
  - Lo cambia quien administra Battuta. Las trazas esperan unos segundos y salen juntas; si la
    herramienta no responde, esas trazas se pierden (son trazas, no datos), igual que las que
    esperan al reiniciar Battuta.
  - También salen las ejecuciones de un flujo (cada caso y cada paso, con el tiempo que esperó tu
    decisión aparte del de trabajo) y las preguntas cortas que Battuta hace al modelo fuera de una
    sesión (un correo, un paso de IA), con su gasto y su error, sin el texto de la pregunta ni de la
    respuesta.
- **Apariencia:** tema, idioma (el tuyo, también en un servidor con varias personas; se elige igual
  en la pantalla de la primera vez) y cómo instalar Battuta como aplicación.
- **Móvil:** abre la misma página en el móvil; «Abrir en el móvil» usa Remote Control.
- **Atajos:** J/K/A/D y 1–9 en Te toca; ⌘K para la paleta. ⌥J (Alt+J), desde cualquier pantalla,
  lleva a la siguiente sesión que te espera en el orden de Te toca; otra vez, a la siguiente, y si no
  hay ninguna lo dice, también cuando la única es la que tienes delante. Los de una letra se pueden
  apagar, por ejemplo si usas el control por voz; ⌥J no es de una letra.
- **Estado:** Node, Claude Code, git, `gh`, terminal y secretos, con un botón para arreglar
  lo que se pueda.

## Problemas habituales

- **«No hay token» o la página pide entrar otra vez:** abre con `npm run open`; el código de un solo uso caduca en un minuto.
- **El historial no guarda versiones:** necesita git. Estado y el propio historial dicen cómo
  conseguirlo.
- **No encuentra `claude`:** instálalo o indícalo con `BATTUTA_CLAUDE_PATH`.
- **Otra Battuta en marcha:** Estado dice si hay otras en el mismo equipo (la app y una copia del
  código, una versión anterior, la de otra cuenta) y dónde están las tuyas. Cada una ocupa memoria y
  su puerto: ciérrala desde donde la abriste si no la usas.
- **«Claude Code sin descargar» en un servidor:** el contenedor no llega a `registry.npmjs.org`, no le
  queda espacio en el volumen, o el volumen no deja a Battuta guardarlo como suyo o ejecutarlo
  (algunos discos de red fuerzan dueño y permisos; uno montado `noexec` no ejecuta). El registro de
  Battuta dice cuál. Battuta lo reintenta sola; «Comprobar» en Estado lo
  intenta ya. Detrás de un proxy, arranca con `HTTPS_PROXY` y `NODE_USE_ENV_PROXY=1`.
- **«Claude Code antiguo»:** tu `claude` es anterior a la versión mínima de Battuta. Actualízalo
  (`claude update`); mientras, Battuta usa la copia que trae el SDK. Si no hay copia o si fuerzas el
  tuyo con `BATTUTA_CLAUDE_PATH`, sus sesiones no arrancan hasta que lo actualices.
- **El puerto está ocupado:** cámbialo en Ajustes o arranca con otro puerto.
- **No hay terminal:** `npm install node-pty` en la carpeta de Battuta; si tu sistema no lo compila,
  la terminal queda apagada y lo dice.
- **No hay «gh»:** instálalo y entra con `gh auth login` para clonar desde tu lista de repos.
- **Una sesión no arranca:** mira Estado y «Te toca»; puede que su carpeta no exista, que tenga un
  proceso vivo en otro sitio o que el límite del plan haya llegado.
- **Un turno acaba con un aviso:** la frase dice la causa (por ejemplo, «OpenCode ha llegado a su
  límite de uso.» o «No pudo terminar.») y «Detalle» enseña el error tal como lo dio el
  asistente. «Se sustituyó por el mensaje siguiente» no es un error: escribiste antes de que
  acabara (o contestaste una pregunta escribiendo), y tu mensaje sale a continuación. «Reintentar»
  pide a la sesión que siga donde lo dejó (una sola vez, aunque pulses dos veces) o, si no llegó a
  arrancar, la arranca de nuevo.

## Dónde está todo

- **Tu carpeta de Claude Code** (`~/.claude`): Battuta la lee y solo escribe en ella cuando borras una
  sesión (a su papelera) o le cambias el nombre. Nunca abre `settings.json` ni `.credentials.json`.
- **La carpeta de Battuta** (`~/.battuta`, u otra si `BATTUTA_HOME` la cambia; Estado enseña la ruta): ajustes, índice de sesiones, cola, borradores, permisos,
  proyectos, rutinas, entregables, skills, uso, papelera y el token. Las claves que escribes en la página
  van al almacén de secretos del sistema; solo en Windows, sin almacén del sistema o en un contenedor
  se guardan aquí, cifradas.
- **La papelera** guarda 7 días lo que quitas; lo irreversible pide confirmación.
- **El Python de las rutinas** (`runtimes/python/`, en la carpeta de Battuta): una copia que solo
  usan los pasos de código de las rutinas con pasos. Sus ficheros no tienen permiso de escritura, para
  que nada los cambie; si borras a mano la carpeta de Battuta, `rm -rf` falla ahí: antes, `chmod -R
  u+w` sobre la carpeta (en Mac y Linux).
- **Las ejecuciones, las facturas y las decisiones de los flujos** van en el almacén de datos
  de Battuta (`store.sqlite`, en la carpeta de Battuta), que entra en la copia de seguridad.
