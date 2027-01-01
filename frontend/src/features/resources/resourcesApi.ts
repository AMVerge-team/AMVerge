import resyncbotLogo from "../../assets/resources/resyncbot.png";
import sammieRotoLogo from "../../assets/resources/sammie-roto.png";
import animeclipsLogo from "../../assets/resources/animeclips.png";
import hyettaLogo from "../../assets/resources/hyetta.png";
import tsukyioLogo from "../../assets/resources/tsukyio.png";

export type ResourceCategory = "after_effects" | "desktop_apps" | "websites" | "discord_bots" | "other";
export type ResourceSubType = "extension" | "plugin" | "scriptui" | "";
export type ResourceLicense = "open_source" | "free";

export type ResourceVideoItem = {
  id: string;
  title: string;
  url?: string;
};

export type ResourceItem = {
  id: string;
  name: string;
  tagline: string;
  description: string;
  category: ResourceCategory;
  subType: ResourceSubType;
  author: string;
  license: ResourceLicense;
  platforms: string[];
  logoUrl: string;
  websiteUrl: string;
  repoUrl: string;
  devNote: string;
  videos: ResourceVideoItem[];
  featured: boolean;
  sortOrder: number;
  /** Optional i18n key under menu:resources.items for built-in fallback items */
  i18nKey?: string;
};

export const LOCAL_RESOURCE_LOGOS: Record<string, string> = {
  resyncbot: resyncbotLogo,
  "sammie-roto": sammieRotoLogo,
  sammieRoto: sammieRotoLogo,
  animeclips: animeclipsLogo,
  hyetta: hyettaLogo,
  tsukyio: tsukyioLogo,
};

export const FALLBACK_RESOURCES: ResourceItem[] = [
  {
    id: "resyncbot",
    i18nKey: "resyncbot",
    name: "ResyncBot",
    tagline: "Audio & beat sync assistant for anime editors",
    description: "",
    category: "discord_bots",
    subType: "",
    author: "ResyncBot",
    license: "free",
    platforms: ["discord"],
    logoUrl: resyncbotLogo,
    websiteUrl: "https://www.resyncbot.app/",
    repoUrl: "",
    devNote: "",
    videos: [{ id: "zV8PnmXrJCs", title: "Introducing Resyncbot" }],
    featured: false,
    sortOrder: 10,
  },
  {
    id: "sammie-roto",
    i18nKey: "sammieRoto",
    name: "Sammie Roto",
    tagline: "Open-source AI rotoscoping desktop app",
    description: "",
    category: "desktop_apps",
    subType: "",
    author: "Zarxrax",
    license: "open_source",
    platforms: ["win", "linux"],
    logoUrl: sammieRotoLogo,
    websiteUrl: "https://github.com/Zarxrax/Sammie-Roto-2",
    repoUrl: "https://github.com/Zarxrax/Sammie-Roto-2",
    devNote: "",
    videos: [{ id: "HWpdLjILhj0", title: "Introducing Sammie-Roto" }],
    featured: true,
    sortOrder: 20,
  },
  {
    id: "animeclips",
    i18nKey: "animeclips",
    name: "animeclips.online",
    tagline: "Curated raw anime clips for editors",
    description: "",
    category: "websites",
    subType: "",
    author: "animeclips.online",
    license: "free",
    platforms: ["web"],
    logoUrl: animeclipsLogo,
    websiteUrl: "https://animeclips.online/",
    repoUrl: "",
    devNote: "",
    videos: [{ id: "uC2ipIQKmkY", title: "how to get anime clips for edits" }],
    featured: false,
    sortOrder: 30,
  },
  {
    id: "hyetta",
    i18nKey: "hyetta",
    name: "Hyetta",
    tagline: "Anime editing community & resources",
    description: "",
    category: "websites",
    subType: "",
    author: "Hyetta",
    license: "free",
    platforms: ["web"],
    logoUrl: hyettaLogo,
    websiteUrl: "https://hyetta.net/",
    repoUrl: "",
    devNote: "",
    videos: [],
    featured: false,
    sortOrder: 40,
  },
  {
    id: "tsukyio",
    i18nKey: "tsukyio",
    name: "Tsukyio",
    tagline: "Community editing resource hub",
    description: "",
    category: "websites",
    subType: "",
    author: "Tsukyio",
    license: "free",
    platforms: ["web"],
    logoUrl: tsukyioLogo,
    websiteUrl: "https://tsukyio.com/",
    repoUrl: "",
    devNote: "",
    videos: [
      { id: "RTneh96dOUA", title: "Introducing the New Tsukyio Project! (feat. @mato.editss)" },
    ],
    featured: false,
    sortOrder: 50,
  },
];

