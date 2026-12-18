# Publicar una versión

Desde la primera versión firmada, cada versión publicada de Battuta es una etiqueta (`vX.Y.Z`) y
una versión publicada en GitHub con sus notas, el paquete de cada sistema y un manifiesto firmado.
Las versiones sin firma (v0.3.0 a v0.5.0) son la excepción (ver «Las versiones sin
firma (v0.3.0 a v0.5.0): código y contenedor, sin firma ni paquete»). Mientras no haya integración continua, todo se
hace a mano en un Mac.

**Publica siempre una persona, en su terminal.** Nunca una sesión de Claude Code ni otro agente: la
frase de la clave solo se lee de una terminal interactiva y sin eco, y los scripts se niegan sin
ella. Los scripts no crean etiquetas ni publican nada: dejan los ficheros y escriben la orden.

Una etiqueta publicada no se mueve ni se borra: las instalaciones y otras capas construidas sobre el
contrato de extensión fijan versiones por su etiqueta.

## Las versiones sin firma (v0.3.0 a v0.5.0): código y contenedor, sin firma ni paquete

La v0.5.0 es la primera versión del repositorio público, y la primera etiqueta que tiene; las anteriores se publicaron antes de abrirlo, y sus notas siguen en `docs/releases/`. La v0.3.1
trae lo que se arregló para Windows, pero no un paquete para Windows. La v0.4.0 trae «una casa por
cosa» (la Bandeja, Correo, Entregables y Proyecto), la v0.4.1, sus arreglos, y la v0.5.0, los paneles. Todas se publican **sin
firmar y sin paquetes**: solo el código fuente y el contenedor, que se construye desde él. No hay
app de Mac (aún sin número de versión) ni firma (llega con los instaladores, desde el CI).

1. **Antes,** lo de «Antes de publicar», más abajo: `main` en verde, `package.json` con la versión
   que se publica (de `0.3.0` a `0.5.0`) y las notas en `docs/releases/<versión>.es.md` y `.en.md`, que
   dicen al principio, en los dos idiomas, que esta versión no va firmada y no trae paquete.
2. **La etiqueta,** a mano, en `main` actualizado y limpio, con `npm run check` en verde (y el CI, cuando corre):
   `git tag vX.Y.Z && git push origin vX.Y.Z`, con la versión que se publica (de `v0.3.0` a `v0.5.0`).
3. **La versión en GitHub,** con las notas en inglés y, al final, el enlace a las de castellano en
   esa etiqueta (`docs/releases/<versión>.es.md`):

   ```sh
   gh release create vX.Y.Z --title "Battuta X.Y.Z" --notes-file docs/releases/<versión>.en.md
   ```

   Sin ficheros adjuntos: ni `release.json`, ni `.sig`, ni paquetes; GitHub añade solo el código
   fuente. No se usan `scripts/release.ts` ni las claves.
4. **El contenedor** no se publica como imagen: quien lo usa la construye desde la etiqueta o desde
   `main` con el `Dockerfile` (la guía, «En un servidor»), y se actualiza construyéndola otra vez.
5. **Comprobar desde fuera,** en una ventana privada y sin sesión: `git clone` del repositorio,
   `npm install`, `npm start`; el enlace «Código fuente» de Ajustes › Acerca de apunta al
   repositorio, y Ajustes dice que esta versión no busca versiones nuevas por sí sola.

`src/system/release-keys.ts` sigue vacío. Sin claves de confianza, Battuta no busca versiones nuevas
y lo dice en Ajustes; no hay error que ver. Una copia con git se actualiza con «Actualizar Battuta»
(sigue `main`), y un contenedor, construyendo la imagen otra vez.

**Copias de antes del repositorio público.** El repositorio público empieza sin historia: una copia
con git hecha antes no comparte ningún commit con él. Si su `origin` pasa a ser el público,
«Actualizar Battuta» se niega («main tiene commits que no están en el origen, y el origen otros») y
no toca nada. Se clona de nuevo desde el público y se conserva la carpeta de datos (`~/.battuta`, o
`BATTUTA_HOME`); un contenedor se construye desde ese clon nuevo con el mismo volumen. Ningún dato
cambia: solo de dónde se actualiza.

