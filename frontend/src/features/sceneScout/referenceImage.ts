import { open } from "@tauri-apps/plugin-dialog";
import { scoutSaveTempQueryImage } from "./api";
import type { QueryImage } from "./types";

export const SUPPORTED_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "bmp", "gif"] as const;
export const SUPPORTED_IMAGE_LABEL = "PNG, JPG, JPEG, WebP, BMP, GIF";

const SUPPORTED_IMAGE_SET = new Set<string>(SUPPORTED_IMAGE_EXTENSIONS);

const SUPPORTED_IMAGE_MIMES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/x-ms-bmp": "bmp",
  "image/gif": "gif",
};

export function imageExtensionFromPath(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isSupportedImagePath(path: string): boolean {
  return SUPPORTED_IMAGE_SET.has(imageExtensionFromPath(path));
}

export function fileNameFromPath(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

/** Opens a native file dialog filtered to supported reference image formats. */
export async function pickReferenceImage(): Promise<QueryImage | null> {
  const picked = await open({
    multiple: false,
    filters: [{ name: "Images", extensions: [...SUPPORTED_IMAGE_EXTENSIONS] }],
  });
  if (typeof picked !== "string") return null;
  if (!isSupportedImagePath(picked)) {
    throw new Error(`Unsupported image format. Supported formats: ${SUPPORTED_IMAGE_LABEL}.`);
  }
  return { path: picked, name: fileNameFromPath(picked) };
}

/** Validates and saves a pasted clipboard image to a managed temporary cache file. */
export async function savePastedImage(file: File): Promise<QueryImage> {
  const mime = (file.type || "").toLowerCase();
  const extFromName = imageExtensionFromPath(file.name || "");
  const ext = SUPPORTED_IMAGE_MIMES[mime] ?? (SUPPORTED_IMAGE_SET.has(extFromName) ? extFromName : "");
  if (!ext) {
    throw new Error(`Unsupported image format. Supported formats: ${SUPPORTED_IMAGE_LABEL}.`);
  }
  const buffer = await file.arrayBuffer();
  const path = await scoutSaveTempQueryImage(Array.from(new Uint8Array(buffer)), ext);
  return {
    path,
    name: file.name || "Clipboard image",
    isTemp: true,
  };
}
