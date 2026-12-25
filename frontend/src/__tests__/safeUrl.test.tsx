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
  parseSafeHttpsUrl,
} from "../utils/safeUrl";
import StartupNotificationModal from "../components/dialogs/StartupNotificationModal";
import EventDetail from "../components/events/EventDetail";
import EventDetailPane from "../components/events/EventDetailPane";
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
