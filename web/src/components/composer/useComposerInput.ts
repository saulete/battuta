import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { CommandGroup, CommandOption } from '../../../../src/shared/api.ts';
import { commandPhrase, commandTyped, filterCommands, menuLines, withCommand, type MenuLine } from '../../command-list.ts';
import { t } from '../../store.ts';

/** Where the box reads its `/` commands and what `@` offers: a session's, or the project a launch goes to. */
export interface ComposerSource {
  /** Where they come from (a session, or a project and its assistant): another one closes the menus; null: no menus. */
  key: string | null;
  /** What may have changed there (the library, the commands): another one reads the commands again and an open «/» menu follows. */
  version?: string | number;
  commands: () => Promise<CommandOption[]>;
  mentions: (q: string, signal: AbortSignal) => Promise<Mention[]>;
}

/** What `@` offers: a file by its path, or something else by what it writes, its name and what it is (something an app keeps). */
export type Mention = string | { insert: string; label: string; meta: string };
/** What a mention writes after `@`. */
export const mentionText = (m: Mention): string => (typeof m === 'string' ? m : m.insert);

export type ComposerMenu =
  | { kind: 'command'; items: CommandOption[]; typed: string; open: CommandGroup[]; lines: MenuLine[]; at: number }
  | { kind: 'mention'; q: string; files: Mention[]; at: number };

export interface ComposerInputOptions {
  text: string;
  /** Sets the text as written by the person (a session saves it as its draft). */
  setText: (value: string) => void;
  onEnter: () => void;
  onShiftTab: () => void;
  /** A session's own messages: ↑ and ↓ over an empty box walk them, shown without saving a draft. */
  history?: { sent: string[]; show: (value: string) => void };
}

export interface ComposerInput {
  area: RefObject<HTMLTextAreaElement | null>;
  menuId: string;
  /** The menu on screen: one with something to show, or null. */
  menu: ComposerMenu | null;
  onInput: (e: Event) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
  insert: (ch: '@' | '/') => void;
  pick: (i: number) => void;
  /** Closes the menus and forgets the walk through the history (after sending, or another session). */
  reset: () => void;
}

/** How long the commands read stay good: a skill made meanwhile shows up soon. */
const COMMANDS_FRESH_MS = 5000;
/** The files under `@` are asked for once the typing stops this long. */
const MENTION_WAIT_MS = 120;
/** A click on a menu row lands before the blur closes the menu. */
const BLUR_CLOSE_MS = 150;

/** Where the row chosen before sits in a new list (the same command, or the same «N más»); the top if gone. */
const sameLine = (was: MenuLine | undefined, lines: readonly MenuLine[]): number => {
  if (!was) return 0;
  const i = lines.findIndex((l) => (l.kind === 'command' && was.kind === 'command' ? l.c.name === was.c.name : l.kind === 'more' && was.kind === 'more' && l.group === was.group));
  return i < 0 ? 0 : i;
};

const shown = (menu: ComposerMenu | null): ComposerMenu | null =>
  !menu ? null : menu.kind === 'command' ? (menu.lines.length ? menu : null) : menu.files.length ? menu : null;

/**
 * The part of the box both modes share: the text's `/` commands (never recipes) and `@` files, the
 * keys (Enter, Mayús+Tab, the arrows and Esc over a menu), and the menu's place for a screen reader.
 */
