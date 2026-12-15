import { isCancel, select } from "@clack/prompts";
import { defineCommand } from "citty";
import pc from "picocolors";
import {
  type DaemonRecord,
  daemonRoot,
  isLive,
  listDaemons,
  stopDaemon,
} from "../daemon/runtime.ts";
import {
  checkoutDesigns,
  DESIGN_ARG_DESCRIPTION,
  hasDesignConfig,
  resolveDesign,
} from "../design.ts";
import { designWithFolder } from "../design-label.ts";
import { fail } from "../fail.ts";

const ALL = "__all__";

/** A running canvas on one line: design, folder and URL, in one path style for the whole list. */
const canvasLine = (d: DaemonRecord): string =>
  `${designWithFolder(d.root, undefined, { absolute: true })} — ${d.canvasUrl}`;

async function stopEach(daemons: DaemonRecord[]): Promise<void> {
  for (const d of daemons) {
    // `stopDaemon` finds the process through the folder's runtime.json, which a
    // cleared `.design/cache` takes away from under a running canvas.
    if (!(await stopDaemon(d.root)) && (await isLive(d))) {
      console.error(
        `velloo: could not stop ${canvasLine(d)} — its .design/cache/runtime.json is missing. Its process is ${d.pid}.`,
      );
      process.exitCode = 1;
      continue;
    }
    console.log(`velloo: stopped ${canvasLine(d)}`);
  }
}

/** The design this directory resolves to, or undefined where it resolves to none. */
async function designHere(): Promise<string | undefined> {
  try {
    return await resolveDesign(undefined, "stop", {
      onFail: () => {
        throw new Error("no design here");
      },
    });
  } catch {
    return undefined;
  }
}

interface RunningByPlace {
  /** How many designs this directory has, running or not. */
  designs: number;
  here: DaemonRecord[];
  elsewhere: DaemonRecord[];
}

/** The running canvases split into this directory's designs and everyone else's. */
async function runningByPlace(): Promise<RunningByPlace> {
  const daemons = await listDaemons();
  const roots = new Set((await checkoutDesigns(".")).map(daemonRoot));
  // A design folder can hold a velloo.json that lists only other designs.
  if (await hasDesignConfig(".")) roots.add(daemonRoot("."));
  return {
    designs: roots.size,
    here: daemons.filter((d) => roots.has(d.root)),
    elsewhere: daemons.filter((d) => !roots.has(d.root)),
  };
}

/** Ask which canvas to stop: this directory's first, then the others. */
async function pickAndStop(here: DaemonRecord[], elsewhere: DaemonRecord[]): Promise<void> {
  const daemons = [...here, ...elsewhere];
  const chosen = await select<string>({
    message: "Stop which canvas?",
    options: [
      ...daemons.map((d) => ({
        value: d.root,
        label: designWithFolder(d.root, undefined, { absolute: true }),
        hint: here.includes(d) ? `${d.canvasUrl} · this directory` : d.canvasUrl,
      })),
      ...(daemons.length > 1 ? [{ value: ALL, label: `All ${daemons.length} canvases` }] : []),
    ],
  });
  if (isCancel(chosen)) fail("stop", "cancelled.");
  await stopEach(chosen === ALL ? daemons : daemons.filter((d) => d.root === chosen));
}

/** Name the canvases left running, so a folder-scoped stop never hides them. */
function printElsewhere(others: DaemonRecord[]): void {
  if (others.length === 0) return;
  const one = process.stdin.isTTY
    ? "run `velloo stop --select` to pick"
    : "run `velloo stop <design folder>` for one";
  console.log(
    pc.dim(
      `  ${others.length} canvas${others.length === 1 ? "" : "es"} running elsewhere — ${one}, or \`velloo stop --all\`:`,
    ),
  );
  for (const d of others) console.log(pc.dim(`    ${canvasLine(d)}`));
}

export default defineCommand({
  meta: {
    name: "stop",
    description: "Stop this directory's running canvas, or pick from the running ones",
  },
  args: {
    design: {
      type: "positional",
      required: false,
      description: DESIGN_ARG_DESCRIPTION,
    },
    all: {
      type: "boolean",
      default: false,
      description: "Stop every running velloo canvas on this machine",
    },
    select: {
      type: "boolean",
      default: false,
      description: "Always show the menu of running canvases to pick from",
    },
  },
  async run({ args }) {
    if (args.select) {
      if (args.all || args.design) {
        fail("stop", `pass --select or ${args.all ? "--all" : "a design"}, not both.`);
      }
      if (!process.stdin.isTTY) {
        fail("stop", "--select needs an interactive terminal. Name a design, or pass --all.");
      }
    }

    if (args.all) {
      const daemons = await listDaemons();
      if (daemons.length === 0) console.log("velloo: no canvas daemons running.");
      else await stopEach(daemons);
      return;
    }

    if (!args.design) {
      const { designs, here, elsewhere } = await runningByPlace();
      const daemons = [...here, ...elsewhere];

      if (here.length === 1 && !args.select) {
        await stopEach(here);
        printElsewhere(elsewhere);
        return;
      }

      // A person at a terminal picks; scripts keep the directory's own design.
      if (process.stdin.isTTY) {
        if (daemons.length === 0) console.log("velloo: no canvas daemons running.");
        else await pickAndStop(here, elsewhere);
        return;
      }

      // No single design here: rather than an error about velloo.json, say what
      // is running and how to stop it.
      if (!(await designHere())) {
        if (daemons.length === 0) {
          console.log("velloo: no canvas daemons running.");
          return;
        }
        const running = `${daemons.length} canvas${daemons.length === 1 ? " is" : "es are"} running`;
        const why =
          here.length > 1
            ? `this directory has ${here.length} canvases running.`
            : designs > 0
              ? `none of this directory's designs has a canvas running. ${running} elsewhere.`
              : `there is no design in this directory. ${running}.`;
        fail(
          "stop",
          [
            `${why} Stop one by its design folder, or all of them with \`velloo stop --all\`:`,
            ...daemons.map((d) => `  ${canvasLine(d)}`),
          ].join("\n"),
        );
      }
    }

    const folder = await resolveDesign(args.design, "stop");
    const root = daemonRoot(folder);
    if (await stopDaemon(root)) {
      console.log(`velloo: stopped ${designWithFolder(folder)}`);
      return;
    }

    // `stop` is folder-scoped and `status` is machine-wide, so a bare `stop`
    // run from the wrong folder used to report "nothing running" about a
    // daemon `status` was happily listing. Name the others rather than
    // leaving two notions of ownership to reconcile by hand.
    console.log(`velloo: no canvas running for ${designWithFolder(folder)}`);
    printElsewhere(await listDaemons());
  },
});
