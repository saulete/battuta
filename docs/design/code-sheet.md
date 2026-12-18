# Hoja para quien escribe código

Una página. Se lee entera antes de cada pull request. Lo que aquí falta lo dicen `AGENTS.md`,
`CONTRIBUTING.md` y el resto de `docs/design/` (`principles.md`, `pieces.md`, `inventory.md`).

## El encargo

Cada encargo trae cuatro cosas: **Objetivo** (una frase), **Ficheros** (dónde se trabaja), **Qué no
cambia** (aspecto, comportamiento, otros ficheros) y **Hecho cuando** (qué prueba, qué captura).
Algo fuera del encargo se explica primero en dos líneas y se espera la respuesta antes de hacerlo.

## Qué puede cambiar en pantalla

Solo lo decidido en `docs/design/`. Cualquier otra diferencia visible se deja como estaba. Si al
esquema le falta algo, se usa lo más parecido que exista y se avisa en el PR; la propuesta va en un
issue con la plantilla «Esquema de diseño».

## Código

- Las piezas de `web/src/design/` se usan por su fachada: sin estilos copiados ni valores sueltos.
- Un commit por clase de cambio: mover, limpiar o cambiar, nunca mezclados.
- No se quita un `id` ni una clase sin buscar antes quién los usa.
- Un fichero que pasa de 600 líneas se parte sacando código, no juntando líneas.
- No se tocan ficheros de otra línea de trabajo ni los comunes: `docs/design/inventory.md` y la
  documentación compartida los pone al día quien junta.
- La base del freno sí va en el PR: `node scripts/check-design.ts --lower`.

## Antes de avisar

Si falta uno, no se avisa.

1. `npm run build:web` hecho en la rama.
2. Capturas de antes (desde `main`) y de después (desde la rama construida), a 1280 y a 390 con
   puntero de dedo, una en oscuro, con lo abierto a la vista (formularios rellenos, un error, los
   menús). `node scripts/design-shots.ts --out <carpeta>` con `--skins`, `--light-only` y `--routes`
   para acotar. Revisadas a ojo: la de antes y la de después no pueden ser iguales.
3. El freno sin valores nuevos (`node scripts/check-design.ts`).
4. Las pruebas de lo tocado (`node scripts/test.ts --only test/…`), sus `e2e-*` y el caso axe de la
   pantalla. En una prueba de navegador, nada de clics que dependan de dónde caen ni tiempos
   subidos: se espera a la condición real (`test/until.ts`).
5. En el PR: la lista de comprobación de CONTRIBUTING («Antes de decidir o cambiar algo») y la tabla
   de CSS, con las líneas añadidas y borradas por fichero (`git diff --numstat origin/main -- '*.css'`).

## Cómo se avisa

Cinco líneas como mucho:

1. Número del PR.
2. Qué cambia en pantalla.
3. Qué baja en el freno.
4. Dónde están las capturas.
5. Qué no se pudo probar.
