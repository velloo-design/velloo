import { expect, test } from "bun:test";
import installed from "@mui/material/package.json" with { type: "json" };
import generated from "../manifest.generated.json" with { type: "json" };

test("the manifest was generated from the @mui/material this package installs", () => {
  // Bumped @mui/material? Run `bun run manifest` in packages/provider-mui.
  expect(generated.muiVersion).toBe(installed.version);
});