const RESOURCES_CACHE_KEY = "amverge.resources.cache.v1";
const CACHE_TTL_MS = 1000 * 60 * 60 * 24;
const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, "") ||
  "https://api.amverge.app";

function normalizeResource(raw: Partial<ResourceItem>): ResourceItem | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  const fallback = FALLBACK_RESOURCES.find((r) => r.id === raw.id);
  const category: ResourceCategory =
    raw.category === "after_effects" ||
    raw.category === "desktop_apps" ||
    raw.category === "websites" ||
    raw.category === "discord_bots" ||
    raw.category === "other"
      ? raw.category
      : "other";
  const subType: ResourceSubType =
    raw.subType === "extension" || raw.subType === "plugin" || raw.subType === "scriptui"
      ? raw.subType
      : "";
  const license: ResourceLicense = raw.license === "open_source" ? "open_source" : "free";
  return {
    id: raw.id,
    i18nKey: fallback?.i18nKey,
    name: raw.name,
    tagline: typeof raw.tagline === "string" ? raw.tagline : "",
    description: typeof raw.description === "string" ? raw.description : "",
    category,
    subType,
    author: typeof raw.author === "string" ? raw.author : "",
    license,
    platforms: Array.isArray(raw.platforms)
      ? raw.platforms.filter((p): p is string => typeof p === "string")
      : [],
    logoUrl:
      (typeof raw.logoUrl === "string" && raw.logoUrl.trim()) ||
      LOCAL_RESOURCE_LOGOS[raw.id] ||
      "",
    websiteUrl: typeof raw.websiteUrl === "string" ? raw.websiteUrl : "",
    repoUrl: typeof raw.repoUrl === "string" ? raw.repoUrl : "",
    devNote: typeof raw.devNote === "string" ? raw.devNote : "",
    videos: Array.isArray(raw.videos)
      ? raw.videos.filter(
          (v): v is ResourceVideoItem =>
            Boolean(v) && typeof v.id === "string" && typeof v.title === "string"
        )
      : [],
    featured: Boolean(raw.featured),
    sortOrder: typeof raw.sortOrder === "number" ? raw.sortOrder : 0,
  };
}

export function readCachedResources(): ResourceItem[] | null {
  try {
    const raw = localStorage.getItem(RESOURCES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; items?: Partial<ResourceItem>[] };
    if (!parsed.savedAt || Date.now() - parsed.savedAt > CACHE_TTL_MS) return null;
    if (!Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    const normalized = parsed.items
      .map(normalizeResource)
      .filter((r): r is ResourceItem => r !== null);
    return normalized.length > 0 ? normalized : null;
  } catch {
    return null;
  }
}

export async function fetchResourcesLive(signal?: AbortSignal): Promise<ResourceItem[] | null> {
  try {
    const res = await fetch(`${API_BASE}/v1/resources`, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as { resources?: Partial<ResourceItem>[] };
    if (!Array.isArray(data.resources) || data.resources.length === 0) return null;
    const normalized = data.resources
      .map(normalizeResource)
      .filter((r): r is ResourceItem => r !== null);
    if (normalized.length === 0) return null;
    try {
      localStorage.setItem(
        RESOURCES_CACHE_KEY,
        JSON.stringify({ savedAt: Date.now(), items: normalized })
      );
    } catch {
      // ignore quota errors
    }
    return normalized;
  } catch {
    return null;
  }
}
