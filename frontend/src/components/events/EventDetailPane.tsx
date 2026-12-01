import { useMemo, useState } from "react";
import { FaCalendarAlt } from "../icons/animated";

import { askNotice } from "../../features/notice/notice";
import { useEventsStore } from "../../stores/eventsStore";
import EventDetail from "./EventDetail";
import DeleteEventModal from "./DeleteEventModal";
import { canDelete, isLive, needsDeleteConfirmation } from "./format";
import type { CommunityEvent } from "./types";

/** Right-side split pane for Events: shows the selected event's full detail, or a clean empty state */
export default function EventDetailPane() {
  const active = useEventsStore((s) => s.active);
  const past = useEventsStore((s) => s.past);
  const mine = useEventsStore((s) => s.mine);
  const hyetta = useEventsStore((s) => s.hyetta);
  const detailId = useEventsStore((s) => s.detailId);
  const profile = useEventsStore((s) => s.profile);
  const closeDetail = useEventsStore((s) => s.closeDetail);
  const openHostForm = useEventsStore((s) => s.openHostForm);
  const deleteEvent = useEventsStore((s) => s.deleteEvent);

  const [pendingDelete, setPendingDelete] = useState<CommunityEvent | null>(null);

  const detailEvent = useMemo(() => {
    if (!detailId) return null;
    return [...mine, ...active, ...past, ...hyetta].find((event) => event.id === detailId) ?? null;
  }, [detailId, mine, active, past, hyetta]);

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
    return (
      <div className="event-detail-pane is-empty">
        <div className="event-detail-pane-empty">
          <FaCalendarAlt className="event-detail-pane-empty-icon" aria-hidden="true" />
          <span className="event-detail-pane-empty-title">Select an event</span>
          <span className="event-detail-pane-empty-sub">
            Click any event on the left to view its schedule, prize pool, rules, and Discord invite.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="event-detail-pane">
      <EventDetail
        event={detailEvent}
        onBack={closeDetail}
        onEdit={detailEvent.hostDiscordId === profile?.id ? (id) => openHostForm(id) : undefined}
        onDelete={canDelete(detailEvent, profile?.id) ? () => requestDelete(detailEvent) : undefined}
      />
      <DeleteEventModal
        event={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
