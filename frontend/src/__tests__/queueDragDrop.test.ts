import { describe, expect, it } from "vitest";
import {
  formatEnqueueOutcome,
  isQueueVideoPath,
  isScoutDatabasePath,
  partitionDroppedScoutPaths,
  resolveQueueDropTarget,
  suggestCollectionNameFromPaths,
  type QueueDropTargetState,
} from "../features/sceneScout/queueDragDrop";
import type { ScoutDatabase, ScoutEnqueueResult } from "../features/sceneScout/types";

function makeDb(path: string, schemaStatus: ScoutDatabase["schemaStatus"] = "ready"): ScoutDatabase {
  return {
    name: path.split(/[/\\]/).pop() ?? path,
    path,
    videoCount: 0,
    sceneCount: 0,
    sizeBytes: 0,
    modelVersion: "test",
    createdAt: null,
    schemaVersion: schemaStatus === "ready" ? 4 : schemaStatus === "needs_upgrade" ? 3 : 5,
    schemaStatus,
  };
}

function makeState(overrides: Partial<QueueDropTargetState> = {}): QueueDropTargetState {
  return {
    databases: [makeDb("C:\\dbs\\a.scoutdb"), makeDb("C:\\dbs\\b.scoutdb"), makeDb("C:\\dbs\\c.scoutdb")],
    queueModalOpen: false,
    queueActiveTab: null,
    highlightedDatabases: [],
    openedDatabase: null,
    selectedDatabases: [],
    ...overrides,
  };
}

function makeResult(partial: Partial<ScoutEnqueueResult>): ScoutEnqueueResult {
  return {
    added: 0,
    skippedAlreadyIndexed: 0,
    skippedDuplicates: 0,
    skippedUnsupported: 0,
    items: [],
    ...partial,
  };
}

describe("isQueueVideoPath", () => {
  it("accepts standard and extended video extensions case-insensitively", () => {
    expect(isQueueVideoPath("C:\\anime\\ep01.mp4")).toBe(true);
    expect(isQueueVideoPath("/shows/ep02.MKV")).toBe(true);
    expect(isQueueVideoPath("D:\\clips\\clip.m2ts")).toBe(true);
    expect(isQueueVideoPath("D:\\clips\\clip.OgV")).toBe(true);
    expect(isQueueVideoPath("D:\\clips\\clip.mxf")).toBe(true);
  });

  it("rejects non-video files, folders, and dotfiles", () => {
    expect(isQueueVideoPath("C:\\anime\\notes.txt")).toBe(false);
    expect(isQueueVideoPath("C:\\anime\\frame.png")).toBe(false);
    expect(isQueueVideoPath("C:\\anime\\Season 1")).toBe(false);
    expect(isQueueVideoPath("C:\\anime\\.mp4")).toBe(false);
    expect(isQueueVideoPath("C:\\anime\\file.")).toBe(false);
  });
});

describe("resolveQueueDropTarget", () => {
  it("follows the exact priority order across ready v4 databases", () => {
    const dbA = "C:\\dbs\\a.scoutdb";
    const dbB = "C:\\dbs\\b.scoutdb";
    const dbC = "C:\\dbs\\c.scoutdb";

    // Hovered sidebar row wins over everything
    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: true,
          queueActiveTab: dbB,
          highlightedDatabases: [dbC],
          openedDatabase: dbA,
          selectedDatabases: [dbA],
        }),
        dbA
      )
    ).toBe(dbA);

    // Open queue modal active tab wins when not hovering a sidebar row
    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: true,
          queueActiveTab: dbB,
          highlightedDatabases: [dbC],
          openedDatabase: dbA,
          selectedDatabases: [dbA],
        })
      )
    ).toBe(dbB);

    // When modal is closed, ignore queueActiveTab and use last highlighted
    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: false,
          queueActiveTab: dbB,
          highlightedDatabases: [dbA, dbC],
          openedDatabase: dbB,
          selectedDatabases: [dbB],
        })
      )
    ).toBe(dbC);

    // When modal is closed and nothing is highlighted or hovered, return null to trigger Create Collection
    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: false,
          openedDatabase: dbB,
          selectedDatabases: [dbC],
        })
      )
    ).toBeNull();

    // When modal is open, falls back to openedDatabase
    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: true,
          openedDatabase: dbB,
          selectedDatabases: [dbC],
        })
      )
    ).toBe(dbB);

    // When modal is open, falls back to first selected database
    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: true,
          selectedDatabases: [dbC, dbB],
        })
      )
    ).toBe(dbC);

    // When modal is open, falls back to first ready database
    expect(resolveQueueDropTarget(makeState({ queueModalOpen: true }))).toBe(dbA);
  });

  it("ignores non-ready databases and returns null when none are ready", () => {
    const legacy = makeDb("C:\\dbs\\legacy.scoutdb", "needs_upgrade");
    const ready = makeDb("C:\\dbs\\ready.scoutdb", "ready");
    const newer = makeDb("C:\\dbs\\newer.scoutdb", "unsupported_newer");

    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: true,
          databases: [legacy, ready, newer],
          highlightedDatabases: [legacy.path],
          openedDatabase: newer.path,
        }),
        legacy.path
      )
    ).toBe(ready.path);

    expect(
      resolveQueueDropTarget(
        makeState({
          queueModalOpen: true,
          databases: [legacy, newer],
        })
      )
    ).toBeNull();
  });
});

