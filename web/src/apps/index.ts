/**
 * The apps built into this page: each registers itself (`registerApp`, web/src/app-kit/list.ts) when
 * its page entry is imported, before the page reads its address. Their order is the rail's; the apps
 * the build brings (`installed.ts`, the installed ones) follow them.
 */
import './dashboards/page.tsx';
