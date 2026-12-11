// Key points on the map: a badge in the hex's upper-left corner, and a picture for the key point panel.
// Shared by the battle screen and the map editor.
import { KEY_POINT_TYPES, describeEffects, type GameMap, type KeyPoint, type KeyPointKind, type Side } from '@wargame/engine';
import { hexCenter, hexCorners } from './hexdraw.ts';

export const escapeHtml = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Small symbol for the badge, drawn around 0,0 in a box about 12 px wide. */
export const keyPointGlyph = (kind: KeyPointKind): string => {
  switch (kind) {
    case 'command': // a star
      return '<path class="kp-g" d="M0,-6.5 L1.9,-2 L6.6,-2 L2.8,1 L4.2,5.8 L0,3 L-4.2,5.8 L-2.8,1 L-6.6,-2 L-1.9,-2 Z"/>';
    case 'hospital': // a red cross
      return '<path class="kp-g kp-cross" d="M-2,-6 h4 v4 h4 v4 h-4 v4 h-4 v-4 h-4 v-4 h4 z"/>';
    case 'tower': // a water tower: tank on legs
      return '<path class="kp-g" d="M-4.5,-6.5 h9 v4.5 h-9 z"/><path class="kp-l" d="M-3.5,-2 L-5,6.5 M3.5,-2 L5,6.5 M-4.2,2.5 h8.4"/>';
    case 'depot': // a crate
      return '<path class="kp-g" d="M-5.5,-5.5 h11 v11 h-11 z"/><path class="kp-l kp-dark" d="M-5.5,-5.5 L5.5,5.5 M5.5,-5.5 L-5.5,5.5"/>';
    case 'mission': // an exclamation mark
      return '<path class="kp-g" d="M-1.6,-6.5 h3.2 l-0.6,8 h-2 z"/><circle class="kp-g" cx="0" cy="4.7" r="1.7"/>';
  }
};

const controlClass = (c: Side | null) => (c ? `kp-${c}` : 'kp-neutral');

/** Badge position: the upper-left part of the hex, clear of the objective flag (upper right). */
export const keyPointBadgeAt = (kp: Pick<KeyPoint, 'hex'>) => {
  const { x, y } = hexCenter(kp.hex);
  return { x: x - 13, y: y - 21 };
};

/**
 * Key points: the whole hex tinted in the colour of the side that holds it, and a small round badge in its corner.
 * `interactive`: badges get a hit area (data-kp) so a click opens the key point panel.
 * The tint goes under the units (`layer: 'tint'`), the badges on top of them (`layer: 'badge'`).
 */
export const keyPointsSvg = (map: Pick<GameMap, 'keyPoints'>, layer: 'tint' | 'badge', opts: { interactive?: boolean; selected?: string | null } = {}) => {
  let s = '';
  for (const kp of map.keyPoints ?? []) {
    const cls = controlClass(kp.control);
    if (layer === 'tint') {
      s += `<polygon class="kp-tint ${cls}" points="${hexCorners(kp.hex)}" pointer-events="none"/>`;
      continue;
    }
    const { x, y } = keyPointBadgeAt(kp);
    s += `<g class="kp-badge ${cls} ${opts.selected === kp.id ? 'kp-sel' : ''}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})"${opts.interactive ? '' : ' pointer-events="none"'}>` +
      `<title>${escapeHtml(kp.name)} (${KEY_POINT_TYPES[kp.kind]?.name ?? kp.kind})</title>` +
      `<circle class="kp-disc" r="8.5"/><g transform="scale(.85)">${keyPointGlyph(kp.kind)}</g>` +
      (opts.interactive ? `<circle class="kp-hit" r="13" data-kp="${escapeHtml(kp.id)}" data-hex="${kp.hex.q},${kp.hex.r}"/>` : '') + '</g>';
  }
  return s;
};

