import { useMemo } from "react";
import { FaBookmark, FaCalendarAlt, FaClock, FaRegBookmark, FaTrophy } from "react-icons/fa";

import { useEventsStore, type EventFilter } from "../../../stores/eventsStore";
import { countdownLabel, dedupeById, eventTypeBadge, hasEnded, isLive } from "../../events/format";

/** Dedicated Events sidebar: Next Up countdown, quick filters, saved events, and hosted events */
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

  // Soonest live or upcoming event for the pinned Next Up card
  const nextEvent = useMemo(() => {
    const upcoming = dedupeById([...active, ...hyetta]).filter((e) => !hasEnded(e));
    if (upcoming.length === 0) return null;
    upcoming.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    return upcoming[0];
  }, [active, hyetta]);

  // Auto-derived format badges present in the loaded catalogue (e.g. 2HC, 3HC, 4HC, EC)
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
          {hasActiveFilters && (
            <button
              type="button"
              className="events-sidebar-reset"
              onClick={() => {
                setFilter("all");
                setFormatFilter(null);
                setPrizeOnly(false);
              }}
            >
              Reset
            </button>
          )}
        </div>

        <div className="events-sidebar-scroll">
          {/* Next Up / Live Now card */}
          {nextEvent && (
            <div className="events-sidebar-section">
              <div className="events-sidebar-label">
                <FaClock aria-hidden="true" /> {isLive(nextEvent) ? "Live Now" : "Next Up"}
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

          {/* Quick Filters */}
          <div className="events-sidebar-section">
            <div className="events-sidebar-label">Category</div>
            <div className="events-sidebar-pills">
              {categoryOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`events-sidebar-pill${filter === opt.id ? " is-active" : ""}`}
                  onClick={() => setFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {formats.length > 0 && (
            <div className="events-sidebar-section">
              <div className="events-sidebar-label">Format</div>
              <div className="events-sidebar-pills">
                {formats.map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={`events-sidebar-pill${formatFilter === fmt ? " is-active" : ""}`}
                    onClick={() => setFormatFilter(formatFilter === fmt ? null : fmt)}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="events-sidebar-section">
            <button
              type="button"
              className={`events-sidebar-toggle${prizeOnly ? " is-active" : ""}`}
              onClick={() => setPrizeOnly(!prizeOnly)}
            >
              <FaTrophy aria-hidden="true" />
              <span>Has Prize Pool</span>
            </button>
          </div>

          {/* Saved / Bookmarked Events */}
          <div className="events-sidebar-section">
            <div className="events-sidebar-label">
              <FaBookmark aria-hidden="true" /> Saved ({savedEvents.length})
            </div>
            {savedEvents.length === 0 ? (
              <div className="events-sidebar-empty">
                <FaRegBookmark aria-hidden="true" />
                <span>Bookmark any event card to pin it here.</span>
              </div>
            ) : (
              <div className="events-sidebar-list">
                {savedEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className={`events-sidebar-row${detailId === ev.id ? " is-active" : ""}`}
                  >
                    <button
                      type="button"
                      className="events-sidebar-row-main"
                      onClick={() => openDetail(ev.id)}
                    >
                      <span className="events-sidebar-row-badge">{eventTypeBadge(ev)}</span>
                      <span className="events-sidebar-row-title">{ev.title}</span>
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
                ))}
              </div>
            )}
          </div>

          {/* My Hosted Events */}
          {profile && mine.length > 0 && (
            <div className="events-sidebar-section">
              <div className="events-sidebar-label">
                <FaCalendarAlt aria-hidden="true" /> Hosting ({mine.length})
              </div>
              <div className="events-sidebar-list">
                {mine.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    className={`events-sidebar-row events-sidebar-row-main${detailId === ev.id ? " is-active" : ""}`}
                    onClick={() => openDetail(ev.id)}
                  >
                    <span className="events-sidebar-row-badge">{eventTypeBadge(ev)}</span>
                    <span className="events-sidebar-row-title">{ev.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default EventsPanel;
