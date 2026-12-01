/**
 * PETAL — inline SVG icons (24x24 grid, drawn with strokes).
 * Built with createElementNS from constant path data; no markup strings.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

// filled: shapes drawn solid (still stroked slightly to round the corners).
const ICONS = {
  home: { d: ['M3 10.5 12 3l9 7.5', 'M5 9v11h5v-6h4v6h5V9'] },
  library: { d: ['M9 18V6l11-2v12', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
  playlist: { d: ['M4 6h12', 'M4 11h12', 'M4 16h6', 'M20 12v6', 'M20 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z'] },
  settings: { d: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', 'M13 4.5v5h4v-5z', 'M7 14.5v5h4v-5z'] },
  search: { d: ['M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z', 'm20.5 20.5-4.5-4.5'] },
  play: { d: ['M8 4.8v14.4a.6.6 0 0 0 .9.5l11.4-7.2a.6.6 0 0 0 0-1L8.900 4.300a.6.6 0 0 0-.9.500z'], filled: true },
  pause: { d: ['M7 5h3.5v14H7z', 'M13.500 5H17v14h-3.500z'], filled: true },
  next: { d: ['M6 5.500v13l9.500-6.500z', 'M18.500 5v14'], filled: [0] },
  prev: { d: ['M18 5.500v13L8.500 12z', 'M5.500 5v14'], filled: [0] },
  shuffle: { d: ['M3 7h3c2.500 0 3.700 1.200 5 3.300l2.200 3.400c1.300 2.100 2.500 3.300 5 3.300H21', 'M3 17h3c1.300 0 2.300-.4 3.100-1.100', 'M13.500 8.300C14.400 7.400 15.500 7 17 7h4', 'm18 4 3 3-3 3', 'm18 14 3 3-3 3'] },
  repeat: { d: ['M4 11V9.500A3.500 3.500 0 0 1 7.500 6H20', 'm17 3 3 3-3 3', 'M20 13v1.500a3.500 3.500 0 0 1-3.500 3.500H4', 'm7 21-3-3 3-3'] },
  'repeat-one': { d: ['M4 11V9.500A3.500 3.500 0 0 1 7.500 6H20', 'm17 3 3 3-3 3', 'M20 13v1.500a3.500 3.500 0 0 1-3.500 3.500H4', 'm7 21-3-3 3-3', 'M11 10.500l1.500-1v6'] },
  heart: { d: ['M12 20s-7.500-4.500-9.200-9.200C1.600 7.500 3.700 4.500 6.800 4.500c1.900 0 3.600 1 5.200 3 1.600-2 3.300-3 5.200-3 3.100 0 5.200 3 4 6.300C19.500 15.500 12 20 12 20z'] },
  'heart-filled': { d: ['M12 20s-7.500-4.500-9.200-9.200C1.600 7.500 3.700 4.500 6.800 4.500c1.900 0 3.600 1 5.200 3 1.600-2 3.300-3 5.200-3 3.100 0 5.200 3 4 6.300C19.500 15.500 12 20 12 20z'], filled: true },
  volume: { d: ['M4 10v4h3.500L12 18V6L7.500 10z', 'M15.500 9.500a3.500 3.500 0 0 1 0 5', 'M18.500 7a7 7 0 0 1 0 10'], filled: [0] },
  mute: { d: ['M4 10v4h3.500L12 18V6L7.500 10z', 'm16 9.500 5 5', 'm21 9.500-5 5'], filled: [0] },
  plus: { d: ['M12 5v14', 'M5 12h14'] },
  close: { d: ['M6 6l12 12', 'M18 6 6 18'] },
  check: { d: ['m5 12.500 4.500 4.500L19 7.500'] },
  queue: { d: ['M4 6h14', 'M4 11h14', 'M4 16h7', 'M15 14v6l5-3z'], filled: [3] },
  'chevron-down': { d: ['m6 9 6 6 6-6'] },
  'chevron-right': { d: ['m9 6 6 6-6 6'] },
  'chevron-left': { d: ['m15 6-6 6 6 6'] },
  'music-note': { d: ['M9 18V5.500l10-2V16', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
  lyrics: { d: ['M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10l-4.500 4v-4H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M8 8.500h8', 'M8 12h5'] },
  trash: { d: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'] },
  edit: { d: ['M4 20l.800-4L16 4.800a2 2 0 0 1 2.800 0l.400.400a2 2 0 0 1 0 2.800L8 19.200z', 'm14 7 3 3'] },
  download: { d: ['M12 4v11', 'm7.500 11 4.500 4.500 4.500-4.500', 'M5 20h14'] },
  alert: { d: ['M12 4 2.800 19.500h18.400z', 'M12 10v4', 'M12 16.800v.2'] },
  refresh: { d: ['M20 11a8 8 0 1 0-2.200 5.800', 'M20 4v7h-7'] },
  more: { d: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'] },
  'playlist-add': { d: ['M4 6h12', 'M4 11h8', 'M4 16h6', 'M18 11v8', 'M14 15h8'] },
};

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/**
 * Create an icon. Decorative by default (aria-hidden); pass label to make it
 * announce to screen readers.
 */
export function icon(name, { className = 'icon', label } = {}) {
  const def = ICONS[name];
  if (!def) throw new Error(`Unknown icon "${name}".`);
  const node = svg('svg', {
    class: className,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.75',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    focusable: 'false',
  });
  if (label) {
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', label);
  } else {
    node.setAttribute('aria-hidden', 'true');
  }
  def.d.forEach((d, i) => {
    const solid = def.filled === true || (Array.isArray(def.filled) && def.filled.includes(i));
    node.append(svg('path', solid ? { d, fill: 'currentColor' } : { d }));
  });
  return node;
}

export const iconNames = Object.keys(ICONS);

/**
 * The PETAL mark: five overlapping petals, colored with currentColor.
 * Each petal sits in a rotated <g>, so CSS can animate the petal itself.
 */
export function petalMark({ className = 'petal-mark' } = {}) {
  const node = svg('svg', { class: className, viewBox: '0 0 100 100', 'aria-hidden': 'true', focusable: 'false' });
  for (let i = 0; i < 5; i += 1) {
    const group = svg('g', { transform: `rotate(${i * 72} 50 50)` });
    group.append(svg('path', {
      class: 'petal-mark__petal',
      d: 'M50 52C39 41 38 21 50 7C62 21 61 41 50 52z',
      fill: 'currentColor',
      'fill-opacity': '0.72',
    }));
    node.append(group);
  }
  node.append(svg('circle', { class: 'petal-mark__center', cx: 50, cy: 50, r: 4.5, fill: 'currentColor' }));
  return node;
}
