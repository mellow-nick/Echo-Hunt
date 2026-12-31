import * as C from '/shared/config.js';
import { CHARACTERS, MAPS, PHRASES, POWERS, kitFor } from '/shared/content.js';
import { generateMaze, openCells } from '/shared/maze.js';
import { newBody, stepBody } from '/shared/movement.js';
import { EFFECTS } from './effects.js';
import { ICONS } from './icons.js';
import { characterPortraits, mapPictures } from './models.js';
import { View } from './view.js';
import * as sound from './sound.js';

const $ = (id) => document.getElementById(id);
const DELAY = 0.1;   // other players are drawn 0.1 s in the past so they move smoothly

const game = {
  id: 0, room: '', roomName: '', rooms: [], phase: 'join', players: [], host: 0, round: 0, rounds: 0,
  maze: '', hunter: 0, left: 0, danger: 0, crystalBits: 0,
  body: null, before: null, pending: [], seq: 0, slipX: 0, slipZ: 0,
  others: new Map(), clockOffset: null, ping: null, power: [null, 0, 0], awards: [],
};
const me = () => game.players.find((p) => p.id === game.id);
const myKit = () => kitFor(me()?.role, me()?.character);
const colorOf = (p) => (p.id === game.hunter && p.role === 'hunter' ? C.HUNTER_COLOR : C.COLORS[p.color]);

let view;
try {
  view = new View($('view'), $('labels'));
} catch (error) {
  console.error(error);
  $('join-note').textContent = 'This browser could not start WebGL2. Turn on hardware acceleration or try Chrome, Edge or Firefox.';
  for (const b of document.querySelectorAll('#join button')) b.disabled = true;
}

// ---------- connection ----------

let socket, joinAs = null;   // joinAs = the message that puts you in your room, null if you aren't in one

// The server gives each player a secret. Sending it back after a dropped
// connection (or a page refresh) returns you to your place with your score.
function remember(key, value) {
  try {
    if (value !== undefined) sessionStorage.setItem(key, value);
    return sessionStorage.getItem(key) ?? '';
  } catch { return ''; }
}

function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.onopen = () => {
    $('offline').classList.remove('on');
    send(joinAs ? { ...joinAs, token: remember('echo-hunt-place') } : { t: 'rooms' });
  };
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (joinAs || m.t === 'rooms' || m.t === 'error') on[m.t]?.(m);   // ignore late messages from a room you left
  };
  socket.onclose = () => {
    $('offline').classList.add('on');
    setTimeout(connect, 2000);
  };
}
const send = (msg) => { if (socket?.readyState === 1) socket.send(JSON.stringify(msg)); };
setInterval(() => { if (game.id) send({ t: 'ping', c: performance.now() }); }, 2000);

