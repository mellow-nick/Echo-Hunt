import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../shared/config.js';
import { CHARACTERS, MAPS, kitFor } from '../shared/content.js';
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
    return room.join(n, (m) => inbox[n].push(m));
  });
  return { room, players, inbox };
}
const run = (room, seconds) => { for (let i = 0; i < Math.round(seconds * C.TICK_RATE); i++) room.tick(); };
const startHunt = (room) => { room.handle(room.hostId, { t: 'start' }); run(room, C.COUNTDOWN_TIME + 0.1); };
const place = (p, spot) => { p.body.x = spot.x; p.body.z = spot.z; };
// Two open cells that are far apart.
const farPair = (room) => { const c = openCells(room.maze); return [c[0], c[c.length - 1]]; };

test('every open cell can be reached and there are no dead ends', () => {
  for (const { layout } of MAPS) for (let seed = 1; seed <= 150; seed++) {
    const maze = generateMaze(seeded(seed), layout);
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
      assert.ok(exits >= 2, `dead end with ${layout} seed ${seed}`);
    }
    assert.equal(seen.size, cells.length);
  }
});

test('players never end up inside a wall, even while running', () => {
  const random = seeded(3);
  for (const { layout } of MAPS) {
    const maze = generateMaze(random, layout);
    const start = openCells(maze)[0];
    const body = newBody(start.x, start.z);
    let dir = { x: 1, z: 0 };
    for (let i = 0; i < 8000; i++) {
      if (i % 12 === 0) dir = { x: Math.round(random() * 2 - 1), z: Math.round(random() * 2 - 1) };
      stepBody(body, { ...dir, run: true, echo: false }, kitFor('hunter', 1), maze);
      const { col, row } = worldToCell(body.x, body.z);
      assert.ok(!isWall(maze, col, row));
    }
  }
});

test('a hidden player is left out of the update until an echo reaches them', () => {
  const { room, players: [hunter, runner] } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  room.powers = [];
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
    room.powers = [];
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
  for (const msg of [null, 5, {}, { t: 'in' }, { t: 'in', s: 1, x: 'NaN', z: 1e99 }, { t: 'start' },
    { t: 'pick', character: 99, map: 'x' }, { t: 'pick', character: '__proto__' }, { t: 'say', i: -1 }]) room.handle(p.id, msg);
  run(room, 0.2);
  assert.ok(Number.isFinite(p.body.x) && Number.isFinite(p.body.z));
  assert.equal(p.character, 0);
  for (let i = 0; i < 6; i++) room.join(`P${i}`, () => {});
  assert.equal(room.join('Ninth', () => {}), null);
});

test('running empties the stamina bar, then it loads again', () => {
  const maze = '0'.repeat(C.COLS * C.ROWS);
  const kit = kitFor('runner', 2);
  const body = newBody(-20, 0);
  const ticks = (n, input) => { for (let i = 0; i < n; i++) stepBody(body, { x: 0, z: 0, ...input }, kit, maze); };
  const start = body.x;
  ticks(30, { x: 1, run: true });
  assert.ok(Math.abs(body.x - start - C.RUNNER_SPEED * C.SPRINT_MULTIPLIER) < 0.01, 'runs at sprint speed');
  ticks(40, { z: 1, run: true });
  assert.equal(body.tired, true);
  const x = body.x;
  ticks(15, { x: 1, run: true });
  assert.ok(Math.abs(body.x - x - C.RUNNER_SPEED / 2) < 0.01, 'only walks while tired');
  ticks(150, {});
  assert.equal(body.stamina, 1);
  assert.equal(body.tired, false);
});

test('running leaves a trail that lights you up, unless Silent run is on', () => {
  const { room, players: [, runner], inbox } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  room.powers = [];
  let s = 0;
  const go = () => { inbox.Ana.length = 0; for (let i = 0; i < 20; i++) { room.handle(runner.id, { t: 'in', s: ++s, x: i % 2 ? 1 : -1, z: 0, r: 1 }); room.tick(); } return inbox.Ana.filter((m) => m.t === 'echo').length; };
  assert.ok(go() >= 1);
  assert.ok(runner.litUntil > room.time);
  runner.body.stamina = 1;
  runner.silentUntil = room.time + 5;
  assert.equal(go(), 0);
});

test('power-ups: pick up, hold one, use it', () => {
  const { room, players: [hunter, runner], inbox } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  const cells = openCells(room.maze);
  place(hunter, cells[cells.length - 1]); place(runner, cells[0]);
  room.powers = [{ ...cells[0] }];
  run(room, 0.05);
  assert.ok([0, 1, 2].includes(runner.power));
  assert.equal(room.powers.length, 0);

  runner.power = 1;   // Decoy
  room.handle(runner.id, { t: 'in', s: 1, x: 0, z: 0, p: 1 });
  room.tick();
  const echo = inbox.Ana.filter((m) => m.t === 'echo').pop();
  assert.equal(echo.id, runner.id);
  assert.ok(Math.hypot(echo.x - runner.body.x, echo.z - runner.body.z) > 9);

  runner.power = 2;   // Ghost
  room.handle(runner.id, { t: 'in', s: 2, x: 0, z: 0, p: 1 });
  room.tick();
  runner.litUntil = room.time + 9;
  assert.deepEqual(room.snapshotFor(hunter).p, [], 'hidden even when an echo hits');
  run(room, C.GHOST_TIME + 0.1);
  assert.equal(room.snapshotFor(hunter).p.length, 1);
});

