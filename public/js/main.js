import * as C from '/shared/config.js';
import { generateMaze, openCells } from '/shared/maze.js';
import { newBody, stepBody } from '/shared/movement.js';
import { EFFECTS } from './effects.js';
import { View } from './view.js';
import * as sound from './sound.js';

const $ = (id) => document.getElementById(id);
const DELAY = 0.1;   // other players are drawn 0.1 s in the past so they move smoothly

const game = {
  id: 0, room: '', phase: 'join', players: [], host: 0, round: 0, rounds: 0,
  maze: '', hunter: 0, left: 0, danger: 0, crystalBits: 0,
  body: null, before: null, pending: [], seq: 0, slipX: 0, slipZ: 0,
  others: new Map(), clockOffset: null, ping: null,
};
const me = () => game.players.find((p) => p.id === game.id);
const colorOf = (p) => (p.id === game.hunter && p.role === 'hunter' ? C.HUNTER_COLOR : C.COLORS[p.color]);

let view;
try {
  view = new View($('view'), $('labels'));
} catch (error) {
  console.error(error);
  $('join-note').textContent = 'This browser could not start WebGL2. Turn on hardware acceleration or try Chrome, Edge or Firefox.';
  document.querySelector('#join button').disabled = true;
}

// ---------- connection ----------

let socket, joinAs = null;

function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.onopen = () => {
    $('offline').classList.remove('on');
    send({ t: 'join', ...joinAs });
  };
  socket.onmessage = (e) => { const m = JSON.parse(e.data); on[m.t]?.(m); };
  socket.onclose = () => {
    if (!joinAs) return;
    $('offline').classList.add('on');
    setTimeout(connect, 2000);
  };
}
const send = (msg) => { if (socket?.readyState === 1) socket.send(JSON.stringify(msg)); };
setInterval(() => { if (game.id) send({ t: 'ping', c: performance.now() }); }, 2000);

