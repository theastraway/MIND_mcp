/**
 * Vapi tool definitions for the two MIND tools. Pass each one to Vapi's `POST /tool`
 * (or paste it into Dashboard → Tools), then attach the returned tool ids to your assistant
 * with `model.toolIds`.
 */
import { RECALL_TOOL, REMEMBER_TOOL } from './handler.js';

export interface ToolDefinitionOptions {
  /** Public HTTPS URL of your mind-vapi server, e.g. https://mind-vapi.example.com/vapi */
  serverUrl: string;
  /** Id of the Vapi credential (Bearer Token or HMAC) that holds VAPI_WEBHOOK_SECRET. */
  credentialId?: string;
  /** Seconds Vapi waits for the server. Default 20 (Vapi's default). */
  timeoutSeconds?: number;
}

export function mindVapiTools(options: ToolDefinitionOptions) {
  const server = {
    url: options.serverUrl,
    timeoutSeconds: options.timeoutSeconds ?? 20,
    ...(options.credentialId ? { credentialId: options.credentialId } : {}),
  };
  return [
    {
      type: 'function',
      function: {
        name: REMEMBER_TOOL,
        description:
          'Save something to long-term memory so it is remembered on later calls: a fact, preference, decision or follow-up the caller asks you to remember.',
        parameters: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: 'The fact to save, as one complete sentence that names who or what it is about.',
            },
            title: { type: 'string', description: 'Optional short title for the memory.' },
          },
          required: ['text'],
        },
      },
      messages: [{ type: 'request-start', content: 'Got it, saving that.' }],
      server,
    },
    {
      type: 'function',
      function: {
        name: RECALL_TOOL,
        description:
          'Look up long-term memory before answering questions about past calls, people, preferences, decisions or anything the caller says you should already know.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'What to look up, as a specific question.' },
          },
          required: ['query'],
        },
      },
      messages: [{ type: 'request-start', content: 'One moment, let me check.' }],
      server,
    },
  ];
}
