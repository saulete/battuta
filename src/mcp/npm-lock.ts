import { createHash } from 'node:crypto';
import type { NpmPackage } from '../system/release-external.ts';

/**
 * The closed tree of each connector Battuta installs: the exact packages, their versions and the
 * integrity of each tarball, as a package-lock.json (version 3) would say. Nothing is resolved at
 * run time: an install takes these packages and no other, and a version that is not here is not
 * installed.
 *
 * Updating a connector is adding a tree here (and its version in the catalogue): the definition's
 * fingerprint includes this list, so a new tree asks the person's permissions again.
 */
export interface LockedTree {
  /** The catalogue entry's id. */
  id: string;
  version: string;
  /** `package-lock.json`'s format this list was taken from. */
  lockfileVersion: 3;
  /** The file the local server runs, inside its package (with `process.execPath`). */
  main: string;
  /** The root package first, then its whole tree, closed; nested ones after the package they sit in. */
  packages: readonly LockedPackage[];
}

/**
 * One package of a closed tree. `path`, only when npm nested it (a second version of a name another
 * package needs): where it sits under `node_modules`, as the lock's key says it without its first
 * `node_modules/` (`body-parser/node_modules/content-type`).
 */
export interface LockedPackage extends NpmPackage { path?: string }

/** `@modelcontextprotocol/server-filesystem@2.4.1`, the `latest` at the time, with its tree. */
const FILESYSTEM: LockedTree = {
  id: 'filesystem',
  version: '2.4.1',
  lockfileVersion: 3,
  main: 'dist/index.js',
  packages: [
    { name: '@modelcontextprotocol/server-filesystem', version: '2.4.1', integrity: 'sha512-77Az42zbdj97BPS+3d0gGc74BoYxhR/tY1SodV7VjhZRbJt8PTeQtZfPOZncXXOVuUc8rY+BdFgIeaFwo8IzZg==' },
    { name: '@hono/node-server', version: '2.1.11', integrity: 'sha512-KzKz9vl4vvr1vgLHamj+g5uonbrj5NwAdO3yzOS6cd2HjALVeOgTgeZOyAzNxejbkfOOPIcvuf/Tg8l1pEFLog==' },
    { name: '@isaacs/nonrecursive-glob-match', version: '1.1.0', integrity: 'sha512-GPm/Dbvk5RLmhRnxXIa7nTpK0xtl4E0wj0MslsuNiJ1FIROU+2+9lgUC/dgF7Ey4QCWhfEsgxilMRMCdHPfDfw==' },
    { name: '@modelcontextprotocol/core', version: '2.4.0', integrity: 'sha512-z8QBKqdfXLPzkLQuG4xp8hrVEMm1PZ1IgxMN2sMbJiFiAKOWXnAzogXn2W4aqIBlP1ea6U5yiqVquvUNM1Cj6Q==' },
    { name: '@modelcontextprotocol/node', version: '2.1.2', integrity: 'sha512-IIcIqBpr6NCQQs5DgJTgvbSOAw+3iaR/uquqg+e0nXCdudfjPg/80x0TseUnQx14AUAtE4fsJCEpJKPyb6WPVA==' },
    { name: '@modelcontextprotocol/server', version: '2.4.0', integrity: 'sha512-rgR9yxSaAJ+bcsi/XroT/S2AfPiIWloXAnrdfYSCms9ivVju0ishu/wW0J21Ho6+ZOR1r7RyeRbjiRuF87ix5Q==' },
    { name: 'balanced-match', version: '4.0.4', integrity: 'sha512-BLrgEcRTwX2o6gGxGOCNyMvGSp35YofuYzw9h1IMTRmKqttAZZVU67bdb9Pr2vUHA8+j3i2tJfjO6C6+4myGTA==' },
    { name: 'brace-expansion', version: '5.1.0', integrity: 'sha512-aa11Dv491GKnYqxaul3aRJ0szew7yMJMfZPnqD44NjGrZXoj62l41OEDDpdpC4eE2P88vBFfLuSyRhpG91NUvg==' },
    { name: 'diff', version: '8.0.4', integrity: 'sha512-DPi0FmjiSU5EvQV0++GFDOJ9ASQUVFh5kD+OzOnYdi7n3Wpm9hWWGfB/O2blfHcMVTL5WkQXSnRiK9makhrcnw==' },
    { name: 'hono', version: '4.13.23', integrity: 'sha512-OS90dj7dcsftEEWCOef8jRbnHE5lbrOq0hNRqjSyPsOnaGZvvfof1KS05hQNb4kUOCfDq1mG3PmHoX37DMnHQg==' },
    { name: 'minimatch', version: '11.0.9', integrity: 'sha512-KCFkfyjqerNlSstjlhIGNXIKZGA/6O4V4RlhZ+Dsr621SPPw0mzlypE9D9ZOoPiVefHID+j7/XuMMlqfD/F60Q==' },
    { name: 'zod', version: '4.6.7', integrity: 'sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==' },
  ],
};

/**
 * `@brave/brave-search-mcp-server@2.2.0` (Brave's own, MIT), the `latest` at the time, with its tree
 * as `npm install --package-lock-only --ignore-scripts` closed it: 97 packages from the npm registry,
 * none with install scripts, none for one system only. `content-type` comes twice: 1.0.5 at the top
 * and 2.1.0 nested under the three packages that ask for it.
 */
