import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-shell";
import { useTranslation } from "react-i18next";
import {
  FaArrowLeft,
  FaCommentDots,
  FaExternalLinkAlt,
  FaGithub,
  FaPlay,
  FaSearch,
  FaYoutube,
} from "../icons/animated";
import {
  FALLBACK_RESOURCES,
  fetchResourcesLive,
  readCachedResources,
  type ResourceCategory,
  type ResourceItem,
  type ResourceVideoItem,
} from "../../features/resources/resourcesApi";

type CategoryFilter = "all" | ResourceCategory;

const CATEGORY_TABS: { id: CategoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "after_effects", label: "After Effects" },
  { id: "desktop_apps", label: "Desktop Apps" },
  { id: "websites", label: "Websites" },
  { id: "discord_bots", label: "Discord Bots" },
  { id: "other", label: "Other" },
];

const SUBTYPE_LABELS: Record<string, string> = {
  extension: "Extension",
  plugin: "Plugin",
  scriptui: "ScriptUI",
};

const PLATFORM_LABELS: Record<string, string> = {
  win: "Win",
  mac: "Mac",
  linux: "Linux",
  web: "Web",
  discord: "Discord",
  ae: "AE",
  pr: "PR",
  resolve: "Resolve",
};

function youtubeId(video: ResourceVideoItem): string | null {
  if (/^[\w-]{11}$/.test(video.id)) return video.id;
  const source = video.url || video.id;
  const match = source.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/);
  return match ? match[1] : null;
}

const YT_ORIGIN = "https://www.youtube-nocookie.com";

function startAtHalfVolume(frame: HTMLIFrameElement) {
  const send = (msg: object) => frame.contentWindow?.postMessage(JSON.stringify(msg), YT_ORIGIN);
  let tries = 0;
  const timer = window.setInterval(() => {
    send({ event: "listening", id: 1 });
    send({ event: "command", func: "setVolume", args: [50] });
    if (++tries >= 10) window.clearInterval(timer);
  }, 300);
}

