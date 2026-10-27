import { useEffect, useState } from "react";
import { backend } from "../../backend.ts";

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

/**
 * The picture URLs that loaded. Failures aren't kept: the daemon says itself
 * how long it leaves a screen it couldn't picture, and a frame asks again only
 * when it comes back into view.
 */
const loadedUrls = new Set<string>();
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
      if (ok) loadedUrls.add(job.url);
      if (!job.cancelled) job.done(ok);
      pump();
    };
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = job.url;
  }
}

function loadPicture(url: string, done: (ok: boolean) => void): () => void {
  if (loadedUrls.has(url)) {
    done(true);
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

/** The frame's render URL, as the daemon's picture of it; null for a host that takes none. */
export function pictureUrl(renderSrc: string): string | null {
  if (backend.frameUrl) return null;
  return renderSrc.replace("/api/render/", "/api/render/picture/");
}

/**
 * `url` once its picture has loaded, else null — and null for good where the
 * daemon has none to give (no headless browser), which leaves the stand-in.
 */
export function useFramePicture(url: string | null): string | null {
  const [loaded, setLoaded] = useState<string | null>(() =>
    url !== null && loadedUrls.has(url) ? url : null,
  );
  useEffect(() => {
    if (url === null || typeof Image === "undefined") return;
    return loadPicture(url, (ok) => setLoaded(ok ? url : null));
  }, [url]);
  return loaded;
}
