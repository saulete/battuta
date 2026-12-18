/**
 * An HTML page or the HTML of an email, shown in an <iframe sandbox srcdoc> (spec 6): no
 * scripts, no same origin (the page's session stays out of reach), no
 * forms, nothing loaded from the network. srcdoc and not a blob: URL, because a blob: has Battuta's
 * origin: «open frame in a new tab» would run the file's scripts next to the session.
 *
 * Its own policy goes first, before any byte the document could use; the page's policy is
 * inherited too. Links open in a new tab (`allow-popups-to-escape-sandbox`, so the site works);
 * the page's `cross-origin-opener-policy: same-origin` keeps that tab from reaching back.
 */
export const PAGE_POLICY = "default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";
export const PAGE_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

const HEAD = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}"><meta name="referrer" content="no-referrer"><base target="_blank">`;

/**
 * What may come before the document proper: blank space (`\s` takes a BOM too) and comments. A
 * comment ends at its first `-->`, so there is one way to read any run of them, in linear time.
 */
const LEAD = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*/;
const leadOf = (text: string) => LEAD.exec(text)?.[0] ?? '';

/** The document for `srcdoc`: our head right after a leading BOM, doctype or comments, else first. */
export function pageDoc(html: string): string {
  const before = leadOf(html);
  const lead = before + (/^<!doctype[^>]*>/i.exec(html.slice(before.length))?.[0] ?? '');
  return lead + HEAD + html.slice(lead.length);
}

/** Looks like a web page (a «PDF» that a site gave instead of the file, for instance). */
export const looksLikeHtml = (text: string) => /^(?:<!doctype html|<html[\s>])/i.test(text.slice(leadOf(text).length));
