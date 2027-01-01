import {
  GLOW_HUNTER, GLOW_RUNNER, HUNTER_SPEED, RUNNER_SPEED, STAMINA_REFILL, STAMINA_TIME,
} from './config.js';

// Every number here multiplies the normal value: 1.2 means 20% more.
const character = (name, perk, changes) => ({
  name, perk, speed: 1, tank: 1, refill: 1, echo: 1, trail: 1, glow: 1, ...changes,
});
export const CHARACTERS = [
  character('Wisp', 'Stamina loads 30% faster', { refill: 0.7 }),
  character('Bolt', '5% faster, 20% less stamina', { speed: 1.05, tank: 0.8 }),
  character('Bat', 'Echoes reach 20% farther', { echo: 1.2 }),
  character('Moth', 'Running trail is half as big', { trail: 0.5 }),
  character('Owl', 'Glow is 20% bigger', { glow: 1.2 }),
  character('Golem', '40% more stamina, 3% slower', { tank: 1.4, speed: 0.97 }),
];

export const MAPS = [
  { name: 'Old Ruins', rule: 'Classic maze', layout: 'maze', echo: 1, powers: 3 },
  { name: 'Ice Cavern', rule: 'Open halls, echoes go farther', layout: 'halls', echo: 1.2, powers: 3 },
  { name: 'Moss Temple', rule: 'Hidden rooms, echoes are shorter', layout: 'rooms', echo: 0.85, powers: 3 },
  { name: 'Night Lab', rule: 'Mirrored halls, more power-ups', layout: 'mirror', echo: 1, powers: 5 },
];

export const POWERS = [
  { name: 'Silent run', what: 'No trail while running' },
  { name: 'Decoy', what: 'A fake echo far away from you' },
  { name: 'Ghost', what: 'Echoes and glows cannot show you' },
];

// Fixed phrases, so nobody can type something nasty.
export const PHRASES = ['Hi!', 'Over here!', 'Run!', 'Catch me!', 'Nice one!', 'GG'];

// What a player can do, worked out from their role and character.
export function kitFor(role, characterId) {
  const c = CHARACTERS[characterId] ?? CHARACTERS[0];
  const hunter = role === 'hunter';
  return {
    speed: (hunter ? HUNTER_SPEED : RUNNER_SPEED) * c.speed,
    tank: STAMINA_TIME * c.tank,
    refill: STAMINA_REFILL * c.refill,
    glow: (hunter ? GLOW_HUNTER : GLOW_RUNNER) * c.glow,
    echo: c.echo,
    trail: c.trail,
    dash: hunter,          // only the Hunter can dash, and only Runners can take power-ups
  };
}
