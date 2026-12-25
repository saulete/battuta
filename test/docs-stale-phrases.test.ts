import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The documents people and AI sessions read first say what Battuta is today (CONTRIBUTING, point
 * 12). Each phrase below was true once and is not anymore; when something else stops being true,
 * its phrase is added here, in the same pull request that changes it.
 *
 * Read from the disk, not from git: the core is also built inside another repository.
 */
const ROOT = resolve(import.meta.dirname, '..');
const DOCS = [
  'README.md', 'README.es.md', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md', 'package.json',
  'docs/guide.md', 'docs/spec.md',
];

const STALE: { phrase: RegExp; now: string }[] = [
  // Sign-in limits are per address (and a cap in all for the password), and the proxy's forwarded address is read.
  { phrase: /Cinco fallos en diez minutos responden 429|No usa `X-Forwarded-\*`\./, now: 'per address, with X-Forwarded-For behind a public address' },
  // Shared tags: a tag is its exact name across the person's accounts, not one account's.
  { phrase: /Cada etiqueta pertenece a una cuenta|una etiqueta vive en una cuenta|Etiquetas\*\* reúne las tuyas de cada cuenta/i, now: 'common tags by exact name across accounts, lazy per-account rows' },
  { phrase: /la ficha de cada cuenta (las lista|lleva \*\*Etiquetas\*\*)/i, now: 'Ajustes › Correo has one common Tags section' },
  { phrase: /elegir una pone el selector en su cuenta/i, now: 'choosing a tag keeps the account selector' },
  // Flows, batch 2: Windows runs code steps loose with the box, and several people are warned, not blocked.
  { phrase: /encierro en Windows llegará más adelante|aquí no pueden correr flujos|`409 shared-unenclosed`|Battuta no les da tus claves/i, now: 'loose with the box, warned with several people; without an enclosure a step can read the keys kept on this computer' },
  // Windows is tested and git works there (gitNowhere in src/system/git-head.ts).
  { phrase: /Windows is in beta|Windows está en\s+pruebas \(beta\)|funciones de git no funcionan( aún)?\s+ahí|git features \(Version control, fetch and push\) do not work/i, now: 'Windows is tested, git works there' },
  // Correo archives, moves, marks and sends in the account; there is no «mailbox permissions» screen to come.
  { phrase: /permisos del buzón llegan después|Correo solo lee y marca|El correo se lee, no se modifica en el servidor/i, now: 'opening, archiving, moving and sending change the mailbox too' },
  { phrase: /mailbox permissions arrive later|Mail only reads and marks|Mail is read, never changed on the server/i, now: 'opening, archiving, moving and sending change the mailbox too' },
  // «(today, Claude Code)» as the only assistant; «today, Claude Code and OpenCode» is fine.
  { phrase: /\((hoy|today), Claude Code\)/i, now: 'Claude Code and OpenCode' },
  { phrase: /OpenCode (llega después|comes later)/i, now: 'OpenCode is an assistant' },
  { phrase: /(único motor es|only engine is) Claude Code/i, now: 'two assistants' },
  { phrase: /talk to Claude Code sessions/i, now: 'Claude Code or OpenCode sessions' },
  { phrase: /(herramienta independiente|independent tool) para Claude Code|independent tool for Claude Code/i, now: 'an independent tool, Claude Code optional' },
  { phrase: /No guarda credenciales en ficheros|stores no credentials in files/i, now: 'keys encrypted where there is no secret store' },
  { phrase: /especificación pública \(monousuario\)|public specification \(single-user\)/i, now: 'the core, one person per core' },
  // First steps are facts of the page, not tasks left in Mi Espacio; the server's question says what each answer changes.
  { phrase: /deja (también )?en (él|Mi Espacio) (las|unas) tareas de (\*\*|«)Primeros pasos|Primeros pasos · n de 4|crea en exclusiva\s+`claimed\.json`/i, now: 'Te toca shows the first steps and ticks them by facts; Ajustes keeps the guide' },
  // A routine changes project from its Ajustes and through a proposal (spec 6).
  { phrase: /cómo corren sus ejecuciones; el proyecto, la\s+receta/i, now: 'Ajustes changes its project too' },
  // A routine is also made from the page, «Nueva rutina» (spec 6).
  { phrase: /nace hablando con una sesión \(o de una plantilla\)|no hay «Nueva rutina»/i, now: 'talking to a session, from a template or in «Nueva rutina»' },
  // Piece 3 of «Automatizar en la sesión»: the old builder's screens and routes are gone.
  { phrase: /siguen como adaptadoras|stay as adapters|\/api\/routines\/builder\/:key` y la pantalla vieja/i, now: 'the old builder routes answer 404 (piece 3)' },
  // The session header measures itself: git goes into «···» when the header has no room, not by the screen.
  { phrase: /Con pantalla estrecha va al «···» de la|En el móvil está en el menú «···» de la/i, now: 'when it does not fit in the header\'s second line' },
  // The project's own licence, never a dependency's.
  { phrase: /"license":\s*"Apache/i, now: 'AGPL-3.0-only' },
  { phrase: /licencia del proyecto es (la )?Apache|project'?s? licen[cs]e is Apache/i, now: 'AGPL-3.0-only' },
  { phrase: /^Apache 2\.0\. (See|Ver) \[LICENSE\]/im, now: 'AGPL-3.0-only' },
  // The interface texts are chunks by theme (`src/shared/i18n/messages/<lang>/`), not two files.
  { phrase: /\bes\.json\b|\ben\.json\b/i, now: 'the chunks in src/shared/i18n/messages/{es,en}/' },
  // The page's old routine routes; `?from=` is no longer the builder's: it names a session's origin.
  { phrase: /\/api\/routines\/(assist|try)/i, now: 'the routine builder\'s routes' },
  // «Automatizar ▾» in the box always keeps its word; the meter and «Más tarde» give up theirs.
  { phrase: /se queda en icono y flecha/i, now: '«Automatizar» keeps its word in the box' },
  // Recipes and skills are made and changed in a session's «Automatizar» tab (phases 2 and 3).
  { phrase: /desde una sesión \(«Convertir en receta»\)|Convertir una sesión de OpenCode en rutina o en receta|la cambias pidiéndoselo a una sesión/i, now: '«Automatizar ▾» in a session, and «Pedir un cambio»' },
  // OpenCode's caps went from 3 and 6 to 10 and 12.
  { phrase: /3 sesiones por persona y 6|3 sesiones de OpenCode|\(3 y 6, o|`3` y `6`/i, now: 'OpenCode caps 10 and 12' },
  // The page's mark and the tab's icon follow the style (tokens), not the fixed gradient.
  { phrase: /lea a 16 px\) y el menú lateral/i, now: 'the mark in --brand-accent; the page redraws the tab icon' },
  // «Automatizar» in the session is a work tab of the redesign: no right context panel, no old tab bar,
  // no button in the box.
  { phrase: /ContextPanel|ContextShell|`ws-tabs`|`Tabs\.tsx`|`Automatizar ▾`, en la caja/i, now: 'a work tab (WorkTabs, sessionWorkTabs); its entries in the session\'s «···»' },
  // «Automatizar ▾» in the box is gone: its entries are in the session's «···» (guide too).
  { phrase: /botón \*\*Automatizar ▾\*\*|con «Automatizar ▾»/i, now: 'the session\'s «···» and its «Automatizar» tab' },
  // The session rows of the old rail, with their pencil for an unsaved draft.
  { phrase: /lápiz \(borrador sin guardar\)/i, now: 'a row per session in Bandeja › Sesiones' },
  // The project page's new summary: the demo's «Prueba esto» sits above the box, «Esta semana» and
  // «Tamaño» are its line of facts, the Asistente has no fixed «En Mi Espacio» badge.
  { phrase: /entre la caja de nueva sesión y sus\s+sesiones|bloques? «Esta semana» y «Tamaño»|etiqueta «En Mi Espacio»/i, now: 'the project page\'s head and figures; the Asistente on the standard box' },
  // Instructions without trust follow the assistant's files table, AGENTS.md included.
  { phrase: /lee los `CLAUDE\.md`, `\.claude\/CLAUDE\.md` y `CLAUDE\.local\.md`/i, now: 'what the instructions table says each assistant reads' },
  // Sesiones is a section of its own: the Bandeja keeps Te toca, Programado and Correo; the
  // column of sessions by project, its filter and En marcha live there; the phone's bar has Sesiones.
  { phrase: /Bandeja › Sesiones|junto a Te toca, Sesiones y Programado|junto a Te toca y Sesiones|Te toca · Sesiones · Programado como/i, now: 'Sesiones, a section of its own; the Bandeja: Te toca · Programado · Correo' },
  { phrase: /no dentro de un proyecto|en un proyecto,\s*Te toca · Sesiones/i, now: 'the Bandeja is one list anywhere; ProjectHome resolves ?list=sessions' },
  { phrase: /la pestaña de la Bandeja junto a Te toca|la pestaña «Correo» de la Bandeja/i, now: 'Correo is a section of its own, with «‹ Correo» on a phone' },
  // The Bandeja is triage with a sheet; the chat always lives in Sesiones, with «‹ Bandeja».
  { phrase: /se abre con la lista de la Bandeja al lado|en la Bandeja con su lista/i, now: 'a sheet in the Bandeja; the chat opens in Sesiones with «‹ Bandeja»' },
  { phrase: /Bajo cada proyecto, en la barra lateral|arriba de PROYECTOS|«Te toca» y «En marcha» en una sola fila|comparte fila con Te toca/i, now: 'the column of Sesiones, with «Filtrar sesiones»' },
  { phrase: /Te toca · En marcha · Proyectos · Entregables|enlace a su coordinadora va a la Bandeja/i, now: 'Bandeja · Sesiones · + · Entregables · Más; a session with no origin opens in Sesiones' },
  // The control room took En marcha's place beside the column (issue 189, second part).
  { phrase: /lo de En marcha \(`RunningList`\)|trabajando en todos los proyectos \(En marcha, con|encima, lo que está\s+trabajando/i, now: 'the control room beside the column; its strip on a phone' },
  // A child stays in its tree in the column, and the room goes by team with or without a project (issue 189, third part).
  { phrase: /sale\s+arriba\s+y\s+no\s+se\s+repite|las\s+sueltas\s+en\s+un\s+grupo\s+sin\s+título|`place="room"`/i, now: 'a child always in its tree; the room always by team' },
  { phrase: /plegado,\s+la\s+cabecera\s+sigue\s+diciendo|plegado,\s+la\s+cabecera\s+dice\s+cuántas/i, now: 'the head always says how many wait' },
  // The team (phase 3): a coordinator with its team on answers its daughters' requests.
  { phrase: /Nunca contesta lo que te espera a\s+ti, y solo entra/i, now: 'with its team on it answers its daughters; otherwise never' },
  { phrase: /Ajustes › (?:Coordinación|Sesiones coordinadoras)/i, now: 'Ajustes › Avanzado › Sesiones coordinadoras' },
  // Ajustes has a few entries, each one page, and everything else is in «Avanzado» with its search.
  { phrase: /Ajustes ›\s+(?:Módulos|Asistentes y\s+proveedores|Proveedores|Modelos|Niveles|Atajos|Apariencia|Avisos|Papelera|Historial|Copia de\s+seguridad|Limpieza|Red|Carpetas|IA|Seguridad|Proyectos de\s+confianza)(?![\wáéíóú])/i, now: 'Ajustes › Asistente, Correo, Conectores, General, Permisos, Datos… or Ajustes › Avanzado › …' },
  { phrase: /Settings › (?:Modules|Assistants and providers|Models|Levels|Shortcuts|Appearance|Trash|History|Backup|Cleanup|Network)/i, now: 'Settings › Assistant, Mail, Connectors, General, Permissions, Data… or Settings › Advanced › …' },
  { phrase: /selector de secciones|el teléfono elige la sección/i, now: 'the phone picker chooses an entry of the menu; there are no tabs' },
  // Tareas is a personal list of its own: the core is not a team task manager, but it does
  // keep one person's tasks.
  { phrase: /No es un gestor de tareas/i, now: 'a personal task manager; not a team Trello' },
  // The board's card (PR 6): the title only opens; the actions are in «···» and nothing is marked by
  // opening it. The panel opens in reading, not with its forms.
  { phrase: /Cada tarjeta lleva su casilla|un «Mover a…» que ofrece solo las transiciones|La × quita una tarea/i, now: 'the title opens; the actions in «···»; subtasks in their own control' },
  { phrase: /El panel tiene proyecto, agente, modelo, brief y criterio de|el panel tiene proyecto, agente, modelo, brief y criterio de/i, now: 'the panel opens in reading; Editar shows the forms' },
  // The free task flow: a session creates and takes a task; the old «only proposes» and «only
  // delivers» are not true anymore.
  { phrase: /El agente no crea, acepta, descarta ni cierra una tarea por su cuenta/i, now: 'create_task creates the row; accepting and removing stay the person\'s' },
  { phrase: /una sesión dueña de la tarea solo entregar/i, now: 'a session creates, reads, works and takes a task' },
  { phrase: /una tarea personal sin proyecto solo la ve la sesión que trabaja en ella/i, now: 'a session reads the person\'s tasks' },
  // The copy viewer over the page is gone: the section and its reader are the one house.
  { phrase: /el visor de una copia|en el visor de Entregables|Entregables o su visor|en el de una copia de\s+Entregables/i, now: 'the section and its reader; no viewer over the page' },
  // The old lock paragraph said no heartbeat told two live containers apart.
  { phrase: /No hay latido: dos contenedores vivos/i, now: 'the heartbeat tells a live container from a stopped one' },
  // Reopen keeps the delivery; only «Deshacer» (unmark) clears it.
  { phrase: /una que solo se encuentra por id abre su fila sola/i, now: 'a version found only by its id opens its document with that version chosen' },
  { phrase: /reabrir y desmarcar una tarea hecha la devuelven a Backlog sin `sessionId` ni entrega/i, now: 'reopen keeps the delivery; unmark clears it' },
  { phrase: /Reabrir.*, o desmarcar una tarea hecha, la devuelve a Backlog sin sesión ni entrega/i, now: 'unmark clears the delivery; reopen keeps it' },
  // A run is fixed with «Arreglarla» (issue 467): the old mark of issue 64 is no longer shown.
  { phrase: /Cada ejecución se puede marcar «Todo bien» o «Hay algo mal»|each run can be marked «All good» or «Something went wrong»/i, now: '«Arreglarla» opens a session that proposes the change; old marks are kept, not shown' },
  // The first time is one screen: no separate «Prepara Battuta», and its free-models button asks no second question.
  { phrase: /(desde|en) «Prepara Battuta»|«Prepara Battuta» (ofrece|espera)|un diálogo repite el aviso entero/i, now: 'the first time\'s one screen; the warning beside the button is the consent' },
  // The included flow is real (plan of Flujos, C4): its group, «Usar» and the demo with invented data.
  { phrase: /grupo «Incluidos en Battuta» y su «Ver cómo funciona» están\s+preparados y vacíos|«Included in Battuta» group and its «See how it works» are\s+ready and empty/i, now: 'the kit\'s flow, with «Usar» and the real demo' },
  // Mail is read by IMAP only: POP is no longer a receiver, only an old account to pass to IMAP.
  { phrase: /\*\*Correo, POP:\*\*|alternativa de recepción completa usa POP3|IMAP o POP|IMAP, POP (y|ni) SMTP|descarga POP|`POP\.AccessAsUser\.All`|POP solo lo descarga/i, now: 'IMAP only; an old POP account is passed with «Pasar a IMAP»' },
  // Attachments: a forward copies the original's files, and the compose window sends the person's.
  { phrase: /Reenviar todavía\s+no lleva los adjuntos|Battuta todavía no envía adjuntos/i, now: 'a forward carries the original files; the window attaches and shows them' },
  // The home screen is Te toca and the sessions screen is Sesiones (wording work, first part):
  // «Bandeja» (capitalised) was its old name, «Sala de control» the old title of Sesiones.
  { phrase: /\bBandeja\b/, now: 'Te toca (the home screen); the mail folder is «Recibidos»' },
  { phrase: /Sala de control|sala de control/i, now: 'Sesiones' },
  // A session is not a family: a coordinator has helpers, and their group is the coordination. Its
  // states are Libre and Parada, and the assistant's turns are not named in the interface.
  { phrase: /\bOciosa\b|ociosa/, now: 'Libre / Idle' },
  { phrase: /Turno parado|Turno cortado|Turno sustituido|Turno terminado listo para revisar/, now: 'Parada / Se paró / Se sustituyó; «Terminó: míralo»' },
  { phrase: /Archivar hijas inactivas|Puede crear sesiones y llevar su equipo|Parar equipo/, now: 'ayudantes; «Puede crear sus ayudantes y contestar por ellas»; «Parar la coordinación»' },
  { phrase: /Asistente guía/, now: 'Guía' },
  // Battuta names no assistant in its own functions: the text says the assistant, or the session's.
  { phrase: /protección de Claude Code|procesos de Claude Code|la lleva Claude Code|Adjuntos \(léelos con Read\)/, now: 'the assistant, or «Ficheros adjuntos, léelos»' },
  // The rest of the wording work: one word per thing in tasks, mail, deliverables, files and routines.
  { phrase: /\bBacklog\b/, now: 'Por empezar (the first stage)' },
  { phrase: /«Brief»|Buscar por título o brief|el brief y el criterio/, now: 'el encargo (the field is still `brief`)' },
  { phrase: /«Ignorar»|Borrador ignorado/, now: 'Descartar / Borrador descartado' },
  { phrase: /Local · con IA|Local · script|Local · flujo/, now: 'Con IA / Automática (sin IA) / Flujo' },
  { phrase: /«visto bueno»/, now: 'tu decisión' },
  { phrase: /«Eliminar…»|Rutina eliminada|«Quitar…»|Rutina quitada/, now: '«Borrar…» / Rutina borrada, undone from the notice' },
  { phrase: /la capa de \{project\}|otra capa \(de un proyecto/, now: 'el proyecto, or otro sitio' },
  // The English side: straight words and the same one word per thing.
  { phrase: /Bypass permissions|Allow bypassing permissions/, now: 'Skip permissions' },
  { phrase: /Local · AI|Local · script|Local · flow/, now: 'With AI / Automatic (no AI) / Flow' },
  { phrase: /Sent without your approval|Waiting for your approval/, now: 'your decision' },
  { phrase: /The inbox only reads|the inbox will say the same/, now: 'Mail' },
  // One check button, one retry button.
  { phrase: /Buscar ahora|Comprobar ahora|Comprobar otra vez|Intentar de nuevo/, now: '«Comprobar» and «Reintentar»' },
  { phrase: /Detenida por/, now: 'Parada por' },
  // Nueva sesión asks what is needed and starts with «Empezar»; the line under a box keeps to Enter.
  { phrase: /Describe la tarea|«✦ Crear»|Mayús\+Enter salta de línea/, now: '«¿Qué necesitas?», «✦ Empezar», «Enter envía · Mayús+Enter, línea nueva»' },
  { phrase: /Descartar las\s+obsoletas|Solo leer o Mirar|\*\*Solo leer\*\*|\*\*Mirar\*\*/, now: '«Descartar las propuestas que ya no valen (n)» and «Ver»' },
  // The git offer is on the project page only.
  { phrase: /la tarjeta lo dice con «Ya existe»|cada X horas o «Avanzado»|La orden de un script y la receta|La orden de una rutina con IA|rutina de script|registro de un script|una orden de texto\)|`>_` de script/, now: '«Ya tienes una con ese nombre», «Avanzado» only with the development tools, «la orden» only for the terminal' },
  { phrase: /arriba de su página \(o de una de sus sesiones\)/, now: 'the project page, not its sessions' },
  // Office without the programming: without Terminal, «Iniciar sesión» is not offered.
  { phrase: /esta semana en tokens y coste|«Iniciar sesión» en Claude copia la orden/i, now: 'the cost in the header; «Copiar la orden» without Terminal' },
  // The week's tokens are the cost's tooltip, not a fold inside the header's line; the IDE is «tu editor» in Oficina.
  { phrase: /tokens de la semana, plegados en «Detalles»|van en «Detalles» de su cabecera|los demás textos que\s+nombran el IDE no cambian/, now: 'the tokens as the cost\'s tooltip; the Office twins' },
  // Ajustes, phase 10: the summary setting says what it does, and the coordination's depth is a yes or no.
  { phrase: /Tamaño máximo de conversación|Maximum conversation size|Niveles de la coordinación|Niveles del equipo/, now: '«Resumir la conversación al llegar a…» and «Ayudantes de ayudantes: sí / no»' },
  { phrase: /Entrega\/revisión|filtro \*\*Etapa = Hecha|primer selector \(Etapa\)/, now: '«Entrega», «Estado = Hecha», the «Filtros» button' },
  // Summary notices now say who asked: Battuta, the assistant on its own, or the plain notice when unknown.
  { phrase: /(?:solo queda|solo se ve) el aviso «Conversación resumida para seguir|keeps only the notice “Conversation summarised to go on/i, now: '«Battuta resumió…» when Battuta asks, «La conversación se resumió sola…» when the assistant does, plain otherwise' },
  // No app comes with Battuta any more: the investigation app is installed like any other.
  { phrase: /Las que vienen con Battuta \(`src\/apps\/`|builtInApps|Es una aplicación que viene con Battuta|`src\/apps\/inteligencia\//, now: 'no app comes with Battuta; an installed one by BATTUTA_APP_PATHS' },
  { phrase: /`case-unknown`|Los límites del caso\*\*/, now: '«Los límites de un proyecto», `app-unknown` with its why' },
];

/** A space in a phrase also matches a line break and the next line's indent, so wrapped text is found. */
function stale(text: string): string[] {
  const out: string[] = [];
  for (const s of STALE) {
    const flags = s.phrase.flags.includes('g') ? s.phrase.flags : `${s.phrase.flags}g`;
    const re = new RegExp(s.phrase.source.replaceAll(' ', '\\s+'), flags);
    for (const m of text.matchAll(re)) {
      const line = text.slice(0, m.index).split('\n').length;
      out.push(`${line}: «${m[0].replace(/\s+/g, ' ').slice(0, 80)}» → now: ${s.now}`);
    }
  }
  return out;
}

test('the stale phrases are found, also across a line break, and today\'s wording is not', () => {
  assert.equal(stale('sessions of an AI assistant (today, Claude Code), across').length, 1);
  assert.equal(stale('Hoy el único motor es Claude Code; OpenCode llega después.').length, 2);
  assert.equal(stale('Hoy el único motor es\nClaude Code.').length, 1);
  assert.equal(stale('- No guarda credenciales en ficheros.').length, 1);
  assert.equal(stale('  "license": "Apache-2.0",').length, 1);
  assert.equal(stale('La licencia del proyecto es Apache 2.0.').length, 1);
  assert.equal(stale('## License\n\nApache 2.0. See [LICENSE](LICENSE).').length, 1);
  assert.equal(stale('Los textos viven en es.json y en.json.').length, 2);
  assert.equal(stale('`routines.json` guarda las rutinas y `themes.json` los temas.').length, 0);
  assert.equal(stale('> Battuta is an independent tool for Claude Code. It is not').length, 1);
  assert.equal(stale('El enlace abre la copia en el visor de Entregables.').length, 1);
  assert.equal(stale('La sesión está ociosa y su turno acabó con un Turno parado.').length, 2);
  assert.equal(stale('El menú dice «Puede crear sesiones y llevar su equipo» y «Parar equipo».').length, 2);
  assert.equal(stale('La protección de Claude Code y los procesos de Claude Code.').length, 2);
  assert.equal(stale('Pulsa «Buscar ahora» o «Intentar de nuevo».').length, 2);
  assert.equal(stale('En el chat solo se ve el aviso «Conversación resumida para seguir (tenía N tokens)».').length, 1);
  assert.equal(stale('El aviso es «Battuta resumió la conversación al llegar al 80 % del tamaño máximo (tenía N tokens)» y, si no consta quién lo pidió, «Conversación resumida para seguir (tenía N tokens)».').length, 0);
  assert.equal(stale('Una sesión libre y una parada; «Ficheros adjuntos, léelos»; «Comprobar» y «Reintentar».').length, 0);
  assert.deepEqual(stale([
    'Claude Code or OpenCode; neither is required. Licencia: AGPL 3.0.',
    'Hoy, Claude Code y OpenCode son los asistentes (today, Claude Code and OpenCode).',
    '| zod | License: Apache 2.0 |',
    '`npm run check:licenses` falla con una licencia que no esté en la lista (MIT, ISC, BSD, Apache 2.0).',
    'el SDK de Agent Client Protocol (Apache-2.0)',
  ].join('\n')), []);
});

test('the texts of the interface about mail and connectors do not repeat it either', () => {
  const found: string[] = [];
  for (const lang of ['es', 'en']) {
    for (const theme of ['mail', 'library']) {
      const body = readFileSync(join(ROOT, `src/shared/i18n/messages/${lang}/${theme}.json`), 'utf8');
      // No connector for a calendar, a mailbox or Drive is offered (`src/core/connectors.ts`).
      if (/"connectors": "(Calendario, correo, Drive|Calendar, mail, Drive)/.test(body)) found.push(`${lang}/${theme}.json: a connector that is not offered`);
      for (const s of stale(body)) found.push(`${lang}/${theme}.json:${s}`);
    }
  }
  assert.deepEqual(found, []);
});

test('the documents read first do not repeat what is no longer true', () => {
  const found: string[] = [];
  let read = 0;
  for (const f of DOCS) {
    const abs = join(ROOT, f);
    if (!existsSync(abs)) continue;
    read += 1;
    for (const s of stale(readFileSync(abs, 'utf8'))) found.push(`${f}:${s}`);
  }
  assert.ok(read >= DOCS.length - 1, `only ${read} of the documents were found: a renamed one stops being checked`);
  assert.deepEqual(found, [], `Out-of-date sentences (update them, CONTRIBUTING point 12):\n${found.join('\n')}`);
});
