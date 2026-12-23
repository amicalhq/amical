# Note documents

The Yjs document of a note: its blocks and marks, and how it becomes Markdown and
back. The desktop app and the cloud service share this code.

The cloud service owns this code. All of `src/` is a byte copy. Do not edit or
format it here. To change it, change it in the service, then copy it again. The
versions in `package.json` are also the versions of the service.

The two sides must read a document in the same way. A block that one side does not
know is a data loss: an editor deletes it for all devices. So a new block or mark
needs a new `NOTE_DOC_FORMAT`.
