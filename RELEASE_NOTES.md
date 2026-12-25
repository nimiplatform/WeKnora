# WeKnora 0.9.8 for Nimi

- Publish dual-platform desktop packages via `@nimiplatform/app-tools@0.18.4` and the updated Apple Silicon build workflow.

# WeKnora 0.9.7 for Nimi

- Knowledge base requests use the current workspace after reconnecting. An expired session can no longer grant access.

# WeKnora 0.9.6 for Nimi

- Choose models by task in Nimi Center while keeping your WeKnora workspace account separate.
- Track accepted parsing jobs without reloading the page.
- Read recording instructions in the selected workspace language.

The desktop package uses the Go reader and anydoc for supported files. The separate Python DocReader used in development is not bundled. For a PDF that requires that reader, select anydoc for text extraction or import the text as a note. Scanned pages and layout may be lost.

Images and recordings now upload as streams. Canceling the task also cancels an active media upload. For speech recognition, WeKnora prepares a WAV copy and keeps the original recording.