const BRAVE_SEARCH: LockedTree = {
  id: 'brave-search',
  version: '2.2.0',
  lockfileVersion: 3,
  main: 'dist/index.js',
  packages: [
    { name: '@brave/brave-search-mcp-server', version: '2.2.0', integrity: 'sha512-1zklLPvVCqQKYN3GsdP4c/EBQ4MrcGHBDv3pFth8naoPEp9AKkJ9ns/2Y+0TUvAkMm73nd1dwXlENJkZZFTjSg==' },
    { name: '@hono/node-server', version: '2.1.11', integrity: 'sha512-KzKz9vl4vvr1vgLHamj+g5uonbrj5NwAdO3yzOS6cd2HjALVeOgTgeZOyAzNxejbkfOOPIcvuf/Tg8l1pEFLog==' },
    { name: '@modelcontextprotocol/sdk', version: '1.32.2', integrity: 'sha512-SWsVtH/0vULSQStoZ6xxH2K09Li8fXYTMC64ZeogCdpZ3XSi1eCPOByV1OpuJxuI3OcmHhosDWYyii07tpPsLw==' },
    { name: 'accepts', version: '2.0.0', integrity: 'sha512-5cvg6CtKwfgdmVqY1WIiXKc3Q1bkRqGLi+2W/6ao+6Y7gu/RCwRuAhGEzh5B4KlszSuTLgZYuqFqo5bImjNKng==' },
    { name: 'ajv', version: '8.20.0', integrity: 'sha512-Thbli+OlOj+iMPYFBVBfJ3OmCAnaSyNn4M1vz9T6Gka5Jt9ba/HIR56joy65tY6kx/FCF5VXNB819Y7/GUrBGA==' },
    { name: 'ajv-formats', version: '3.0.1', integrity: 'sha512-8iUql50EUR+uUcdRQ3HDqa6EVyo3docL8g5WJ3FNcWmu62IbkGUue/pEyLBW8VGKKucTPgqeks4fIU1DA4yowQ==' },
    { name: 'body-parser', version: '2.4.0', integrity: 'sha512-Ifk1KcLrxaGt1occQagQNFNNOqRt1LFuehEnHHzB8Z6cRgIxRU1TBaiIsUiCdA+gy5PL7Y1IX31DNKkRmxtXjQ==' },
    { name: 'bytes', version: '3.1.2', integrity: 'sha512-/Nf7TyzTx6S3yRJObOAV7956r8cr2+Oj8AC5dt8wSP3BQAoeX58NoHyCU8P8zGkNXStjTSi6fzO6F0pBdcYbEg==' },
    { name: 'call-bind-apply-helpers', version: '1.0.2', integrity: 'sha512-Sp1ablJ0ivDkSzjcaJdxEunN5/XvksFJ2sMBFfq6x0ryhQV/2b/KwFe21cMpmHtPOSij8K99/wSfoEuTObmuMQ==' },
    { name: 'call-bound', version: '1.0.4', integrity: 'sha512-+ys997U96po4Kx/ABpBCqhA9EuxJaQWDQg7295H4hBphv3IZg0boBKuwYpt4YXp6MZ5AmZQnU/tyMTlRpaSejg==' },
    { name: 'commander', version: '14.0.3', integrity: 'sha512-H+y0Jo/T1RZ9qPP4Eh1pkcQcLRglraJaSLoyOtHxu6AapkjWVCy2Sit1QQ4x3Dng8qDlSsZEet7g5Pq06MvTgw==' },
    { name: 'content-disposition', version: '1.1.0', integrity: 'sha512-5jRCH9Z/+DRP7rkvY83B+yGIGX96OYdJmzngqnw2SBSxqCFPd0w2km3s5iawpGX8krnwSGmF0FW5Nhr0Hfai3g==' },
    { name: 'content-type', version: '1.0.5', integrity: 'sha512-nTjqfcBFEipKdXCv4YDQWCfmcLZKm81ldF0pAopTvyrFGVbcR6P/VAAd5G7N+0tTr8QqiU0tFadD6FK4NtJwOA==' },
    { name: 'cookie', version: '0.7.2', integrity: 'sha512-yki5XnKuf750l50uGTllt6kKILY4nQ1eNIQatoXEByZ5dWgnKqbnqmTrBE5B4N7lrMJKQ2ytWMiTO2o0v6Ew/w==' },
    { name: 'cookie-signature', version: '1.2.2', integrity: 'sha512-D76uU73ulSXrD1UXF4KE2TMxVVwhsnCgfAyTg9k8P6KGZjlXKrOLe4dJQKI3Bxi5wjesZoFXJWElNWBjPZMbhg==' },
    { name: 'cors', version: '2.8.6', integrity: 'sha512-tJtZBBHA6vjIAaF6EnIaq6laBBP9aq/Y3ouVJjEfoHbRBcHBAHYcMh/w8LDrk2PvIMMq8gmopa5D4V8RmbrxGw==' },
    { name: 'cross-spawn', version: '7.1.2', integrity: 'sha512-8BPK2r+sKWC8sDinRwLwrFMq2lXTBBwzYYEB9LiCznfMurOi4FOvQflq3XOLGG+HPdMSVpe+k/s96+AtDEOgPg==' },
    { name: 'debug', version: '4.4.3', integrity: 'sha512-RGwwWnwQvkVfavKVt22FGLw+xYSdzARwm0ru6DhTVA3umU5hZc28V3kO4stgYryrTlLpuvgI9GiijltAjNbcqA==' },
    { name: 'depd', version: '2.0.0', integrity: 'sha512-g7nH6P6dyDioJogAAGprGpCtVImJhpPk/roCzdb3fIh61/s/nPsfR6onyMwkCAR/OlC3yBC0lESvUoQEAssIrw==' },
    { name: 'dotenv', version: '17.3.1', integrity: 'sha512-IO8C/dzEb6O3F9/twg6ZLXz164a2fhTnEWb95H23Dm4OuN+92NmEAlTrupP9VW6Jm3sO26tQlqyvyi4CsnY9GA==' },
    { name: 'dunder-proto', version: '1.0.1', integrity: 'sha512-KIN/nDJBQRcXw0MLVhZE9iQHmG68qAVIBg9CqmUYjmQIhgij9U5MFvrqkUL5FbtyyzZuOeOt0zdeRe4UY7ct+A==' },
    { name: 'ee-first', version: '1.1.1', integrity: 'sha512-WMwm9LhRUo+WUaRN+vRuETqG89IgZphVSNkdFgeb6sS/E4OrDIN7t48CAewSHXc6C8lefD8KKfr5vY61brQlow==' },
    { name: 'encodeurl', version: '2.0.3', integrity: 'sha512-mIteYONiEfc4xWf2F1WXovh1c8npzS00vNeiUPdwFF+QlVJni+gNvpQltLMQhob8rew/bWWc/bGTuUr0EUGt0w==' },
    { name: 'es-define-property', version: '1.0.1', integrity: 'sha512-e3nRfgfUZ4rNGL232gUgX06QNyyez04KdjFrF+LTRoOXmrOgFKDg4BCdsjW8EnT69eqdYGmRpJwiPVYNrCaW3g==' },
    { name: 'es-errors', version: '1.3.0', integrity: 'sha512-Zf5H2Kxt2xjTvbJvP2ZWLEICxA6j+hAmMzIlypy4xcBg1vKVnx89Wy0GbS+kf5cwCVFFzdCFh2XSCFNULS6csw==' },
    { name: 'es-object-atoms', version: '1.1.2', integrity: 'sha512-HWcBoN6NileqtSydK2FqHbS/LoDd2pqrnQHLyJzBj4kOp/ky2MWMN694xOfkK8/SnUsW2DH7EfyVlydKCsm1Zw==' },
    { name: 'escape-html', version: '1.0.3', integrity: 'sha512-NiSupZ4OeuGwr68lGIeym/ksIZMJodUGOSCZ/FSnTxcrekbvqrgdUxlJOMpijaKZVjAJrWrGs/6Jy8OMuyj9ow==' },
    { name: 'etag', version: '1.8.1', integrity: 'sha512-aIL5Fx7mawVa300al2BnEE4iNvo1qETxLrPI/o05L7z6go7fCw1J6EQmbK4FmJ2AS7kgVF/KEZWufBfdClMcPg==' },
    { name: 'eventsource', version: '3.0.7', integrity: 'sha512-CRT1WTyuQoD771GW56XEZFQ/ZoSfWid1alKGDYMmkt2yl8UXrVR4pspqWNEcqKvVIzg6PAltWjxcSSPrboA4iA==' },
    { name: 'eventsource-parser', version: '3.1.1', integrity: 'sha512-EKN1vKAMcZ8MlYMpaNuxN6R9yakzH6uajHcHVTqWJzvu5pWw9DyhbP35HH8MVBQ+dZjAfDxk+A8NiR9KWaXiyQ==' },
    { name: 'express', version: '5.2.1', integrity: 'sha512-hIS4idWWai69NezIdRt2xFVofaF4j+6INOpJlVOLDO8zXGpUVEVzIYk12UUi2JzjEzWL3IOAxcTubgz9Po0yXw==' },
    { name: 'express-rate-limit', version: '8.7.5', integrity: 'sha512-wi+v38cx2EqD0JnhE/e74o5tFqKWUOAPFJIgyEiqJ8v2MNpoOAA3kI2hXYOI+YM+HE5yqbdAlVxm2GqOIeYOgA==' },
    { name: 'fast-deep-equal', version: '3.1.3', integrity: 'sha512-f3qQ9oQy9j2AhBe/H9VC91wLmKBCCU/gDOnKNAYG5hswO7BLKj09Hc5HYNz9cGI++xlpDCIgDaitVs03ATR84Q==' },
    { name: 'fast-uri', version: '3.1.9', integrity: 'sha512-hS/0Wt3Ya043oKXs0sIxrMpKQITXhMLIrVAKKXi4gozGC9v7YRWVnXIZzjNPTO02M9BdxLCWqK1yRXgNziVyJQ==' },
    { name: 'finalhandler', version: '2.1.1', integrity: 'sha512-S8KoZgRZN+a5rNwqTxlZZePjT/4cnm0ROV70LedRHZ0p8u9fRID0hJUZQpkKLzro8LfmC8sx23bY6tVNxv8pQA==' },
    { name: 'forwarded', version: '0.2.0', integrity: 'sha512-buRG0fpBtRHSTCOASe6hD258tEubFoRLb4ZNA6NxMVHNw2gOcwHo9wyablzMzOA5z9xA9L1KNjk/Nt6MT9aYow==' },
    { name: 'fresh', version: '2.0.0', integrity: 'sha512-Rx/WycZ60HOaqLKAi6cHRKKI7zxWbJ31MhntmtwMoaTeF7XFH9hhBp8vITaMidfljRQ6eYWCKkaTK+ykVJHP2A==' },
    { name: 'function-bind', version: '1.1.2', integrity: 'sha512-7XHNxH7qX9xG5mIwxkhumTox/MIRNcOgDrxWsMt2pAr23WHp6MrRlN7FBSFpCpr+oVO0F744iUgR82nJMfG2SA==' },
    { name: 'get-intrinsic', version: '1.3.0', integrity: 'sha512-9fSjSaos/fRIVIp+xSJlE6lfwhES7LNtKaCBIamHsjr2na1BiABJPo0mOjjz8GJDURarmCPGqaiVg5mfjb98CQ==' },
    { name: 'get-proto', version: '1.0.1', integrity: 'sha512-sTSfBjoXBp89JvIKIefqw7U2CCebsc74kiY6awiGogKtoSGbgjYE/G/+l9sF3MWFPNc9IcoOC4ODfKHfxFmp0g==' },
    { name: 'gopd', version: '1.2.0', integrity: 'sha512-ZUKRh6/kUFoAiTAtTYPZJ3hw9wNxx+BIBOijnlG9PnrJsCcSjs1wyyD6vJpaYtgnzDrKYRSqf3OO6Rfa93xsRg==' },
    { name: 'has-symbols', version: '1.1.0', integrity: 'sha512-1cDNdwJ2Jaohmb3sg4OmKaMBwuC48sYni5HUw2DvsC8LjGTLK9h+eb1X6RyuOHe4hT0ULCW68iomhjUoKUqlPQ==' },
    { name: 'hasown', version: '2.0.4', integrity: 'sha512-T2UbfbBEF32wiepXIsMlTW9+dDYC6wMh/t/vYA4tuOMKqWz/n3vr1NFSxQiyP+zk2mXsoMA/i/7qV6LKut1t1A==' },
    { name: 'hono', version: '4.13.23', integrity: 'sha512-OS90dj7dcsftEEWCOef8jRbnHE5lbrOq0hNRqjSyPsOnaGZvvfof1KS05hQNb4kUOCfDq1mG3PmHoX37DMnHQg==' },
    { name: 'http-errors', version: '2.0.1', integrity: 'sha512-4FbRdAX+bSdmo4AUFuS0WNiPz8NgFt+r8ThgNWmlrjQjt1Q7ZR9+zTlce2859x4KSXrwIsaeTqDoKQmtP8pLmQ==' },
    { name: 'iconv-lite', version: '0.7.3', integrity: 'sha512-IKXpvIzjnC9XTAUbVBcMfGS0EPaIXtW6v+zr+RRp+hqULEpo0owZax6wyRwPOJbWbzjYspQwusTsfVr0ifh4uQ==' },
    { name: 'inherits', version: '2.0.4', integrity: 'sha512-k/vGaX4/Yla3WzyMCvTQOXYeIHvqOKtnqBduzTHpzpQZzAskKMhZ2K+EnBiSM9zGSoIFeMpXKxa4dYeZIQqewQ==' },
    { name: 'ip-address', version: '10.7.7', integrity: 'sha512-He15rAs4jip5AEAz7XM9L+S6Y8LBMIDj6YewbYuJfmDnOCKWb+3TLOGnHFBTAIW7wpm5ohtZ+Xyo5PEaG+O2vQ==' },
    { name: 'ipaddr.js', version: '1.9.1', integrity: 'sha512-0KI/607xoxSToH7GjN1FfSbLoU0+btTicjsQSWQlh/hZykN8KpmMf7uYwPW3R+akZ6R/w18ZlXSHBYXiYUPO3g==' },
    { name: 'is-promise', version: '4.0.0', integrity: 'sha512-hvpoI6korhJMnej285dSg6nu1+e6uxs7zG3BYAm5byqDsgJNWwxzM6z6iZiAgQR4TJ30JmBTOwqZUw3WlyH3AQ==' },
    { name: 'isexe', version: '2.0.0', integrity: 'sha512-RHxMLp9lnKHGHRng9QFhRCMbYAcVpn69smSGcq3f36xjgVVWThj4qqLbTLlq7Ssj8B+fIQ1EuCEGI2lKsyQeIw==' },
    { name: 'jose', version: '6.2.18', integrity: 'sha512-doV4thUwgkrycJH4yLeqwTGIIZphHl+pk7CPReuMIhYhncmgzdko85MaCG4YQFTxqMFr1/oEH32tZuKKovcDEg==' },
    { name: 'json-schema-traverse', version: '1.0.0', integrity: 'sha512-NM8/P9n3XjXhIZn1lLhkFaACTOURQXjWhV4BA/RnOv8xvgqtqpAX9IO4mRQxSx1Rlo4tqzeqb0sOlruaOy3dug==' },
    { name: 'json-schema-typed', version: '8.0.2', integrity: 'sha512-fQhoXdcvc3V28x7C7BMs4P5+kNlgUURe2jmUT1T//oBRMDrqy1QPelJimwZGo7Hg9VPV3EQV5Bnq4hbFy2vetA==' },
    { name: 'math-intrinsics', version: '1.1.0', integrity: 'sha512-/IXtbwEk5HTPyEwyKX6hGkYXxM9nbj64B+ilVJnC/R6B0pH5G4V3b0pVbL7DBj4tkhBAppbQUlf6F6Xl9LHu1g==' },
    { name: 'media-typer', version: '1.1.1', integrity: 'sha512-yz3xRaG20c6/BOzvYoDaGtPmGscs7YivItZEEqe6GbwNfHuxu9YNmvnEkMzKldAGY4/80pRcQRZSEnhquk9XuQ==' },
    { name: 'merge-descriptors', version: '2.0.0', integrity: 'sha512-Snk314V5ayFLhp3fkUREub6WtjBfPdCPY1Ln8/8munuLuiYhsABgBVWsozAG+MWMbVEvcdcpbi9R7ww22l9Q3g==' },
    { name: 'mime-db', version: '1.54.0', integrity: 'sha512-aU5EJuIN2WDemCcAp2vFBfp/m4EAhWJnUNSSw0ixs7/kXbd6Pg64EmwJkNdFhB8aWt1sH2CTXrLxo/iAGV3oPQ==' },
    { name: 'mime-types', version: '3.0.2', integrity: 'sha512-Lbgzdk0h4juoQ9fCKXW4by0UJqj+nOOrI9MJ1sSj4nI8aI2eo1qmvQEie4VD1glsS250n15LsWsYtCugiStS5A==' },
    { name: 'ms', version: '2.1.3', integrity: 'sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==' },
    { name: 'negotiator', version: '1.1.0', integrity: 'sha512-NMPBRMJgiQHjbd8phG3Vebdx4kZ1H121rbl5IkMqeOsahptB9BKo/d7oJ3zTXqTgagn2bWlNSXkh0QUGM31RYg==' },
    { name: 'object-assign', version: '4.1.1', integrity: 'sha512-rJgTQnkUnH1sFw8yT6VSU3zD3sWmu6sZhIseY8VX+GRu3P6F7Fu+JNDoXfklElbLJSnc3FUQHVe4cU5hj+BcUg==' },
    { name: 'object-inspect', version: '1.14.0', integrity: 'sha512-IVgHNlp/jwQX271+Xzoq9LZNTWXxZK+cEOrGBOBxXNbn7fapnZ+Ts6TVMgNOuAezwG2wdtnMX97tTPK6VEnuOQ==' },
    { name: 'on-finished', version: '2.4.2', integrity: 'sha512-ATWUv387i+nLD49EiDoOft5scf32Vsdz3ktrQJG9bi7jRFmaXTssvyvj1EmeKVVgvesbqUtvQQvaS2TpTukAZQ==' },
    { name: 'once', version: '1.4.0', integrity: 'sha512-lNaJgI+2Q5URQBkccEKHTQOPaXdUxnZZElQTZY0MFUAuaEqe1E+Nyvgdz/aIyNi6Z9MzO5dv1H8n58/GELp3+w==' },
    { name: 'parseurl', version: '1.3.3', integrity: 'sha512-CiyeOxFT/JZyN5m0z9PfXw4SCBJ6Sygz1Dpl0wqjlhDEGGBP1GnsUVEL0p63hoG1fcj3fHynXi9NYO4nWOL+qQ==' },
    { name: 'path-key', version: '3.1.1', integrity: 'sha512-ojmeN0qd+y0jszEtoY48r0Peq5dwMEkIlCOu6Q5f41lfkswXuKtYrhgoTpLnyIcHm24Uhqx+5Tqm2InSwLhE6Q==' },
    { name: 'path-to-regexp', version: '8.4.2', integrity: 'sha512-qRcuIdP69NPm4qbACK+aDogI5CBDMi1jKe0ry5rSQJz8JVLsC7jV8XpiJjGRLLol3N+R5ihGYcrPLTno6pAdBA==' },
    { name: 'pkce-challenge', version: '5.0.2', integrity: 'sha512-vCc54+qyIfKC5e2UN28AZKElwqjLINgiIV3RKI8pDu93TjaAJoB3QrgMzEBouy8yOKsXVXdAinO1QArJf9x5WA==' },
    { name: 'proxy-addr', version: '2.0.8', integrity: 'sha512-5nnx0yGyVUcY6t9RnWcARWtwT9F1D8O9rt08htPvnd49W1IgZtmLkhu9WfMzQj1cFxjHIO6connUNVW5k7AVyQ==' },
    { name: 'qs', version: '6.17.1', integrity: 'sha512-jd3COkaKVgGUW+ZHyEHCG9bH7RoaaiWuMgzsIBjUMVjLAaWGWpoUAVwljVvBHxRu/2qEHnadLGZrkutYUBPQJA==' },
    { name: 'range-parser', version: '1.3.0', integrity: 'sha512-hek2mFQpPuI4E1BBKrSto+BU3e3x4xuarsbiwr3+lf7p44juvFMV0XFWQAP3xUyqXA4RrXLIoaSUGbSt056ZMw==' },
    { name: 'raw-body', version: '3.0.2', integrity: 'sha512-K5zQjDllxWkf7Z5xJdV0/B0WTNqx6vxG70zJE4N0kBs4LovmEYWJzQGxC9bS9RAKu3bgM40lrd5zoLJ12MQ5BA==' },
    { name: 'require-from-string', version: '2.0.2', integrity: 'sha512-Xf0nWe6RseziFMu+Ap9biiUbmplq6S9/p+7w7YXP/JBHhrUDDUhwa+vANyubuqfZWTveU//DYVGsDG7RKL/vEw==' },
    { name: 'router', version: '2.3.0', integrity: 'sha512-bpowRfGjEPe8t9R6fJIzhwmyCGAXwKvxBUsgJm+bJukwdcWmUXbMo7p22w7aYmQBPQTUMNqMV39YX0kMou3z8w==' },
    { name: 'safer-buffer', version: '2.1.2', integrity: 'sha512-YZo3K82SD7Riyi0E1EQPojLz7kpepnSQI9IyPbHHg1XXXevb5dJI7tpyN2ADxGcQbHG7vcyRHk0cbwqcQriUtg==' },
    { name: 'send', version: '1.2.1', integrity: 'sha512-1gnZf7DFcoIcajTjTwjwuDjzuz4PPcY2StKPlsGAQ1+YH20IRVrBaXSWmdjowTJ6u8Rc01PoYOGHXfP1mYcZNQ==' },
    { name: 'serve-static', version: '2.2.1', integrity: 'sha512-xRXBn0pPqQTVQiC8wyQrKs2MOlX24zQ0POGaj0kultvoOCstBQM5yvOhAVSUwOMjQtTvsPWoNCHfPGwaaQJhTw==' },
    { name: 'setprototypeof', version: '1.2.0', integrity: 'sha512-E5LDX7Wrp85Kil5bhZv46j8jOeboKq5JMmYM3gVGdGH8xFpPWXUMsNrlODCrkoxMEeNi/XZIwuRvY4XNwYMJpw==' },
    { name: 'shebang-command', version: '2.0.0', integrity: 'sha512-kHxr2zZpYtdmrN1qDjrrX/Z1rR1kG8Dx+gkpK1G4eXmvXswmcE1hTWBWYUzlraYw1/yZp6YuDY77YtvbN0dmDA==' },
    { name: 'shebang-regex', version: '3.0.0', integrity: 'sha512-7++dFhtcx3353uBaq8DDR4NuxBetBzC7ZQOhmTQInHEd6bSrXdiEyzCvG07Z44UYdLShWUyXt5M/yhz8ekcb1A==' },
    { name: 'side-channel', version: '1.1.1', integrity: 'sha512-6x6dK6zJdpTzF4sQeNYxwtvBzf6Eg4GtlesS94HOvTudUeyK2WXAaIfmDgsyslYrRBeFIlsi54AYsFGUuhmvrQ==' },
    { name: 'side-channel-list', version: '1.0.1', integrity: 'sha512-mjn/0bi/oUURjc5Xl7IaWi/OJJJumuoJFQJfDDyO46+hBWsfaVM65TBHq2eoZBhzl9EchxOijpkbRC8SVBQU0w==' },
    { name: 'side-channel-map', version: '1.0.1', integrity: 'sha512-VCjCNfgMsby3tTdo02nbjtM/ewra6jPHmpThenkTYh8pG9ucZ/1P8So4u4FGBek/BjpOVsDCMoLA/iuBKIFXRA==' },
    { name: 'side-channel-weakmap', version: '1.0.2', integrity: 'sha512-WPS/HvHQTYnHisLo9McqBHOJk2FkHO/tlpvldyrnem4aeQp4hai3gythswg6p01oSoTl58rcpiFAjF2br2Ak2A==' },
    { name: 'statuses', version: '2.0.2', integrity: 'sha512-DvEy55V3DB7uknRo+4iOGT5fP1slR8wQohVdknigZPMpMstaKJQWhwiYBACJE3Ul2pTnATihhBYnRhZQHGBiRw==' },
    { name: 'toidentifier', version: '1.0.1', integrity: 'sha512-o5sSPKEkg/DIQNmH43V0/uerLrpzVedkUh8tGNvaeXpfpuwjKenlSox/2O/BTlZUtEe+JG7s5YhEz608PlAHRA==' },
    { name: 'type-is', version: '2.1.0', integrity: 'sha512-faYHw0anBbc/kWF3zFTEnxSFOAGUX9GFbOBthvDdLsIlEoWOFOtS0zgCiQYwIskL9iGXZL3kAXD8OoZ4GmMATA==' },
    { name: 'unpipe', version: '1.0.0', integrity: 'sha512-pjy2bYhSsufwWlKwPc+l3cN7+wuJlK6uz0YdJEOlQDbl6jo/YlPi4mb8agUkVC8BF7V8NuzeyPNqRksA3hztKQ==' },
    { name: 'vary', version: '1.1.2', integrity: 'sha512-BNGbWLfd0eUPabhkXUVm0j8uuvREyTh5ovRa/dyow/BqAbZJyC+5fU+IzQOzmAKzYqYRAISoRhdQr3eIZ/PXqg==' },
    { name: 'which', version: '2.0.2', integrity: 'sha512-BLI3Tl1TW3Pvl70l3yq3Y64i+awpwXqsGBYWkkqMtnbXgrMD+yj7rhW0kuEDxzJaYXGjEW5ogapKNMEKNMjibA==' },
    { name: 'wrappy', version: '1.0.2', integrity: 'sha512-l4Sp/DRseor9wL6EvV2+TuQn63dMkPjZ/sp9XkghTEbV9KlPS1xUsZ3u7/IQO4wxtcFB4bgpQPRcR3QCvezPcQ==' },
    { name: 'zod', version: '4.6.7', integrity: 'sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==' },
    { name: 'zod-to-json-schema', version: '3.25.2', integrity: 'sha512-O/PgfnpT1xKSDeQYSCfRI5Gy3hPf91mKVDuYLUHZJMiDFptvP41MSnWofm8dnCm0256ZNfZIM7DSzuSMAFnjHA==' },
    { name: 'content-type', version: '2.1.0', integrity: 'sha512-mj7UPXE0jaqaOsukNZRUEfEi2AcL7C/vwmwcHV0O97eO1E1pxBZuyjlZrx5seTaNBg1U6+o35wpa35Qfcc+7ag==', path: 'body-parser/node_modules/content-type' },
    { name: 'content-type', version: '2.1.0', integrity: 'sha512-mj7UPXE0jaqaOsukNZRUEfEi2AcL7C/vwmwcHV0O97eO1E1pxBZuyjlZrx5seTaNBg1U6+o35wpa35Qfcc+7ag==', path: 'negotiator/node_modules/content-type' },
    { name: 'content-type', version: '2.1.0', integrity: 'sha512-mj7UPXE0jaqaOsukNZRUEfEi2AcL7C/vwmwcHV0O97eO1E1pxBZuyjlZrx5seTaNBg1U6+o35wpa35Qfcc+7ag==', path: 'type-is/node_modules/content-type' },
  ],
};

