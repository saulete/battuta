import { Component, type ComponentChildren } from 'preact';
import { reportClientError } from '../client-errors.ts';

/**
 * An app that breaks takes down only its own part (docs/spec.md, «Aplicaciones»): what the page asks
 * of an app while it draws Te toca, the rail, «Más», the palette or the lists of sessions goes through
 * here. Its failure goes to the server's log once per app and part; the page goes on without it.
 */

const told = new Set<string>();
function tell(app: string, what: string, error: unknown): void {
  const key = `${app}:${what}`;
  if (told.has(key)) return;
  told.add(key);
  console.error(`app ${app} (${what}):`, error);
  // The server's log names the app; the stack stays the app's own.
  const named = new Error(`app ${app} (${what}): ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof Error && error.stack) named.stack = error.stack;
  reportClientError(named, 'boundary');
}

/** What an app answers, or `fallback` when it throws. */
export function appCall<T>(app: string, what: string, ask: () => T, fallback: T): T {
  try { return ask(); } catch (e) { tell(app, what, e); return fallback; }
}

/** One of an app's parts drawn by the page (its strip, its panel, its places, a sheet): nothing when it breaks. */
export class AppPart extends Component<{ app: string; what: string; children?: ComponentChildren }, { failed: boolean }> {
  override state = { failed: false };

  static override getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    tell(this.props.app, this.props.what, error);
    if (!this.state.failed) this.setState({ failed: true });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