Lo que sigue (las claves, construir, firmar y publicar) vale desde la primera versión firmada.

## Las claves

Las versiones se firman con Ed25519. Hay dos claves de confianza, y sus claves públicas están en
`src/system/release-keys.ts`:

- **La activa**, que firma cada versión. Vive en la máquina donde se construye, en un fichero cifrado
  fuera del repositorio.
- **La de reserva**, que nunca entra en esa máquina. Se guarda cifrada fuera de ella, en dos sitios distintos. Solo sirve para firmar la versión que retira una clave activa perdida o
  comprometida.

Cada fichero de clave está cifrado con una frase larga (24 caracteres como mínimo): scrypt con
N=2^20 y r=8 (cerca de 1 GiB y unos 30 s cada vez) y AES-256-GCM. No se usa el PKCS8 cifrado de
Node, que deriva la clave con PBKDF2 y solo 2048 vueltas. La clave descifrada solo existe en
memoria mientras se firma; nunca se escribe en disco.

No se guarda en el llavero de macOS: mientras está desbloqueado, el llavero se la da sin preguntar a
cualquier proceso de esa cuenta, también a una sesión de un agente.

Crear y probar una clave:

```sh
node scripts/release-key.ts generate /ruta/fuera/del/repo/battuta-release-active.key
node scripts/release-key.ts test /ruta/fuera/del/repo/battuta-release-active.key
```

`generate` escribe la clave privada cifrada e imprime la línea de la clave pública para
`src/system/release-keys.ts`. `test` firma un manifiesto de prueba y lo verifica: la de reserva se
prueba así antes de guardarla.

**Cambiar de clave:** una versión firmada con una clave de confianza trae la lista nueva en
`release-keys.ts`. Una clave retirada sigue valiendo en las instalaciones que todavía no se han
actualizado. **Si se pierden las dos claves**, las instalaciones no pueden actualizarse solas: hay
que volver a instalar desde el instalador.

## Cuándo hay versión

Una versión 0.3.x sale cuando hay un lote que lo merece: por ejemplo, una por semana, o justo
después de un arreglo importante. No una por cada cambio: entre versiones, el código con git sigue
`main` (Ajustes ofrece «Actualizar» con cada commit nuevo de `main`).

## Antes de publicar

1. `main` en verde (`npm run check`) y la auditoría de seguridad hecha, si la versión cambia algo de
   la actualización.
2. `package.json` con la versión nueva (`npm version x.y.z --no-git-tag-version`), en un PR.
3. Las notas en `docs/releases/x.y.z.es.md` y `.en.md`, con sus tres apartados
   (`docs/releases/TEMPLATE.md`), en el mismo PR. **Se leen frase a frase contra el código** antes
   de publicar: cada cosa que dicen, comprobada en `main` (la pantalla, el texto, la opción); lo que
   el código no hace se quita o se corrige.
4. **Datos.** El `version` de un fichero de datos solo sube cuando la versión anterior ya lee el
   formato nuevo (un cambio en dos versiones); si no, el formato nuevo va en un fichero aparte. Se
   comprueba arrancando la versión anterior sobre una carpeta de datos escrita por la nueva. Lo que
   cambie se dice en «Datos».
   - **La v0.3.0 (la primera pública)** no sale sin el campo `assistant` de `sessions.json`, con
     lo desconocido apartado, ni sin las reglas de `permissions.json` separadas por asistente:
     OpenCode escribe `assistant: "opencode"` cuando la persona lo enciende en Ajustes.
5. **Contrato de extensión.** Cualquier cambio de `src/core/extension.ts` se dice en su apartado.
   - **La primera versión con un núcleo por persona** dice en «Contrato de extensión» que cada núcleo responde solo a
     su persona: con `auth.people`, toda ruta del núcleo con sesión, el flujo de eventos y la terminal
     dan 404 a otra persona o a una que `people` no reconoce (también la que entra con el código de
     `battuta open`), y que el contexto lleva `isolatesPeople: true`. La versión del contrato no sube.