const on = {
  error(m) {
    if (m.why === 'gone') { invite = ''; history.replaceState(null, '', location.pathname); }
    backToStart();
    $('join-note').textContent = m.text;
  },
  rooms(m) { game.rooms = m.list; drawRooms(); },
  welcome(m) {
    Object.assign(game, { id: m.id, room: m.room, roomName: m.name, pending: [], body: null, clockOffset: null, seq: Math.max(game.seq, m.ack) });
    joinAs = { t: 'join', name: joinAs.name, room: m.room };   // used again if the connection drops
    remember('echo-hunt-place', m.token);
    history.replaceState(null, '', `?room=${m.room}`);
    send({ t: 'ping', c: performance.now() });
  },
  pong(m) { game.ping = Math.round(performance.now() - m.c); },
  roster(m) {
    const wasPhase = game.phase;
    Object.assign(game, { phase: m.phase, players: m.players, host: m.host, round: m.round, rounds: m.rounds, awards: m.awards });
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
    view.setTheme(m.map);
    view.setMaze(m.maze);
    view.setCrystals(m.crystals);
    view.setPowers(m.hunter === game.id ? [] : m.powers);   // the Hunter can't take power-ups
    game.map = m.map;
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
    Object.assign(game, { left: m.left, danger: m.danger, crystalBits: m.c, power: m.power });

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
    sound.echoSound(m.id === game.hunter, !!m.s, Math.hypot(m.x - ear.x, m.z - ear.z), (m.x - ear.x) / 20);
  },
  powers(m) { if (game.hunter !== game.id) view.setPowers(m.list); },
  say(m) {
    const p = game.players.find((q) => q.id === m.id);
    if (!p || !PHRASES[m.i]) return;
    view.say(m.id, PHRASES[m.i]);
    addToFeed(PHRASES[m.i], p);
  },
  event(m) {
    if (m.kind === 'power') {
      view.burst(m.x, m.z, '#d8ccff', 22);
      sound.crystalSound();
      announce('', `${POWERS[m.power].name}: ${POWERS[m.power].what}. Press Q to use it`, 2600);
    } else if (m.kind === 'used') {
      announce('', m.power === 1 ? 'Decoy sent' : `${POWERS[m.power].name} is on`, 1200);
    } else if (m.kind === 'final') {
      sound.countSound(true);
      announce('Final 20 seconds', me()?.role === 'hunter' ? 'Runners can no longer stay silent.' : 'You now give off echoes. Keep moving!', 2600);
    } else if (['away', 'back', 'left'].includes(m.kind)) {
      if (m.name !== me()?.name) addToFeed(`${m.name} ${{ away: 'lost connection', back: 'is back', left: 'left the game' }[m.kind]}`);
    } else if (m.kind === 'crystal') {
      view.burst(m.x, m.z, C.CRYSTAL_COLOR, 18);
      sound.crystalSound();
    } else if (m.kind === 'tag') {
      const p = game.players.find((q) => q.id === m.id);
      if (!p) return;
      view.burst(m.x, m.z, colorOf(p), 45);
      sound.tagSound();
      if (m.id === game.id) announce('Caught', 'You can watch the rest of the round.', 2200);
      else if (game.hunter === game.id) announce('', `${p.name} was caught. You are ${Math.round(C.CATCH_BOOST * 100)}% faster`, 1800);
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
  const kit = myKit();
  for (const i of game.pending) stepBody(body, { x: i.x, z: i.z, run: i.r, echo: i.e, power: i.p }, kit, game.maze);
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
const tapped = { echo: false, power: false };
const touch = { x: 0, z: 0, run: false };   // filled in by the phone controls
const typing = () => ['INPUT', 'BUTTON', 'SELECT'].includes(document.activeElement?.tagName) && game.phase !== 'hunt';
const GAME_KEYS = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

addEventListener('keydown', (e) => {
  if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
  if (GAME_KEYS.includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'Space') tapped.echo = true;
  if (e.code === 'KeyQ') tapped.power = true;
  if (e.code === 'KeyM' && inGame()) openChat(!chatIsOpen());
  if (/^Digit[1-6]$/.test(e.code) && (chatIsOpen() || !inGame())) say(Number(e.code[5]) - 1);
  if (e.code === 'KeyG') openSettings(!$('settings').classList.contains('on'));
  if (e.code === 'Escape') { openChat(false); openSettings(false); }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function gameTick() {
  if (game.phase !== 'hunt' || !game.body) { tapped.power = tapped.echo = false; return; }
  const held = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);
  const input = {
    t: 'in', s: ++game.seq,
    x: held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft') || touch.x,
    z: held('KeyS', 'ArrowDown') - held('KeyW', 'ArrowUp') || touch.z,
    r: held('ShiftLeft', 'ShiftRight', 'KeyE') || (touch.run ? 1 : 0),
    e: tapped.echo ? 1 : 0, p: tapped.power ? 1 : 0,
  };
  tapped.power = tapped.echo = false;
  send(input);
  game.pending.push(input);
  if (game.pending.length > 60) game.pending.shift();
  game.before = { x: game.body.x, z: game.body.z };
  const did = stepBody(game.body, { x: input.x, z: input.z, run: input.r, echo: input.e, power: input.p }, myKit(), game.maze);
  if (did.dash) {
    view.burst(game.before.x, game.before.z, C.HUNTER_COLOR, 26);
    sound.dashSound();
  }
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

  const looks = new Map(game.players.map((p) => [p.id, { name: p.name, color: colorOf(p), hunter: p.role === 'hunter', character: p.character }]));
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
        ghost: game.power[2] > 0,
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
  const next = { join: 'join', lobby: 'lobby', final: 'lobby' }[game.phase] ?? 'game';
  const changed = document.body.dataset.phase !== game.phase;
  document.body.dataset.phase = game.phase;
  document.body.dataset.screen = next;
  if (changed) $('panel').scrollTop = 0;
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
    li.className = `${p.online ? '' : 'away'} ${p.role} ${p.role === 'runner' && !p.alive ? 'out' : ''} ${p.id === game.id ? 'me' : ''}`;
    li.style.setProperty('--c', colorOf(p));
    li.append(dot(p), text('span', p.name, 'who'));
    if (p.role === 'runner') {
      const gems = text('span', '', 'gems');
      gems.title = `${p.carried} of ${C.CRYSTALS_PER_RUNNER} crystals`;
      for (let i = 0; i < C.CRYSTALS_PER_RUNNER; i++) gems.append(text('i', '', i < p.carried ? 'on' : ''));
      li.append(gems);
    }
    li.append(text('b', p.score));
    if (!p.online) li.append(text('small', 'reconnecting'));
    return li;
  }));

  const final = game.phase === 'final';
  const list = final ? byScore : game.players;
  $('lobby-list').replaceChildren(...list.map((p) => {
    const li = document.createElement('li');
    const tags = [p.id === game.id && 'you', p.id === game.host && 'host'].filter(Boolean).join(', ');
    const face = Object.assign(document.createElement('img'), { src: portraits[p.character], alt: CHARACTERS[p.character].name });
    li.append(dot(p), face, text('span', p.name), text('small', tags));
    if (final) li.append(text('b', p.score));
    return li;
  }));
  const best = byScore[0]?.score;
  const winners = byScore.filter((p) => p.score === best).map((p) => p.name);
  $('lobby-title').textContent = final
    ? (winners.length > 1 ? `Draw between ${winners.join(' and ')}` : `${winners[0]} wins the match`)
    : game.roomName;
  $('awards').replaceChildren(...game.awards.map((a) => {
    const li = document.createElement('li');
    li.append(text('small', a.title), text('span', a.who.join(', ')), text('b', a.detail));
    return li;
  }));
  characterCards.forEach((c, i) => c.setAttribute('aria-pressed', me()?.character === i));
  mapCards.forEach((c, i) => {
    c.setAttribute('aria-pressed', me()?.vote === i);
    c.querySelector('.votes').replaceChildren(...game.players.filter((p) => p.vote === i).map(dot));
  });
  const enough = game.players.length >= C.MIN_PLAYERS, host = game.id === game.host;
  $('start').hidden = !host;
  $('start').disabled = !enough;
  $('start').textContent = final ? 'Play again' : 'Start the match';
  $('lobby-note').textContent = !enough ? 'Waiting for at least one more player.'
    : host ? '' : `Waiting for ${game.players.find((p) => p.id === game.host)?.name} to start.`;

  const mine = me();
  $('objective').textContent = !mine || game.phase === 'results' ? ''
    : mine.role === 'hunter' ? `Catch the Runners: ${game.players.filter((p) => p.role === 'runner' && p.alive).length} left`
    : mine.role === 'watching' ? (game.round < game.rounds ? `You join in round ${game.round + 1} of ${game.rounds}` : 'Watching the last round')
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
  drawSkills();
}

function addToFeed(message, player) {
  const line = document.createElement('p');
  if (player) {
    const name = Object.assign(document.createElement('b'), { textContent: `${player.name}: ` });
    name.style.color = `color-mix(in srgb, ${colorOf(player)} 60%, white)`;
    line.append(name);
  }
  line.append(message);
  $('feed').append(line);
  while ($('feed').children.length > 4) $('feed').firstChild.remove();
  setTimeout(() => line.remove(), 5000);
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

// ---------- skills (bottom centre) ----------

// Each skill is a picture with its key in the corner. While it loads, the picture
// is grey, a dark shade turns like a clock and the seconds left are shown.
const skill = (key, touchButton) => {
  const make = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const box = make('div', 'skill'), tile = make('div', 'tile'), name = make('small', '');
  const face = Object.assign(make('img', ''), { alt: '' }), wait = make('b', 'wait'), bar = make('i', 'bar');
  tile.append(face, make('div', 'shade'), wait, bar, make('kbd', '', key));
  box.append(tile, name);
  $('skills').append(box);
  const phone = { button: $(touchButton), face: $(touchButton).querySelector('img'), name: $(touchButton).querySelector('span') };
  const last = {};
  const changed = (what, value) => last[what] !== value && ((last[what] = value), true);

  // left = seconds to go, full = seconds in total, state = ready | wait | on | off
  return ({ icon, label, state, left = 0, full = 1, level = null }) => {
    if (changed('icon', icon)) { face.src = ICONS[icon]; phone.face.src = ICONS[icon]; }
    if (changed('label', label)) { name.textContent = label; phone.name.textContent = label; }
    if (changed('state', state)) { box.dataset.state = state; phone.button.dataset.state = state; }
    const seconds = left > 0 ? String(Math.ceil(left)) : '';
    if (changed('seconds', seconds)) { wait.textContent = seconds; phone.button.dataset.wait = seconds; }
    const done = left > 0 ? 1 - Math.min(left / full, 1) : 1;
    box.style.setProperty('--done', done);
    phone.button.style.setProperty('--full', level ?? done);
    bar.hidden = level === null;
    if (level !== null) bar.style.transform = `scaleX(${level})`;
  };
};
const skills = { echo: skill('Space', 't-echo'), run: skill('Shift', 't-run'), power: skill('Q', 't-power') };

function drawSkills() {
  const { body } = game, kit = myKit();
  const state = (left) => (!body ? 'off' : left > 0 ? 'wait' : 'ready');

  const echoLeft = body?.echoWait ?? 0;
  skills.echo({ icon: 'echo', label: 'Echo', state: state(echoLeft), left: echoLeft, full: C.ECHO_COOLDOWN });

  // Running has no cooldown, but an empty bar has to load up to a point first.
  const rest = body?.tired ? (C.STAMINA_RESTART - body.stamina) * kit.refill : 0;
  skills.run({ icon: 'run', label: 'Run', state: state(rest), left: rest, full: C.STAMINA_RESTART * kit.refill, level: body?.stamina ?? 0 });

  const boost = body && kit.dash ? Math.round((body.boost - 1) * 100) : 0;
  $('boost').textContent = boost ? `+${boost}% speed` : '';
  if (kit.dash) {
    const left = body?.dashWait ?? 0;
    skills.power({ icon: 'dash', label: 'Dash', state: state(left), left, full: C.DASH_COOLDOWN });
    return;
  }
  const [held, silent, ghost] = game.power;
  const active = silent > 0 ? 0 : ghost > 0 ? 2 : null, shown = active ?? held;
  skills.power({
    icon: shown === null ? 'empty' : `power${shown}`,
    label: shown === null ? 'No power-up' : POWERS[shown].name,
    state: !body || shown === null ? 'off' : active !== null ? 'on' : 'ready',
    left: body ? Math.max(silent, ghost) : 0,
    full: active === 0 ? C.SILENT_TIME : C.GHOST_TIME,
  });
}

// ---------- settings (the gear, or press G) ----------

const saveSetting = (key, value) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };
const readSetting = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

function openSettings(open) {
  $('settings').classList.toggle('on', open);
  $('gear').setAttribute('aria-expanded', open);
}
$('gear').addEventListener('click', () => { openSettings(!$('settings').classList.contains('on')); $('gear').blur(); });
$('settings-close').addEventListener('click', () => { openSettings(false); $('settings-close').blur(); });

function setVolume(percent) {
  $('volume').value = percent;
  $('volume-now').textContent = percent > 0 ? `${percent}%` : 'Off';
  sound.setVolume(percent / 100);
}
$('volume').addEventListener('input', () => { setVolume(Number($('volume').value)); saveSetting('echo-hunt-volume', $('volume').value); });
$('volume').addEventListener('change', () => { sound.unlockSound(); sound.crystalSound(); $('volume').blur(); });
setVolume(Number(readSetting('echo-hunt-volume') ?? 60));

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
$('quality').addEventListener('change', () => { pickedQuality = true; setQuality($('quality').value); saveSetting('echo-hunt-quality', $('quality').value); $('quality').blur(); });
$('all-off').addEventListener('click', () => { view.fx.fill(0); view.bloom.enabled = false; syncBoxes(); $('all-off').blur(); });
$('all-on').addEventListener('click', () => { view.fx.fill(1); view.bloom.enabled = true; syncBoxes(); $('all-on').blur(); });

// ---------- characters, maps and quick chat ----------

const portraits = view ? characterPortraits('#8fd8e6') : CHARACTERS.map(() => '');
const card = (picture, name, detail, onClick) => {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'card' });
  const img = Object.assign(document.createElement('img'), { src: picture, alt: '' });
  const words = document.createElement('span');
  words.append(Object.assign(document.createElement('strong'), { textContent: name }), Object.assign(document.createElement('small'), { textContent: detail }));
  b.append(img, words);
  b.addEventListener('click', () => { onClick(); b.blur(); });
  return b;
};
const characterCards = CHARACTERS.map((c, i) => card(portraits[i], c.name, c.perk, () => send({ t: 'pick', character: i })));
$('characters').append(...characterCards);

