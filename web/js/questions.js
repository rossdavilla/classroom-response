// Shared pieces for the five question types: names, icons, word grouping,
// question images, the word cloud and the heat map.
import { supabase } from './common.js';

export const LETTERS = 'ABCDEFGHIJ';

export const TYPES = {
  multiple_choice: { label: 'Multiple choice', short: 'Multiple choice', icon: 'list' },
  word_answer:     { label: 'Word answer',     short: 'Word answer',     icon: 'word' },
  discussion:      { label: 'Discussion',      short: 'Discussion',      icon: 'chat' },
  click_target:    { label: 'Click on target', short: 'Click on target', icon: 'target' },
  file_upload:     { label: 'File upload',     short: 'File upload',     icon: 'upload' },
};

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children.filter(Boolean));
  return node;
}

const ICON_PATHS = {
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
  word: ['M5 7V5h14v2', 'M12 5v14', 'M9 19h6'],
  chat: ['M4 5h16v11H10l-5 4v-4H4z'],
  target: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z', 'M12 11.5v1'],
  upload: ['M12 15V4', 'M7.5 8.5 12 4l4.5 4.5', 'M4 15v4h16v-4'],
  classroom: ['M3 4h18v12H3z', 'M12 16v4', 'M8 20h8', 'M7 9h6', 'M7 12h10'],
  gradebook: ['M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z', 'M5 17a3 3 0 0 1 3-3h11', 'M9 8.5l1.6 1.6L14 7'],
  attendance: ['M5 4h14v16H5z', 'M9 12l2 2 4-4'],
  cloud: ['M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z', 'M12 16v-6', 'M9.5 12.5 12 10l2.5 2.5'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  pencil: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  present: ['M3 4h18v12H3z', 'M12 16v4', 'M8 20h8', 'M10 8l4 2-4 2z'],
  plus: ['M12 5v14', 'M5 12h14'],
  search: ['M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z', 'M20 20l-4-4'],
  download: ['M12 4v11', 'M7.5 10.5 12 15l4.5-4.5', 'M4 15v4h16v-4'],
  chevron: ['M9 6l6 6-6 6'],
};

export function icon(name) {
  return svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  ...(ICON_PATHS[name] ?? ICON_PATHS.list).map((d) => svg('path', { d })));
}