const on = {
  error(m) {
    joinAs = null;
    socket.close();
    game.phase = 'join';
    $('join-note').textContent = m.text;
    showScreen();
  },
  welcome(m) {
    Object.assign(game, { id: m.id, room: m.room, pending: [], body: null, clockOffset: null });
    history.replaceState(null, '', `?room=${m.room}`);
    send({ t: 'ping', c: performance.now() });
  },
  pong(m) { game.ping = Math.round(performance.now() - m.c); },
  roster(m) {
    const wasPhase = game.phase;
    Object.assign(game, { phase: m.phase, players: m.players, host: m.host, round: m.round, rounds: m.rounds });
    if (m.phase === 'hunt' && wasPhase === 'countdown') {
      sound.countSound(true);
      announce(me()?.role === 'hunter' ? 'Hunt' : 'Run', '', 900);
    }
    if (m.phase !== 'results') $('results').classList.remove('on');
    if (m.phase === 'lobby' || m.phase === 'final') { game.body = null; game.others.clear(); hideAnnounce(); }
    showScreen();
    drawRoster();
  },
  round(m) {
    Object.assign(game, { maze: m.maze, hunter: m.hunter, round: m.round, body: null, pending: [], danger: 0 });
    game.others.clear();
    view.clearAvatars();
    view.setMaze(m.maze);
    view.setCrystals(m.crystals);
    // Two free pulses show everyone the new maze before the hunt starts.
    view.addEcho(0, 0, 44, '#8fb6bd');
    setTimeout(() => { if (game.phase === 'countdown') view.addEcho(0, 0, 44, '#8fb6bd'); }, 2200);
  },
  s(m) {
    const now = performance.now() / 1000;
    const offset = now - m.time;
    game.clockOffset = game.clockOffset === null || Math.abs(offset - game.clockOffset) > 1
      ? offset : game.clockOffset + (offset - game.clockOffset) * 0.1;
    if (game.phase === 'countdown') countdown(game.left, m.left);
    Object.assign(game, { left: m.left, danger: m.danger, crystalBits: m.c });

    for (const [id, x, z] of m.p) {
      let track = game.others.get(id);
      // After a gap, start fresh so nobody slides through walls to a new spot.
      if (!track || m.time - track[track.length - 1].time > 0.2) game.others.set(id, track = []);
      track.push({ time: m.time, x, z });
      if (track.length > 12) track.shift();
    }
    correctMe(m.me);
  },
  echo(m) {
    const p = game.players.find((q) => q.id === m.id);
    if (!p) return;
    view.addEcho(m.x, m.z, m.r, colorOf(p));
    const ear = game.body ?? { x: 0, z: 0 };
    sound.echoSound(m.id === game.hunter, m.r < C.ECHO_RADIUS, Math.hypot(m.x - ear.x, m.z - ear.z), (m.x - ear.x) / 20);
  },
  event(m) {
    if (m.kind === 'crystal') {
      view.burst(m.x, m.z, C.CRYSTAL_COLOR, 18);
      sound.crystalSound();
    } else if (m.kind === 'tag') {
      const p = game.players.find((q) => q.id === m.id);
      if (!p) return;
      view.burst(m.x, m.z, colorOf(p), 45);
      sound.tagSound();
      if (m.id === game.id) announce('Caught', 'You can watch the rest of the round.', 2200);
      else announce('', `${p.name} was caught`, 1600);
    }
  },
  results(m) {
    const name = (id) => game.players.find((p) => p.id === id);
    $('results').querySelector('h2').textContent = m.reason;
    $('results').querySelector('tbody').replaceChildren(...m.rows
      .sort((a, b) => b.score - a.score)
      .flatMap((r) => {
        const p = name(r.id);
        if (!p) return [];
        const what = { hunter: 'Hunter', watching: 'Watching', runner: r.alive ? 'Escaped' : 'Caught' }[r.role];
        const row = document.createElement('tr');
        const who = document.createElement('td');
        who.append(dot(p), p.name);
        row.append(who, ...[what + (r.carried ? `, ${r.carried} crystal${r.carried > 1 ? 's' : ''}` : ''), `+${r.points}`, r.score]
          .map((t) => Object.assign(document.createElement('td'), { textContent: t })));
        return [row];
      }));
    hideAnnounce();
    $('results').classList.add('on');
  },
};

// ---------- moving yourself without waiting for the server ----------

// The server's answer is always right. Go back to it, then replay the key
// presses it hasn't seen yet. Any small difference is smoothed over a few frames.
function correctMe(truth) {
  if (!truth) { game.body = null; return; }
  const { ack, ...body } = truth;
  const old = game.body;
  game.pending = game.pending.filter((i) => i.s > ack);
  const speed = me()?.role === 'hunter' ? C.HUNTER_SPEED : C.RUNNER_SPEED;
  for (const i of game.pending) stepBody(body, { x: i.x, z: i.z, dash: i.d, echo: i.e }, speed, game.maze);
  if (old) {
    const dx = old.x - body.x, dz = old.z - body.z;
    if (Math.hypot(dx, dz) < 3) { game.slipX += dx; game.slipZ += dz; }
    game.before = { x: game.before.x - dx, z: game.before.z - dz };
  } else {
    game.before = { x: body.x, z: body.z };
    game.slipX = game.slipZ = 0;
  }
  game.body = body;
}

const keys = new Set();
const tapped = { dash: false, echo: false };
const typing = () => ['INPUT', 'BUTTON', 'SELECT'].includes(document.activeElement?.tagName) && game.phase !== 'hunt';
const GAME_KEYS = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

