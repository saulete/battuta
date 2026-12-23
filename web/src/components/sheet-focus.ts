import { createContext } from 'preact';
import { useContext } from 'preact/hooks';

/**
 * A sheet's detail that takes the focus on its own first action says so here, so the sheet leaves the
 * focus where the detail put it. The answer is whether it may: a sheet that came on its own, after
 * answering another, starts at its title. Without a provider (a detail drawn on its own), it may.
 */
export const SheetFocusContext = createContext<() => boolean>(() => true);

export const useSheetFocusClaim = (): (() => boolean) => useContext(SheetFocusContext);
