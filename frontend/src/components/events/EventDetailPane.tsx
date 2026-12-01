import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-shell";
import { FaCalendarAlt, FaClock, FaDiscord, FaEdit, FaPlay, FaTimes, FaTrash, FaTrophy, FaUser } from "react-icons/fa";

import { askNotice } from "../../features/notice/notice";
import { useEventsStore } from "../../stores/eventsStore";
import DeleteEventModal from "./DeleteEventModal";
import {
  canDelete,
  countdownLabel,
  dedupeById,
  eventTypeBadge,
  eventTypeLabel,
  formatSchedule,
  hasEnded,
  isLive,
  needsDeleteConfirmation,
  statusLabel,
} from "./format";
import type { CommunityEvent } from "./types";

/** Purpose-built right-side Event Inspector for the Events split-view */
export default function EventDetailPane() {
  const active = useEventsStore((s) => s.active);
  const past = useEventsStore((s) => s.past);
  const mine = useEventsStore((s) => s.mine);
  const hyetta = useEventsStore((s) => s.hyetta);
  const detailId = useEventsStore((s) => s.detailId);
  const profile = useEventsStore((s) => s.profile);
  const openDetail = useEventsStore((s) => s.openDetail);
  const closeDetail = useEventsStore((s) => s.closeDetail);
  const openHostForm = useEventsStore((s) => s.openHostForm);
  const deleteEvent = useEventsStore((s) => s.deleteEvent);

  const [pendingDelete, setPendingDelete] = useState<CommunityEvent | null>(null);
  const [showVideo, setShowVideo] = useState(false);

  const allEvents = useMemo(
    () => dedupeById([...mine, ...active, ...past, ...hyetta]),
    [mine, active, past, hyetta]
  );

  const detailEvent = useMemo(() => {
    if (!detailId) return null;
    return allEvents.find((event) => event.id === detailId) ?? null;
  }, [detailId, allEvents]);

  const upcomingCount = useMemo(
    () => dedupeById([...active, ...hyetta]).filter((e) => !hasEnded(e)).length,
    [active, hyetta]
  );

  const featuredEvent = useMemo(() => {
    const upcoming = dedupeById([...active, ...hyetta]).filter((e) => !hasEnded(e));
    if (upcoming.length > 0) {
      upcoming.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
      return upcoming[0];
    }
    return allEvents[0] ?? null;
  }, [active, hyetta, allEvents]);

  const requestDelete = (event: CommunityEvent) => {
    if (!needsDeleteConfirmation(event)) {
      void deleteEvent(event.id);
      return;
    }
    if (isLive(event)) {
      setPendingDelete(event);
      return;
    }
    void askNotice("Delete event", "Are you sure you want to delete this event?", "Delete").then((ok) => {
      if (ok) void deleteEvent(event.id);
    });
  };

  const confirmDelete = (event: CommunityEvent) => {
    setPendingDelete(null);
    void deleteEvent(event.id);
  };

  if (!detailEvent) {
    const featCover = featuredEvent?.thumbnailDataUrl || featuredEvent?.thumbnailUrl;
    return (
      <div className="ev-inspector is-empty">
        <div className="ev-inspector-empty-shell">
          <div className="ev-inspector-empty-head">
            <div className="ev-inspector-empty-icon">
              <FaCalendarAlt aria-hidden="true" />
            </div>
            <h3 className="ev-inspector-empty-title">Event Inspector</h3>
            <p className="ev-inspector-empty-sub">
              Click any event on the left to inspect its schedule, prize pool, rules, and Discord server.
            </p>
          </div>

          <div className="ev-inspector-stats-row">
            <div className="ev-inspector-mini-stat">
              <span className="ev-inspector-mini-val">{upcomingCount}</span>
              <span className="ev-inspector-mini-lbl">Active / Upcoming</span>
            </div>
            <div className="ev-inspector-mini-stat">
              <span className="ev-inspector-mini-val">{allEvents.length}</span>
              <span className="ev-inspector-mini-lbl">Total Events</span>
            </div>
          </div>

          {featuredEvent && (
            <button
              type="button"
              className="ev-inspector-featured"
              onClick={() => openDetail(featuredEvent.id)}
            >
              <div className="ev-inspector-featured-thumb">
                {featCover ? (
                  <img src={featCover} alt="" loading="lazy" />
                ) : (
                  <FaCalendarAlt aria-hidden="true" />
                )}
                <span className="ev-inspector-featured-pill">
                  {hasEnded(featuredEvent) ? "Recent" : isLive(featuredEvent) ? "Live Now" : "Next Up"}
                </span>
              </div>
              <div className="ev-inspector-featured-body">
                <span className="ev-inspector-featured-name">{featuredEvent.title}</span>
                <span className="ev-inspector-featured-meta">
                  {eventTypeBadge(featuredEvent)}
                  {featuredEvent.prizePool ? ` · ${featuredEvent.prizePool}` : ""}
                </span>
              </div>
            </button>
          )}
        </div>
      </div>
    );
  }

  const coverSrc = detailEvent.thumbnailDataUrl || detailEvent.thumbnailUrl;
  const videoSrc = detailEvent.announcementVideoUrl?.trim() || null;
  const status = statusLabel(detailEvent);
  const countdown = countdownLabel(detailEvent);
  const isOwn = Boolean(profile?.id) && detailEvent.hostDiscordId === profile?.id;
  const deletable = canDelete(detailEvent, profile?.id);

  return (
    <div className="ev-inspector">
      <div className="ev-inspector-scroll">
        {/* Hero media banner */}
        <div className="ev-inspector-hero">
          {showVideo && videoSrc ? (
            <video className="ev-inspector-video" src={videoSrc} controls autoPlay playsInline />
          ) : coverSrc ? (
            <img className="ev-inspector-cover" src={coverSrc} alt="" />
          ) : (
            <div className="ev-inspector-cover-empty">
              <FaCalendarAlt aria-hidden="true" />
            </div>
          )}

          <div className="ev-inspector-hero-overlay">
            <div className="ev-inspector-hero-badges">
              <span className="ev-inspector-type-badge" title={eventTypeLabel(detailEvent)}>
                {eventTypeBadge(detailEvent)}
              </span>
              {status && <span className={`event-card-status is-${status.tone}`}>{status.text}</span>}
            </div>
            <button
              type="button"
              className="ev-inspector-close"
              onClick={() => {
                setShowVideo(false);
                closeDetail();
              }}
              aria-label="Close detail"
              title="Close"
            >
              <FaTimes aria-hidden="true" />
            </button>
          </div>

          {videoSrc && !showVideo && (
            <button
              type="button"
              className="ev-inspector-play-btn"
              onClick={() => setShowVideo(true)}
            >
              <FaPlay aria-hidden="true" /> Watch Announcement
            </button>
          )}
        </div>

        {/* Title & host */}
        <div className="ev-inspector-head">
          <h2 className="ev-inspector-title">{detailEvent.title}</h2>
          <div className="ev-inspector-host">
            <FaUser aria-hidden="true" />
            <span>Hosted by {detailEvent.hostName || "Anonymous"}</span>
          </div>
        </div>

        {/* 2-column info cards */}
        <div className="ev-inspector-cards">
          <div className="ev-inspector-stat-card">
            <span className="ev-inspector-stat-label">
              <FaClock aria-hidden="true" /> Schedule
            </span>
            <span className="ev-inspector-stat-value">{formatSchedule(detailEvent)}</span>
            {countdown && <span className="ev-inspector-stat-sub">{countdown}</span>}
          </div>

          <div className="ev-inspector-stat-card">
            <span className="ev-inspector-stat-label">
              <FaTrophy aria-hidden="true" /> {detailEvent.prizePool ? "Prize Pool" : "Format"}
            </span>
            <span className={`ev-inspector-stat-value${detailEvent.prizePool ? " is-prize" : ""}`}>
              {detailEvent.prizePool || eventTypeLabel(detailEvent)}
            </span>
            {detailEvent.eventType === "hour" && (
              <span className="ev-inspector-stat-sub">{detailEvent.durationHours}h window</span>
            )}
          </div>
        </div>

        {/* Description / Rules */}
        {detailEvent.description && (
          <div className="ev-inspector-desc-card">
            <span className="ev-inspector-desc-label">Details & Rules</span>
            <p className="ev-inspector-desc-text">{detailEvent.description}</p>
          </div>
        )}

        {/* Inline action buttons right below content (no giant empty gap) */}
        <div className="ev-inspector-actions">
          {detailEvent.discordInviteUrl && (
            <button
              type="button"
              className="ev-inspector-discord-btn"
              onClick={() => void open(detailEvent.discordInviteUrl)}
            >
              <FaDiscord aria-hidden="true" /> Join on Discord
            </button>
          )}
          {(isOwn || deletable) && (
            <div className="ev-inspector-owner-actions">
              {isOwn && (
                <button
                  type="button"
                  className="ev-inspector-secondary-btn"
                  onClick={() => openHostForm(detailEvent.id)}
                >
                  <FaEdit aria-hidden="true" /> Edit
                </button>
              )}
              {deletable && (
                <button
                  type="button"
                  className="ev-inspector-secondary-btn is-danger"
                  onClick={() => requestDelete(detailEvent)}
                >
                  <FaTrash aria-hidden="true" /> Delete
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <DeleteEventModal
        event={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