addEventListener('keydown', (e) => {
  if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
  if (GAME_KEYS.includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'Space') tapped.echo = true;
  if (e.code === 'KeyE' || e.key === 'Shift') tapped.dash = true;
  if (e.code === 'KeyG') $('effects').classList.toggle('on');
  if (e.code === 'KeyM') announce('', sound.toggleMute() ? 'Sound off' : 'Sound on', 900);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function gameTick() {
  if (game.phase !== 'hunt' || !game.body) { tapped.dash = tapped.echo = false; return; }
  const held = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);
  const input = {
    t: 'in', s: ++game.seq,
    x: held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft'),
    z: held('KeyS', 'ArrowDown') - held('KeyW', 'ArrowUp'),
    d: tapped.dash ? 1 : 0, e: tapped.echo ? 1 : 0,
  };
  tapped.dash = tapped.echo = false;
  send(input);
  game.pending.push(input);
  if (game.pending.length > 60) game.pending.shift();
  game.before = { x: game.body.x, z: game.body.z };
  const speed = me()?.role === 'hunter' ? C.HUNTER_SPEED : C.RUNNER_SPEED;
  stepBody(game.body, { x: input.x, z: input.z, dash: input.d, echo: input.e }, speed, game.maze);
}

// Where was this player 0.1 s ago? Blend between the two nearest updates.
function trackAt(track, time) {
  const last = track[track.length - 1];
  if (time - last.time > 0.2) return null;
  for (let i = track.length - 1; i > 0; i--) {
    const a = track[i - 1], b = track[i];
    if (time >= a.time && time <= b.time) {
      const k = (time - a.time) / (b.time - a.time || 1);
      return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k };
    }
  }
  return time > last.time ? last : track[0];
}

// ---------- the drawing loop ----------

let lastFrame = performance.now(), owed = 0, frames = 0, fpsAt = lastFrame, fps = 0, slow = 0, demoAt = 0;
let pickedQuality = false;   // true once the player has chosen a quality themselves

function frame(ms) {
  requestAnimationFrame(frame);
  const dt = Math.min(Math.max(ms - lastFrame, 0) / 1000, 0.25), now = ms / 1000;
  lastFrame = ms;

  owed += dt;
  while (owed >= C.DT) { owed -= C.DT; gameTick(); }

  const menu = game.phase === 'join' || game.phase === 'lobby' || game.phase === 'final';
  if (menu && now > demoAt) {
    demoAt = now + 1.5;
    const spot = demoCells[Math.floor(Math.random() * demoCells.length)];
    const colors = [...C.COLORS, C.HUNTER_COLOR];
    view.addEcho(spot.x, spot.z, C.ECHO_RADIUS, colors[Math.floor(Math.random() * colors.length)]);
  }

  const looks = new Map(game.players.map((p) => [p.id, { name: p.name, color: colorOf(p), hunter: p.role === 'hunter' }]));
  const others = new Map();
  let self = null;
  if (!menu) {
    const time = performance.now() / 1000 - game.clockOffset - DELAY;
    for (const [id, track] of game.others) {
      const spot = trackAt(track, time);
      if (spot && game.players.find((p) => p.id === id)?.alive) others.set(id, spot); else if (!spot) game.others.delete(id);
    }
    if (game.body) {
      const k = game.phase === 'hunt' ? owed / C.DT : 1;
      const fade = Math.exp(-dt * 14);
      game.slipX *= fade; game.slipZ *= fade;
      self = {
        id: game.id,
        x: game.before.x + (game.body.x - game.before.x) * k + game.slipX,
        z: game.before.z + (game.body.z - game.before.z) * k + game.slipZ,
        glow: me()?.role === 'hunter' ? C.GLOW_HUNTER : C.GLOW_RUNNER,
      };
    }
  }
  view.render(dt, now, {
    self, others, looks,
    crystalBits: menu ? 0 : game.crystalBits,
    // Moonlight: bright in the countdown and for watchers, almost gone during the hunt.
    moon: menu ? 0.25 : game.phase === 'countdown' ? 1 : !self || game.phase === 'results' ? 0.7 : 0.02,
    seeCrystals: me()?.role !== 'hunter',
  });

  // Heartbeat and red edges
  const beat = 0.75 + 0.25 * Math.sin(now * (4 + game.danger * 10));
  $('danger').style.opacity = game.phase === 'hunt' ? game.danger * 0.75 * beat : 0;
  if (game.phase === 'hunt') sound.heartbeat(game.danger, now);
  if (!menu) drawBars();

  frames++;
  if (ms - fpsAt >= 1000) {
    fps = Math.round((frames * 1000) / (ms - fpsAt));
    frames = 0; fpsAt = ms;
    slow = fps < 40 && !document.hidden ? slow + 1 : 0;
    if (slow >= 3 && !pickedQuality) {
      const next = { high: 'medium', medium: 'low' }[view.quality];
      if (next) setQuality(next);
      slow = 0;
    }
    const count = game.players.length;
    $('status').textContent = `${view.version} · ${count} player${count === 1 ? '' : 's'} online · ${game.ping ?? '-'} ms · ${fps} fps`;
  }
}