// Group word answers: "Toxic." and " toxic" count as the same word.
export function normalizeWord(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim()
    .replace(/^[\s"'“”‘’.,!?;:()\-]+|[\s"'“”‘’.,!?;:()\-]+$/g, '');
}

export function wordCounts(answers) {
  const counts = new Map();
  for (const a of answers) {
    const w = normalizeWord(a);
    if (w) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()].map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
}

export function parseClicks(answer) {
  try {
    const pts = JSON.parse(answer);
    return Array.isArray(pts) ? pts.filter((p) => Array.isArray(p) && p.length === 2) : [];
  } catch { return []; }
}

// Signed links to private files, reused for 50 minutes.
const urlCache = new Map();
export async function signedUrl(bucket, path) {
  const key = `${bucket}/${path}`;
  const hit = urlCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.url;
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 3600);
  if (error) throw error;
  urlCache.set(key, { url: data.signedUrl, expires: Date.now() + 50 * 60 * 1000 });
  return data.signedUrl;
}

// ---------------------------------------------------------------------------
// Word cloud (SVG). Bigger words first, placed along a spiral without overlap.
// ---------------------------------------------------------------------------
// Ten colors from the palette's family, each readable on white (4.5:1 or
// better). A word keeps the same color as more answers come in.
const CLOUD_COLORS = ['#2F6A9A', '#B3341A', '#4F7A3A', '#7A4E8C', '#C2410C', '#1F7A7A', '#A23A72', '#4A5FB5', '#8A6D1F', '#9C5BB5'];
const colorFor = (word) => {
  let h = 0;
  for (const ch of word) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return CLOUD_COLORS[h % CLOUD_COLORS.length];
};

export function wordCloud(words, { width = 1000, height = 520, maxWords = 80 } = {}) {
  const list = words.slice(0, maxWords);
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Word cloud of responses' });
  if (!list.length) return root;
  const ctx = document.createElement('canvas').getContext('2d');
  const max = list[0].count;
  const min = list[list.length - 1].count;
  const sizeFor = (n) => (max === min ? 46 : 22 + ((n - min) / (max - min)) * 58);
  const placed = [];
  const overlaps = (r) => placed.some((p) => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y);

  list.forEach((item) => {
    const size = sizeFor(item.count);
    ctx.font = `750 ${size}px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
    const w = ctx.measureText(item.word).width + 8;
    const h = size * 1.05;
    for (let t = 0; t < 2400; t += 1) {
      const angle = t * 0.21;
      const radius = 2.2 * angle;
      const cx = width / 2 + radius * Math.cos(angle) * 1.7;
      const cy = height / 2 + radius * Math.sin(angle);
      const rect = { x: cx - w / 2, y: cy - h / 2, w, h };
      if (rect.x < 0 || rect.y < 0 || rect.x + w > width || rect.y + h > height) continue;
      if (overlaps(rect)) continue;
      placed.push(rect);
      root.append(svg('text', {
        x: cx, y: cy, 'font-size': size.toFixed(1), 'text-anchor': 'middle', 'dominant-baseline': 'central',
        fill: colorFor(item.word),
      }, document.createTextNode(item.word)));
      break;
    }
  });
  return root;
}

// ---------------------------------------------------------------------------
// Heat map of clicks drawn on a canvas laid over the image.
// Cool Blue (few) -> Wasabi -> Persimmon (many).
// ---------------------------------------------------------------------------
let heatPalette = null;
function palette() {
  if (heatPalette) return heatPalette;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 1;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, 'rgba(125,183,224,0)');
  grad.addColorStop(0.15, '#7DB7E0');
  grad.addColorStop(0.45, '#E9F056');
  grad.addColorStop(0.75, '#FF5C34');
  grad.addColorStop(1.0, '#B3341A');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 1);
  heatPalette = g.getImageData(0, 0, 256, 1).data;
  return heatPalette;
}

export function drawHeatmap(canvas, points, aspect) {
  const width = 900;
  const height = Math.round(width * aspect);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  if (!points.length) return;
  const radius = Math.max(18, width * 0.045);
  const strength = Math.min(0.5, Math.max(0.12, 6 / Math.sqrt(points.length + 1) / 4));
  for (const [x, y] of points) {
    const px = x * width;
    const py = y * height;
    const g = ctx.createRadialGradient(px, py, 0, px, py, radius);
    g.addColorStop(0, `rgba(0,0,0,${strength})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
  }
  const img = ctx.getImageData(0, 0, width, height);
  const pal = palette();
  const d = img.data;
  let peak = 1;
  for (let i = 3; i < d.length; i += 4) if (d[i] > peak) peak = d[i];
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (!a) continue;
    const v = Math.min(255, Math.round((a / peak) * 255));
    d[i] = pal[v * 4];
    d[i + 1] = pal[v * 4 + 1];
    d[i + 2] = pal[v * 4 + 2];
    d[i + 3] = Math.min(220, 70 + v);
  }
  ctx.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------------------
// Points. A student earns participation points for answering, plus
// correctness points if the question has a correct answer and they got it.
// The instructor's own score for a student (score_overrides) wins.
// ---------------------------------------------------------------------------
export function hasCorrectAnswer(q, key) {
  return !!key && (q.type === 'multiple_choice' || q.type === 'word_answer');
}

export function isCorrect(q, answer, key) {
  if (!key || answer === null || answer === undefined) return false;
  if (q.type === 'multiple_choice') return answer === key;
  if (q.type === 'word_answer') {
    return key.split('\n').map(normalizeWord).filter(Boolean).includes(normalizeWord(answer));
  }
  return false;
}

export function maxPoints(q, key) {
  return Number(q.participation_points ?? 0.5) + (hasCorrectAnswer(q, key) ? Number(q.correctness_points ?? 0) : 0);
}

export function scoreFor(q, answer, key, override = null) {
  if (override !== null && override !== undefined) return Number(override);
  if (answer === null || answer === undefined) return 0;
  return Number(q.participation_points ?? 0.5) + (isCorrect(q, answer, key) ? Number(q.correctness_points ?? 0) : 0);
}

// 1, 1.5, 2.25 (no trailing zeros).
export const formatPoints = (n) => String(Math.round(Number(n) * 100) / 100);

// The API returns at most 1000 rows per request; fetch page by page.
// makeQuery() must return a fresh query each time.
export async function fetchAll(makeQuery, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}