const pictures = mapPictures();
const mapCards = MAPS.map((map, i) => {
  const c = card(pictures[i], map.name, map.rule, () => {
    send({ t: 'pick', map: i });
    view.setTheme(i);                     // show the map behind the menu
    view.setMaze(generateMaze(Math.random, map.layout));
  });
  c.append(Object.assign(document.createElement('span'), { className: 'votes' }));
  return c;
});
$('maps').append(...mapCards);

const inGame = () => document.body.dataset.screen === 'game';
const chatIsOpen = () => $('chat').classList.contains('on');
function openChat(open) {
  $('chat').classList.toggle('on', open);
  $('chat-open').setAttribute('aria-expanded', open);
}
function say(i) { send({ t: 'say', i }); openChat(false); }

for (const row of document.querySelectorAll('.phrases')) {
  row.append(...PHRASES.map((words, i) => {
    const b = Object.assign(document.createElement('button'), { type: 'button' });
    b.append(Object.assign(document.createElement('kbd'), { textContent: i + 1 }), words);
    b.addEventListener('click', () => { say(i); b.blur(); });
    return b;
  }));
}

// ---------- phone controls ----------

function useTouch() { document.body.classList.add('touch'); }
if (matchMedia('(pointer: coarse)').matches) useTouch();
addEventListener('touchstart', useTouch, { once: true, passive: true });

