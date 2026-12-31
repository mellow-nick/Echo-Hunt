import { randomInt } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { DT, TICK_RATE } from '../shared/config.js';
import { Room, cleanText } from './room.js';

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
const EMPTY_ROOM_TIME = 60;   // seconds an empty room is kept, so a page refresh doesn't close it
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

const cleanCode = (raw) => String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

const REFUSED = {
  gone: 'That room has closed. Pick another one or create your own.',
  full: 'That room is full. Try another one.',
  last: 'That match is on its last round. You can join when it ends.',
};

// The code goes in the invite link. Letters that look alike are left out.
function newCode() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  let code;
  do code = Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join('');
  while (rooms.has(code));
  return code;
}

function createRoom(rawName, owner) {
  const base = cleanText(rawName, 24) || `${cleanText(owner, 16) || 'Player'}'s room`;
  const taken = new Set([...rooms.values()].map((r) => r.name.toLowerCase()));
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  const room = new Room(newCode(), Math.random, name);
  rooms.set(room.code, room);
  return room;
}

// Rooms you can join come first, then the newest.
const roomList = () => JSON.stringify({
  t: 'rooms',
  list: [...rooms.values()].filter((r) => r.players.size).reverse().map((r) => r.info())
    .sort((a, b) => !!a.closed - !!b.closed),
});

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
    if (player && msg.t === 'leave') {
      room.remove(player.id);
      room = player = null;
      socket.showList();
      return;
    }
    if (player) { room.handle(player.id, msg); return; }

    if (msg.t === 'rooms') { socket.showList(); return; }
    if (msg.t === 'create') {
      if (rooms.size >= MAX_ROOMS) { send({ t: 'error', text: 'The server is full. Try again later.' }); return; }
      room = createRoom(msg.title, msg.name);
    } else if (msg.t === 'join') {
      room = rooms.get(cleanCode(msg.room));
      if (!room) { send({ t: 'error', why: 'gone', text: REFUSED.gone }); return; }
    } else return;
    player = room.join(msg.name, send, typeof msg.token === 'string' ? msg.token : '');
    if (!player) send({ t: 'error', text: REFUSED[room.closedBecause()] });
    else socket.seenList = null;      // players in a room don't need the list
  });

  // seenList is the last room list this browser got. null = it isn't looking at the list.
  socket.seenList = null;
  socket.showList = (list = roomList()) => {
    if (list === socket.seenList || socket.readyState !== 1) return;
    socket.seenList = list;
    socket.send(list);
  };

  socket.on('pong', () => { socket.isAlive = true; });
  socket.on('error', () => {});
  socket.on('close', () => {
    clearInterval(limiter);
    if (!player) return;
    room.drop(player.id, send);
  });
});

// Keep the room list up to date for everyone who is looking at it.
setInterval(() => {
  const list = roomList();
  for (const socket of wss.clients) if (socket.seenList) socket.showList(list);
}, 1000);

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
      room.emptyFor = room.players.size ? 0 : room.emptyFor + DT;
      if (room.emptyFor > EMPTY_ROOM_TIME) rooms.delete(room.code);
    }
  }
}, step / 2);

server.listen(port, () => console.log(`Echo Hunt is running at http://localhost:${port}`));