## Construir, firmar y publicar

1. Con el PR junto, en `main` actualizado y limpio, crea la etiqueta a mano:
   `git tag vX.Y.Z && git push origin vX.Y.Z`.
2. Construye la app desde esa etiqueta. Su `packaged.json` lleva la versión, el commit de la
   etiqueta, `darwin`, `arm64` y `layout: 1`. La construcción tiene que copiar `LICENSE` y `NOTICE` de
   la raíz de la etiqueta a `Contents/Resources/app/`, tal cual: la AGPL pide el texto de la licencia y
   sus avisos con cada copia, y el permiso de la sección 7 de `NOTICE` solo vale si viaja con ella.
3. Empaqueta y firma:

   ```sh
   node scripts/release.ts --app /ruta/Battuta.app --key /ruta/battuta-release-active.key --out /ruta/fuera/del/repo
   ```

   Todavía no se publica el instalador (`--dmg` se niega): uno hecho con esta app llevaría dentro
   el SDK de Claude. Se podrá cuando el instalador lo deje fuera y lo descargue.

   Se niega en estos casos:

   - si el árbol tiene cambios o `HEAD` no es la etiqueta;
   - si la etiqueta no está en `origin` con ese mismo commit, o el commit no está en `origin/main`;
   - si la app se construyó desde otro commit, es de otra versión o su `src/` no es exactamente el
     de la etiqueta;
   - si a la app le falta un fichero que la entrada necesita;
   - si `app/LICENSE` o `app/NOTICE` faltan, no son ficheros normales con ese nombre exacto o no son
     byte a byte los de la etiqueta (o la etiqueta no los tiene). Cualquier otro paquete que
     distribuya el proyecto, como los instaladores, pasará la misma comprobación;
   - si faltan apartados en las notas;
   - si `release-keys.ts` no tiene dos claves distintas o la clave no es de confianza.

   Deja en `--out` el paquete `battuta-X.Y.Z-darwin-arm64.tar.gz`, `release.json`,
   `release.json.sig` y `release-notes.md`.
   `--min-from x.y.z` pide que las versiones anteriores a esa reinstalen en vez de actualizar.
4. Revisa los ficheros y ejecuta la orden `gh release create …` que escribe.

## Lo que el paquete no lleva dentro

Los paquetes que distribuye el proyecto no llevan `@anthropic-ai/claude-agent-sdk` ni su paquete por
sistema: su licencia no da permiso escrito para redistribuirlos. `scripts/release.ts` los deja
fuera, se niega si la app no los trae en la versión del `package-lock.json`, y apunta en el
manifiesto firmado su nombre, su versión y su suma `sha512`. La instalación los descarga del registro
de npm. El instalador tiene que hacer lo mismo en la primera instalación.

## Qué comprueba una instalación

- El manifiesto se baja de `releases/latest/download/release.json`, y su firma de
  `release.json.sig`. La firma se comprueba sobre los bytes antes de leer nada, con las claves del
  código; nada de fuera las cambia.
- Solo se acepta una versión mayor que la que corre. Quien controle la red puede esconder una
  versión nueva o servir una versión firmada ya superada, pero no una falsa ni una anterior a la que
  corre.
- El paquete se baja de la etiqueta de esa versión y su suma se compara con el manifiesto antes de
  descomprimir.
- Lo descomprimido tiene que ser exactamente el árbol que firmó el manifiesto. Cada paquete lleva
  `tree` (la suma de todo lo que descomprime: carpetas, ficheros por su contenido y enlaces) y
  `unpacked` (sus bytes y su número de entradas). `scripts/release.ts` los calcula mientras
  empaqueta. El instalador tiene que dejar el ayudante de node-pty (`spawn-helper`) ejecutable; los
  modos no entran en la suma.
