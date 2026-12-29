import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8")) as {
  id: string;
  name: string;
  requirements: { paseo: string };
};
const metadata = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};
const ranges = manifest.requirements.paseo.split("||").map(range => range.trim());

describe("Overview plugin admission", () => {
  it("keeps the reviewed manifest identity", () => {
    expect(manifest.id).toBe("overview");
    expect(manifest.name).toBe("Overview");
    expect(metadata.version).toBe("0.14.0");
  });

  it("admits the exact 0.23.0 core alongside every previously accepted target", () => {
    // Host admission uses npm semver. These are exact stable cores; the
    // workstation suffix is checked through its stable core by the host.
    expect(ranges).toEqual(["0.17.6", "0.19.0", "0.21.1", "0.21.2", "0.21.5", "0.22.4", "0.23.0"]);
    expect(ranges).toContain("0.17.6");
    expect(ranges).toContain("0.19.0");
    expect(ranges).toContain("0.21.1");
    expect(ranges).toContain("0.21.2");
    expect(ranges).toContain("0.21.5");
    expect(ranges).toContain("0.22.4");
    expect(ranges).toContain("0.23.0");
  });
});
