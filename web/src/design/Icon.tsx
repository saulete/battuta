import type { VNode } from 'preact';

/** Uniform inline SVG icon set (24×24 viewBox, stroke-width 1.7, zero external dependencies). */
const ICONS = {
  plus: () => <path d="M12 5v14M5 12h14" />,
  close: () => <path d="M6 6l12 12M18 6L6 18" />,
  check: () => <path d="M5 12l5 5L20 7" />,
  search: () => <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  menu: () => <path d="M4 7h16M4 12h16M4 17h16" />,
  more: () => <><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
  'arrow-left': () => <path d="M19 12H5M11 6l-6 6 6 6" />,
  'arrow-right': () => <path d="M5 12h14M13 6l6 6-6 6" />,
  'chevron-up': () => <path d="M6 15l6-6 6 6" />,
  'chevron-down': () => <path d="M6 9l6 6 6-6" />,
  'chevron-left': () => <path d="M15 6l-6 6 6 6" />,
  'chevron-right': () => <path d="M9 6l6 6-6 6" />,
  'sidebar-collapse': () => <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 10l-2 2 2 2" /></>,
  'sidebar-expand': () => <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M13 10l2 2-2 2" /></>,
  inbox: () => <><path d="M4 13l2.2-7.2A1 1 0 017.2 5h9.6a1 1 0 011 .8L20 13v5a1 1 0 01-1 1H5a1 1 0 01-1-1z" /><path d="M4 13h4.5l1.2 2h4.6l1.2-2H20" /></>,
  mail: () => <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  deliverables: () => <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5" /><path d="M9 13l2 2 4-4" /></>,
  // Tareas: a list with a box ticked on its first line.
  tasks: () => <><rect x="3.5" y="4.5" width="5" height="5" rx="1" /><path d="M4.8 7l1 1 1.7-1.8" /><path d="M12 7h8.5" /><rect x="3.5" y="14.5" width="5" height="5" rx="1" /><path d="M12 17h8.5" /></>,
  automate: () => <><path d="M4 11V9a3 3 0 013-3h12" /><path d="M16 3l3 3-3 3" /><path d="M20 13v2a3 3 0 01-3 3H5" /><path d="M8 21l-3-3 3-3" /></>,
  folder: () => <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  projects: () => <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  home: () => <><path d="M4 11.5L12 5l8 6.5" /><path d="M6 10.5V19a1 1 0 001 1h10a1 1 0 001-1v-8.5" /><path d="M10 20v-5h4v5" /></>,
  chat: () => <path d="M4 5h16v11H9l-5 4z" />,
  file: () => <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5" /></>,
  'file-text': () => <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h6M9 9h2" /></>,
  'git-branch': () => <><circle cx="6" cy="6" r="2" /><circle cx="6" cy="18" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 8v8M18 10c0 4-6 3-10 6" /></>,
  'git-merge': () => <><circle cx="6" cy="6" r="2" /><circle cx="6" cy="18" r="2" /><circle cx="18" cy="16" r="2" /><path d="M6 8v8M6 8c0 5 10 2 12 6" /></>,
  terminal: () => <path d="M5 7l5 5-5 5M12 18h7" />,
  code: () => <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />,
  history: () => <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></>,
  activity: () => <path d="M3 12h3.2l2.1-6 3.4 12 2.2-6H21" />,
  diff: () => <path d="M12 4v8M8 8h8M8 18h8" />,
  info: () => <><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5" /><circle cx="12" cy="7.8" r="0.9" fill="currentColor" stroke="none" /></>,
  sparkles: () => <><path d="M12 3l1.6 4.6L18 9l-4.4 1.4L12 15l-1.6-4.6L6 9l4.4-1.4z" /><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" /></>,
  shield: () => <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z" />,
  bell: () => <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21h4" />,
  star: () => <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />,
  clock: () => <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  paperclip: () => <path d="M21 11l-8.5 8.5a5 5 0 01-7-7L14 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L15 7" />,
  minus: () => <path d="M5 12h14" />,
  expand: () => <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></>,
  shrink: () => <><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></>,
  stop: () => <rect x="6" y="6" width="12" height="12" rx="2" />,
  play: () => <path d="M7 5l12 7-12 7z" />,
  send: () => <path d="M5 12h14M13 6l6 6-6 6" />,
  copy: () => <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 012-2h10" /></>,
  download: () => <><path d="M12 4v11M7 10l5 5 5-5" /><path d="M4 19h16" /></>,
  upload: () => <><path d="M12 20V9M7 14l5-5 5 5" /><path d="M4 5h16" /></>,
  printer: () => <><path d="M7 9V4h10v5" /><path d="M7 17H5a1 1 0 01-1-1v-5a2 2 0 012-2h12a2 2 0 012 2v5a1 1 0 01-1 1h-2" /><path d="M7 14h10v6H7z" /></>,
  external: () => <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />,
  pencil: () => <path d="M4 20h4L19 9l-4-4L4 16v4z" />,
  trash: () => <><path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12" /><path d="M10 11v6M14 11v6" /></>,
  lock: () => <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" /></>,
  key: () => <><circle cx="7.5" cy="15.5" r="3.5" /><path d="M10 13l9.5-9.5M15.5 7.5l2.5 2.5M18 5l2 2" /></>,
  help: () => <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 014.9.7c0 1.7-2.4 2.2-2.4 3.8" /><path d="M12 17h.01" /></>,
  alert: () => <><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16.5h.01" /></>,
  tag: () => <><path d="M4 5a1 1 0 011-1h6.6a2 2 0 011.4.6l6.4 6.4a2 2 0 010 2.8l-5.6 5.6a2 2 0 01-2.8 0L4.6 13a2 2 0 01-.6-1.4z" /><circle cx="8.5" cy="8.5" r="1.2" /></>,
  pin: () => <path d="M9 3h6l-1 6 3.5 3.5h-11L10 9 9 3zM12 12.5V21" />,
  user: () => <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.3 3.1-6 7-6s7 2.7 7 6" /></>,
  settings: () => <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
  usage: () => <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  dashboards: () => <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7.5 16v-3M12 16V9M16.5 16v-5" /></>,
  // A close look: a magnifier inside a frame's corners (an app may take it for its rail entry).
  investigate: () => <><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><circle cx="11.5" cy="11.5" r="3.5" /><path d="M14 14l2.5 2.5" /></>,
  sun: () => <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: () => <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />,
  monitor: () => <><rect x="3" y="4" width="18" height="14" rx="2" /><path d="M8 21h8" /></>,
  book: () => <><path d="M5 4h4v16H5z" /><path d="M9 4h4v16H9z" /><path d="M14.5 5.2l3.8-1 3.2 14.6-3.8 1z" /></>,
  recipes: () => <><path d="M8 4h10a2 2 0 012 2v1h-4" /><path d="M16 6v12a2 2 0 01-2 2H6a2 2 0 01-2-2v-1h10v1" /><path d="M8 4a2 2 0 00-2 2v11" /><path d="M9.5 9h3.5M9.5 13h3.5" /></>,
  palette: () => <><circle cx="12" cy="12" r="9" /><circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="10" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="15" r="1.2" fill="currentColor" stroke="none" /></>,
  power: () => <><path d="M12 3v8" /><path d="M7.1 6.6a7 7 0 109.8 0" /></>,
  'at-sign': () => <><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 006 0v-1a10 10 0 10-3.92 7.94" /></>,
  slash: () => <path d="M15 4L9 20" />,
  archive: () => <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1 1 0 001 1h12a1 1 0 001-1V9" /><path d="M10 13h4" /></>,
  audio: () => <><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></>,
  bolt: () => <path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" />,
  bypass: () => <><circle cx="6" cy="18" r="2" /><circle cx="18" cy="6" r="2" /><path d="M8 18h7a3 3 0 000-6H9a3 3 0 010-6h7" /></>,
  child: () => <path d="M6 3v10a4 4 0 004 4h9" />,
  cloud: () => <path d="M7 18h10a4 4 0 000-8 6 6 0 00-11.5 2A3 3 0 007 18z" />,
  'file-code': () => <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5" /><path d="M10 12l-2 2.5 2 2.5M14 12l2 2.5-2 2.5" /></>,
  'file-sheet': () => <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5" /><path d="M8 12h8v6H8zM8 15h8M12 12v6" /></>,
  hand: () => <path d="M8 13V6a1.5 1.5 0 013 0v5M11 10.5V4.5a1.5 1.5 0 013 0V11M14 10.5V6a1.5 1.5 0 013 0v7.5a7 7 0 01-7 7h-.4a6 6 0 01-4.6-2.2l-2.4-3a1.6 1.6 0 012.4-2.1L8 15" />,
  image: () => <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 8" /></>,
  list: () => <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  bold: () => <><path d="M7 5h6a3.5 3.5 0 010 7H7z" /><path d="M7 12h7a3.5 3.5 0 010 7H7z" /></>,
  italic: () => <path d="M10 5h8M6 19h8M14 5l-4 14" />,
  link: () => <><path d="M10 13a4 4 0 005.7 0l2.3-2.3a4 4 0 00-5.7-5.7L11 6.3" /><path d="M14 11a4 4 0 00-5.7 0L6 13.3a4 4 0 005.7 5.7l1.3-1.3" /></>,
  'list-ordered': () => <><path d="M10 6h10M10 12h10M10 18h10" /><path d="M4 4.5h1v4M3.5 8.5h2M3.5 14h2v1.5h-2z" /><path d="M3.5 18h2v1.5h-2z" /></>,
  phone: () => <><rect x="7" y="3" width="10" height="18" rx="2" /><path d="M11 18h2" /></>,
  presentation: () => <><path d="M3 4h18M4 4v10a2 2 0 002 2h12a2 2 0 002-2V4" /><path d="M8 21l4-5 4 5" /></>,
  rocket: () => <><path d="M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2" /><path d="M9 15l-3-3c1-4 4.5-8 12-9-1 7.5-5 11-9 12z" /><circle cx="14.5" cy="9.5" r="1.5" /></>,
  video: () => <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="M16 10.5l5-3v9l-5-3z" /></>,
} as const;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** One icon of the set, drawn with the scheme's stroke: 1.7. */
export function DesignIcon({ name, size = 16, class: cls, label }: { name: IconName; size?: number; class?: string; label?: string }): VNode {
  const draw = ICONS[name];
  return (
    <svg
      class={cls}
      data-icon={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
    >
      {label ? <title>{label}</title> : null}
      {draw ? draw() : null}
    </svg>
  );
}
