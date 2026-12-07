/**
 * Tiny element builders. Strings always become text nodes and attributes go through setAttribute,
 * so server-provided names, IDs, and messages can never be parsed as markup.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function build(element, attrs, children) {
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (key === 'class') element.setAttribute('class', Array.isArray(value) ? value.filter(Boolean).join(' ') : value);
    else if (key === 'style') {
      // CSSOM writes are allowed by the strict Content-Security-Policy; style attributes are not.
      for (const [name, css] of Object.entries(value)) {
        if (name.startsWith('--')) element.style.setProperty(name, css);
        else element.style[name] = css;
      }
    }
    else if (key === 'dataset') Object.assign(element.dataset, value);
    else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, String(value));
  }
  append(element, children);
  return element;
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

/** Creates an HTML element: h('button', { class: 'btn', onclick }, 'Label'). */
export const h = (tag, attrs, ...children) => build(document.createElement(tag), attrs, children);

/** Creates an SVG element with the same safety guarantees. */
export const s = (tag, attrs, ...children) => build(document.createElementNS(SVG_NS, tag), attrs, children);

/** Replaces all children of a node. */
export function mount(parent, ...children) {
  parent.replaceChildren();
  return append(parent, children);
}

const ICONS = {
  pin: 'M8 1.5l4.5 4.5-1.6.4-2.6 2.6.3 3.2-1.4 1.4-2.5-2.5-3.2 3.2-.7-.7 3.2-3.2L1.6 7.9 3 6.5l3.2.3 2.6-2.6z',
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2h1v7.5h-9V7zm1.6 0h3.8V5a1.9 1.9 0 0 0-3.8 0z',
  seq: 'M2 3h12v2H2zm0 4h8v2H2zm0 4h10v2H2z',
};

/** A 16px glyph for pin / lock / sequence markers, with an accessible title. */
export const icon = (name, title) => s('svg', { class: `icon icon-${name}`, viewBox: '0 0 16 16', role: 'img', 'aria-label': title },
  s('title', null, title), s('path', { d: ICONS[name], 'fill-rule': 'evenodd' }));

/** Okabe-Ito colorblind-safe palette (first five), extended with Tol tones for larger fleets. */
export const ROUTE_COLORS = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#882255', '#44AA99'];

/** Stable color per driver, keyed by the driver's position in the fleet list. */
export function driverColors(drivers) {
  const colors = new Map(drivers.map((driver, index) => [driver.id, ROUTE_COLORS[index % ROUTE_COLORS.length]]));
  return id => colors.get(id) ?? '#6b7280';
}

const INK = '#0F172A';
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast ratio between two #RRGGBB colors. */
export const contrastRatio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Dark ink or white, whichever reads better on a route color. */
export const textOn = background => (contrastRatio(background, '#FFFFFF') >= contrastRatio(background, INK) ? '#FFFFFF' : INK);