function ResourceVideoCard({ video }: { video: ResourceVideoItem }) {
  const { t } = useTranslation("menu");
  const [playing, setPlaying] = useState(false);
  const id = youtubeId(video);
  if (!id) return null;

  return (
    <div className="resource-video">
      <div className="resource-video-frame">
        {playing ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&enablejsapi=1`}
            title={video.title}
            onLoad={(e) => startAtHalfVolume(e.currentTarget)}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <button
            type="button"
            className="resource-video-poster"
            onClick={() => setPlaying(true)}
            aria-label={t("resources.play", { title: video.title })}
          >
            <img src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} alt="" />
            <span className="resource-video-play">
              <FaPlay aria-hidden="true" />
            </span>
          </button>
        )}
      </div>
      <div className="resource-video-meta">
        <span className="resource-video-title">{video.title}</span>
        <button
          type="button"
          className="resource-video-external"
          onClick={() => void open(`https://www.youtube.com/watch?v=${id}`)}
        >
          <FaYoutube aria-hidden="true" />
          {t("resources.watchOnYoutube")}
        </button>
      </div>
    </div>
  );
}

function ResourceLogo({ item, size = "md" }: { item: ResourceItem; size?: "md" | "lg" }) {
  const [broken, setBroken] = useState(false);
  const cls = size === "lg" ? "resource-logo resource-logo-lg" : "resource-logo";
  if (!item.logoUrl || broken) {
    return (
      <span className={`${cls} resource-logo-fallback`} aria-hidden="true">
        {item.name.slice(0, 2).toUpperCase()}
      </span>
    );
  }
  return <img className={cls} src={item.logoUrl} alt="" onError={() => setBroken(true)} />;
}

const TSUKYIO_STATS_URL = "https://tsukyio.com/api/stats/public";
const TSUKYIO_FALLBACK_COUNT = "100,000+";
const SUGGEST_TOOL_URL = "https://github.com/AMVerge-team/AMVerge/issues/new";
let cachedTsukyioCount: string | null = null;

export default function Resources() {
  const { t } = useTranslation("menu");
  const [items, setItems] = useState<ResourceItem[]>(
    () => readCachedResources() ?? FALLBACK_RESOURCES
  );
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tsukyioCount, setTsukyioCount] = useState<string>(
    cachedTsukyioCount ?? TSUKYIO_FALLBACK_COUNT
  );

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4500);
    void fetchResourcesLive(controller.signal)
      .then((live) => {
        if (live && live.length > 0) setItems(live);
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (cachedTsukyioCount !== null) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4000);
    fetch(TSUKYIO_STATS_URL, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { totalFiles?: unknown } | null) => {
        if (typeof data?.totalFiles === "number" && data.totalFiles > 0) {
          const formatted = new Intl.NumberFormat().format(data.totalFiles);
          cachedTsukyioCount = formatted;
          setTsukyioCount(formatted);
        }
      })
      .catch(() => {})
      .finally(() => window.clearTimeout(timeout));

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const resolveText = (item: ResourceItem) => {
    const tagline =
      item.tagline ||
      (item.i18nKey ? t(`resources.items.${item.i18nKey}.tagline`, { defaultValue: "" }) : "");
    const description =
      item.description ||
      (item.i18nKey
        ? item.id === "tsukyio"
          ? t(`resources.items.${item.i18nKey}.details`, {
              count: tsukyioCount,
              defaultValue: "",
            })
          : t(`resources.items.${item.i18nKey}.details`, { defaultValue: "" })
        : "");
    const devNote =
      item.devNote ||
      (item.i18nKey && item.id !== "tsukyio"
        ? t(`resources.items.${item.i18nKey}.devNote`, { defaultValue: "" })
        : "");
    return { tagline, description, devNote };
  };

  const selectedItem = useMemo(
    () => (selectedId ? items.find((i) => i.id === selectedId) ?? null : null),
    [items, selectedId]
  );

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (!q) return true;
      const { tagline, description } = resolveText(item);
      return (
        item.name.toLowerCase().includes(q) ||
        tagline.toLowerCase().includes(q) ||
        description.toLowerCase().includes(q) ||
        item.author.toLowerCase().includes(q) ||
        item.platforms.some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, category, query, tsukyioCount]);

  const featuredItem = useMemo(() => {
    if (category !== "all" || query.trim()) return null;
    return items.find((i) => i.featured) ?? null;
  }, [items, category, query]);

  const gridItems = useMemo(() => {
    if (!featuredItem) return filteredItems;
    return filteredItems.filter((i) => i.id !== featuredItem.id);
  }, [filteredItems, featuredItem]);

  if (selectedItem) {
    const { tagline, description, devNote } = resolveText(selectedItem);
    const primaryUrl = selectedItem.websiteUrl || selectedItem.repoUrl;
    return (
      <div className="panel menu-panel resources-panel">
        <div className="resource-detail-nav">
          <button
            type="button"
            className="about-link-btn resource-back-btn"
            onClick={() => setSelectedId(null)}
          >
            <FaArrowLeft aria-hidden="true" />
            Back to Resources
          </button>
        </div>

        <div className="about-card resource-detail-card">
          <div className="resource-detail-header">
            <ResourceLogo item={selectedItem} size="lg" />
            <div className="resource-detail-meta">
              <div className="resource-detail-title-row">
                <h2 className="resource-detail-title">{selectedItem.name}</h2>
                {selectedItem.author && (
                  <span className="resource-detail-author">by {selectedItem.author}</span>
                )}
              </div>
              {tagline && <p className="resource-detail-tagline">{tagline}</p>}
              <div className="resource-badges">
                <span
                  className={`resource-badge${selectedItem.license === "open_source" ? " is-foss" : ""}`}
                >
                  {selectedItem.license === "open_source" ? "Open Source" : "Free"}
                </span>
                {selectedItem.subType && SUBTYPE_LABELS[selectedItem.subType] && (
                  <span className="resource-badge">{SUBTYPE_LABELS[selectedItem.subType]}</span>
                )}
                {selectedItem.platforms.map((p) => (
                  <span key={p} className="resource-badge">
                    {PLATFORM_LABELS[p] ?? p}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="resource-detail-actions">
            {primaryUrl && (
              <button
                type="button"
                className="about-link-btn resource-visit-primary"
                onClick={() => void open(primaryUrl)}
              >
                <FaExternalLinkAlt aria-hidden="true" />
                {t("resources.visit", { name: selectedItem.name })}
              </button>
            )}
            {selectedItem.repoUrl && selectedItem.repoUrl !== primaryUrl && (
              <button
                type="button"
                className="about-link-btn"
                onClick={() => void open(selectedItem.repoUrl)}
              >
                <FaGithub aria-hidden="true" />
                Source Code
              </button>
            )}
          </div>

          {description && <p className="about-card-text resource-detail-desc">{description}</p>}

          {devNote && (
            <div className="resource-dev-note">
              <span className="resource-dev-note-label">
                <FaCommentDots aria-hidden="true" />
                {t("resources.devNote")}
              </span>
              <p className="about-card-text">{devNote}</p>
            </div>
          )}

          {selectedItem.videos.length > 0 && (
            <div className="resource-videos">
              {selectedItem.videos.map((video) => (
                <ResourceVideoCard key={`${selectedItem.id}-${video.id}`} video={video} />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="panel menu-panel resources-panel">
      <div className="credits-hero">
        <h2 className="about-hero-title">{t("resources.title")}</h2>
        <p className="about-hero-subtitle">{t("resources.subtitle")}</p>
      </div>

      <div className="resources-toolbar">
        <div className="resources-pills" role="tablist" aria-label="Resource categories">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={category === tab.id}
              className={`resources-pill${category === tab.id ? " is-active" : ""}`}
              onClick={() => setCategory(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="resources-search">
          <FaSearch className="resources-search-icon" aria-hidden="true" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools..."
            aria-label="Search resources"
          />
        </div>
      </div>

      {featuredItem && (
        <div
          className="about-card resource-featured"
          role="button"
          tabIndex={0}
          onClick={() => setSelectedId(featuredItem.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setSelectedId(featuredItem.id);
            }
          }}
        >
          <div className="resource-featured-left">
            <ResourceLogo item={featuredItem} size="md" />
            <div className="resource-titles">
              <div className="resource-tile-title-row">
                <span className="resource-badge is-featured">Featured</span>
                <span className="resource-name">{featuredItem.name}</span>
              </div>
              <span className="resource-tagline">{resolveText(featuredItem).tagline}</span>
            </div>
          </div>
          <div className="resource-tile-links">
            {featuredItem.repoUrl && (
              <button
                type="button"
                className="resource-icon-btn"
                title="GitHub"
                aria-label={`${featuredItem.name} GitHub`}
                onClick={(e) => {
                  e.stopPropagation();
                  void open(featuredItem.repoUrl);
                }}
              >
                <FaGithub aria-hidden="true" />
              </button>
            )}
            {featuredItem.websiteUrl && (
              <button
                type="button"
                className="resource-icon-btn"
                title="Open Website"
                aria-label={`Open ${featuredItem.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void open(featuredItem.websiteUrl);
                }}
              >
                <FaExternalLinkAlt aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {gridItems.length === 0 && !featuredItem ? (
        <div className="resources-empty">No resources match your filter.</div>
      ) : (
        <div className="resources-grid">
          {gridItems.map((resource) => {
            const { tagline } = resolveText(resource);
            return (
              <div
                key={resource.id}
                className="about-card resource-tile"
                role="button"
                tabIndex={0}
                onClick={() => setSelectedId(resource.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedId(resource.id);
                  }
                }}
              >
                <div className="resource-tile-head">
                  <ResourceLogo item={resource} size="md" />
                  <div className="resource-titles">
                    <span className="resource-name">{resource.name}</span>
                    {resource.author && (
                      <span className="resource-tile-author">{resource.author}</span>
                    )}
                  </div>
                  <div className="resource-tile-links">
                    {resource.repoUrl && (
                      <button
                        type="button"
                        className="resource-icon-btn"
                        title="GitHub"
                        aria-label={`${resource.name} GitHub`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void open(resource.repoUrl);
                        }}
                      >
                        <FaGithub aria-hidden="true" />
                      </button>
                    )}
                    {resource.websiteUrl && (
                      <button
                        type="button"
                        className="resource-icon-btn"
                        title="Open Website"
                        aria-label={`Open ${resource.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void open(resource.websiteUrl);
                        }}
                      >
                        <FaExternalLinkAlt aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                {tagline && <p className="resource-tile-tagline">{tagline}</p>}

                <div className="resource-badges">
                  <span
                    className={`resource-badge${resource.license === "open_source" ? " is-foss" : ""}`}
                  >
                    {resource.license === "open_source" ? "Open Source" : "Free"}
                  </span>
                  {resource.subType && SUBTYPE_LABELS[resource.subType] && (
                    <span className="resource-badge">{SUBTYPE_LABELS[resource.subType]}</span>
                  )}
                  {resource.platforms.slice(0, 3).map((p) => (
                    <span key={p} className="resource-badge">
                      {PLATFORM_LABELS[p] ?? p}
                    </span>
                  ))}
                  {resource.videos.length > 0 && (
                    <span className="resource-badge">Video</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="resources-footer-cta">
        <span>Built a free or open-source editing tool?</span>
        <button
          type="button"
          className="about-link-btn"
          onClick={() => void open(SUGGEST_TOOL_URL)}
        >
          <FaExternalLinkAlt aria-hidden="true" />
          Suggest a Tool
        </button>
      </div>
    </div>
  );
}
