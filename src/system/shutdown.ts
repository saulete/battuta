/**
 * An orderly stop: close the app first, then always release what the start took (the lock, the
 * version mark). A close that fails must not leave the lock behind for the next start.
 */
export async function closeThenRelease(close: () => Promise<void>, release: () => Promise<void>): Promise<void> {
  try {
    await close();
  } finally {
    await release();
  }
}
