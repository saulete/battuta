import { createContext } from 'preact';
import { useContext } from 'preact/hooks';

/**
 * A sheet's detail that takes the focus on its own first action says so here, so the sheet leaves the
 * focus where the detail put it. Without a provider (a detail drawn on its own), it asks for nothing.
 */
export const SheetFocusContext = createContext<() => void>(() => {});

export const useSheetFocusClaim = (): (() => void) => useContext(SheetFocusContext);
