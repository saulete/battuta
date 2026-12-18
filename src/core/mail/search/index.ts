/** Search in two steps and the pages beyond a folder's cap: the account's orders and the store's reads. */
export { MailSearches } from './queue.ts';
export { localSearch, ownedAccounts } from './local.ts';
export { searchAccount, searchAccounts, olderInFolder, visibleAccount } from './account.ts';
export { MailSearchError, type MailSearchErrorCode } from './errors.ts';
export { cleanSearchText, MAX_SEARCH_TEXT } from './text.ts';