// ---------- text on screen ----------

function showScreen() {
  document.body.dataset.screen = { join: 'join', lobby: 'lobby', final: 'lobby' }[game.phase] ?? 'game';
}

function dot(p) {
  const d = document.createElement('span');
  d.className = 'dot';
  d.style.setProperty('--c', colorOf(p));
  return d;
}

function drawRoster() {
  const text = (tag, t, cls = '') => Object.assign(document.createElement(tag), { textContent: t, className: cls });
  const byScore = [...game.players].sort((a, b) => b.score - a.score);

  $('chips').replaceChildren(...byScore.map((p) => {
    const li = document.createElement('li');
    li.className = `${p.role} ${p.role === 'runner' && !p.alive ? 'out' : ''} ${p.id === game.id ? 'me' : ''}`;
    li.style.setProperty('--c', colorOf(p));
    li.append(dot(p), text('span', p.name, 'who'));
    if (p.role === 'runner') {
      const gems = text('span', '', 'gems');
      gems.title = `${p.carried} of ${C.CRYSTALS_PER_RUNNER} crystals`;
      for (let i = 0; i < C.CRYSTALS_PER_RUNNER; i++) gems.append(text('i', '', i < p.carried ? 'on' : ''));
      li.append(gems);
    }
    li.append(text('b', p.score));
    return li;
  }));

  const final = game.phase === 'final';
  const list = final ? byScore : game.players;
  $('lobby-list').replaceChildren(...list.map((p) => {
    const li = document.createElement('li');
    const tags = [p.id === game.id && 'you', p.id === game.host && 'host'].filter(Boolean).join(', ');
    li.append(dot(p), text('span', p.name), text('small', tags));
    if (final) li.append(text('b', p.score));
    return li;
  }));
  const best = byScore[0]?.score;
  const winners = byScore.filter((p) => p.score === best).map((p) => p.name);
  $('lobby-title').textContent = final
    ? (winners.length > 1 ? `Draw between ${winners.join(' and ')}` : `${winners[0]} wins the match`)
    : `Room ${game.room}`;
  const enough = game.players.length >= C.MIN_PLAYERS, host = game.id === game.host;
  $('start').hidden = !host;
  $('start').disabled = !enough;
  $('start').textContent = final ? 'Play again' : 'Start the match';
  $('lobby-note').textContent = !enough ? 'Waiting for at least one more player.'
    : host ? '' : `Waiting for ${game.players.find((p) => p.id === game.host)?.name} to start.`;

  const mine = me();
  $('objective').textContent = !mine || game.phase === 'results' ? ''
    : mine.role === 'hunter' ? `Catch the Runners: ${game.players.filter((p) => p.role === 'runner' && p.alive).length} left`
    : mine.role === 'watching' ? 'You join in the next round'
    : !mine.alive ? 'Caught. Watching until the round ends'
    : mine.carried < C.CRYSTALS_PER_RUNNER ? `Find crystals: ${mine.carried} of ${C.CRYSTALS_PER_RUNNER}` : 'All crystals found. Stay hidden';
}

