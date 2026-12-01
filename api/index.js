import { createRuntimeHandler } from '../src/server.js';

let cachedHandler;

export default function handler(req, res) {
  if (!cachedHandler) {
    cachedHandler = createRuntimeHandler();
  }
  return cachedHandler(req, res);
}
