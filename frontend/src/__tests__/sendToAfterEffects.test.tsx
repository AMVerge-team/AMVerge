import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { SendToAfterEffects } from "../components/previewPanel/SendToAfterEffects";

it("sends the latest preview range without rounding, and ignores an empty preview", async () => {
  const ipc = vi.fn(() => null);
  mockIPC(ipc);
  const container = document.createElement("div");
  const root = createRoot(container);
  const scene = { videoPath: "D:\\映像\\episode.mkv", startSec: 8102.219, endSec: 8107.683 };
  const shortcut = () => window.dispatchEvent(new KeyboardEvent("keydown", {
    ctrlKey: true, altKey: true, code: "KeyJ",
  }));
  try {
    await act(async () => root.render(createElement(SendToAfterEffects, { scene: null })));
    expect(container.querySelector("button")?.disabled).toBe(true);
    shortcut();
    expect(ipc).not.toHaveBeenCalled();
    await act(async () => root.render(createElement(SendToAfterEffects, { scene })));
    await act(async () => { container.querySelector("button")!.click(); });
    expect(ipc).toHaveBeenCalledWith("send_scene_to_after_effects", scene);
    const next = { ...scene, videoPath: "D:\\other.mkv", startSec: 0, endSec: 3.2 };
    await act(async () => root.render(createElement(SendToAfterEffects, { scene: next })));
    await act(async () => { shortcut(); });
    expect(ipc).toHaveBeenLastCalledWith("send_scene_to_after_effects", next);
    expect(ipc).toHaveBeenCalledTimes(2);
    await act(async () => root.render(createElement(SendToAfterEffects, { scene: next, active: false })));
    await act(async () => { shortcut(); });
    expect(ipc).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    clearMocks();
  }
});