export const TREES: readonly LockedTree[] = [FILESYSTEM, BRAVE_SEARCH];

/**
 * The licence each package of a closed tree declares in its `package.json`, by `name@version`: the
 * install refuses a tarball that declares another, and the tests check each one (or its review
 * below) against the allowed list (`src/shared/licenses.ts`).
 */
export const TREE_LICENSES: Readonly<Record<string, string>> = {
  '@brave/brave-search-mcp-server@2.2.0': 'MIT',
  '@hono/node-server@2.1.11': 'MIT',
  '@isaacs/nonrecursive-glob-match@1.1.0': 'BlueOak-1.0.0',
  '@modelcontextprotocol/core@2.4.0': 'Apache-2.0',
  '@modelcontextprotocol/node@2.1.2': 'Apache-2.0',
  '@modelcontextprotocol/sdk@1.32.2': 'MIT',
  '@modelcontextprotocol/server-filesystem@2.4.1': 'SEE LICENSE IN LICENSE',
  '@modelcontextprotocol/server@2.4.0': 'Apache-2.0',
  'accepts@2.0.0': 'MIT',
  'ajv-formats@3.0.1': 'MIT',
  'ajv@8.20.0': 'MIT',
  'balanced-match@4.0.4': 'MIT',
  'body-parser@2.4.0': 'MIT',
  'brace-expansion@5.1.0': 'MIT',
  'bytes@3.1.2': 'MIT',
  'call-bind-apply-helpers@1.0.2': 'MIT',
  'call-bound@1.0.4': 'MIT',
  'commander@14.0.3': 'MIT',
  'content-disposition@1.1.0': 'MIT',
  'content-type@1.0.5': 'MIT',
  'content-type@2.1.0': 'MIT',
  'cookie-signature@1.2.2': 'MIT',
  'cookie@0.7.2': 'MIT',
  'cors@2.8.6': 'MIT',
  'cross-spawn@7.1.2': 'MIT',
  'debug@4.4.3': 'MIT',
  'depd@2.0.0': 'MIT',
  'diff@8.0.4': 'BSD-3-Clause',
  'dotenv@17.3.1': 'BSD-2-Clause',
  'dunder-proto@1.0.1': 'MIT',
  'ee-first@1.1.1': 'MIT',
  'encodeurl@2.0.3': 'MIT',
  'es-define-property@1.0.1': 'MIT',
  'es-errors@1.3.0': 'MIT',
  'es-object-atoms@1.1.2': 'MIT',
  'escape-html@1.0.3': 'MIT',
  'etag@1.8.1': 'MIT',
  'eventsource-parser@3.1.1': 'MIT',
  'eventsource@3.0.7': 'MIT',
  'express-rate-limit@8.7.5': 'MIT',
  'express@5.2.1': 'MIT',
  'fast-deep-equal@3.1.3': 'MIT',
  'fast-uri@3.1.9': 'BSD-3-Clause',
  'finalhandler@2.1.1': 'MIT',
  'forwarded@0.2.0': 'MIT',
  'fresh@2.0.0': 'MIT',
  'function-bind@1.1.2': 'MIT',
  'get-intrinsic@1.3.0': 'MIT',
  'get-proto@1.0.1': 'MIT',
  'gopd@1.2.0': 'MIT',
  'has-symbols@1.1.0': 'MIT',
  'hasown@2.0.4': 'MIT',
  'hono@4.13.23': 'MIT',
  'http-errors@2.0.1': 'MIT',
  'iconv-lite@0.7.3': 'MIT',
  'inherits@2.0.4': 'ISC',
  'ip-address@10.7.7': 'MIT',
  'ipaddr.js@1.9.1': 'MIT',
  'is-promise@4.0.0': 'MIT',
  'isexe@2.0.0': 'ISC',
  'jose@6.2.18': 'MIT',
  'json-schema-traverse@1.0.0': 'MIT',
  'json-schema-typed@8.0.2': 'BSD-2-Clause',
  'math-intrinsics@1.1.0': 'MIT',
  'media-typer@1.1.1': 'MIT',
  'merge-descriptors@2.0.0': 'MIT',
  'mime-db@1.54.0': 'MIT',
  'mime-types@3.0.2': 'MIT',
  'minimatch@11.0.9': 'BlueOak-1.0.0',
  'ms@2.1.3': 'MIT',
  'negotiator@1.1.0': 'MIT',
  'object-assign@4.1.1': 'MIT',
  'object-inspect@1.14.0': 'MIT',
  'on-finished@2.4.2': 'MIT',
  'once@1.4.0': 'ISC',
  'parseurl@1.3.3': 'MIT',
  'path-key@3.1.1': 'MIT',
  'path-to-regexp@8.4.2': 'MIT',
  'pkce-challenge@5.0.2': 'MIT',
  'proxy-addr@2.0.8': 'MIT',
  'qs@6.17.1': 'BSD-3-Clause',
  'range-parser@1.3.0': 'MIT',
  'raw-body@3.0.2': 'MIT',
  'require-from-string@2.0.2': 'MIT',
  'router@2.3.0': 'MIT',
  'safer-buffer@2.1.2': 'MIT',
  'send@1.2.1': 'MIT',
  'serve-static@2.2.1': 'MIT',
  'setprototypeof@1.2.0': 'ISC',
  'shebang-command@2.0.0': 'MIT',
  'shebang-regex@3.0.0': 'MIT',
  'side-channel-list@1.0.1': 'MIT',
  'side-channel-map@1.0.1': 'MIT',
  'side-channel-weakmap@1.0.2': 'MIT',
  'side-channel@1.1.1': 'MIT',
  'statuses@2.0.2': 'MIT',
  'toidentifier@1.0.1': 'MIT',
  'type-is@2.1.0': 'MIT',
  'unpipe@1.0.0': 'MIT',
  'vary@1.1.2': 'MIT',
  'which@2.0.2': 'ISC',
  'wrappy@1.0.2': 'ISC',
  'zod-to-json-schema@3.25.2': 'ISC',
  'zod@4.6.7': 'MIT',
};

