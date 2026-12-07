import { assetPathFromSrc } from "@velloo/schema";
import { ImagePlus, X } from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { type FolderAsset, fetchFolderAssets, MAX_UPLOAD_BYTES, uploadAssetFile } from "../api.ts";
import { toastError } from "../toast.ts";
import { Button } from "./ui/button.tsx";

/**
 * The images a run is given to work from, as folder paths (`assets/x.png`) —
 * what `generate_asset`'s `reference` takes. One is picked from the design's
 * own assets, or dropped from disk, which stores it as an asset first: the
 * cloud only ever reads a reference out of the folder.
 */

/** The rasters the daemon will send as a reference; it refuses anything else. */
const REFERENCE_EXT = /\.(png|jpe?g|gif|webp|avif)$/i;

export const takesAsReference = (assetPath: string): boolean => REFERENCE_EXT.test(assetPath);

interface Props {
  /** For the field's label and test ids, when a pane shows more than one. */
  id: string;
  value: string[];
  onChange: (next: string[]) => void;
  /** The most this run takes; absent when the cloud didn't say (it still enforces one). */
  max?: number | undefined;
  /** Already sent some other way (the image being edited), so not offered. */
  exclude?: string[] | undefined;
  disabled?: boolean | undefined;
}

export function ImageReferences({ id, value, onChange, max, exclude = [], disabled }: Props) {
  const [picking, setPicking] = useState(false);
  const [assets, setAssets] = useState<FolderAsset[] | null>(null);
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  // A drop isn't a button the busy state can disable; a second loop running
  // beside the first would read the same list and race it for a name.
  const uploadingNow = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // The latest list, for an upload that resolves after another was added.
  const latest = useRef(value);
  latest.current = value;

  const full = max !== undefined && value.length >= max;

  useEffect(() => {
    if (!picking || assets) return;
    let live = true;
    fetchFolderAssets()
      .then((list) => live && setAssets(list))
      .catch((err) => {
        toastError(err, "Could not list the design's images");
        if (live) setAssets([]);
      });
    return () => {
      live = false;
    };
  }, [picking, assets]);

  const add = (path: string) => {
    const now = latest.current;
    if (now.includes(path) || (max !== undefined && now.length >= max)) return;
    // Ahead of the re-render, so the next file of the same drop sees this one.
    latest.current = [...now, path];
    onChange(latest.current);
  };

  const upload = async (files: Iterable<File>) => {
    if (disabled || uploadingNow.current) return;
    uploadingNow.current = true;
    setUploading(true);
    try {
      for (const file of files) {
        if (max !== undefined && latest.current.length >= max) {
          toastError(new Error(`This takes at most ${max}.`), "No room for another reference");
          break;
        }
        if (!REFERENCE_EXT.test(file.name)) {
          toastError(
            new Error(`${file.name} isn't a PNG, JPEG, GIF, WebP or AVIF image.`),
            "Not an image",
          );
          continue;
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          toastError(
            new Error(`${file.name} is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`),
            "Too large to add",
          );
          continue;
        }
        const stored = await uploadAssetFile(file);
        add(stored.assetPath);
        // Whatever was listed before this upload is now one short.
        setAssets(null);
      }
    } catch (err) {
      toastError(err, "Could not add that image");
    } finally {
      uploadingNow.current = false;
      setUploading(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void upload(e.dataTransfer.files);
  };

  const offered = (assets ?? []).flatMap((a) => {
    const path = assetPathFromSrc(a.url);
    return path && takesAsReference(path) && !value.includes(path) && !exclude.includes(path)
      ? [path]
      : [];
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the buttons inside are the keyboard path
    <div
      className={`flex flex-col gap-1.5 rounded-md border border-dashed p-2 ${over ? "border-primary bg-primary/5" : ""}`}
      data-testid={`${id}-references`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">references</span>
        <span className="text-[10px] text-muted-foreground tabular-nums">
          {max !== undefined ? `${value.length} of ${max}` : null}
        </span>
      </div>

      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((path) => (
            <div
              key={path}
              className="relative"
              data-testid={`${id}-reference`}
              data-reference={path}
            >
              <img
                src={`/${path}`}
                alt={path.replace(/^assets\//, "")}
                title={path.replace(/^assets\//, "")}
                className="size-10 rounded border object-cover"
              />
              <Button
                variant="secondary"
                size="icon"
                className="absolute -top-1.5 -right-1.5 size-4 rounded-full"
                title="Don't send this one"
                aria-label={`Remove ${path.replace(/^assets\//, "")}`}
                disabled={disabled}
                onClick={() => onChange(value.filter((p) => p !== path))}
              >
                <X className="size-2.5" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="outline"
          size="sm"
          className="h-6 text-[11px]"
          data-testid={`${id}-pick`}
          aria-expanded={picking}
          disabled={disabled || full}
          onClick={() => setPicking((p) => !p)}
        >
          <ImagePlus className="size-3" />
          From the design
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 text-[11px]"
          disabled={disabled || full || uploading}
          onClick={() => fileInput.current?.click()}
        >
          {uploading ? "Adding…" : "From disk"}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
          multiple
          hidden
          data-testid={`${id}-file`}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            void upload(files);
          }}
        />
        <span className="text-[10px] text-muted-foreground">or drop an image here</span>
      </div>

      {picking && !full ? (
        assets === null ? (
          <p className="text-[10px] text-muted-foreground">Loading the design's images…</p>
        ) : offered.length === 0 ? (
          <p className="text-[10px] text-muted-foreground">
            No other images in this design yet. Drop one here to add it.
          </p>
        ) : (
          <div className="grid grid-cols-5 gap-1" data-testid={`${id}-picker`}>
            {offered.map((path) => (
              <button
                key={path}
                type="button"
                className="overflow-hidden rounded border hover:ring-2 hover:ring-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                title={path.replace(/^assets\//, "")}
                data-testid={`${id}-option`}
                data-reference={path}
                disabled={disabled}
                onClick={() => {
                  add(path);
                  setPicking(false);
                }}
              >
                <img
                  src={`/${path}`}
                  alt={path.replace(/^assets\//, "")}
                  className="aspect-square w-full object-cover"
                />
              </button>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
