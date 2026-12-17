import { useEffect, useState } from "react";

/**
 * The daemon takes two pictures at once and a board asks for hundreds; more in
 * flight than this only queues them on the daemon, where the canvas can no
 * longer put the frame just panned to first.
 */
const AT_ONCE = 3;

interface Job {
  url: string;
  done: (ok: boolean) => void;
  cancelled: boolean;
}

/** Whether each picture URL loaded. A URL names one picture: its query carries the screen's version. */
const known = new Map<string, boolean>();
const waiting: Job[] = [];
let running = 0;

function pump(): void {
  while (running < AT_ONCE && waiting.length > 0) {
    // Newest first: the frames asked for last are the ones the board is on now.
    const job = waiting.pop() as Job;
    running++;
    const img = new Image();
    const finish = (ok: boolean) => {
      running--;
      known.set(job.url, ok);
      if (!job.cancelled) job.done(ok);
      pump();
    };
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = job.url;
  }
}

function loadPicture(url: string, done: (ok: boolean) => void): () => void {
  const settled = known.get(url);
  if (settled !== undefined) {
    done(settled);
    return () => {};
  }
  const job: Job = { url, done, cancelled: false };
  waiting.push(job);
  pump();
  return () => {
    job.cancelled = true;
    const at = waiting.indexOf(job);
    if (at >= 0) waiting.splice(at, 1);
  };
}

/** The frame's render URL, as the daemon's picture of it. */
export function pictureUrl(renderSrc: string): string {
  return renderSrc.replace("/api/render/", "/api/render/picture/");
}

/**
 * `url` once its picture has loaded, else null — and null for good where the
 * daemon has none to give (no headless browser), which leaves the stand-in.
 */
export function useFramePicture(url: string | null): string | null {
  const [loaded, setLoaded] = useState<string | null>(() =>
    url !== null && known.get(url) === true ? url : null,
  );
  useEffect(() => {
    if (url === null || typeof Image === "undefined") return;
    return loadPicture(url, (ok) => setLoaded(ok ? url : null));
  }, [url]);
  return loaded;
}
