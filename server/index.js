import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { TICK_RATE } from '../shared/config.js';
import { Room } from './room.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 3000;

// ---------- web pages ----------
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(root, 'public')));
app.use('/shared', express.static(path.join(root, 'shared')));
app.use('/three', express.static(path.join(root, 'node_modules/three')));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));

const server = http.createServer(app);

// ---------- multiplayer connections ----------
const rooms = new Map();
const MAX_ROOMS = 50;
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

const cleanCode = (raw) =>
  String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'MAIN';

wss.on('connection', (socket) => {
  let room = null, player = null, messages = 0;
  socket.isAlive = true;
  const send = (msg) => {
    // Skip updates for a connection that has fallen far behind.
    if (socket.readyState === 1 && !(msg.t === 's' && socket.bufferedAmount > 65536)) {
      socket.send(JSON.stringify(msg));
    }
  };
  const limiter = setInterval(() => { messages = 0; }, 1000);

  socket.on('message', (data) => {
    if (++messages > 150) { socket.close(1008, 'Too many messages'); return; }
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (player) { room.handle(player.id, msg); return; }
    if (msg.t !== 'join') return;

    const code = cleanCode(msg.room);
    if (!rooms.has(code)) {
      if (rooms.size >= MAX_ROOMS) { send({ t: 'error', text: 'The server is full. Try again later.' }); return; }
      rooms.set(code, new Room(code));
    }
    room = rooms.get(code);
    player = room.join(msg.name, send, typeof msg.token === 'string' ? msg.token : '');
    if (!player) send({ t: 'error', text: `Room ${code} is full. Try another room code.` });
  });

  socket.on('pong', () => { socket.isAlive = true; });
  socket.on('error', () => {});
  socket.on('close', () => {
    clearInterval(limiter);
    if (!player) return;
    room.drop(player.id, send);
  });
});

// Drop connections that have silently died.
setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.isAlive) { socket.terminate(); continue; }
    socket.isAlive = false;
    socket.ping();
  }
}, 10000);

// ---------- the game loop ----------
// Timers in Node drift a little, so this works out how many ticks are due
// and runs exactly that many. The game stays at 30 ticks a second.
const step = 1000 / TICK_RATE;
let last = performance.now(), owed = 0;
setInterval(() => {
  const now = performance.now();
  owed = Math.min(owed + now - last, step * 5);
  last = now;
  while (owed >= step) {
    owed -= step;
    for (const room of rooms.values()) {
      room.tick();
      if (!room.players.size) rooms.delete(room.code);
    }
  }
}, step / 2);

server.listen(port, () => console.log(`Echo Hunt is running at http://localhost:${port}`));