export function useComposerInput(source: ComposerSource, opts: ComposerInputOptions): ComposerInput {
  const { text, setText } = opts;
  const area = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  const [menu, setMenu] = useState<ComposerMenu | null>(null);
  const [hist, setHist] = useState<number | null>(null);
  const cache = useRef<{ key: string; at: number; list: Promise<CommandOption[]> } | null>(null);
  const lookSeq = useRef(0);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearBlurTimer = () => {
    if (blurTimer.current !== null) {
      clearTimeout(blurTimer.current);
      blurTimer.current = null;
    }
  };
  useEffect(() => clearBlurTimer, []);

  /** Closes the menus, and a read still on its way (a refresh after a library change) brings none back. */
  const closeMenu = () => {
    lookSeq.current++;
    setMenu(null);
  };

  useEffect(() => {
    lookSeq.current++;
    setMenu(null);
  }, [source.key]);

  // The library or the commands changed: read them again, and an open «/» menu takes the new list
  // instead of closing under the person (it closes only if what is typed no longer matches).
  const firstVersion = useRef(true);
  useEffect(() => {
    if (firstVersion.current) {
      firstVersion.current = false;
      return;
    }
    // Stale, not gone: a read that fails keeps what was there (and the menu with it).
    if (cache.current) cache.current.at = 0;
    if (menu?.kind !== 'command') return;
    const el = area.current;
    if (el) void look(el.value, el.selectionStart ?? el.value.length, true);
  }, [source.version]);

  const commandsNow = (key: string): Promise<CommandOption[]> => {
    const was = cache.current;
    if (!was || was.key !== key || Date.now() - was.at > COMMANDS_FRESH_MS) {
      const before = was?.key === key ? was.list : Promise.resolve<CommandOption[]>([]);
      const entry = { key, at: Date.now(), list: Promise.resolve<CommandOption[]>([]) };
      // A failed or empty read keeps what was there and is tried again at the next key.
      entry.list = source.commands().then(
        (list) => {
          if (!list.length) entry.at = 0;
          return list;
        },
        () => {
          entry.at = 0;
          return before;
        },
      );
      cache.current = entry;
    }
    return cache.current!.list;
  };

  /** `refresh`: a new list for the menu on screen, which keeps its open groups and its chosen row. */
  const look = async (value: string, caret: number, refresh = false) => {
    const seq = ++lookSeq.current;
    const before = value.slice(0, caret);
    const typed = commandTyped(before);
    if (typed !== null && source.key) {
      const raw = await commandsNow(source.key);
      if (seq !== lookSeq.current) return;
      const items = filterCommands(raw.filter((c) => c.group !== 'recipe'), typed, (c) => commandPhrase(c, t.value));
      setMenu((was) => {
        if (!items.length) return null;
        const keep = refresh && was?.kind === 'command' ? was : null;
        const open = keep?.open ?? [];
        const lines = menuLines(items, typed, open);
        return { kind: 'command', items, typed, open, lines, at: keep ? sameLine(keep.lines[keep.at], lines) : 0 };
      });
      return;
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(before);
    if (at && source.key) {
      const q = at[2]!;
      setMenu((m) => ({ kind: 'mention', q, files: m?.kind === 'mention' ? m.files : [], at: 0 }));
      return;
    }
    setMenu(null);
  };

  const mentionQ = menu?.kind === 'mention' ? menu.q : null;
  useEffect(() => {
    if (mentionQ === null) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void source.mentions(mentionQ, ac.signal).then(
        (files) => setMenu((m) => (m?.kind === 'mention' && m.q === mentionQ ? { ...m, files: files.slice(0, 8), at: 0 } : m)),
        () => {},
      );
    }, MENTION_WAIT_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [mentionQ, source.key]);

  const caretAt = (pos: number) =>
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(pos, pos);
    });

  const write = (value: string, caret: number) => {
    setText(value);
    setHist(null);
    void look(value, caret);
  };

  const pick = (i: number) => {
    clearBlurTimer();
    const m = shown(menu);
    if (!m) return;
    const caret = area.current?.selectionStart ?? text.length;
    if (m.kind === 'mention') {
      const picked = m.files[i];
      if (picked === undefined) return;
      const file = mentionText(picked);
      // A function, so a «$» in the name is not read as a pattern of the replacement.
      const before = text.slice(0, caret).replace(/@([^\s@]*)$/, () => `@${file} `);
      setText(before + text.slice(caret));
      closeMenu();
      caretAt(before.length);
      return;
    }
    const line = m.lines[i];
    if (!line) return;
    if (line.kind === 'command') {
      const next = withCommand(text, caret, line.c.name);
      setText(next.text);
      closeMenu();
      caretAt(next.caret);
      return;
    }
    const open = [...m.open, line.group];
    setMenu({ ...m, open, lines: menuLines(m.items, m.typed, open), at: i });
  };

  const insert = (ch: '@' | '/') => {
    clearBlurTimer();
    if (ch === '/') {
      const next = text.startsWith('/') ? text : `/${text}`;
      const pos = text.startsWith('/') ? /^\/\S*/.exec(next)![0].length : 1;
      write(next, pos);
      caretAt(pos);
      return;
    }
    const caret = area.current?.selectionStart ?? text.length;
    const lead = caret > 0 && !/\s$/.test(text.slice(0, caret)) ? ' ' : '';
    const next = `${text.slice(0, caret)}${lead}@${text.slice(caret)}`;
    const pos = caret + lead.length + 1;
    write(next, pos);
    caretAt(pos);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      opts.onShiftTab();
      return;
    }
    const m = shown(menu);
    if (m) {
      const n = m.kind === 'command' ? m.lines.length : m.files.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setMenu({ ...m, at: e.key === 'ArrowDown' ? Math.min(m.at + 1, n - 1) : Math.max(m.at - 1, 0) });
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        pick(m.at);
        return;
      }
      if (e.key === 'Escape') {
        // Only the menu closes: the Esc that cuts a turn must not hear this one.
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      opts.onEnter();
      return;
    }
    const h = opts.history;
    if (h && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && (text === '' || hist !== null) && h.sent.length) {
      e.preventDefault();
      const idx = hist === null ? h.sent.length : hist;
      const next = e.key === 'ArrowUp' ? Math.max(0, idx - 1) : idx + 1;
      if (next >= h.sent.length) {
        setHist(null);
        h.show('');
        return;
      }
      setHist(next);
      h.show(h.sent[next]!);
    }
  };

  return {
    area,
    menuId,
    menu: shown(menu),
    onInput: (e: Event) => {
      clearBlurTimer();
      const el = e.target as HTMLTextAreaElement;
      write(el.value, el.selectionStart);
    },
    onKeyDown,
    onFocus: clearBlurTimer,
    onBlur: () => {
      clearBlurTimer();
      blurTimer.current = setTimeout(closeMenu, BLUR_CLOSE_MS);
    },
    insert,
    pick,
    reset: () => {
      lookSeq.current++;
      setMenu(null);
      setHist(null);
    },
  };
}
