import { useMemo } from "react";
import { FaBookmark, FaCalendarAlt, FaClock, FaRegBookmark, FaRedo, FaTrophy } from "react-icons/fa";

import Tooltip from "../../common/Tooltip";
import { useEventsStore, type EventFilter } from "../../../stores/eventsStore";
import { countdownLabel, dedupeById, eventTypeBadge, hasEnded, isLive } from "../../events/format";

/** Dedicated Events sidebar styled to match AMVerge's native sidebar panels */
export function EventsPanel() {
  const active = useEventsStore((s) => s.active);
  const past = useEventsStore((s) => s.past);
  const mine = useEventsStore((s) => s.mine);
  const hyetta = useEventsStore((s) => s.hyetta);
  const filter = useEventsStore((s) => s.filter);
  const setFilter = useEventsStore((s) => s.setFilter);
  const formatFilter = useEventsStore((s) => s.formatFilter);
  const setFormatFilter = useEventsStore((s) => s.setFormatFilter);
  const prizeOnly = useEventsStore((s) => s.prizeOnly);
  const setPrizeOnly = useEventsStore((s) => s.setPrizeOnly);
  const savedEventIds = useEventsStore((s) => s.savedEventIds);
  const toggleSavedEvent = useEventsStore((s) => s.toggleSavedEvent);
  const openDetail = useEventsStore((s) => s.openDetail);
  const detailId = useEventsStore((s) => s.detailId);
  const profile = useEventsStore((s) => s.profile);

  const allEvents = useMemo(
    () => dedupeById([...active, ...past, ...mine, ...hyetta]),
    [active, past, mine, hyetta]
  );

  const nextEvent = useMemo(() => {
    const upcoming = dedupeById([...active, ...hyetta]).filter((e) => !hasEnded(e));
    if (upcoming.length === 0) return null;
    upcoming.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    return upcoming[0];
  }, [active, hyetta]);

  const formats = useMemo(() => {
    const set = new Set<string>();
    for (const ev of allEvents) {
      const badge = eventTypeBadge(ev);
      if (badge) set.add(badge);
    }
    return Array.from(set).sort();
  }, [allEvents]);

  const savedEvents = useMemo(() => {
    if (savedEventIds.length === 0) return [];
    const byId = new Map(allEvents.map((e) => [e.id, e]));
    return savedEventIds.map((id) => byId.get(id)).filter((e): e is NonNullable<typeof e> => Boolean(e));
  }, [allEvents, savedEventIds]);

  const categoryOptions: { id: EventFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "hc", label: "Hour Contests" },
    { id: "ec", label: "Edit Contests" },
    ...(profile ? [{ id: "mine" as EventFilter, label: "My Events" }] : []),
  ];

  const hasActiveFilters = filter !== "all" || formatFilter !== null || prizeOnly;

  return (
    <div className="eps-container">
      <div className="episode-panel events-sidebar-panel">
        <div className="episode-panel-header">
          <div className="episode-panel-title">Events</div>
          <div className="episode-panel-actions">
            <Tooltip content="Reset filters">
              <button
                type="button"
                className="episode-panel-action icon-only"
                disabled={!hasActiveFilters}
                onClick={() => {
                  setFilter("all");
                  setFormatFilter(null);
                  setPrizeOnly(false);
                }}
                aria-label="Reset filters"
              >
                <FaRedo aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Native AMVerge framed panel box matching EpisodePanel & ScenepacksPanel */}
        <div className="episode-panel-list events-sidebar-frame">
          {nextEvent && (
            <div className="events-sb-block">
              <div className="events-sb-heading">
                <FaClock aria-hidden="true" />
                <span>{isLive(nextEvent) ? "Live Now" : "Next Up"}</span>
              </div>
              <button
                type="button"
                className={`events-next-card${detailId === nextEvent.id ? " is-active" : ""}`}
                onClick={() => openDetail(nextEvent.id)}
              >
                <div className="events-next-top">
                  <span className="events-next-badge">{eventTypeBadge(nextEvent)}</span>
                  <span className="events-next-countdown">{countdownLabel(nextEvent) ?? "Soon"}</span>
                </div>
                <span className="events-next-title">{nextEvent.title}</span>
                {nextEvent.prizePool && (
                  <span className="events-next-prize">
                    <FaTrophy aria-hidden="true" /> {nextEvent.prizePool}
                  </span>
                )}
              </button>
            </div>
          )}

          <div className="events-sb-block">
            <div className="events-sb-heading">Category</div>
            <div className="events-sb-grid">
              {categoryOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`events-sb-chip${filter === opt.id ? " is-active" : ""}`}
                  onClick={() => setFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {formats.length > 0 && (
            <div className="events-sb-block">
              <div className="events-sb-heading">Format</div>
              <div className="events-sb-grid is-compact">
                {formats.map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={`events-sb-chip${formatFilter === fmt ? " is-active" : ""}`}
                    onClick={() => setFormatFilter(formatFilter === fmt ? null : fmt)}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="events-sb-divider" />

          <label className="events-sb-switch-row">
            <span className="events-sb-switch-label">
              <FaTrophy aria-hidden="true" />
              <span>Has Prize Pool</span>
            </span>
            <input
              type="checkbox"
              className="events-sb-switch-input"
              checked={prizeOnly}
              onChange={(e) => setPrizeOnly(e.target.checked)}
            />
            <span className={`events-sb-switch-track${prizeOnly ? " is-on" : ""}`}>
              <span className="events-sb-switch-thumb" />
            </span>
          </label>

          <div className="events-sb-divider" />

          <div className="events-sb-block events-sb-saved-block">
            <div className="events-sb-heading">
              <FaBookmark aria-hidden="true" />
              <span>Saved</span>
              <span className="events-sb-count">{savedEvents.length}</span>
            </div>

            {savedEvents.length === 0 ? (
              <div className="events-sb-empty">
                <FaRegBookmark className="events-sb-empty-icon" aria-hidden="true" />
                <span className="events-sb-empty-title">No saved events</span>
                <span className="events-sb-empty-sub">Bookmark any event card to pin it here.</span>
              </div>
            ) : (
              <div className="events-sidebar-list">
                {savedEvents.map((ev) => {
                  const thumb = ev.thumbnailDataUrl || ev.thumbnailUrl;
                  return (
                    <div
                      key={ev.id}
                      className={`events-sidebar-row${detailId === ev.id ? " is-active" : ""}`}
                    >
                      <button
                        type="button"
                        className="events-sidebar-row-main"
                        onClick={() => openDetail(ev.id)}
                      >
                        <span className="events-sidebar-row-thumb">
                          {thumb ? (
                            <img src={thumb} alt="" loading="lazy" />
                          ) : (
                            <FaCalendarAlt aria-hidden="true" />
                          )}
                        </span>
                        <span className="events-sidebar-row-text">
                          <span className="events-sidebar-row-title">{ev.title}</span>
                          <span className="events-sidebar-row-badge">{eventTypeBadge(ev)}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="events-sidebar-row-unsave"
                        onClick={() => toggleSavedEvent(ev.id)}
                        title="Remove from saved"
                        aria-label="Remove from saved"
                      >
                        <FaBookmark aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {profile && mine.length > 0 && (
            <>
              <div className="events-sb-divider" />
              <div className="events-sb-block">
                <div className="events-sb-heading">
                  <FaCalendarAlt aria-hidden="true" />
                  <span>Hosting</span>
                  <span className="events-sb-count">{mine.length}</span>
                </div>
                <div className="events-sidebar-list">
                  {mine.map((ev) => {
                    const thumb = ev.thumbnailDataUrl || ev.thumbnailUrl;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        className={`events-sidebar-row events-sidebar-row-main${detailId === ev.id ? " is-active" : ""}`}
                        onClick={() => openDetail(ev.id)}
                      >
                        <span className="events-sidebar-row-thumb">
                          {thumb ? (
                            <img src={thumb} alt="" loading="lazy" />
                          ) : (
                            <FaCalendarAlt aria-hidden="true" />
                          )}
                        </span>
                        <span className="events-sidebar-row-text">
                          <span className="events-sidebar-row-title">{ev.title}</span>
                          <span className="events-sidebar-row-badge">{eventTypeBadge(ev)}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default EventsPanel;
