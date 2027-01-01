import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

const shellOpenMock = vi.fn<(...args: [string]) => Promise<void>>(() => Promise.resolve());

vi.mock("@tauri-apps/plugin-shell", () => ({
  open: (...args: [string]) => shellOpenMock(...args),
}));

import {
  isSafeHttpsUrl,
  openSafeExternalUrl,
  parseSafeBlobUrl,
  parseSafeHttpsUrl,
  parseSafeImageDataUrl,
  parseSafeLocalImagePreviewUrl,
} from "../utils/safeUrl";
import StartupNotificationModal from "../components/dialogs/StartupNotificationModal";
import EventCard from "../components/events/EventCard";
import EventDetail from "../components/events/EventDetail";
import EventDetailPane from "../components/events/EventDetailPane";
import HostEventModal from "../components/events/HostEventModal";
import Credits from "../components/menu/Credits";
import { useEventsStore } from "../stores/eventsStore";
import type { CommunityEvent } from "../components/events/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeEvent(overrides: Partial<CommunityEvent> = {}): CommunityEvent {
  return {
    id: "ev-1",
    title: "Test Event",
    description: "Test rules",
    discordInviteUrl: "https://discord.gg/example",
    prizePool: null,
    eventType: "hour",
    durationHours: 2,
    startsAt: "2026-12-30T12:00:00.000Z",
    endsAt: "2026-12-30T14:00:00.000Z",
    hostDiscordId: null,
    hostName: "Host",
    hasThumbnail: false,
    thumbnailUrl: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    hyettaUrl: "https://hyetta.net/events/1",
    ...overrides,
  };
}

