import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadRenderOrigin } from "./render-origin.ts";
import "./styles.css";

// `velloo init`'s setup page: served by the init server before any design
// exists, so it never mounts the canvas or opens its socket.
const InitWizard = lazy(() =>
  import("./init/InitWizard.tsx").then((m) => ({ default: m.InitWizard })),
);

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing #root");
const root = rootEl;

const onInitPage = window.location.pathname === "/init";
// Frames need the render origin before their first src is built.
void (onInitPage ? Promise.resolve() : loadRenderOrigin()).then(() =>
  createRoot(root).render(
    <StrictMode>
      {onInitPage ? (
        <Suspense>
          <InitWizard />
        </Suspense>
      ) : (
        <App />
      )}
    </StrictMode>,
  ),
);
