#!/usr/bin/env node
// Streamable HTTP transport (stateless) for the same tools as src/index.js.
// POST /mcp with a JSON-RPC 2.0 body; GET /health for liveness.
// Optional bearer auth: set MCP_BEARER_TOKEN to require Authorization: Bearer <token>.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PORT = Number(process.env.PORT || 3000);
const TOKEN = process.env.MCP_BEARER_TOKEN || '';
const stdioEntry = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');

// One child stdio server, requests serialized by JSON-RPC id.
const child = spawn(process.execPath, [stdioEntry], { stdio: ['pipe', 'pipe', 'inherit'] });
const pending = new Map();
let buffer = '';
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      const resolve = pending.get(msg.id);
      if (resolve) { pending.delete(msg.id); resolve(msg); }
    } catch { /* ignore non-JSON */ }
  }
});
let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => { if (pending.delete(id)) reject(new Error('timeout')); }, 60000);
  });
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url === '/health') return send(200, { ok: true, server: 'sec-ats-data-tools' });
  if (req.url !== '/mcp' || req.method !== 'POST') return send(404, { error: 'POST /mcp only' });
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' });
  let body = '';
  for await (const chunk of req) body += chunk;
  let msg;
  try { msg = JSON.parse(body); } catch { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  if (msg.method?.startsWith('notifications/')) { res.writeHead(202); return res.end(); }
  try {
    const result = await rpc(msg.method, msg.params);
    send(200, { ...result, id: msg.id ?? result.id });
  } catch (e) {
    send(500, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32000, message: String(e.message || e) } });
  }
});
server.listen(PORT, () => console.error(`sec-ats-data-tools HTTP MCP on :${PORT}/mcp`));
