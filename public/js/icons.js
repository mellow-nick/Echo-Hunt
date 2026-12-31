// Skill pictures drawn in code (SVG), so there are no image files.
const picture = (light, dark, shapes) => `data:image/svg+xml,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <radialGradient id="b" cx=".42" cy=".4" r=".8"><stop stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></radialGradient>
    <linearGradient id="m" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="${light}"/></linearGradient>
    <filter id="g" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="2.4" result="s"/><feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="64" height="64" fill="url(#b)"/>
  <g filter="url(#g)" fill="none" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>
</svg>`)}`;

const foot = (x, y, fade) => `<g transform="translate(${x} ${y}) rotate(24)" fill="url(#m)" opacity="${fade}">
  <path d="M-5-10C-1-14 6-11 6-4C6 1 3 4 2 6L-4 6C-5 1-8-6-5-10Z"/><ellipse cx="-1" cy="12" rx="4" ry="4"/></g>`;

export const ICONS = {
  echo: picture('#2fa79f', '#04191d', `
    <circle cx="17" cy="47" r="6" fill="#fff"/>
    <path d="M18 32A15 15 0 0 1 32 46" stroke="#fff" stroke-width="5"/>
    <path d="M18 20A27 27 0 0 1 44 46" stroke="#b9fff9" stroke-width="4.4"/>
    <path d="M18 8A39 39 0 0 1 56 46" stroke="#5ee7df" stroke-width="3.6" opacity=".75"/>`),
  run: picture('#b9822a', '#221203', `
    <circle cx="42" cy="13" r="6" fill="#fff"/>
    <path d="M36 23L27 36L38 42L34 55M27 36L20 46L10 47M36 23L25 22L19 30M37 25L44 32L53 29" stroke="url(#m)" stroke-width="5.6"/>
    <path d="M6 16H20M4 26H13M6 37H14" stroke="#ffd98a" stroke-width="3" opacity=".8"/>`),
  dash: picture('#d5431f', '#250502', `
    <path d="M56 8L50 33L42 26L12 56L9 53L38 22L31 14Z" fill="url(#m)"/>
    <path d="M7 38L22 23M24 59L41 42M5 24L13 16" stroke="#ffb08a" stroke-width="3" opacity=".85"/>`),
  power0: picture('#3f6fae', '#050d1f', `${foot(20, 40, 0.55)}${foot(42, 22, 1)}
    <path d="M8 14L16 22M16 14L8 22" stroke="#bcd8ff" stroke-width="3" opacity=".8"/>`),
  power1: picture('#7a50b8', '#12061f', `
    <circle cx="40" cy="26" r="17" stroke="#e5d2ff" stroke-width="4" stroke-dasharray="6 8"/>
    <circle cx="40" cy="26" r="8" stroke="#fff" stroke-width="3.6" stroke-dasharray="4 6"/>
    <circle cx="14" cy="50" r="6" fill="#fff"/><path d="M20 45L27 38" stroke="#c9a8ff" stroke-width="3" stroke-dasharray="1 6"/>`),
  power2: picture('#7fa0a8', '#0a1418', `
    <path d="M22 56C14 44 15 27 21 19C27 10 41 10 46 20C51 31 46 38 48 45C50 51 55 51 57 49C55 58 44 60 39 53C35 48 31 59 22 56Z" fill="url(#m)" opacity=".92"/>
    <path d="M27 27L32 30M44 27L39 30" stroke="#0a1418" stroke-width="4"/>
    <path d="M7 22C11 26 11 32 7 36" stroke="#dff" stroke-width="3" opacity=".6"/>`),
  empty: picture('#16232b', '#0a1218', `
    <path d="M32 18L44 32L32 46L20 32Z" stroke="#4b626d" stroke-width="2.6" stroke-dasharray="5 5"/>`),
};
