import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../shared/config.js';
import { generateMaze, isWall, openCells, worldToCell } from '../shared/maze.js';
import { newBody, stepBody } from '../shared/movement.js';
import { Room } from '../server/room.js';

// Repeatable random numbers so a failing test always fails the same way.
const seeded = (s) => () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;

function makeRoom(names, seed = 7) {
  const room = new Room('TEST', seeded(seed));
  const inbox = {};
  const players = names.map((n) => {
    inbox[n] = [];
    return room.add(n, (m) => inbox[n].push(m));
  });
  return { room, players, inbox };
}
const run = (room, seconds) => { for (let i = 0; i < Math.round(seconds * C.TICK_RATE); i++) room.tick(); };
const startHunt = (room) => { room.handle(room.hostId, { t: 'start' }); run(room, C.COUNTDOWN_TIME + 0.1); };
const place = (p, spot) => { p.body.x = spot.x; p.body.z = spot.z; };
// Two open cells that are far apart.
const farPair = (room) => { const c = openCells(room.maze); return [c[0], c[c.length - 1]]; };

test('every open cell can be reached and there are no dead ends', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const maze = generateMaze(seeded(seed));
    const cells = openCells(maze);
    const seen = new Set([`${cells[0].col},${cells[0].row}`]);
    const queue = [cells[0]];
    while (queue.length) {
      const { col, row } = queue.pop();
      let exits = 0;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (isWall(maze, col + dc, row + dr)) continue;
        exits++;
        const key = `${col + dc},${row + dr}`;
        if (!seen.has(key)) { seen.add(key); queue.push({ col: col + dc, row: row + dr }); }
      }
      assert.ok(exits >= 2, `dead end with seed ${seed}`);
    }
    assert.equal(seen.size, cells.length);
  }
});

test('players never end up inside a wall, even while dashing', () => {
  const random = seeded(3);
  const maze = generateMaze(random);
  const start = openCells(maze)[0];
  const body = newBody(start.x, start.z);
  let dir = { x: 1, z: 0 };
  for (let i = 0; i < 20000; i++) {
    if (i % 12 === 0) dir = { x: Math.round(random() * 2 - 1), z: Math.round(random() * 2 - 1) };
    stepBody(body, { ...dir, dash: true, echo: false }, C.HUNTER_SPEED, maze);
    const { col, row } = worldToCell(body.x, body.z);
    assert.ok(!isWall(maze, col, row));
  }
});

test('a hidden player is left out of the update until an echo reaches them', () => {
  const { room, players: [hunter, runner] } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  const cells = openCells(room.maze);
  const a = cells[0];
  const b = cells.find((c) => Math.hypot(c.x - a.x, c.z - a.z) > 8 && Math.hypot(c.x - a.x, c.z - a.z) < 14);
  place(hunter, a); place(runner, b);
  assert.deepEqual(room.snapshotFor(hunter).p, []);
  assert.ok(!JSON.stringify(room.snapshotFor(hunter)).includes(`${b.x},${b.z}`));

  room.handle(hunter.id, { t: 'in', s: 1, x: 0, z: 0, e: 1 });
  run(room, 1);
  assert.equal(room.snapshotFor(hunter).p[0]?.[0], runner.id);
  run(room, C.REVEAL_TIME + 0.5);
  assert.deepEqual(room.snapshotFor(hunter).p, [], 'goes dark again');
});

test('everyone is told where an echo came from', () => {
  const { room, players: [, runner], inbox } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  room.handle(runner.id, { t: 'in', s: 1, x: 0, z: 0, e: 1 });
  run(room, 0.1);
  for (const name of ['Ana', 'Ben', 'Cy']) assert.equal(inbox[name].filter((m) => m.t === 'echo').length, 1);
});

test('tagging gives 2 points and ends the round when all Runners are caught', () => {
  const { room, players: [hunter, r1, r2] } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  place(r1, hunter.body); run(room, 0.05);
  assert.equal(hunter.score, C.POINTS_TAG);
  assert.equal(r1.alive, false);
  assert.equal(room.phase, 'hunt');
  place(r2, hunter.body); run(room, 0.05);
  assert.equal(hunter.score, 2 * C.POINTS_TAG);
  assert.equal(room.phase, 'results');
});

test('crystals give 1 point each, up to 3, and the Hunter cannot take them', () => {
  const { room, players: [hunter, r1, r2] } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  const [near, far] = farPair(room);
  room.crystals.forEach((c) => Object.assign(c, near));
  place(hunter, near); place(r1, far); place(r2, far);
  run(room, 0.05);
  assert.equal(hunter.score, 0);
  place(hunter, far); place(r2, near); place(r1, near);
  hunter.body.x = 0; hunter.body.z = 0;
  run(room, 0.05);
  assert.deepEqual([r1.score, r2.score], [3, 3]);
});

test('surviving gives 3 points and everyone gets one turn as Hunter', () => {
  const { room, players } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  const hunters = [];
  for (let i = 0; i < 3; i++) {
    hunters.push(room.hunterId);
    room.crystals.forEach((c) => { c.taken = true; });
    const [a, b] = farPair(room);
    for (const p of players) place(p, p.id === room.hunterId ? a : b);
    run(room, C.ROUND_TIME + 0.1);
    assert.equal(room.phase, 'results');
    run(room, C.RESULTS_TIME + C.COUNTDOWN_TIME + 0.2);
  }
  assert.deepEqual(hunters, players.map((p) => p.id));
  assert.equal(room.phase, 'final');
  assert.deepEqual(players.map((p) => p.score), [6, 6, 6]);
  room.handle(room.hostId, { t: 'start' });
  assert.equal(room.phase, 'countdown');
  assert.equal(players[0].score, 0);
});

test('flooding the server with inputs does not make a player faster', () => {
  const travel = (perTick) => {
    const { room, players: [, runner] } = makeRoom(['Ana', 'Ben']);
    startHunt(room);
    room.maze = '0'.repeat(C.COLS * C.ROWS);
    place(runner, { x: -20, z: 8 });
    room.players.get(room.hunterId).body.z = -12;
    let s = 0;
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < perTick; k++) room.handle(runner.id, { t: 'in', s: ++s, x: 1, z: 0 });
      room.tick();
    }
    return runner.body.x + 20;
  };
  assert.ok(travel(6) <= travel(1) * 1.12);
});

test('leaving is handled at every stage', () => {
  const a = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(a.room);
  a.room.remove(a.room.hunterId);
  assert.equal(a.room.phase, 'results');

  const b = makeRoom(['Ana', 'Ben']);
  startHunt(b.room);
  b.room.remove(b.players[1].id);
  assert.equal(b.room.phase, 'lobby');
});

test('bad input is ignored and names are cleaned', () => {
  const { room, players: [p, q] } = makeRoom(['Ana', 'Ana']);
  assert.equal(q.name, 'Ana 2');
  startHunt(room);
  for (const msg of [null, 5, {}, { t: 'in' }, { t: 'in', s: 1, x: 'NaN', z: 1e99 }, { t: 'start' }]) room.handle(p.id, msg);
  run(room, 0.2);
  assert.ok(Number.isFinite(p.body.x) && Number.isFinite(p.body.z));
  for (let i = 0; i < 6; i++) room.add(`P${i}`, () => {});
  assert.equal(room.add('Ninth', () => {}), null);
});
