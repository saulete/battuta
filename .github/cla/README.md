# The contributor licence agreement on pull requests

The project asks for its [CLA](../../CLA.md) with CLA Assistant (cla-assistant.io), a service of
SAP. It needs nothing else in this repository: it reads the agreement from a public Gist that holds
two files, both kept here so they stay the same as what contributors accept.

- `battuta-cla.md`: the text of [`CLA.md`](../../CLA.md), with the date of publication in its header.
- `metadata`: the content of [`metadata.json`](metadata.json), the form CLA Assistant shows before
  signing (full name, legal age and whether one contributes on behalf of an entity).

## Setting it up

The project's owner does this with their own GitHub account, once the repository is public.

1. **Date the text.** Done: the header of `CLA.md` says «Version 1.0, 2026-11-22». A later version
   gets a new number and the date it is merged.
2. **Create the Gist,** public and in the owner's account, with the two files above. Copy its
   address.
3. **Sign in to cla-assistant.io with GitHub.** It asks for access in two ways:
   - an OAuth authorisation of the owner's account, scoped to the owner as a user, so it is not
     limited to one repository;
   - its GitHub App, which it recommends: install it on this repository only («Only select
     repositories»). Once the App is installed, the OAuth authorisation can be revoked in GitHub's
     settings, as CLA Assistant's own documentation says.
4. **Link the repository with the Gist** («Configure CLA»).
5. **Allow-list** in CLA Assistant's dashboard the accounts that do not sign: the owner's account
   (the CLA is granted to it, it does not sign it) and the bots, `dependabot[bot]`,
   `github-actions[bot]` and `renovate[bot]`.
6. **Require its check on `main`** in the branch protection. The check appears in the list once CLA
   Assistant has reported on a pull request; note its exact name (expected `license/cla`).
7. **Try it from another account** with a small pull request, then close it without merging:
   - the comment and the check appear, the check failing;
   - the form asks for the full name and does not let one sign without it;
   - whether the legal-age box must be ticked to sign, or only be present (if only present, the
     representation in section 5(e) of the CLA still applies; write down what it does);
   - after signing, the check passes, and its name is the one required in step 6.

## Keeping the record

- **Export the list of signatures** (CSV, from the dashboard) at every published version, and keep it
  privately, never in a repository, with the Gist's revision and a copy of the text of that moment.
- **`CLA.md` and the Gist always say the same.** A change of the text is a new version with its date,
  and asks everyone to accept it again on their next pull request; a typo is not fixed in the Gist.

## What it does not cover

CLA Assistant asks the authors of the commits whose email is linked to a GitHub account. It does not
ask:

- co-authors (`Co-authored-by` lines);
- someone whose suggestion another person applies;
- someone who pastes code in an issue or a comment.

For such a contribution, that person is asked to accept the CLA, or the change is written again.