const stick = $('stick');
let stickId = null, stickAt = null;
stick.addEventListener('pointerdown', (e) => {
  if (stickId !== null) return;
  stickId = e.pointerId;
  stickAt = { x: e.clientX, y: e.clientY };
  stick.setPointerCapture(e.pointerId);
  $('stick-base').style.cssText = `left:${e.clientX}px;top:${e.clientY}px;opacity:1`;
});
stick.addEventListener('pointermove', (e) => {
  if (e.pointerId !== stickId) return;
  const dx = e.clientX - stickAt.x, dy = e.clientY - stickAt.y, d = Math.hypot(dx, dy), far = Math.min(d, 46);
  touch.x = d > 12 ? dx / d : 0;
  touch.z = d > 12 ? dy / d : 0;
  $('stick-knob').style.transform = d ? `translate(${(dx / d) * far}px, ${(dy / d) * far}px)` : '';
});
for (const type of ['pointerup', 'pointercancel']) {
  stick.addEventListener(type, (e) => {
    if (e.pointerId !== stickId) return;
    stickId = null;
    touch.x = touch.z = 0;
    $('stick-base').style.opacity = 0;
    $('stick-knob').style.transform = '';
  });
}
$('t-echo').addEventListener('pointerdown', () => { tapped.echo = true; });
$('t-power').addEventListener('pointerdown', () => { tapped.power = true; });
$('t-run').addEventListener('pointerdown', (e) => { touch.run = true; $('t-run').setPointerCapture(e.pointerId); });
for (const type of ['pointerup', 'pointercancel']) $('t-run').addEventListener(type, () => { touch.run = false; });
for (const id of ['t-chat', 'chat-open']) $(id).addEventListener('click', () => { openChat(!chatIsOpen()); $(id).blur(); });
addEventListener('contextmenu', (e) => { if (document.body.classList.contains('touch')) e.preventDefault(); });