/** The kind's own drawing, for the panel when the scenario gives no picture (viewBox 0 0 240 120). */
export const keyPointArt = (kind: KeyPointKind): string => {
  const sky = '<rect width="240" height="120" fill="#2b3642"/><rect y="88" width="240" height="32" fill="#3e4a33"/>';
  let art = '';
  switch (kind) {
    case 'command':
      art = '<rect x="60" y="42" width="120" height="50" fill="#8a8172"/><path d="M52,44 L120,18 L188,44 Z" fill="#5c4f42"/>' +
        [74, 98, 122, 146].map((x) => `<rect x="${x}" y="54" width="14" height="14" fill="#f0d27a"/>`).join('') +
        '<rect x="110" y="72" width="20" height="20" fill="#3b3026"/><path d="M150,26 v-20 M150,6 l-8,8 M150,6 l8,8" stroke="#ddd" stroke-width="2" fill="none"/>' +
        '<path d="M120,18 v-12" stroke="#ddd" stroke-width="1.5"/><path d="M120,6 h14 l-4,4 l4,4 h-14 z" fill="#4f8fe0"/>';
      break;
    case 'hospital':
      art = '<rect x="50" y="40" width="140" height="52" fill="#d8d4cb"/><rect x="50" y="34" width="140" height="8" fill="#9b958a"/>' +
        [62, 84, 140, 162].map((x) => `<rect x="${x}" y="52" width="14" height="12" fill="#7ea4c4"/>`).join('') +
        '<rect x="106" y="44" width="28" height="28" rx="3" fill="#fff"/><path d="M116,47 h8 v8 h8 v8 h-8 v8 h-8 v-8 h-8 v-8 h8 z" fill="#d9534f"/>' +
        '<rect x="110" y="76" width="20" height="16" fill="#5a5148"/>';
      break;
    case 'tower':
      art = '<path d="M60,92 q60,-30 120,0" fill="#4d5a3c"/><path d="M104,40 L96,84 M136,40 L144,84 M100,62 h40 M98,74 h44" stroke="#77736a" stroke-width="4" fill="none"/>' +
        '<rect x="96" y="16" width="48" height="26" rx="4" fill="#8c8a84"/><path d="M96,16 L120,6 L144,16 Z" fill="#6a665e"/>' +
        '<circle cx="130" cy="28" r="3" fill="#f0d27a"/><path d="M128,28 L190,8 L190,48 Z" fill="#f0d27a" opacity=".18"/>';
      break;
    case 'depot':
      art = '<rect x="30" y="50" width="100" height="42" fill="#6b5b45"/><path d="M26,52 L80,30 L134,52 Z" fill="#4c4033"/>' +
        '<rect x="62" y="62" width="34" height="30" fill="#3b3026"/>' +
        [[140, 70], [164, 70], [188, 70], [152, 48], [176, 48]].map(([x, y]) => `<rect x="${x}" y="${y}" width="22" height="22" fill="#9c7f4f" stroke="#5a4526" stroke-width="2"/><path d="M${x},${y} l22,22 M${x + 22},${y} l-22,22" stroke="#5a4526" stroke-width="1.5"/>`).join('') +
        '<path d="M0,100 h240 M0,108 h240" stroke="#8a8a8a" stroke-width="2"/>';
      break;
    case 'mission':
      art = '<path d="M120,92 v-70" stroke="#ddd" stroke-width="3"/><path d="M120,22 h46 l-10,12 l10,12 h-46 z" fill="#e3b341"/>' +
        '<ellipse cx="120" cy="94" rx="36" ry="6" fill="#2f3828"/><circle cx="84" cy="80" r="8" fill="#6b7d5a"/><circle cx="158" cy="82" r="6" fill="#6b7d5a"/>';
      break;
  }
  return `<svg class="kp-art" viewBox="0 0 240 120" preserveAspectRatio="xMidYMid slice">${sky}${art}</svg>`;
};

/** Picture block of the panel: the scenario's own image or the kind's drawing. */
export const keyPointPicture = (kp: Pick<KeyPoint, 'kind' | 'image' | 'name'>) =>
  kp.image && kp.image.startsWith('data:image/')
    ? `<img class="kp-img" src="${escapeHtml(kp.image)}" alt="${escapeHtml(kp.name)}">`
    : keyPointArt(kp.kind);

export const CONTROL_TEXT: Record<'players' | 'monsters' | 'none', string> = { players: 'Held by the players', monsters: 'Held by the monsters', none: 'Nobody holds it' };

/** Effects of a kind as list items. */
export const keyPointEffectsHtml = (kind: KeyPointKind) => {
  const lines = describeEffects(KEY_POINT_TYPES[kind]?.effects ?? {});
  return lines.length ? lines.map((l) => `<li>${l}</li>`).join('') : '<li class="muted">No bonus by itself</li>';
};
