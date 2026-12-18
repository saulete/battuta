/**
 * The page's API: one object, as before it was split, and its types. The pieces live in `api/`;
 * `test/web-api-facade.test.ts` checks that no key is handed out twice.
 */
import { automationApi } from './api/automation.ts';
import { dashboardsApi } from './api/dashboards.ts';
import { deliverablesApi } from './api/deliverables.ts';
import { filesApi } from './api/files.ts';
import { flowRegisterApi } from './api/flow-register.ts';
import { flowsApi } from './api/flows.ts';
import { libraryApi } from './api/library.ts';
import { mailApi } from './api/mail.ts';
import { miscApi } from './api/misc.ts';
import { routinesApi } from './api/routines.ts';
import { serverApi } from './api/server.ts';
import { sessionsApi } from './api/sessions.ts';

export const api = {
  ...serverApi,
  ...sessionsApi,
  ...automationApi,
  ...filesApi,
  ...miscApi,
  ...routinesApi,
  ...deliverablesApi,
  ...dashboardsApi,
  ...libraryApi,
  ...mailApi,
  ...flowRegisterApi,
  ...flowsApi,
};

export { ApiError, errorCodeOf, forgetSession, hasSession, keepSession, localSignInAvailable, passkeyAvailable, post, redeemCode, request, sessionHeader, setSignedOutHandler, signInFromAddress, signOut, signInWithPasskey, startLocalSignIn, waitLocalSignIn } from './api/http.ts';
export type { LocalSignInError } from './api/http.ts';
export type * from './api/server.ts';
export type * from './api/sessions.ts';
export type * from './api/automation.ts';
export type * from './api/files.ts';
export type * from './api/misc.ts';
export type * from './api/routines.ts';
export type * from './api/deliverables.ts';
export type * from './api/dashboards.ts';
export type * from './api/library.ts';
export type * from './api/mail.ts';
export type * from './api/recipes.ts';
export type * from './api/flow-register.ts';
