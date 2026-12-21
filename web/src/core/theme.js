/*
 * core/theme.js — 统一正交双轴主题管理（data-theme × data-palette）
 *   - 亮/暗轴：THEME_KEY = 'ga-mobile-theme'，html[data-theme="dark" | "light"]
 *   - 色板轴：PALETTE_KEY = 'ga_mobile_palette'，html[data-palette="parchment" | "sage" | "oatmeal" | "sandstone"]
 *   - 默认色板：parchment（陶土暖米）
 *   - 同步更新 <meta name="theme-color"> 为当前 (palette, theme) 对应的 --bg
 */

export const THEME_KEY = 'ga-mobile-theme';
export const PALETTE_KEY = 'ga_mobile_palette';
const LEGACY_PALETTE_KEY = 'ga-mobile-palette';

export const DEFAULT_PALETTE = 'parchment';

export const PALETTES = [
  {
    id: 'parchment',
    label: '陶土暖米',
    name: '陶土暖米',
    desc: '温润纸感',
    subtitle: '温润纸感',
    swatches: ['#F5F2EB', '#A85334', '#171513'],
    light: { bg: '#F5F2EB', surface: '#FCFBF7', primary: '#A85334' },
    dark: { bg: '#171513', surface: '#201D1A', primary: '#D48462' }
  },
  {
    id: 'sage',
    label: '亚麻鼠尾草',
    name: '亚麻鼠尾草',
    desc: '静谧茶室',
    subtitle: '静谧茶室',
    swatches: ['#F4F2EC', '#4C6E5D', '#141715'],
    light: { bg: '#F4F2EC', surface: '#FAF9F5', primary: '#4C6E5D' },
    dark: { bg: '#141715', surface: '#1C201D', primary: '#7DA18C' }
  },
  {
    id: 'oatmeal',
    label: '奶油燕麦',
    name: '奶油燕麦',
    desc: '莫兰迪墨蓝',
    subtitle: '莫兰迪墨蓝',
    swatches: ['#F6F4EF', '#49657F', '#16171A'],
    light: { bg: '#F6F4EF', surface: '#FDFCFA', primary: '#49657F' },
    dark: { bg: '#16171A', surface: '#1E2024', primary: '#7C99B5' }
  },
  {
    id: 'sandstone',
    label: '护眼羊皮',
    name: '护眼羊皮',
    desc: '暖沙琥珀',
    subtitle: '暖沙琥珀',
    swatches: ['#F3EEE3', '#8E612F', '#181410'],
    light: { bg: '#F3EEE3', surface: '#FAF7F0', primary: '#8E612F' },
    dark: { bg: '#181410', surface: '#221D17', primary: '#C99B60' }
  }
];

const PALETTE_MAP = new Map(PALETTES.map((p) => [p.id, p]));

function isValidPalette(id) {
  return typeof id === 'string' && PALETTE_MAP.has(id);
}

function normalizeTheme(theme) {
  if (theme === 'light' || theme === 'dark') return theme;
  if (theme === 'system') {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
    } catch (_) {
      return 'dark';
    }
  }
  return 'dark';
}

function syncThemeColorMeta(theme, paletteId) {
  try {
    const pal = PALETTE_MAP.get(paletteId) || PALETTE_MAP.get(DEFAULT_PALETTE);
    const mode = theme === 'light' ? 'light' : 'dark';
    const color = pal[mode].bg;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', color);
  } catch (_) {}
}

export function getTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    if (saved === 'system') return normalizeTheme('system');
  } catch (_) {}
  const attr = document.documentElement.getAttribute('data-theme');
  return attr === 'light' ? 'light' : 'dark';
}

export function getPalette() {
  try {
    const saved = localStorage.getItem(PALETTE_KEY);
    if (isValidPalette(saved)) return saved;
    // 兼容迁移旧键名 ga-mobile-palette
    const legacy = localStorage.getItem(LEGACY_PALETTE_KEY);
    if (isValidPalette(legacy)) {
      try { localStorage.setItem(PALETTE_KEY, legacy); } catch (_) {}
      return legacy;
    }
  } catch (_) {}
  const attr = document.documentElement.getAttribute('data-palette');
  if (isValidPalette(attr)) return attr;
  return DEFAULT_PALETTE;
}

export function applyTheme(theme) {
  const t = normalizeTheme(theme);
  const p = getPalette();
  document.documentElement.setAttribute('data-theme', t);
  document.documentElement.setAttribute('data-palette', p);
  try { localStorage.setItem(THEME_KEY, t); } catch (_) {}
  syncThemeColorMeta(t, p);
  try {
    window.dispatchEvent(new CustomEvent('ga-theme-change', { detail: { theme: t, palette: p } }));
  } catch (_) {}
  return t;
}

export function applyPalette(paletteId) {
  const p = isValidPalette(paletteId) ? paletteId : DEFAULT_PALETTE;
  const t = getTheme();
  document.documentElement.setAttribute('data-palette', p);
  document.documentElement.setAttribute('data-theme', t);
  try {
    localStorage.setItem(PALETTE_KEY, p);
    localStorage.setItem(LEGACY_PALETTE_KEY, p);
  } catch (_) {}
  syncThemeColorMeta(t, p);
  try {
    window.dispatchEvent(new CustomEvent('ga-palette-change', { detail: { palette: p, theme: t } }));
  } catch (_) {}
  return p;
}

export function setPalette(paletteId) {
  return applyPalette(paletteId);
}

export function toggleTheme() {
  return applyTheme(getTheme() === 'light' ? 'dark' : 'light');
}

export function initThemeAndPalette() {
  const t = getTheme();
  const p = getPalette();
  document.documentElement.setAttribute('data-theme', t);
  document.documentElement.setAttribute('data-palette', p);
  syncThemeColorMeta(t, p);
  return { theme: t, palette: p };
}

// 模块加载时立即同步一次，确保任意入口首帧后双轴属性与 theme-color 一致
if (typeof document !== 'undefined') {
  initThemeAndPalette();
}
