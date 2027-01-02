#!/usr/bin/env node
import { startServer } from './server.js';

const server = startServer();
server.on('listening', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : addr;
  console.log(`mind-vapi listening on :${port} (save call reports: ${process.env.MIND_SAVE_CALLS === '1' ? 'on' : 'off'})`);
});
