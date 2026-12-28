import { describe, expect, it } from "vitest";
import { redactBugReportLogs } from "../components/menu/BugReport";

describe("redactBugReportLogs", () => {
  it("preserves URL schemes, URL paths, and JS stack traces", () => {
    const input = [
      "endpoint=https://api.amverge.app/users/me",
      "asset=https://cdn.amverge.app/media/banner.png",
      "dev=http://localhost:1420/users/profile",
      "preview=asset://localhost/media/thumb.jpg",
      "socket=ws://localhost:8080/users/stream",
      "Error: boom",
      "    at handleClick (tauri://localhost/assets/index.js:12:34)",
      "    at render (http://localhost:1420/src/components/App.tsx:42:10)",
    ].join("\n");

    const redacted = redactBugReportLogs(input);

    expect(redacted).toContain("endpoint=https://api.amverge.app/users/me");
    expect(redacted).toContain("asset=https://cdn.amverge.app/media/banner.png");
    expect(redacted).toContain("dev=http://localhost:1420/users/profile");
    expect(redacted).toContain("preview=asset://localhost/media/thumb.jpg");
    expect(redacted).toContain("socket=ws://localhost:8080/users/stream");
    expect(redacted).toContain("at handleClick (tauri://localhost/assets/index.js:12:34)");
    expect(redacted).toContain("at render (http://localhost:1420/src/components/App.tsx:42:10)");
    expect(redacted).not.toContain("[REDACTED_PATH]");
  });

  it("redacts Windows drive paths, Unix home/mount paths, UNC paths, and file URIs", () => {
    const input = [
      String.raw`win_bs=C:\Users\Alice\Videos\ep 01.mkv`,
      "win_fs=C:/Users/Alice/Videos/ep02.mkv",
      'quoted="D:\\Anime\\Frieren\\clip.mp4"',
      "mac=/Users/alice/Movies/edit.mov",
      "linux=/home/bob/clips/scene.mp4",
      "vol=path: /Volumes/External/anime/ep1.mkv",
      "mnt=(/mnt/nas/raw/clip.mkv)",
      "media=[/media/usb/clip.mp4]",
      "uri=file:///Users/alice/Desktop/project.aep",
      String.raw`unc=\\MediaServer\Anime\ep01.mkv`,
    ].join("\n");

    const redacted = redactBugReportLogs(input);

    expect(redacted).toBe(
      [
        "win_bs=[REDACTED_PATH]",
        "win_fs=[REDACTED_PATH]",
        'quoted="[REDACTED_PATH]"',
        "mac=[REDACTED_PATH]",
        "linux=[REDACTED_PATH]",
        "vol=path: [REDACTED_PATH]",
        "mnt=([REDACTED_PATH])",
        "media=[[REDACTED_PATH]]",
        "uri=[REDACTED_PATH]",
        "unc=[REDACTED_PATH]",
      ].join("\n")
    );
    expect(redacted).not.toMatch(/Alice|alice|bob|MediaServer|Frieren/);
  });

  it("redacts bare leading drive and Unix paths at line start", () => {
    expect(redactBugReportLogs(String.raw`C:\Users\Alice\clip.mp4`)).toBe("[REDACTED_PATH]");
    expect(redactBugReportLogs("C:/Users/Alice/clip.mp4")).toBe("[REDACTED_PATH]");
    expect(redactBugReportLogs("/Users/alice/clip.mp4")).toBe("[REDACTED_PATH]");
    expect(redactBugReportLogs("/home/bob/clip.mp4")).toBe("[REDACTED_PATH]");
  });

  it("keeps URL intact while redacting a local path on the same line", () => {
    const line =
      'POST https://api.amverge.app/users/me failed for "/Users/alice/Videos/secret.mkv"';
    expect(redactBugReportLogs(line)).toBe(
      'POST https://api.amverge.app/users/me failed for "[REDACTED_PATH]"'
    );
  });
});