test('Runners give off echoes in the final 20 seconds', () => {
  const { room, players: [hunter, runner], inbox } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  const [a, b] = farPair(room);
  place(hunter, a); place(runner, b);
  run(room, C.ROUND_TIME - C.FINAL_TIME - 1);
  assert.equal(inbox.Ana.filter((m) => m.t === 'echo').length, 0);
  run(room, C.FINAL_TIME);
  const pulses = inbox.Ana.filter((m) => m.t === 'echo');
  assert.ok(pulses.length >= 4 && pulses.every((e) => e.id === runner.id));
});

test('reconnecting gives you back your place and score', () => {
  const { room, players: [, runner], inbox } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  runner.score = 7;
  const { token } = inbox.Ben.find((m) => m.t === 'welcome');
  assert.ok(!JSON.stringify(inbox.Ana).includes(token), 'the secret is never shown to others');
  room.drop(runner.id, runner.send);
  run(room, 5);
  assert.equal(room.phase, 'hunt');
  assert.equal(room.join('Mallory', () => {}, 'wrong-token').score, 0);
  const got = [];
  const again = room.join('Ben', (m) => got.push(m), token);
  assert.equal(again.id, runner.id);
  assert.equal(again.score, 7);
  assert.ok(got.some((m) => m.t === 'round'));

  room.drop(runner.id, runner.send);
  run(room, C.AWAY_TIME + 1);
  assert.equal(room.players.has(runner.id), false);
});

test('an old connection closing late does not remove a player who is back', () => {
  const { room, players: [, runner], inbox } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  const oldSend = runner.send;
  run(room, 7);   // silent for 7 seconds, so the old connection counts as dead
  room.join('Ben', () => {}, inbox.Ben.find((m) => m.t === 'welcome').token);
  room.drop(runner.id, oldSend);
  assert.equal(runner.online, true);
});

test('the round ends if the Hunter stays away', () => {
  const { room, players: [hunter] } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  room.drop(hunter.id, hunter.send);
  run(room, C.AWAY_HUNTER_TIME + 0.2);
  assert.equal(room.phase, 'results');
});

test('the most voted map is played and characters change your kit', () => {
  const { room, players: [a, b, c] } = makeRoom(['Ana', 'Ben', 'Cy']);
  room.handle(a.id, { t: 'pick', map: 0, character: 1 });
  room.handle(b.id, { t: 'pick', map: 2 });
  room.handle(c.id, { t: 'pick', map: 2, character: 4 });
  startHunt(room);
  assert.equal(room.map, 2);
  assert.ok(a.kit.speed > C.HUNTER_SPEED);
  assert.ok(c.kit.glow > C.GLOW_RUNNER);
  assert.equal(CHARACTERS.length, 6);
});

test('quick chat reaches everyone but cannot be spammed', () => {
  const { room, players: [a], inbox } = makeRoom(['Ana', 'Ben']);
  for (let i = 0; i < 5; i++) room.handle(a.id, { t: 'say', i: 1 });
  assert.equal(inbox.Ben.filter((m) => m.t === 'say').length, 1);
});

test('awards go to the right players', () => {
  const { room, players: [a, b] } = makeRoom(['Ana', 'Ben']);
  a.stats.tags = 2; b.stats.crystals = 1; a.stats.echoes = 3;
  const list = Object.fromEntries(room.makeAwards().map((w) => [w.title, w]));
  assert.deepEqual(list['Top Hunter'], { title: 'Top Hunter', who: ['Ana'], detail: '2 tags' });
  assert.equal(list['Crystal Collector'].detail, '1 crystal');
  assert.equal(list['Loudest Player'].detail, '3 echoes');
  assert.equal(list.Trickster, undefined);
});

test('someone who joins mid-match plays from the next round and adds no rounds', () => {
  const { room } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  assert.deepEqual([room.info().round, room.info().rounds, room.info().closed], [1, 3, '']);
  const dan = room.join('Dan', () => {});
  assert.equal(dan.role, 'watching');
  assert.equal(room.rounds, 3);
  room.endRound('test');
  run(room, C.RESULTS_TIME + 0.1);
  assert.deepEqual([room.round, dan.role, room.rounds], [2, 'runner', 3]);
});

