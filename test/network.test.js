import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import * as C from '../shared/config.js';
import { kitFor } from '../shared/content.js';
import { stepBody } from '../shared/movement.js';

// Starts the real server, joins with real connections and adds 80 ms of lag each way.
test('two players over a laggy connection stay in step with the server', { timeout: 20000 }, async () => {
  const port = 3900 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: port } });
  await new Promise((ok) => server.stdout.once('data', ok));
  const LAG = 80;
  const clients = ['Ana', 'Ben'].map((name) => {
    const c = { name, ws: new WebSocket(`ws://localhost:${port}/ws`), phase: '', body: null, seq: 0, history: new Map(), worst: 0, checks: 0, echoes: 0 };
    c.send = (m) => setTimeout(() => c.ws.send(JSON.stringify(m)), LAG);
    c.ws.on('open', () => c.send({ t: 'join', name, room: 'LAG' }));
    c.ws.on('message', (d) => setTimeout(() => {
      const m = JSON.parse(d);
      if (m.t === 'welcome') c.id = m.id;
      if (m.t === 'roster') { c.phase = m.phase; c.players = m.players; }
      if (m.t === 'round') { c.maze = m.maze; c.hunter = m.hunter; }
      if (m.t === 'echo') c.echoes++;
      if (m.t !== 's' || !m.me) return;
      if (!c.body) { const { ack, ...body } = m.me; c.body = body; }
      const guess = c.history.get(m.me.ack);
      if (guess) { c.worst = Math.max(c.worst, Math.hypot(guess.x - m.me.x, guess.z - m.me.z)); c.checks++; }
    }, LAG));
    return c;
  });
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  try {
    await wait(600);
    assert.equal(clients[0].players.length, 2);
    clients[0].send({ t: 'start' });
    let i = 0;
    const loop = setInterval(() => {
      i++;
      for (const c of clients) {
        if (c.phase !== 'hunt' || !c.body) continue;
        const angle = Math.floor(i / 15) * 1.7 + c.id;
        const input = { x: Math.round(Math.cos(angle)), z: Math.round(Math.sin(angle)), r: i % 50 < 30 ? 1 : 0, e: i % 60 === 0 };
        c.send({ t: 'in', s: ++c.seq, ...input });
        stepBody(c.body, { x: input.x, z: input.z, run: input.r, echo: input.e }, kitFor(c.id === c.hunter ? 'hunter' : 'runner', 0), c.maze);
        c.history.set(c.seq, { x: c.body.x, z: c.body.z });
      }
    }, 1000 / C.TICK_RATE);
    await wait(C.COUNTDOWN_TIME * 1000 + 4000);
    clearInterval(loop);
    for (const c of clients) {
      assert.ok(c.checks > 40, `${c.name} got ${c.checks} updates`);
      assert.ok(c.worst < 0.001, `${c.name} was off by ${c.worst}`);
      assert.ok(c.echoes > 0);
    }
  } finally {
    for (const c of clients) c.ws.terminate();
    server.kill();
  }
});