// ---------- menus ----------

let invite = (new URLSearchParams(location.search).get('room') || '').toUpperCase();   // from an invite link

function showStep(step) {
  $('join').dataset.step = step;
  $('join-note').textContent = '';
  $('panel').scrollTop = 0;
}

// Your name, or '' after asking for it.
function myName() {
  const name = $('name').value.trim();
  if (!name) { $('join-note').textContent = 'Type your name first.'; $('name').focus(); return ''; }
  saveSetting('echo-hunt-name', name);
  return name;
}

function enter(message) {
  const name = myName();
  if (!name) return;
  $('join-note').textContent = '';
  sound.unlockSound();
  joinAs = { ...message, name };
  send({ ...joinAs, token: remember('echo-hunt-place') });
  document.activeElement?.blur();
}

// Out of the room and back to the first page.
function backToStart() {
  joinAs = null;
  Object.assign(game, { id: 0, phase: 'join', players: [], awards: [], hunter: 0, body: null, pending: [], power: [null, 0, 0], danger: 0 });
  game.others.clear();
  view.clearAvatars();
  view.setPowers([]);
  $('results').classList.remove('on');
  hideAnnounce();
  openChat(false);
  openSettings(false);
  showScreen();
  drawRooms();
}

function leaveRoom() {
  send({ t: 'leave' });
  remember('echo-hunt-place', '');
  invite = '';
  history.replaceState(null, '', location.pathname);
  backToStart();
  showStep('home');
}

