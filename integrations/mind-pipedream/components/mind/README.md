# Overview

MIND is a persistent memory and knowledge graph for people and AI agents. It keeps documents, notes, decisions, people, projects and to-dos in one private graph that any tool or agent can search. The MIND API lets Pipedream workflows and agents search that memory, save new private entries, and create to-dos inside MIND projects, so what one workflow learns is available to every later run and every connected agent.

# Example Use Cases

- **Give an agent long-term memory**: Before an AI step answers a question, use **Query Memory** to pull the relevant people, projects and past decisions from MIND, then pass that context to the model.

- **Log workflow outcomes**: After a deploy, a closed deal or a support escalation, use **Remember** to save a private entry with the dates, IDs and numbers, so the next workflow or agent can find it.

- **Turn messages into to-dos**: When an email, form or chat message asks for follow-up, use **Create To-do** to add it to the right MIND project, using **List Workspaces** and **List Projects** to find the IDs.

# Getting Started

1. Sign in at [m-i-n-d.ai](https://m-i-n-d.ai).
2. Open **Settings → Developer → API Keys** and create a key. It starts with `mind_`.
3. Connect the MIND app in Pipedream and paste the key.

Searching memory and saving entries work with any key. Listing workspaces and projects and creating to-dos need a key that can read and write projects.

# Troubleshooting

- **401 Unauthorized**: the key is wrong or was revoked. Create a new key and reconnect the account.
- **403 "API key lacks required scope"**: the key cannot reach workspaces or projects. Create a key with project access.
- **Empty Query Memory result**: the question missed. Ask again with the name of the person, project or document.