/**
 * A declaration that is not an SPDX expression, reviewed by hand, with the reason. The filesystem
 * server says «SEE LICENSE IN LICENSE» but ships no such file; its repository's LICENSE says the MCP
 * project moves from MIT to Apache-2.0: new code is Apache-2.0, and what its authors have not
 * relicensed stays MIT. Both are allowed.
 */
export const REVIEWED_LICENSES: Readonly<Record<string, string>> = {
  '@modelcontextprotocol/server-filesystem@2.4.1': 'Apache-2.0 AND MIT',
};

/** The licence a package of a closed tree counts as: its review, or what it declares. */
export const treeLicense = (p: { name: string; version: string }): string | undefined =>
  REVIEWED_LICENSES[`${p.name}@${p.version}`] ?? TREE_LICENSES[`${p.name}@${p.version}`];

export const treeOf = (id: string, version: string): LockedTree | null =>
  TREES.find((t) => t.id === id && t.version === version) ?? null;

/** The closed list's fingerprint: it goes in the connector's definition, so a new tree asks again. */
export const lockPrint = (t: LockedTree): string =>
  createHash('sha256').update(JSON.stringify({ v: t.lockfileVersion, version: t.version, packages: t.packages.map((p) => (p.path ? [p.name, p.version, p.integrity, p.path] : [p.name, p.version, p.integrity])) })).digest('hex');

/** The folders under `node_modules` a package sits in: its name, or each step of its nested path. */
export function packageSteps(p: LockedPackage): string[] | null {
  // A package name never starts with a dot (nor its scope's part): no `.`, `..` or hidden folder.
  const ok = (s: string): boolean => /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(s) && !/(^@?|\/)\./.test(s);
  if (!p.path) return ok(p.name) ? [p.name] : null;
  const steps = p.path.split('/node_modules/');
  if (steps.length < 2 || steps.at(-1) !== p.name) return null;
  return steps.every(ok) ? steps : null;
}