// One line of the room list.
function roomCard(room) {
  const text = (tag, t, cls = '') => Object.assign(document.createElement(tag), { textContent: t, className: cls });
  const li = document.createElement('li');
  const playing = room.round > 0;
  const status = room.phase === 'final' ? 'Match finished, about to play again'
    : !playing ? 'Waiting to start'
    : `Playing round ${room.round} of ${room.rounds} in ${MAPS[room.map].name}`;
  const button = Object.assign(text('button', { full: 'Room full', last: 'Last round' }[room.closed]
    ?? (playing ? `Join round ${room.round + 1} of ${room.rounds}` : 'Join')), { type: 'button', disabled: !!room.closed });
  button.setAttribute('aria-label', `${button.textContent}: ${room.name}`);
  button.addEventListener('click', () => enter({ t: 'join', room: room.code }));

  const who = document.createElement('ul');
  who.append(...room.players.map((p) => {
    const one = document.createElement('li');
    const color = document.createElement('span');
    color.className = 'dot';
    color.style.setProperty('--c', C.COLORS[p.color]);
    one.append(color, p.name);
    if (p.id === room.host) one.append(text('small', 'host'));
    return one;
  }));
  li.append(text('strong', room.name), text('span', `${room.players.length} of ${room.max} players`, 'count'), text('p', status), who, button);
  if (room.closed === 'last') li.append(text('p', 'You can join when this match ends.', 'why'));
  return li;
}

const roomCards = new Map();   // room code -> its card, kept until something in that room changes
function drawRooms() {
  const cards = game.rooms.map((room) => {
    const now = JSON.stringify(room), old = roomCards.get(room.code);
    if (old?.now !== now) roomCards.set(room.code, { now, li: roomCard(room) });
    return roomCards.get(room.code).li;
  });
  for (const code of roomCards.keys()) if (!game.rooms.some((r) => r.code === code)) roomCards.delete(code);
  const shown = [...$('room-list').children];
  if (cards.length !== shown.length || cards.some((c, i) => c !== shown[i])) $('room-list').replaceChildren(...cards);
  $('no-rooms').hidden = cards.length > 0;

  $('invite').hidden = !invite;
  const friend = game.rooms.find((r) => r.code === invite);
  $('invite').textContent = friend ? `Join ${friend.name}` : 'Join from your invite link';
  $('go-rooms').textContent = invite ? 'See all rooms' : 'Join a room';
  $('go-rooms').classList.toggle('primary', !invite);
}

$('name').value = readSetting('echo-hunt-name') ?? '';
if (!$('name').value) $('name').focus();
$('go-rooms').addEventListener('click', () => { if (myName()) showStep('rooms'); });
$('go-create').addEventListener('click', () => {
  const name = myName();
  if (!name) return;
  showStep('create');
  $('title').placeholder = `${name}'s room`;
  $('title').focus();
});
for (const b of document.querySelectorAll('.back')) b.addEventListener('click', () => showStep('home'));
$('join').addEventListener('submit', (e) => {      // Enter, or the main button
  e.preventDefault();
  const { step } = $('join').dataset;
  if (step === 'create') enter({ t: 'create', title: $('title').value });
  else if (invite) enter({ t: 'join', room: invite });
  else if (myName()) showStep('rooms');
});
$('leave').addEventListener('click', () => { $('leave').blur(); leaveRoom(); });

// Leaving in the middle of a match needs a second click.
let sure;
$('quit').addEventListener('click', () => {
  const again = $('quit').dataset.sure;
  const reset = () => { delete $('quit').dataset.sure; $('quit').textContent = 'Leave room'; };
  clearTimeout(sure);
  $('quit').blur();
  if (again) { reset(); leaveRoom(); return; }
  $('quit').dataset.sure = 'yes';
  $('quit').textContent = 'Click again to leave';
  sure = setTimeout(reset, 3000);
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
  const asked = new URLSearchParams(location.search).get('quality') ?? readSetting('echo-hunt-quality');
  if (['high', 'medium', 'low'].includes(asked)) { pickedQuality = true; setQuality(asked); }
  else if (document.body.classList.contains('touch')) setQuality('medium');
  requestAnimationFrame(frame);
  drawRooms();
  connect();   // the room list arrives straight away
}
