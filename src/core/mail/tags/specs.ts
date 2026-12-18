import type { StoreSpaceSpec } from '../../data-store.ts';

/**
 * The person's own tags, apart from the classification (spec 6). `mail.tags` holds what a tag is,
 * `mail.taggings` what carries it and `mail.tag-state` how each account keeps them. They are not
 * `rebuild`: a tag is the person's own, and survives the mail coming back.
 */
export const MAIL_TAGS_SPACE = 'mail.tags';
export const MAIL_TAGGINGS_SPACE = 'mail.taggings';
export const MAIL_TAG_STATE_SPACE = 'mail.tag-state';

export const MAIL_TAGS_SPEC: StoreSpaceSpec = {
  name: MAIL_TAGS_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** The name the person sees; unique in its account, capitals included. */
    name: { type: 'text' },
    /** One of the scheme's tones, never a colour written here. */
    color: { type: 'text' },
    /**
     * The account's IMAP keyword, fixed when the tag is made: renaming keeps it, so the same label
     * is never written twice. Empty for an account that keeps no keywords.
     */
    keyword: { type: 'text' },
    /** The Gmail label this tag is, when the account keeps labels. */
    remote: { type: 'text' },
    madeAt: { type: 'time', index: true },
  },
};

export const MAIL_TAGGINGS_SPEC: StoreSpaceSpec = {
  name: MAIL_TAGGINGS_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** The row of the message the tag was put on. */
    message: { type: 'text', index: true },
    /** The thread of the message, so a move of its row does not take the tag away from the list. */
    threadKey: { type: 'text', index: true },
    /** The message's own Message-ID, to find it again after a move. */
    messageId: { type: 'text' },
    tag: { type: 'text', index: true },
    /** The keyword or Gmail label written for this tag, kept apart from the tag's current name. */
    keyword: { type: 'text' },
    remote: { type: 'text' },
    /** Waiting for the account: to be written or to be taken off. */
    pending: { type: 'boolean', index: true },
    /** It is a pending removal; with `pending`, the writer takes it off instead of putting it on. */
    removed: { type: 'boolean', index: true },
    /** The account keeps no keywords there: it stays only in Battuta, and nothing is tried again. */
    local: { type: 'boolean', index: true },
    addedAt: { type: 'time', index: true },
    /** When the account's write settled; a read of the folder that started before it may miss it. */
    settledAt: { type: 'time', index: true },
  },
};

export const MAIL_TAG_STATE_SPEC: StoreSpaceSpec = {
  name: MAIL_TAG_STATE_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** `gmail` (X-GM-LABELS), `keywords` (PERMANENTFLAGS with `\\*`) or `local`. */
    mode: { type: 'text' },
    /** The folder and epoch where it was found out: a new epoch asks again. */
    folder: { type: 'text' },
    uidValidity: { type: 'number' },
    checkedAt: { type: 'time' },
  },
};
