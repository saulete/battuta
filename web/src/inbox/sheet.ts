import { signal } from '@preact/signals';

/**
 * The Bandeja has a sheet open. The phone's bar only asks to close it when there is one: without a
 * sheet, «Bandeja» is ordinary navigation and removes the address's guide or project.
 */
export const inboxSheetOpen = signal(false);

/**
 * «Bandeja» pressed in the phone's bar while a sheet is open: the address does not change, so this
 * is how the workspace hears that the sheet has to close. The first value is no request.
 */
export const inboxListRequest = signal(0);

/** The phone's way back to the list when its address already says `#/your-turn` and a sheet is open. */
export const returnToInboxList = (): void => { inboxListRequest.value++; };