test('nobody new can join in the last round, but a dropped player can return', () => {
  const { room, players: [, ben], inbox } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  room.endRound('test');
  run(room, C.RESULTS_TIME + 0.1);
  assert.equal(room.round, 2);
  assert.equal(room.info().closed, 'last');
  assert.equal(room.join('Late', () => {}), null);
  room.drop(ben.id, ben.send);
  assert.equal(room.join('Ben', () => {}, inbox.Ben.find((m) => m.t === 'welcome').token).id, ben.id);
  run(room, C.COUNTDOWN_TIME);
  room.endRound('test');
  assert.equal(room.info().closed, 'last', 'still closed while the last results are shown');
  run(room, C.RESULTS_TIME + 0.1);
  assert.equal(room.phase, 'final');
  const late = room.join('Late', () => {});
  room.handle(room.hostId, { t: 'start' });
  assert.equal(room.rounds, 3, 'in the next match they get a turn as Hunter');
  assert.equal(late.role, 'runner');
});

// A long open corridor to dash along: 11 cells from the left wall.
const corridor = Array.from({ length: C.ROWS }, (_, r) =>
  Array.from({ length: C.COLS }, (_, c) => (r === 7 && c >= 1 && c <= 11 ? '0' : '1')).join('')).join('');
const at = (col) => ({ x: (col - 13) * C.CELL, z: 0 });

test('the Hunter dashes 5 blocks, stops at walls and waits 15 seconds', () => {
  const kit = kitFor('hunter', 0), still = { x: 0, z: 0 };
  const body = newBody(at(2).x, 0);
  assert.equal(stepBody(body, { x: 1, z: 0, power: 1 }, kit, corridor).dash, true);
  for (let i = 0; i < 40; i++) stepBody(body, still, kit, corridor);
  assert.ok(Math.abs(body.x - at(7).x) < 0.01, `ended at ${body.x}`);

  stepBody(body, { ...still, power: 1 }, kit, corridor);
  assert.equal(body.dashLeft, 0, 'still waiting');
  let ticks = 0;
  while (body.dashWait > 0) { stepBody(body, still, kit, corridor); ticks++; }
  assert.ok(Math.abs((ticks + 41) / C.TICK_RATE - C.DASH_COOLDOWN) < 0.1);

  Object.assign(body, at(9));
  stepBody(body, { ...still, power: 1 }, kit, corridor);   // keeps facing right
  for (let i = 0; i < 40; i++) stepBody(body, still, kit, corridor);
  assert.ok(body.x > at(11).x && body.x <= at(11).x + C.CELL / 2 - C.PLAYER_RADIUS + 0.01, `stopped at ${body.x}`);

  const runner = newBody(at(2).x, 0);
  assert.equal(stepBody(runner, { x: 1, z: 0, power: 1 }, kitFor('runner', 0), corridor).dash, false);
});

test('dashing in any direction never ends inside a wall', () => {
  const random = seeded(5), kit = kitFor('hunter', 1);
  for (const layout of ['maze', 'halls', 'rooms', 'mirror']) {
    const maze = generateMaze(random, layout), cells = openCells(maze);
    for (let n = 0; n < 200; n++) {
      const c = cells[Math.floor(random() * cells.length)], body = newBody(c.x, c.z), a = random() * 6.3;
      stepBody(body, { x: Math.cos(a), z: Math.sin(a), power: 1 }, kit, maze);
      for (let i = 0; i < 20; i++) {
        stepBody(body, { x: 0, z: 0 }, kit, maze);
        const { col, row } = worldToCell(body.x, body.z);
        assert.equal(isWall(maze, col, row), false);
      }
    }
  }
});

test('a dash catches a Runner in its path, and each catch adds 5% speed until the round ends', () => {
  const { room, players: [hunter, r1, r2] } = makeRoom(['Ana', 'Ben', 'Cy']);
  startHunt(room);
  room.maze = corridor; room.crystals = []; room.powers = [];
  place(hunter, at(2)); place(r1, at(4)); place(r2, at(11));
  hunter.credit = 6;
  for (let s = 1; s <= 12; s++) { room.handle(hunter.id, { t: 'in', s, x: 1, z: 0, p: s === 1 ? 1 : 0 }); if (s % 3 === 0) room.tick(); }
  assert.equal(r1.alive, false);
  assert.ok(Math.abs(room.snapshotFor(hunter).me.boost - 1.05) < 1e-9);
  room.endRound('test');
  run(room, C.RESULTS_TIME + 0.1);
  assert.equal(hunter.body.boost, 1);
});

test('the Hunter cannot take power-ups', () => {
  const { room, players: [hunter, runner] } = makeRoom(['Ana', 'Ben']);
  startHunt(room);
  const [near, far] = farPair(room);
  room.powers = [{ ...near }]; place(hunter, near); place(runner, far);
  run(room, 0.05);
  assert.equal(hunter.power, null);
  assert.equal(room.powers.length, 1);
});
