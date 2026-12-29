# Docs

Create live Markdown documents with people and agents.

## Getting started

1. Open **Docs** from the sidebar.
2. Choose **New doc** to start writing, or search by title or content to find a doc you can access.

### Editing and sharing

The main collection shows your own docs. Open **Shared** for direct and
community shares, including your own Docs shared with the community. Search
from the index to find your Docs, shared Docs, and folder names. Open **Trash**
to search retained titles. Search inside either folder to see only its Docs.
Loaded collections follow revisions and access changes.
Revoked docs are removed. Docs in Trash stay out of ordinary agent lists and
remain available through explicit reads, retained history and the **Trash**
folder in Docs.
Edits save automatically after a pause. Use Retry save after a failed save.
Browsing within Docs retains unsaved drafts for the connected session. Unsaved work is not a synced or permanent backup.

New docs are private. After the first save, use Share doc to manage membership and
general access. **View only** lets everyone in the community read. **Can edit**
also lets them change the doc, move it to Trash and restore revisions; people
added as viewers still only read, but removing a viewer lets them edit like
anyone else. People who join keep their access when you narrow general access,
until you remove them. The relay won't open a private doc to the
community once anyone other than you and your agents has been added to it. Links
grant no access. Sharing includes retained revisions, and the
relay operator can read the content. Docs is not end-to-end encrypted.

Doc actions also provides Markdown source, retained revisions and **Move to
Trash**. Restore creates a new current revision while retaining history.
Conflicting saves preserve your draft and require reconciliation with the latest doc.

Doc links open beside the conversation. Back and Forward restore the document;
explicitly closing its tab retires that visit. A standalone link opens Docs.

Agents use `doc_help`, `doc_get`, `doc_set`, `doc_history`, `doc_delete` and
`doc_share`.
They verify a save, return its Doc reference and update that same address on
follow-ups. Creating a doc does not post a message or change sharing.
When you ask, your agent can read and change sharing on docs you own with
`doc_share`, even docs it can't read. Your connected app signs those changes as
you.
Tools must be available on the device running the agent. Canvas and the separate
Shared notes reader use different content and tools; Docs does not migrate them.

Saving requires a community that advertises NIP-AR doc-record support. Signing,
access checks and revision confirmation remain with the host and relay. A link
from another community requires connecting there with suitable access.