describe("isScoutDatabasePath", () => {
  it("accepts all supported database extensions case-insensitively", () => {
    expect(isScoutDatabasePath("C:\\dbs\\show.scoutdb")).toBe(true);
    expect(isScoutDatabasePath("/tmp/show.DB")).toBe(true);
    expect(isScoutDatabasePath("D:\\archive\\show.scdb")).toBe(true);
    expect(isScoutDatabasePath("D:\\archive\\show.sqlite")).toBe(true);
    expect(isScoutDatabasePath("D:\\archive\\show.SQLITE3")).toBe(true);
  });

  it("rejects dotfiles, folders, videos, images, and trailing dots", () => {
    expect(isScoutDatabasePath("C:\\dbs\\.scoutdb")).toBe(false);
    expect(isScoutDatabasePath("C:\\dbs\\show.")).toBe(false);
    expect(isScoutDatabasePath("C:\\dbs\\folder")).toBe(false);
    expect(isScoutDatabasePath("C:\\anime\\ep01.mkv")).toBe(false);
    expect(isScoutDatabasePath("C:\\anime\\frame.png")).toBe(false);
  });
});

describe("partitionDroppedScoutPaths", () => {
  it("partitions database files from other paths while preserving order", () => {
    expect(
      partitionDroppedScoutPaths(["C:\\dbs\\a.scoutdb", "/shows/b.sqlite3"])
    ).toEqual({
      dbPaths: ["C:\\dbs\\a.scoutdb", "/shows/b.sqlite3"],
      otherPaths: [],
    });

    expect(
      partitionDroppedScoutPaths([
        "C:\\anime\\ep01.mkv",
        "C:\\dbs\\a.scoutdb",
        "C:\\anime\\Season 1",
        "D:\\b.db",
      ])
    ).toEqual({
      dbPaths: ["C:\\dbs\\a.scoutdb", "D:\\b.db"],
      otherPaths: ["C:\\anime\\ep01.mkv", "C:\\anime\\Season 1"],
    });

    expect(
      partitionDroppedScoutPaths(["C:\\anime\\ep01.mkv", "C:\\anime\\ep02.mp4"])
    ).toEqual({
      dbPaths: [],
      otherPaths: ["C:\\anime\\ep01.mkv", "C:\\anime\\ep02.mp4"],
    });
  });
});

describe("suggestCollectionNameFromPaths", () => {
  it("suggests folder basename when a single folder is dropped", () => {
    expect(suggestCollectionNameFromPaths(["C:\\Anime\\Sonny Boy S01 1080p"])).toBe(
      "Sonny Boy S01 1080p"
    );
    expect(suggestCollectionNameFromPaths(["/shows/Frieren/"])).toBe("Frieren");
    expect(suggestCollectionNameFromPaths(["C:\\Anime\\Show.v2"])).toBe("Show.v2");
  });

  it("returns empty string for video files, database files, multiple drops, drive roots, or non-media files", () => {
    expect(suggestCollectionNameFromPaths(["C:\\Anime\\ep01.mkv"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\dbs\\show.scoutdb"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\dbs\\show.db"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\dbs\\show.scdb"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\dbs\\show.sqlite"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\dbs\\show.sqlite3"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\Anime\\a", "C:\\Anime\\b"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\"])).toBe("");
    expect(suggestCollectionNameFromPaths(["C:\\Anime\\frame.png"])).toBe("");
    expect(suggestCollectionNameFromPaths([])).toBe("");
  });
});

describe("formatEnqueueOutcome", () => {
  it("formats all enqueue outcome combinations cleanly", () => {
    expect(formatEnqueueOutcome(null)).toBe("");
    expect(formatEnqueueOutcome(makeResult({ added: 3 }))).toBe("");
    expect(formatEnqueueOutcome(makeResult({ added: 2, skippedDuplicates: 1 }))).toBe(
      "Added 2 · 1 already present"
    );
    expect(formatEnqueueOutcome(makeResult({ added: 2, skippedAlreadyIndexed: 1, skippedDuplicates: 2 }))).toBe(
      "Added 2 · 3 already present"
    );
    expect(formatEnqueueOutcome(makeResult({ added: 2, skippedUnsupported: 1 }))).toBe(
      "Added 2 · skipped 1 unsupported"
    );
    expect(
      formatEnqueueOutcome(makeResult({ added: 1, reindexed: 1 }))
    ).toBe("Queued 1 for re-index");
    expect(
      formatEnqueueOutcome(makeResult({ added: 2, reindexed: 2, skippedDuplicates: 1 }))
    ).toBe("Queued 2 for re-index · 1 already present");
    expect(formatEnqueueOutcome(makeResult({ skippedAlreadyIndexed: 1 }))).toBe(
      "Already in collection"
    );
    expect(formatEnqueueOutcome(makeResult({ skippedAlreadyIndexed: 4 }))).toBe(
      "4 already in collection"
    );
    expect(formatEnqueueOutcome(makeResult({ skippedDuplicates: 1 }))).toBe("Already in queue");
    expect(formatEnqueueOutcome(makeResult({ skippedDuplicates: 3 }))).toBe("3 already in queue");
    expect(formatEnqueueOutcome(makeResult({ skippedAlreadyIndexed: 1, skippedDuplicates: 1 }))).toBe(
      "Already in queue or collection"
    );
    expect(formatEnqueueOutcome(makeResult({ skippedUnsupported: 1 }))).toBe(
      "Skipped 1 unsupported file"
    );
    expect(formatEnqueueOutcome(makeResult({ skippedUnsupported: 2 }))).toBe(
      "Skipped 2 unsupported files"
    );
    expect(formatEnqueueOutcome(makeResult({}))).toBe("No supported videos found");
  });
});
