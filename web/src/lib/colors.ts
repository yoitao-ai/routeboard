/** Route palette and WCAG contrast helpers. Colors are hex so they can be checked in tests. */

/** Okabe-Ito colorblind-safe palette (first five), extended with Tol tones for larger fleets. */
export const ROUTE_COLORS = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#882255', '#44AA99'] as const;
export const NEUTRAL = '#6B7280';
export const INK = '#0F172A';
/** Map canvas and its grid labels (AA contrast is asserted in tests). */
export const MAP_BG = '#FBFCFD';
export const GRID_LABEL = '#5D6878';
/** Stop badge for markers outside the selected driver: neutral, but readable and operable (contrast asserted in tests). */
export const DIMMED_MARKER = { fill: '#E2E8F0', stroke: '#64748B' } as const;

/** Stable color per driver, keyed by the driver's position in the fleet list. */
export function driverColors(drivers: Array<{ id: string }>) {
  const colors = new Map(drivers.map((driver, index) => [driver.id, ROUTE_COLORS[index % ROUTE_COLORS.length]!]));
  return (id: string | null | undefined): string => (id ? colors.get(id) : undefined) ?? NEUTRAL;
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio between two #RRGGBB colors. */
export function contrastRatio(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Dark ink or white, whichever reads better on a route color (always >= 4.5:1 for ROUTE_COLORS). */
export const textOn = (background: string) =>
  (contrastRatio(background, '#FFFFFF') >= contrastRatio(background, INK) ? '#FFFFFF' : INK);
