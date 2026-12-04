import { defineCommand } from "citty";
import { installBrowser } from "../browser-setup.ts";
import { fail } from "../fail.ts";

const install = defineCommand({
  meta: { name: "install", description: "Install the browser used for screenshots" },
  args: {
    full: {
      type: "boolean",
      default: false,
      description: "Install full Chromium instead of the smaller headless shell",
    },
    "with-deps": {
      type: "boolean",
      default: false,
      description: "Also install required Linux system packages (may use sudo)",
    },
  },
  async run({ args }) {
    const plan = { full: args.full, withDeps: args["with-deps"] && process.platform === "linux" };
    if (!(await installBrowser(plan)))
      fail("browser install", "the browser isn't usable yet — see the output above.");
  },
});

export default defineCommand({
  meta: { name: "browser", description: "Manage the optional browser used for screenshots" },
  subCommands: { install },
});