describe("safeUrl utilities", () => {
  beforeEach(() => {
    shellOpenMock.mockClear();
  });

  it("accepts valid HTTPS URLs and normalizes them", () => {
    expect(parseSafeHttpsUrl("https://amverge.app/docs?v=1#top")).toBe("https://amverge.app/docs?v=1#top");
    expect(parseSafeHttpsUrl("  https://github.com/AMVerge-team/AMVerge  ")).toBe(
      "https://github.com/AMVerge-team/AMVerge",
    );
    expect(isSafeHttpsUrl("https://discord.gg/bmXjTgsAaN")).toBe(true);
  });

  it("rejects unsafe schemes, control characters, and embedded credentials", () => {
    const blocked = [
      null,
      undefined,
      "",
      "   ",
      "http://example.com",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "asset://localhost/Users/test/.ssh/id_rsa",
      "mailto:test@example.com",
      "tel:+1234567890",
      "blob:https://amverge.app/123",
      "https://discord.gg@evil.example/invite",
      "https://user:pass@example.com/",
      "https://example.com/a\r\nURL:evil",
      "/relative/path",
    ];

    for (const candidate of blocked) {
      expect(parseSafeHttpsUrl(candidate)).toBeNull();
      expect(isSafeHttpsUrl(candidate)).toBe(false);
    }
  });

  it("enforces host allowlists strictly without suffix confusion", () => {
    expect(parseSafeHttpsUrl("https://github.com/alice", ["github.com"])).toBe("https://github.com/alice");
    expect(parseSafeHttpsUrl("https://sub.github.com/alice", ["github.com"])).toBeNull();
    expect(parseSafeHttpsUrl("https://notgithub.com/alice", ["github.com"])).toBeNull();
    expect(parseSafeHttpsUrl("https://github.com.evil.test/alice", ["github.com"])).toBeNull();
    expect(parseSafeHttpsUrl("https://i.imgur.com/abc.png", [".imgur.com"])).toBe("https://i.imgur.com/abc.png");
    expect(parseSafeHttpsUrl("https://imgur.com/abc", [".imgur.com"])).toBe("https://imgur.com/abc");
    expect(parseSafeHttpsUrl("https://fakeimgur.com/abc", [".imgur.com"])).toBeNull();
  });

  it("openSafeExternalUrl only calls Tauri shell open for safe URLs", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await openSafeExternalUrl("javascript:alert(1)")).toBe(false);
      expect(await openSafeExternalUrl("file:///etc/passwd")).toBe(false);
      expect(await openSafeExternalUrl("https://evil.example/x", ["github.com"])).toBe(false);
      expect(shellOpenMock).not.toHaveBeenCalled();

      expect(await openSafeExternalUrl("https://github.com/AMVerge-team/AMVerge", ["github.com"])).toBe(true);
      expect(shellOpenMock).toHaveBeenCalledTimes(1);
      expect(shellOpenMock).toHaveBeenCalledWith("https://github.com/AMVerge-team/AMVerge");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("validates local image/blob preview URLs strictly and rejects unsafe schemes", () => {
    const pngData = "data:image/png;base64,iVBORw0KGgo=";
    const jpegData = "data:image/jpeg;base64,/9j/4AAQ";
    const blobUrl = "blob:http://localhost:1420/550e8400-e29b-41d4-a716-446655440000";

    expect(parseSafeImageDataUrl(pngData)).toBe(pngData);
    expect(parseSafeImageDataUrl(jpegData)).toBe(jpegData);
    expect(parseSafeImageDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(parseSafeImageDataUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(parseSafeImageDataUrl(blobUrl)).toBeNull();
    expect(parseSafeImageDataUrl("https://cdn.amverge.app/cover.png")).toBeNull();
    expect(parseSafeImageDataUrl("javascript:alert(1)")).toBeNull();

    expect(parseSafeBlobUrl(blobUrl)).toBe(blobUrl);
    expect(parseSafeBlobUrl("blob:https://tauri.localhost/video-1")).toBe(
      "blob:https://tauri.localhost/video-1",
    );
    expect(parseSafeBlobUrl("blob:tauri://localhost/video-1")).toBe(
      "blob:tauri://localhost/video-1",
    );
    expect(parseSafeBlobUrl("blob:null/550e8400-e29b-41d4-a716-446655440000")).toBe(
      "blob:null/550e8400-e29b-41d4-a716-446655440000",
    );
    expect(parseSafeBlobUrl("blob:")).toBeNull();
    expect(parseSafeBlobUrl("blob:null/")).toBeNull();
    expect(parseSafeBlobUrl("blob:javascript:alert(1)")).toBeNull();
    expect(parseSafeBlobUrl("blob:  javascript:alert(1)")).toBeNull();
    expect(parseSafeBlobUrl("blob:data:text/html,hi")).toBeNull();
    expect(parseSafeBlobUrl("blob:asset://localhost/etc/passwd")).toBeNull();
    expect(parseSafeBlobUrl("blob:blob:javascript:alert(1)")).toBeNull();
    expect(parseSafeBlobUrl("blob:about:blank")).toBeNull();
    expect(parseSafeBlobUrl("blob:https://user:pass@evil.example/id")).toBeNull();
    expect(parseSafeBlobUrl("blob:https://tauri.localhost")).toBeNull();
    expect(parseSafeBlobUrl("blob:https://tauri.localhost/")).toBeNull();
    expect(parseSafeBlobUrl("blob:tauri://localhost/")).toBeNull();
    expect(parseSafeBlobUrl(pngData)).toBeNull();
    expect(parseSafeBlobUrl("https://cdn.amverge.app/video.mp4")).toBeNull();
    expect(parseSafeBlobUrl("http://insecure.example/video.mp4")).toBeNull();
    expect(parseSafeBlobUrl("javascript:alert(1)")).toBeNull();

    expect(parseSafeLocalImagePreviewUrl(pngData)).toBe(pngData);
    expect(parseSafeLocalImagePreviewUrl(blobUrl)).toBe(blobUrl);
    expect(parseSafeLocalImagePreviewUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(parseSafeLocalImagePreviewUrl("https://cdn.amverge.app/cover.png")).toBeNull();
    expect(parseSafeLocalImagePreviewUrl("http://insecure.example/cover.png")).toBeNull();
    expect(parseSafeLocalImagePreviewUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("safe URL enforcement in remote-content components", () => {
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    shellOpenMock.mockClear();
    clearMocks();
    mockIPC(() => null, { shouldMockEvents: true });
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container?.remove();
    container = null;
    clearMocks();
  });

  it("StartupNotificationModal intercepts HTTPS markdown links via shell open and strips unsafe links/banners", async () => {
    const root = createRoot(container!);
    await act(async () => {
      root.render(
        createElement(StartupNotificationModal, {
          notification: {
            id: "notif-1",
            title: "Notice",
            bannerImageUrl: "asset://localhost/Users/test/.ssh/id_rsa",
            bodyMarkdown: [
              "[Safe Link](https://amverge.app/changelog)",
              "[Evil JS](javascript:alert(1))",
              "[Unsafe HTTP](http://insecure.example/phish)",
              "[Local File](file:///etc/passwd)",
              "![Unsafe Img](asset://localhost/secret.png)",
              "![Safe Img](https://cdn.amverge.app/ok.png)",
            ].join("\n\n"),
          },
          onClose: () => {},
        }),
      );
      await Promise.resolve();
    });

    // Unsafe asset:// banner is rejected
    expect(container!.querySelector("img.startup-notification-banner")).toBeNull();

    // Only the safe HTTPS markdown image renders
    const imgs = [...container!.querySelectorAll("img")];
    expect(imgs.map((img) => img.getAttribute("src"))).toEqual(["https://cdn.amverge.app/ok.png"]);

    // Only the safe HTTPS markdown link renders as an <a>
    const anchors = [...container!.querySelectorAll("a")];
    expect(anchors).toHaveLength(1);
    expect(anchors[0].getAttribute("href")).toBe("https://amverge.app/changelog");

    // Clicking the link prevents WebView navigation and delegates to Tauri shell open
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => {
      anchors[0].dispatchEvent(clickEvent);
      await Promise.resolve();
    });
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(shellOpenMock).toHaveBeenCalledWith("https://amverge.app/changelog");

    await act(async () => {
      root.unmount();
    });
  });

  it("EventDetail and EventDetailPane block unsafe remote URLs and open valid HTTPS ones", async () => {
    const unsafeEvent = makeEvent({
      id: "ev-unsafe",
      discordInviteUrl: "file:///Applications/Calculator.app",
      hyettaUrl: "http://hyetta.net/insecure",
      thumbnailUrl: "asset://localhost/etc/passwd",
      announcementVideoUrl: "file:///tmp/x.mp4",
    });

    const root = createRoot(container!);
    await act(async () => {
      root.render(createElement(EventDetail, { event: unsafeEvent }));
    });
    expect(container!.querySelector(".event-join-btn")).toBeNull();
    expect(container!.querySelector(".event-secondary-btn")).toBeNull();
    expect(container!.querySelector("img")).toBeNull();
    expect(container!.querySelector("video")).toBeNull();

    const safeEvent = makeEvent({ id: "ev-safe" });
    await act(async () => {
      root.render(createElement(EventDetail, { event: safeEvent }));
    });
    const joinBtn = container!.querySelector<HTMLButtonElement>(".event-join-btn");
    const hyettaBtn = container!.querySelector<HTMLButtonElement>(".event-secondary-btn");
    expect(joinBtn).not.toBeNull();
    expect(hyettaBtn).not.toBeNull();

    await act(async () => {
      joinBtn!.click();
      hyettaBtn!.click();
      await Promise.resolve();
    });
    expect(shellOpenMock).toHaveBeenCalledWith("https://discord.gg/example");
    expect(shellOpenMock).toHaveBeenCalledWith("https://hyetta.net/events/1");

    // Verify EventDetailPane also suppresses unsafe discordInviteUrl
    shellOpenMock.mockClear();
    useEventsStore.setState({
      active: [unsafeEvent],
      past: [],
      mine: [],
      hyetta: [],
      detailId: "ev-unsafe",
    });
    await act(async () => {
      root.render(createElement(EventDetailPane));
    });
    expect(container!.querySelector(".ev-inspector-discord-btn")).toBeNull();
    expect(container!.querySelector("img.ev-inspector-cover")).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it("EventDetail rejects untrusted data:, blob:, http:, and javascript: URLs on remote event fields", async () => {
    const blockedPairs: Array<[string, string]> = [
      ["data:image/png;base64,iVBORw0KGgo=", "data:video/mp4;base64,AAAA"],
      ["blob:https://amverge.app/cover-1", "blob:https://amverge.app/video-1"],
      ["http://insecure.example/cover.png", "http://insecure.example/video.mp4"],
      ["javascript:alert(1)", "javascript:alert(2)"],
      ["file:///tmp/cover.png", "file:///tmp/video.mp4"],
    ];

    const root = createRoot(container!);
    try {
      for (const [thumbnailUrl, announcementVideoUrl] of blockedPairs) {
        await act(async () => {
          root.render(
            createElement(EventDetail, {
              event: makeEvent({
                id: `remote-blocked-${thumbnailUrl}`,
                thumbnailUrl,
                thumbnailDataUrl: "javascript:alert(3)",
                announcementVideoUrl,
              }),
            }),
          );
        });

        expect(container!.querySelector("img")).toBeNull();
        expect(container!.querySelector("video")).toBeNull();
        expect(container!.querySelector(".event-media-switcher")).toBeNull();
      }

      // Invalid URLs passed even via localPreview are also rejected
      await act(async () => {
        root.render(
          createElement(EventDetail, {
            event: makeEvent({ id: "bad-local", thumbnailUrl: null, announcementVideoUrl: null }),
            preview: true,
            localPreview: {
              thumbnailUrl: "data:image/svg+xml;base64,PHN2Zz4=",
              announcementVideoUrl: "data:video/mp4;base64,AAAA",
            },
          }),
        );
      });
      expect(container!.querySelector("img")).toBeNull();
      expect(container!.querySelector("video")).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it("EventDetail renders explicit local data:image/ cover + blob: video previews with media switcher", async () => {
    const localCover = "data:image/png;base64,iVBORw0KGgo=";
    const localVideo = "blob:http://localhost:1420/announcement-1";
    const root = createRoot(container!);
    try {
      await act(async () => {
        root.render(
          createElement(EventDetail, {
            event: makeEvent({ id: "preview-1", thumbnailUrl: null, announcementVideoUrl: null }),
            preview: true,
            localPreview: {
              thumbnailUrl: localCover,
              announcementVideoUrl: localVideo,
            },
          }),
        );
      });

      const video = container!.querySelector<HTMLVideoElement>("video.event-detail-video");
      expect(video).not.toBeNull();
      expect(video!.getAttribute("src")).toBe(localVideo);
      expect(video!.getAttribute("poster")).toBe(localCover);

      const tabs = [...container!.querySelectorAll<HTMLButtonElement>(".event-media-tab")];
      expect(tabs).toHaveLength(2);
      expect(container!.querySelectorAll(".event-media-nav")).toHaveLength(2);
      expect(tabs[0].getAttribute("aria-selected")).toBe("true");
      expect(tabs[1].getAttribute("aria-selected")).toBe("false");

      // Switch to Cover tab
      await act(async () => {
        tabs[1].click();
      });
      const coverImg = container!.querySelector<HTMLImageElement>(".event-detail-banner img");
      expect(coverImg).not.toBeNull();
      expect(coverImg!.getAttribute("src")).toBe(localCover);
      expect(container!.querySelector("video.event-detail-video")).toBeNull();

      // Switch back to Video tab
      await act(async () => {
        tabs[0].click();
      });
      expect(container!.querySelector("video.event-detail-video")?.getAttribute("src")).toBe(localVideo);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it("HostEventModal preserves local cover + blob video preview and toggle buttons when switching Grid tile to Detail view", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectUrlMock = vi.fn(() => "blob:http://localhost:1420/host-video-preview");
    const revokeObjectUrlMock = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectUrlMock, configurable: true, writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectUrlMock, configurable: true, writable: true });

    useEventsStore.setState({
      hostFormOpen: true,
      editingId: null,
      mine: [],
      profile: { id: "host-1", username: "HostUser", avatarUrl: null },
      loginPending: false,
      loginError: null,
    });

    const root = createRoot(container!);
    try {
      await act(async () => {
        root.render(createElement(HostEventModal));
      });
      // ModalShell defers mounting its children by one animation frame after its mount effect
      await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });

      const fileInputs = [...container!.querySelectorAll<HTMLInputElement>('input[type="file"]')];
      expect(fileInputs).toHaveLength(2);
      const [thumbInput, videoInput] = fileInputs;

      const coverFile = new File(["fake-png-bytes"], "cover.png", { type: "image/png" });
      const videoFile = new File(["fake-mp4-bytes"], "teaser.mp4", { type: "video/mp4" });

      // Pick cover image (FileReader resolves asynchronously)
      await act(async () => {
        Object.defineProperty(thumbInput, "files", { value: [coverFile], configurable: true });
        thumbInput.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      // Pick announcement video
      await act(async () => {
        Object.defineProperty(videoInput, "files", { value: [videoFile], configurable: true });
        videoInput.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(createObjectUrlMock).toHaveBeenCalledWith(videoFile);

      // Grid tile preview should show both cover image and Video badge
      const tileImg = container!.querySelector<HTMLImageElement>(".event-preview-focus .event-card-thumb img");
      expect(tileImg?.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
      expect(container!.querySelector(".event-preview-focus .event-card-video-badge")).not.toBeNull();

      // Switch preview from Grid tile to Detail view
      const nextPreviewBtn = container!.querySelector<HTMLButtonElement>('button[aria-label="Next preview"]');
      expect(nextPreviewBtn).not.toBeNull();
      await act(async () => {
        nextPreviewBtn!.click();
      });

      expect(container!.querySelector(".host-event-carousel-label")?.textContent).toBe("Detail view");

      // Detail view must preserve local video, poster cover, and cover/video toggle buttons
      const detailVideo = container!.querySelector<HTMLVideoElement>(".event-detail-banner video.event-detail-video");
      expect(detailVideo).not.toBeNull();
      expect(detailVideo!.getAttribute("src")).toBe("blob:http://localhost:1420/host-video-preview");
      expect(detailVideo!.getAttribute("poster")).toMatch(/^data:image\/png;base64,/);

      const mediaTabs = [...container!.querySelectorAll<HTMLButtonElement>(".event-media-tab")];
      expect(mediaTabs).toHaveLength(2);
      expect(container!.querySelectorAll(".event-media-nav")).toHaveLength(2);

      // Toggle to Cover slide in Detail view
      await act(async () => {
        mediaTabs[1].click();
      });
      const detailCoverImg = container!.querySelector<HTMLImageElement>(".event-detail-banner img");
      expect(detailCoverImg).not.toBeNull();
      expect(detailCoverImg!.getAttribute("src")).toMatch(/^data:image\/png;base64,/);

      // Toggle back to Video slide
      await act(async () => {
        mediaTabs[0].click();
      });
      expect(container!.querySelector(".event-detail-banner video.event-detail-video")).not.toBeNull();

      // Switch back to Grid tile and verify cover + video badge remain intact
      await act(async () => {
        nextPreviewBtn!.click();
      });
      expect(container!.querySelector(".host-event-carousel-label")?.textContent).toBe("Grid tile");
      expect(
        container!.querySelector(".event-preview-focus .event-card-thumb img")?.getAttribute("src"),
      ).toMatch(/^data:image\/png;base64,/);
      expect(container!.querySelector(".event-preview-focus .event-card-video-badge")).not.toBeNull();
    } finally {
      await act(async () => {
        useEventsStore.setState({ hostFormOpen: false, editingId: null, profile: null });
        root.unmount();
      });
      Object.defineProperty(URL, "createObjectURL", { value: originalCreateObjectURL, configurable: true, writable: true });
      Object.defineProperty(URL, "revokeObjectURL", { value: originalRevokeObjectURL, configurable: true, writable: true });
    }
  });

  it("HostEventModal edit mode keeps remote/inline media, supports cover replacement, and clears video on Remove", async () => {
    const existingInlineCover = "data:image/png;base64,iVBORw0KGgo=";
    const existingRemoteVideo = "https://cdn.amverge.app/events/existing-teaser.mp4";
    const existingEvent = makeEvent({
      id: "ev-edit-1",
      title: "Editable Event",
      hostDiscordId: "host-1",
      hasThumbnail: true,
      thumbnailUrl: null,
      thumbnailDataUrl: existingInlineCover,
      announcementVideoUrl: existingRemoteVideo,
      status: "pending",
    });

    useEventsStore.setState({
      hostFormOpen: true,
      editingId: existingEvent.id,
      mine: [existingEvent],
      profile: { id: "host-1", username: "HostUser", avatarUrl: null },
      loginPending: false,
      loginError: null,
    });

    const root = createRoot(container!);
    try {
      await act(async () => {
        root.render(createElement(HostEventModal));
      });
      await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });

      // Grid tile preview renders the unapproved event's inline thumbnailDataUrl + remote video badge
      expect(
        container!.querySelector(".event-preview-focus .event-card-thumb img")?.getAttribute("src"),
      ).toBe(existingInlineCover);
      expect(container!.querySelector(".event-preview-focus .event-card-video-badge")).not.toBeNull();

      // Switch to Detail view: existing remote HTTPS video + inline cover + switcher tabs all render
      const nextPreviewBtn = container!.querySelector<HTMLButtonElement>('button[aria-label="Next preview"]');
      await act(async () => {
        nextPreviewBtn!.click();
      });
      const detailVideo = container!.querySelector<HTMLVideoElement>(".event-detail-banner video.event-detail-video");
      expect(detailVideo?.getAttribute("src")).toBe(existingRemoteVideo);
      expect(detailVideo?.getAttribute("poster")).toBe(existingInlineCover);
      expect(container!.querySelectorAll(".event-media-tab")).toHaveLength(2);

      // Replace cover with a new local JPEG thumbnail
      const [thumbInput] = [...container!.querySelectorAll<HTMLInputElement>('input[type="file"]')];
      const replacementCover = new File(["new-jpeg-bytes"], "replacement.jpg", { type: "image/jpeg" });
      await act(async () => {
        Object.defineProperty(thumbInput, "files", { value: [replacementCover], configurable: true });
        thumbInput.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(
        container!.querySelector<HTMLVideoElement>(".event-detail-banner video.event-detail-video")?.getAttribute("poster"),
      ).toMatch(/^data:image\/jpeg;base64,/);

      // Click Remove video: video and switcher tabs disappear in Detail view, leaving replaced cover
      const removeVideoBtn = [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) => btn.textContent?.trim() === "Remove",
      );
      expect(removeVideoBtn).toBeDefined();
      await act(async () => {
        removeVideoBtn!.click();
      });
      expect(container!.querySelector(".event-detail-banner video.event-detail-video")).toBeNull();
      expect(container!.querySelector(".event-media-switcher")).toBeNull();
      expect(container!.querySelector(".event-detail-banner img")?.getAttribute("src")).toMatch(
        /^data:image\/jpeg;base64,/,
      );

      // Switch back to Grid tile: replaced cover stays visible and Video badge is gone
      await act(async () => {
        nextPreviewBtn!.click();
      });
      expect(
        container!.querySelector(".event-preview-focus .event-card-thumb img")?.getAttribute("src"),
      ).toMatch(/^data:image\/jpeg;base64,/);
      expect(container!.querySelector(".event-preview-focus .event-card-video-badge")).toBeNull();
    } finally {
      await act(async () => {
        useEventsStore.setState({ hostFormOpen: false, editingId: null, mine: [], profile: null });
        root.unmount();
      });
    }
  });

  it("EventDetailPane and EventCard reject SVG data URLs in thumbnailDataUrl", async () => {
    const svgEvent = makeEvent({
      id: "ev-svg",
      thumbnailUrl: null,
      thumbnailDataUrl: "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
      announcementVideoUrl: "blob:https://amverge.app/not-allowed-remote",
    });

    const root = createRoot(container!);
    try {
      await act(async () => {
        root.render(createElement(EventCard, { event: svgEvent }));
      });
      expect(container!.querySelector(".event-card-thumb img")).toBeNull();
      expect(container!.querySelector(".event-card-video-badge")).toBeNull();

      useEventsStore.setState({
        active: [svgEvent],
        past: [],
        mine: [],
        hyetta: [],
        detailId: svgEvent.id,
      });
      await act(async () => {
        root.render(createElement(EventDetailPane));
      });
      expect(container!.querySelector("img.ev-inspector-cover")).toBeNull();
      expect(container!.querySelector(".ev-inspector-play-btn")).toBeNull();

      // Empty inspector featured card also rejects SVG thumbnailDataUrl
      await act(async () => {
        useEventsStore.setState({ detailId: null });
        root.render(createElement(EventDetailPane));
      });
      expect(container!.querySelector(".ev-inspector-featured-thumb img")).toBeNull();
    } finally {
      await act(async () => {
        useEventsStore.setState({ active: [], detailId: null });
        root.unmount();
      });
    }
  });

  it("Credits enforces github.com HTTPS allowlist for contributor profile links", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockIPC(
      (cmd) => {
        if (cmd === "fetch_github_contributors") {
          return [
            {
              login: "alice",
              avatarUrl: "https://avatars.githubusercontent.com/u/1",
              htmlUrl: "https://github.com/alice",
              contributions: 10,
            },
            {
              login: "mallory",
              avatarUrl: "http://evil.example/avatar.png",
              htmlUrl: "https://evil.example/phish",
              contributions: 5,
            },
          ];
        }
        if (cmd === "fetch_translation_credits") return [];
        return null;
      },
      { shouldMockEvents: true },
    );

    const root = createRoot(container!);
    try {
      await act(async () => {
        root.render(createElement(Credits));
        await Promise.resolve();
        await Promise.resolve();
      });

      const cards = [...container!.querySelectorAll<HTMLElement>(".credits-member-card")];
      expect(cards).toHaveLength(2);

      // Unsafe http avatar stripped
      expect(cards[0].querySelector("img")?.getAttribute("src")).toBe(
        "https://avatars.githubusercontent.com/u/1",
      );
      expect(cards[1].querySelector("img")).toBeNull();

      await act(async () => {
        cards[0].click();
        cards[1].click();
        await Promise.resolve();
      });

      expect(shellOpenMock).toHaveBeenCalledTimes(1);
      expect(shellOpenMock).toHaveBeenCalledWith("https://github.com/alice");
    } finally {
      warnSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
    }
  });
});
