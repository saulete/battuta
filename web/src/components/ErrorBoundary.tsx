import { Component, type ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { t, pageUpdated } from '../store.ts';
import { reportClientError } from '../client-errors.ts';
import { Button, EmptyPane } from '../design/primitives.tsx';

/**
 * What a screen shows when it broke while drawing (spec 4): never a blank page. Says so, offers to
 * reload, and says when the tab runs an older page than Battuta's (an update since it was opened).
 */
export function ScreenFailed({ whole = false }: { whole?: boolean }) {
  const tr = t.value;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { button.current?.focus(); }, []);
  return (
    <section class="screen-failed" role="alert">
      <EmptyPane
        icon="alert"
        title={tr(whole ? 'page.failedWhole' : 'page.failed')}
        body={tr(pageUpdated.value ? 'page.failedStale' : 'page.failedHint')}
        action={<Button ref={button} variant="primary" type="button" onClick={() => location.reload()}>{tr('page.reload')}</Button>}
      />
    </section>
  );
}

/**
 * Catches what a screen throws while drawing: the rail and the bars stay, the screen says it failed, and
 * the error goes to the server's log. `resetKey` is the address: going to another screen draws again,
 * without reloading. `whole`: the outermost one, around the whole page.
 */
export class ErrorBoundary extends Component<{ resetKey: string; whole?: boolean; children?: ComponentChildren }, { failed: boolean }> {
  override state = { failed: false };

  static override getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    reportClientError(error, 'boundary');
    if (!this.state.failed) this.setState({ failed: true });
  }

  override componentDidUpdate(prev: { resetKey: string }): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? <ScreenFailed whole={this.props.whole} /> : this.props.children;
  }
}
