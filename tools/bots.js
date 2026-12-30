// Practice players, so you can try the game alone.
// Usage: npm run bots -- 3 MAIN        (3 bots join room MAIN on your own computer)
import WebSocket from 'ws';
import { DT } from '../shared/config.js';
import { cellToWorld, isWall, worldToCell } from '../shared/maze.js';

const count = Math.min(Number(process.argv[2]) || 2, 7);
const room = process.argv[3] || 'MAIN';
const url = process.argv[4] || `ws://localhost:${process.env.PORT || 3000}/ws`;

for (let n = 1; n <= count; n++) {
  const ws = new WebSocket(url);
  let maze = '', me = null, goal = null, from = null, seq = 0, run = 0;
  ws.on('open', () => {
    ws.send(JSON.stringify({ t: 'join', name: `Bot ${n}`, room }));
    ws.send(JSON.stringify({ t: 'pick', character: n % 6, map: n % 4 }));
  });
  ws.on('error', () => { console.log('Could not connect. Is the game running? Start it with: npm start'); process.exit(1); });
  ws.on('close', () => process.exit(0));
  ws.on('message', (data) => {
    const m = JSON.parse(data);
    if (m.t === 'error') console.log(m.text);
    if (m.t === 'round') { maze = m.maze; me = goal = from = null; }
    if (m.t === 's') me = m.me;
  });
  setInterval(() => {
    if (!me || !maze || ws.readyState !== 1) return;
    const here = worldToCell(me.x, me.z);
    if (!goal || Math.hypot(goal.x - me.x, goal.z - me.z) < 0.25) {
      const ways = [[1, 0], [-1, 0], [0, 1], [0, -1]]
        .map(([c, r]) => ({ col: here.col + c, row: here.row + r }))
        .filter((c) => !isWall(maze, c.col, c.row));
      const fresh = ways.filter((c) => !from || c.col !== from.col || c.row !== from.row);
      const next = (fresh.length ? fresh : ways)[Math.floor(Math.random() * (fresh.length || ways.length))];
      from = here;
      goal = { ...next, ...cellToWorld(next.col, next.row) };
    }
    const x = goal.x - me.x, z = goal.z - me.z, d = Math.hypot(x, z) || 1;
    if (Math.random() < 0.008) run = 45;
    ws.send(JSON.stringify({ t: 'in', s: ++seq, x: x / d, z: z / d, e: Math.random() < 0.006 ? 1 : 0, r: run-- > 0 ? 1 : 0, p: Math.random() < 0.01 ? 1 : 0 }));
  }, DT * 1000);
}
console.log(`${count} bot${count > 1 ? 's' : ''} joining room ${room}. Press Ctrl+C to remove them.`);
