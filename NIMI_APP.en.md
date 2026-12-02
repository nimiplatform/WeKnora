# WeKnora

Import documents into a knowledge base, ask questions with citations, and organize related topics into a wiki. The image gallery can find visually similar material from an uploaded picture. Audio transcription adds spoken words to the searchable text.

## First use on your PC

1. Open **Model settings** and choose models for the tasks you need. Text generation writes answers and summaries. Semantic search indexes documents. Image indexing requires a generation model and an embedding model that both accept images. Reranking and transcription have separate selections.
2. Create a document knowledge base and upload a file. Choose **Wiki** when creating or configuring the knowledge base if you want automatically linked pages. Enable image vectors or audio transcription before importing those formats.
3. Wait for parsing to finish. Use Quick Answer to ask about the source, then select a citation to open the original passage. In the gallery, select **Find similar images** to search with a picture. Enter optional text to ask the configured reranker to score matches.

Local models process content on the PC. A cloud route sends the selected prompts, document excerpts, images or audio to its configured service. Original files, extracted text, chat history and search indexes live in the supervised WeKnora workspace on this PC. Reopening the same development registration restores that workspace. An installation has its own profile. Keep the embedding model that created an index selected when using that index.

The Nimi knowledge agent can use document and wiki tools. The model adapter exposes the knowledge tools listed by this edition. Shell commands, browser control and arbitrary MCP tools are unavailable to its knowledge agent. Optional parsers and model-specific media constraints can affect supported files. The document trace shows which steps produced a result. Browser and installed use have separate acceptance.

WeKnora is developed by Tencent and its contributors under the MIT license, with separate third-party notices.

[Upstream documentation](https://github.com/Tencent/WeKnora) · [Support](https://github.com/nimiplatform/WeKnora/issues)
