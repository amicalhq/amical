# Prompts

The formatting and Draft prompts. The desktop app uses them when it formats or
drafts with a local or own-key language model. Amical Cloud builds the same
prompts on the server.

The cloud service owns these prompts. The files in `src/formatting/` are byte
copies. Do not edit or format them here. `src/index.ts` is local. To change a
prompt, change it in the service, then copy it again.
