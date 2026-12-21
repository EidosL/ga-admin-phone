/* core/icons.js — 内联 SVG 图标库（零 CDN，离线可用）
 * 契约：export icon(name, size = 20) => string(SVG markup)
 *       export ICON_NAMES: string[]（ARCHITECTURE.md §2 全部图标名）
 * 风格：Lucide/Feather 线性图标，stroke=currentColor，1.8px 描边
 */

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

/* 每个图标为 viewBox 24x24 内部的 path/shape markup */
const ICONS = {
  /* --- 导航/功能域 --- */
  chat: '<path d="M21 12a8 8 0 0 1-8 8H4.5l2.2-3.4A8 8 0 1 1 21 12z"/><path d="M8.5 11.5h7M8.5 14.5h4"/>',
  overview: '<path d="M4 18a8.5 8.5 0 1 1 16 0"/><path d="M12 18l4.2-5.6"/><circle cx="12" cy="18" r="1.4" fill="currentColor" stroke="none"/>',
  ops: '<path d="M4 20V9M9.3 20V4M14.7 20v-8M20 20V6"/>',
  files: '<path d="M8 3.5h6.5L19 8v10.5a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"/><path d="M14 3.5V8H19"/><path d="M3.5 7v12.5a2 2 0 0 0 2 2H15"/>',
  more: '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/>',
  services: '<rect x="3.5" y="4" width="17" height="6.5" rx="1.8"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="1.8"/><path d="M7 7.2h.01M7 16.8h.01"/><path d="M10.5 7.2H17M10.5 16.8H17"/>',
  logs: '<path d="M5 3.5h14a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5z"/><path d="M7.5 8h9M7.5 12h9M7.5 16h5"/>',
  goals: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.8"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  tasks: '<path d="M4 6.2l1.6 1.6L8.4 5"/><path d="M4 13.2l1.6 1.6L8.4 12"/><path d="M4 20.2l1.6 1.6L8.4 19"/><path d="M11.5 7h9M11.5 14h9M11.5 21h9"/>',
  models: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  instances: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  channels: '<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4"/><path d="M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2"/>',
  keychain: '<circle cx="8" cy="8" r="4.5"/><path d="M11.2 11.2L20 20"/><path d="M17 17l-2.2 2.2M14 14l-2.2 2.2"/>',
  usage: '<path d="M4 20h16"/><rect x="5.5" y="12" width="3.4" height="8" rx="1"/><rect x="10.3" y="7" width="3.4" height="13" rx="1"/><rect x="15.1" y="10" width="3.4" height="10" rx="1"/>',
  settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z"/>',
  setup: '<rect x="3.5" y="7.5" width="17" height="12.5" rx="2"/><path d="M8.5 7.5V6a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v1.5"/><path d="M3.5 12.5h17"/><path d="M10.5 12.5h3"/>',
  /* --- 操作 --- */
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20.5 5v5h-5"/><path d="M3.5 19v-5h5"/><path d="M19.9 10a8 8 0 0 0-13.8-3.6L3.5 10"/><path d="M4.1 14a8 8 0 0 0 13.8 3.6L20.5 14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20.5 20.5L16.2 16.2"/>',
  send: '<path d="M21 3.5L10.5 14"/><path d="M21 3.5l-6.8 17.5-3.7-7-7-3.7L21 3.5z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.8h6V7"/><path d="M6.2 7l1 13.2h9.6L17.8 7"/><path d="M10.2 11v5.8M13.8 11v5.8"/>',
  edit: '<path d="M4 20h4.2L20.4 7.8a2.9 2.9 0 0 0-4.2-4.2L4 15.8V20z"/><path d="M14.5 5.5l4.2 4.2"/>',
  save: '<path d="M5 3.5h11L20.5 8v12.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-16a1 1 0 0 1 1-1z"/><path d="M8 3.5V9h7V3.5"/><rect x="7" y="13.5" width="10" height="8" rx="1"/>',
  download: '<path d="M12 3.5v11"/><path d="M7.5 10.5l4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5.5 15H4.8a1.8 1.8 0 0 1-1.8-1.8V4.8A1.8 1.8 0 0 1 4.8 3h8.4A1.8 1.8 0 0 1 15 4.8v.7"/>',
  /* --- 导航辅助 --- */
  'chevron-right': '<path d="M9 5l7 7-7 7"/>',
  'chevron-left': '<path d="M15 5l-7 7 7 7"/>',
  menu: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
};const ICONS2 = {
  alert: '<path d="M12 3.8L21.6 20.2H2.4L12 3.8z"/><path d="M12 9.8v4.6"/><path d="M12 17.2h.01"/>',
  play: '<path d="M7.5 4.8v14.4L19.5 12 7.5 4.8z"/>',
  pause: '<rect x="6.5" y="5" width="3.8" height="14" rx="1.4"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.4"/>',
  pin: '<path d="M12 21s6.8-6.2 6.8-11a6.8 6.8 0 1 0-13.6 0C5.2 14.8 12 21 12 21z"/><circle cx="12" cy="10" r="2.4"/>',
  folder: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2.2 2.6h6.8a2 2 0 0 1 2 2v9.4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-12z"/>',
  file: '<path d="M6 3.5h7.5L19 9v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V5A1.5 1.5 0 0 1 6.5 3.5z"/><path d="M13.5 3.5V9H19"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="9" cy="9.8" r="1.7"/><path d="M4.5 17.5l4.8-4.6 3.4 3.2 3-2.8 3.8 3.6"/>',
  branch: '<circle cx="7" cy="5.5" r="2.3"/><circle cx="7" cy="18.5" r="2.3"/><circle cx="17" cy="8.5" r="2.3"/><path d="M7 7.8v8.4"/><path d="M17 10.8c0 3.4-3 4.6-7.2 4.9"/>',
  sliders: '<path d="M4 7h9M17.5 7H20"/><circle cx="15" cy="7" r="2.3"/><path d="M4 17h2.5M11 17h9"/><circle cx="8.5" cy="17" r="2.3"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7"/>',
  moon: '<path d="M20 14.2A8.6 8.6 0 0 1 9.8 4 8.8 8.8 0 1 0 20 14.2z"/>',
  lock: '<rect x="4.8" y="10.5" width="14.4" height="10" rx="2.4"/><path d="M8.2 10.5V7.8a3.8 3.8 0 0 1 7.6 0v2.7"/><path d="M12 14.5v2.4"/>',
  wifi: '<path d="M2.8 9.4a13.5 13.5 0 0 1 18.4 0"/><path d="M6 12.6a9 9 0 0 1 12 0"/><path d="M9.2 15.8a4.5 4.5 0 0 1 5.6 0"/><circle cx="12" cy="19" r="1.3" fill="currentColor" stroke="none"/>',
};

Object.assign(ICONS, ICONS2);

export const ICON_NAMES = Object.keys(ICONS);

/**
 * 返回内联 SVG 字符串（契约：icon(name, size = 20)）。
 * @param {string} name  图标名（见 ICON_NAMES）
 * @param {number} size  像素尺寸，默认 20
 * @returns {string} SVG markup；未知名称返回中性占位圆环
 */
export function icon(name, size = 20) {
  const body = ICONS[name];
  if (!body) {
    return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" ${STROKE} aria-hidden="true"><circle cx="12" cy="12" r="8"/></svg>`;
  }
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" ${STROKE} aria-hidden="true">${body}</svg>`;
}

export default { icon, ICON_NAMES };