import { createRuntimeHandler } from '../src/server.js';

let cachedHandler;

export default async function handler(req, res) {
  try {
    if (!cachedHandler) {
      cachedHandler = createRuntimeHandler();
    }
    return await cachedHandler(req, res);
  } catch (err) {
    console.error('Vercel handler initialization/execution error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Server initialization error.' }));
    }
  }
}
