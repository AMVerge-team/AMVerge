import type { EventThumbnail, EventType } from "./types";

// matches server-side validation limits
export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 4000;
export const PRIZE_DIGITS_MAX = 9;
export const INVITE_MAX = 200;
export const HOST_NAME_MAX = 40;
export const HYETTA_EVENTS_URL = "https://hyetta.net/events";

export const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
export const MAX_THUMBNAIL_MB = Math.round(MAX_THUMBNAIL_BYTES / (1024 * 1024));
export const ALLOWED_THUMBNAIL_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
export const MAX_VIDEO_MB = Math.round(MAX_VIDEO_BYTES / (1024 * 1024));
export const ALLOWED_VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];
export const VIDEO_ACCEPT = "video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";

export const MIN_HOURS = 1;
export const MAX_HOURS = 24;
export const HOUR_MS = 60 * 60 * 1000;

export const EVENT_TYPES: { value: EventType; label: string; hint: string }[] = [
  { value: "contest", label: "Contest", hint: "Runs between a start and end date" },
  { value: "hour", label: "Hour Contest", hint: "A single one-hour slot" },
];

// in page order so the first problem is scrolled to
export const FIELD_ORDER = [
  "title",
  "thumbnail",
  "description",
  "discordInviteUrl",
  "hyettaUrl",
  "announcementVideoUrl",
  "startsAt",
  "durationHours",
  "endsAt",
  "prizePool",
] as const;

export type FieldKey = (typeof FIELD_ORDER)[number];
export type FieldErrors = Partial<Record<FieldKey, string>>;
export type PreviewMode = "tile" | "detail";

export type VideoUploadUrlResponse = {
  ok: boolean;
  message?: string | null;
  uploadUrl?: string | null;
  publicUrl?: string | null;
  contentType?: string | null;
};

export type FormState = {
  title: string;
  description: string;
  discordInviteUrl: string;
  hyettaUrl: string;
  announcementVideoUrl: string;
  prizePool: string;
  eventType: EventType;
  hostName: string;
  durationHours: string;
  startsAt: string;
  endsAt: string;
};

export const EMPTY_FORM: FormState = {
  title: "",
  description: "",
  discordInviteUrl: "",
  hyettaUrl: "",
  announcementVideoUrl: "",
  prizePool: "",
  eventType: "contest",
  hostName: "",
  durationHours: "1",
  startsAt: "",
  endsAt: "",
};

export function resolveVideoContentType(file: File): string | null {
  const mime = (file.type || "").toLowerCase();
  if (ALLOWED_VIDEO_TYPES.includes(mime)) return mime;
  const name = file.name.toLowerCase();
  if (name.endsWith(".mp4")) return "video/mp4";
  if (name.endsWith(".webm")) return "video/webm";
  if (name.endsWith(".mov")) return "video/quicktime";
  return null;
}

export function formatFileSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export function uploadVideoToR2(
  uploadUrl: string,
  file: File,
  contentType: string,
  onProgress: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new Error(`Video upload failed with HTTP ${xhr.status}.`));
      }
    };
    xhr.onerror = () => reject(new Error("Video upload failed. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("Video upload was cancelled."));
    xhr.send(file);
  });
}

// datetime-local expects yyyy-mm-ddthh:mm in local time
export function toLocalInputValue(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const offset = parsed.getTimezoneOffset() * 60000;
  return new Date(parsed.getTime() - offset).toISOString().slice(0, 16);
}

export function toIso(localValue: string): string | null {
  if (!localValue) return null;
  const parsed = new Date(localValue);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function isValidDiscordInvite(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.hostname === "discord.gg") return url.pathname.length > 1;
    if (url.hostname === "discord.com" || url.hostname === "www.discord.com") {
      return url.pathname.startsWith("/invite/") && url.pathname.length > "/invite/".length;
    }
    return false;
  } catch {
    return false;
  }
}

export function isValidHyettaLink(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "hyetta.net" &&
      /^\/event\/\d+(\/.*)?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export async function readThumbnail(file: File): Promise<EventThumbnail> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read the image."));
    };
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.readAsDataURL(file);
  });

  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex === -1) throw new Error("Could not read the image.");
  return { mimeType: file.type, dataBase64: dataUrl.slice(commaIndex + 1) };
}
