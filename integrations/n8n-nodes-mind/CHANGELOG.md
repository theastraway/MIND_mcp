# Changelog

## 0.1.1 - 2026-12-13

- Every request sends `X-MIND-Client: @astramindapp/n8n-nodes-mind@<version>` so MIND can count calls and users per integration. No user data is sent.

## 0.1.0 - 2026-12-03

- MIND API credential (X-API-Key header, configurable base URL, tested with GET /profile).
- MIND node: Memory Remember and Query, To-Do Create, Get Many and Complete, Contact Create and Search.
- MIND Trigger: polling trigger for new to-dos, optionally filtered by project or workspace.
