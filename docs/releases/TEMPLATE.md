# Plantilla de notas de una versión

Cada versión lleva dos ficheros, `docs/releases/<x.y.z>.es.md` y `docs/releases/<x.y.z>.en.md`,
con estos tres apartados exactos (`scripts/release.ts` se niega si falta uno). Se escriben para
quien usa Battuta, no para quien la programa. Van dentro del manifiesto firmado: lo que la persona
lee en «Ver novedades» es lo que se firmó.

```markdown
## Novedades

- Lo nuevo, en una línea cada cosa.

## Datos

Sin cambios de formato en la carpeta de datos. (O qué fichero cambia y cómo: ver docs/releasing.md.)

## Contrato de extensión

Sin cambios. (O qué cambia en src/core/extension.ts.)
```

```markdown
## What is new

- What is new, one line each.

## Data

No format changes in the data folder. (Or which file changes and how.)

## Extension contract

No changes. (Or what changes in src/core/extension.ts.)
```
