import type { OverviewTheme } from "../shared/renderer";

type RGB = readonly [number, number, number];
function rgb(value: string): RGB | undefined {
  const hex = value.replace(/^#/, "");
  const full = /^[\da-f]{3}$/i.test(hex) ? [...hex].map(c => c + c).join("") : hex;
  if (!/^[\da-f]{6}$/i.test(full)) return undefined;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}
function luminance(color: RGB): number {
  const [r, g, b] = color.map(component => {
    const value = component / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722;
}
export function textContrast(foreground: string, background: string): number | undefined {
  const fg = rgb(foreground), bg = rgb(background);
  if (!fg || !bg) return undefined;
  const a = luminance(fg), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Small labels and operational text must work on both the page and card surfaces.
 * Only opaque hex palettes can be resolved without DOM/native colour APIs.
 * Unknown custom colour forms retain the host palette for host-level validation.
 * This is a presentation copy: saved appearance and graph artwork colours are intact.
 */
export function readableTheme(theme: OverviewTheme): OverviewTheme {
  const backgrounds = [theme.background, theme.surface];
  if (backgrounds.some(value => !rgb(value))) return theme;
  const passes = (value: string) => backgrounds.every(background => (textContrast(value, background) ?? 0) >= 4.5);
  const destination = passes(theme.foreground) ? rgb(theme.foreground)
    : passes("#000000") ? rgb("#000000") : passes("#ffffff") ? rgb("#ffffff") : undefined;
  if (!destination) return theme;
  const corrected = (value: string): string => {
    const original = rgb(value);
    if (!original || passes(value)) return value;
    for (let step = 1; step <= 100; step++) {
      const mixed = original.map((component, i) => Math.round(component + (destination[i]! - component) * step / 100));
      const hex = "#" + mixed.map(component => component.toString(16).padStart(2, "0")).join("");
      if (passes(hex)) return hex;
    }
    return value;
  };
  return { ...theme, foreground: corrected(theme.foreground), muted: corrected(theme.muted),
    accent: corrected(theme.accent), working: corrected(theme.working), waiting: corrected(theme.waiting),
    error: corrected(theme.error), selection: theme.selection ? corrected(theme.selection) : undefined };
}
