import { describe, expect, it } from "vitest";
import { appearancePalettes } from "../client/appearance-policy";
import { readableTheme, textContrast } from "../client/readable-theme";

describe("operational text contrast", () => {
  it("keeps every text role above 4.5 on both light and dark surfaces without changing the source palette", () => {
    for (const palette of Object.values(appearancePalettes)) {
      const original = { ...palette };
      const theme = readableTheme(Object.freeze(palette));
      for (const key of ["foreground", "muted", "working", "waiting", "error", "accent", "selection"] as const)
        for (const background of [theme.background, theme.surface])
          expect(textContrast(theme[key]!, background), key).toBeGreaterThanOrEqual(4.5);
      expect(palette).toEqual(original);
      expect(theme.background).toBe(palette.background);
      expect(theme.surface).toBe(palette.surface);
    }
  });
  it("preserves already readable dark colours and leaves unsupported custom palettes explicit", () => {
    expect(readableTheme(appearancePalettes.dark)).toEqual(appearancePalettes.dark);
    const custom = { ...appearancePalettes.light, background: "var(--surface)" };
    expect(readableTheme(custom)).toBe(custom);
    expect(textContrast("transparent", "#fff")).toBeUndefined();
    expect(textContrast("#000", "#fff")).toBe(21);
  });
});
