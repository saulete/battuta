/**
 * A connector's identifier, derived from the name the person typed: the name is theirs, the id is
 * what its tools and its secrets are called. The page and the server derive it the same way, so the
 * screen can say which one will be used before adding it.
 */

/** The longest id the server takes (`NAME` in core/connectors.ts). */
export const CONNECTOR_ID_MAX = 41;

/**
 * «Odoo de pruebas» → `odoo-de-pruebas`, «Facturación» → `facturacion`, «2026 ventas» →
 * `c-2026-ventas`, «🙂» → `conector`. Always one the connector's own name rule takes.
 */
export function connectorIdFrom(label: string): string {
  // Accents and diaeresis are their own characters once decomposed: dropping the marks keeps the
  // letter (`facturación` → `facturacion`) instead of turning it into a hyphen.
  const plain = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let id = plain.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (/^[0-9]/.test(id)) id = `c-${id}`;
  id = id.slice(0, CONNECTOR_ID_MAX).replace(/-+$/, '');
  return id || 'conector';
}

/**
 * The id an addition gets: `odoo-de-pruebas`, or with the first free number when that one is taken
 * (`odoo-de-pruebas-2`), so two additions from the same name never clash. Decided by the server.
 * Null when every number up to 99 is taken too.
 */
export function freeConnectorId(base: string, taken: (id: string) => boolean): string | null {
  if (!taken(base)) return base;
  for (let i = 2; i < 100; i++) {
    const id = `${base.slice(0, CONNECTOR_ID_MAX - 2)}-${i}`;
    if (!taken(id)) return id;
  }
  return null;
}