function drawBars() {
  const s = Math.ceil(game.phase === 'countdown' ? C.ROUND_TIME : game.phase === 'results' ? 0 : game.left);
  $('clock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  $('clock').classList.toggle('low', game.phase === 'hunt' && s <= 15);
  $('round').textContent = `Round ${game.round} of ${game.rounds}`;
  if (game.phase === 'results') {
    $('results').querySelector('p').textContent = game.round >= game.rounds
      ? `Final scores in ${Math.ceil(game.left)}` : `Next round in ${Math.ceil(game.left)}`;
  }
  const meter = (id, wait, full) => {
    $(id).classList.toggle('ready', !!game.body && wait <= 0);
    $(id).lastElementChild.style.transform = `scaleX(${game.body ? 1 - wait / full : 0})`;
  };
  meter('echo-meter', game.body?.echoWait ?? 0, C.ECHO_COOLDOWN);
  meter('dash-meter', game.body?.dashWait ?? 0, C.DASH_COOLDOWN);
}

let announceTimer;
function announce(title, detail, ms) {
  const box = $('announce');
  box.firstElementChild.textContent = title;
  box.lastElementChild.textContent = detail;
  box.classList.add('on');
  clearTimeout(announceTimer);
  if (ms) announceTimer = setTimeout(hideAnnounce, ms);
}
function hideAnnounce() { $('announce').classList.remove('on'); }

function countdown(before, left) {
  const n = Math.ceil(left);
  if (n < 1 || (n === Math.ceil(before) && $('announce').classList.contains('on'))) return;
  const role = me()?.role;
  const hunter = game.players.find((p) => p.id === game.hunter);
  if (role === 'hunter') announce('You are the Hunter', `Catch every Runner. Starting in ${n}`);
  else if (role === 'runner') announce('You are a Runner', `${hunter?.name} is hunting. Starting in ${n}`);
  if (n <= 3) sound.countSound(false);
}

// ---------- graphics panel (press G) ----------

const boxes = EFFECTS.map(([name, what], i) => {
  const label = document.createElement('label');
  const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true });
  const small = Object.assign(document.createElement('small'), { textContent: what });
  const text = document.createElement('span');
  text.append(name, small);
  label.append(box, text);
  box.addEventListener('change', () => { view.fx[i] = box.checked ? 1 : 0; box.blur(); });
  $('effect-list').append(label);
  return box;
});
const syncBoxes = () => boxes.forEach((b, i) => { b.checked = view.fx[i] > 0; });

function setQuality(name) {
  view.setQuality(name);
  $('quality').value = name;
  syncBoxes();
}
$('quality').addEventListener('change', () => { pickedQuality = true; setQuality($('quality').value); $('quality').blur(); });
$('all-off').addEventListener('click', () => { view.fx.fill(0); view.bloom.enabled = false; syncBoxes(); $('all-off').blur(); });
$('all-on').addEventListener('click', () => { view.fx.fill(1); view.bloom.enabled = true; syncBoxes(); $('all-on').blur(); });
$('effects-close').addEventListener('click', () => { $('effects').classList.remove('on'); $('effects-close').blur(); });

// ---------- menus ----------

const saved = (() => { try { return localStorage.getItem('echo-hunt-name') ?? ''; } catch { return ''; } })();
$('name').value = saved;
$('room').value = new URLSearchParams(location.search).get('room') || 'MAIN';
if (!saved) $('name').focus();

$('join').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  if (!name) { $('join-note').textContent = 'Type your name first.'; return; }
  try { localStorage.setItem('echo-hunt-name', name); } catch { /* private mode */ }
  $('join-note').textContent = '';
  sound.unlockSound();
  joinAs = { name, room: $('room').value };
  connect();
  document.activeElement.blur();
});
$('start').addEventListener('click', () => { sound.unlockSound(); send({ t: 'start' }); $('start').blur(); });
$('copy').addEventListener('click', async () => {
  const link = `${location.origin}/?room=${game.room}`;
  try { await navigator.clipboard.writeText(link); $('copy').textContent = 'Link copied'; } catch { $('copy').textContent = link; }
  setTimeout(() => { $('copy').textContent = 'Copy invite link'; }, 2500);
});

const demoMaze = generateMaze();
const demoCells = openCells(demoMaze);
if (view) {
  view.setMaze(demoMaze);
  const asked = new URLSearchParams(location.search).get('quality');
  if (['high', 'medium', 'low'].includes(asked)) { pickedQuality = true; setQuality(asked); }
  requestAnimationFrame(frame);
}
