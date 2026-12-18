/** The one door of a remote connector's HTTP: a checked DNS lookup and the fetch that uses it. */
export { safeNet, type SafeNet } from './fetch.ts';
export { isThisComputer, safeLookup, type Resolve, type SafeLookupOptions } from './lookup.ts';
