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

  it("masks URL userinfo with sub-delims, token=, and >512-char credentials while preserving hosts and @-paths", () => {
    const input = [
      "local=http://synthuser:synthpass123@localhost:3128/api/bug-reports",
      "ip=https://synthuser:synthpass123@192.0.2.50:8080/simple/torch/",
      "nopass=https://synth_pat_999999@localhost:8443/index/",
      "fqdn=https://synthuser:p!ss$word@proxy.example.com:8443/upload",
      "pct=https://synth%20user:p%40ss%21word@proxy.example.com:8080/api",
      "atpw=https://synthuser:p@ssword@proxy.example.com:8080/api",
      "sub=https://who:p;a(x),can't=1@localhost:8001/api",
      "tokparam=https://synthuser:token=xyz@localhost/path",
      "utf8=épisode https://synthuser:ab,c;synthpass@proxy.example.com:443/β",
      "tok=git+https://synthuser:ghp_synthToken1234567890@proxy.example.com/org/repo.git",
      `long=https://synthuser:${"x".repeat(520)}@localhost:8123/api`,
      `longpct=git+https://synthuser:${"%2A".repeat(180)}@host.invalid/index`,
      "avatar=https://cdn.amverge.app/users/@editor/avatar.png",
      "pkg=https://cdn.jsdelivr.net/npm/@tauri-apps/api@2.13.0/index.js",
      "docs=https://api.amverge.app/docs#section@v2",
      "invite=https://api.amverge.app/invite?email=synth.user@example.com",
      "LOG|https://api.amverge.app|synth.user@example.com",
      "paren=(http://localhost:1420),synth.user@example.com",
    ].join("\n");

    const redacted = redactBugReportLogs(input);

    expect(redacted).toBe(
      [
        "local=http://[REDACTED_SECRET]@localhost:3128/api/bug-reports",
        "ip=https://[REDACTED_SECRET]@[REDACTED_IP]:8080/simple/torch/",
        "nopass=https://[REDACTED_SECRET]@localhost:8443/index/",
        "fqdn=https://[REDACTED_SECRET]@proxy.example.com:8443/upload",
        "pct=https://[REDACTED_SECRET]@proxy.example.com:8080/api",
        "atpw=https://[REDACTED_SECRET]@proxy.example.com:8080/api",
        "sub=https://[REDACTED_SECRET]@localhost:8001/api",
        "tokparam=https://[REDACTED_SECRET]@localhost/path",
        "utf8=épisode https://[REDACTED_SECRET]@proxy.example.com:443/β",
        "tok=git+https://[REDACTED_SECRET]@proxy.example.com/org/repo.git",
        "long=https://[REDACTED_SECRET]@localhost:8123/api",
        "longpct=git+https://[REDACTED_SECRET]@host.invalid/index",
        "avatar=https://cdn.amverge.app/users/@editor/avatar.png",
        "pkg=https://cdn.jsdelivr.net/npm/@tauri-apps/api@2.13.0/index.js",
        "docs=https://api.amverge.app/docs#section@v2",
        "invite=https://api.amverge.app/invite?email=[REDACTED_EMAIL]",
        "LOG|https://api.amverge.app|[REDACTED_EMAIL]",
        "paren=(http://localhost:1420),[REDACTED_EMAIL]",
      ].join("\n")
    );
    expect(redactBugReportLogs(redacted)).toBe(redacted);
  });

  it("masks nested JSON, multiline JSON spacing, unicode prefix, escaped quotes, long paths, quoted commas, brackets, and IPv6", () => {
    const input = [
      JSON.stringify({ line: JSON.stringify({ password: "SYNTH_PRIVATE_VAL", note: "sample" }) }),
      JSON.stringify({ line: JSON.stringify({ token: 'test"SYNTH_PRIVATE_VAL' }) }),
      JSON.stringify({ line: JSON.stringify({ password: 'prefix "SYNTH_PRIVATE_VAL" suffix' }) }),
      JSON.stringify({ token: 'test"SYNTH_PRIVATE_VAL', note: "sample" }),
      '{"password":\n  "SYNTH_PRIVATE_VAL", "ok": 1}',
      'İ {"token":"SYNTH_PRIVATE_VAL"}',
      "Authorization: SYNTH_PRIVATE_VAL",
      "client_secret=SYNTH_PRIVATE_VAL",
      "token= SYNTH_PRIVATE_VAL",
      "address=[2001:db8::12]:443",
      "failed /Users/anon/temp/this one very long folder SYNTH_PRIVATE_VAL.mkv",
      "C:\\Video\\this one very long folder SYNTH_PRIVATE_VAL.mkv",
      "file:///home/user/this one very long folder SYNTH_PRIVATE_VAL.mkv",
      'failed on "C:\\Temp\\first, SYNTH_PRIVATE_VAL.mp4" during export',
      JSON.stringify({ log: '"/Users/example/clip, SYNTH_PRIVATE_VAL.mkv"' }),
      '"/Users/fake/[01] SYNTH_PRIVATE_VAL.mkv" (exit 1)',
      "media=[/media/usb/[01] clip.mp4]",
      "Note: sample",
    ].join("\n");

    const redacted = redactBugReportLogs(input);

    expect(redacted).toBe(
      [
        JSON.stringify({ line: JSON.stringify({ password: "[REDACTED_SECRET]", note: "sample" }) }),
        JSON.stringify({ line: JSON.stringify({ token: "[REDACTED_SECRET]" }) }),
        JSON.stringify({ line: JSON.stringify({ password: "[REDACTED_SECRET]" }) }),
        JSON.stringify({ token: "[REDACTED_SECRET]", note: "sample" }),
        '{"password":\n  "[REDACTED_SECRET]", "ok": 1}',
        'İ {"token":"[REDACTED_SECRET]"}',
        "Authorization: [REDACTED_SECRET]",
        "client_secret=[REDACTED_SECRET]",
        "token= [REDACTED_SECRET]",
        "address=[[REDACTED_IP]]:443",
        "failed [REDACTED_PATH]",
        "[REDACTED_PATH]",
        "[REDACTED_PATH]",
        'failed on "[REDACTED_PATH]" during export',
        JSON.stringify({ log: '"[REDACTED_PATH]"' }),
        '"[REDACTED_PATH]" (exit 1)',
        "media=[[REDACTED_PATH]]",
        "Note: sample",
      ].join("\n")
    );
    expect(redacted).not.toContain("SYNTH_PRIVATE_VAL");
  });

  it("handles incomplete escaped JSON and escaped path lines in linear time without backtracking", () => {
    const unclosedSecret = `${String.raw`{"line":"{\"token\":\"`}${"a".repeat(20000)}SYNTH_VAL\nNote: ok`;
    const unclosedPath = `${String.raw`{"log":"\"/Users/example/`}${"a".repeat(20000)}, SYNTH_VAL.mkv\nNote: ok`;
    const manyUrls = `synth@example.com ${"https://api.amverge.app/v1 ".repeat(1000)}`;

    const start = performance.now();
    const outSecret = redactBugReportLogs(unclosedSecret);
    const outPath = redactBugReportLogs(unclosedPath);
    const outUrls = redactBugReportLogs(manyUrls);
    const elapsedMs = performance.now() - start;

    expect(outSecret).toBe(`${String.raw`{"line":"{\"token\":\"`}[REDACTED_SECRET]\nNote: ok`);
    expect(outPath).toBe(`${String.raw`{"log":"\"`}[REDACTED_PATH]\nNote: ok`);
    expect(outUrls).toBe(`[REDACTED_EMAIL] ${"https://api.amverge.app/v1 ".repeat(1000)}`);
    expect(elapsedMs).toBeLessThan(200);
  });
});
