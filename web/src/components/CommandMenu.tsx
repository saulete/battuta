import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { commandLabel, groupedLines, type MenuLine } from '../command-list.ts';

const TITLE = { recipe: 'commands.groups.recipe', skill: 'commands.groups.skill', assistant: 'commands.groups.assistant' } as const;

/** The id of line `i` of a «/» menu, for the box's `aria-activedescendant`. */
export const commandOptionId = (menuId: string, i: number) => `${menuId}-opt-${i}`;

/**
 * The «/» menu of both boxes (spec 6), the session's and the one that starts a session: a line of help,
 * then «Recetas», «Skills» and «Órdenes del asistente», each a group with its title. Each line is one
 * line: the command as it is written (`/battuta:kit-meeting-minutes`, `/compact`) and its phrase
 * in grey beside it, cut with «…»; the whole phrase to the ear and on hover. A group cut at five ends in
 * «N más · escribe para filtrar», a line like the others that opens the group. `lines` come in the menu's
 * order (menuLines), so ↑/↓ go through them as they are seen; `at` is the one marked. The box keeps the
 * focus and says which one it is. It opens up or down, where there is more room around its box.
 */
export function CommandMenu({ id, lines, at, onPick, class: cls }: { id: string; lines: readonly MenuLine[]; at: number; onPick: (i: number) => void; class: string }) {
  const tr = t.value;
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ down: boolean; max: number } | null>(null);
  // Where it opens: the side of its box with more room on screen (the box at the top: down), and no taller than that room.
  useLayoutEffect(() => {
    const host = ref.current?.offsetParent as HTMLElement | null;
    if (!host?.getBoundingClientRect) return;
    const b = host.getBoundingClientRect();
    // The room is what the screen shows of the area the box scrolls in (on a phone, above the bottom bar).
    let area: HTMLElement | null = host.parentElement;
    while (area && !/(auto|scroll)/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
    const r = area?.getBoundingClientRect();
    const top = Math.max(0, r?.top ?? 0);
    const bottom = Math.min(window.innerHeight, r?.bottom ?? window.innerHeight);
    const above = b.top - top;
    const below = bottom - b.bottom;
    const down = below > above;
    setRoom({ down, max: Math.max(160, Math.floor((down ? below : above) - 12)) });
  }, []);
  // The marked line stays in sight while ↑/↓ go through a list longer than the menu.
  useEffect(() => { document.getElementById(commandOptionId(id, at))?.scrollIntoView?.({ block: 'nearest' }); }, [id, at]);
  return (
    <div ref={ref} class={`command-menu ${cls}${room ? (room.down ? ' opens-down' : ' opens-up') : ''}`} id={id} style={room ? { maxHeight: `min(${room.max}px, 28rem)` } : undefined}>
      <p class="command-help" id={`${id}-help`}>{tr('commands.help')}</p>
      {/* It scrolls when long: reachable with the keyboard too (the box keeps the focus while typing). */}
      <div role="listbox" class="command-list" tabIndex={0} aria-label={tr('commands.title')} aria-describedby={`${id}-help`}>
        {groupedLines(lines).map((g) => (
          <div key={g.group} role="group" aria-label={tr(TITLE[g.group])} class="command-group">
            <div class="command-group-title" aria-hidden="true">{tr(TITLE[g.group])}</div>
            {g.lines.map(({ line, i }) => {
              if (line.kind === 'more') {
                const more = tr('commands.more', { n: line.n });
                return (
                  <div key={`more-${g.group}`} id={commandOptionId(id, i)} role="option" aria-selected={i === at} class={`command-line command-more${i === at ? ' on' : ''}`}
                    onMouseDown={(e) => { e.preventDefault(); onPick(i); }}>{more}</div>
                );
              }
              const c = line.c;
              const about = c.descriptionKey ? tr(c.descriptionKey) : c.description;
              const phrase = c.argumentHint ? `${c.argumentHint} · ${about}` : about;
              const label = commandLabel(c);
              // One line on screen, the phrase cut with «…»; whole in the name a screen reader says and on hover.
              const whole = phrase ? `${label}: ${phrase}` : label;
              return (
                <div key={c.name} id={commandOptionId(id, i)} role="option" aria-selected={i === at} aria-label={whole} title={whole} class={`command-line${i === at ? ' on' : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); onPick(i); }}>
                  <span class="command-name mono">{label}</span>
                  {phrase && <span class="command-about" aria-hidden="true">{phrase}</span>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
