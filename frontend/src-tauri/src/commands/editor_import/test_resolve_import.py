import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import resolve_import as ri  # noqa: E402


class FakeTimelineItem:
    def __init__(self, name, entry=None):
        self.name = name
        self.entry = entry
        self.markers_cleared = False

    def GetName(self):
        return self.name

    def DeleteMarkersByColor(self, color):
        if color == "All":
            self.markers_cleared = True
        return True


class FakeMediaPoolItem:
    def __init__(
        self,
        file_path,
        fps="23.976",
        frames=34525,
        start_tc="00:00:00:00",
        start=0,
        clip_type="Video + Audio",
    ):
        self.file_path = file_path
        self.name = os.path.basename(file_path)
        self.props = {
            "File Path": file_path,
            "FPS": str(fps),
            "Frames": str(frames),
            "Start TC": start_tc,
            "Start": str(start),
            "End": str(int(start) + int(frames) - 1),
            "Type": clip_type,
        }
        self.markers_cleared = False

    def GetName(self):
        return self.name

    def GetClipProperty(self, key=None):
        if key is None:
            return dict(self.props)
        return self.props.get(key, "")

    def DeleteMarkersByColor(self, color):
        if color == "All":
            self.markers_cleared = True
        return True


class FakeFolder:
    def __init__(self, clips=None, subfolders=None):
        self.clips = list(clips or [])
        self.subfolders = list(subfolders or [])

    def GetClipList(self):
        return list(self.clips)

    def GetSubFolderList(self):
        return list(self.subfolders)


class FakeTimeline:
    def __init__(self, name="Main Edit", fps="23.976", compound_mode="ok"):
        self.name = name
        self.fps = str(fps)
        self.compound_mode = compound_mode
        self.compound_calls = []

    def GetName(self):
        return self.name

    def GetSetting(self, key):
        if key == "timelineFrameRate":
            return self.fps
        return ""

    def CreateCompoundClip(self, items, clip_info=None):
        self.compound_calls.append((list(items), clip_info))
        if self.compound_mode == "fail":
            return None
        if self.compound_mode == "raise":
            raise RuntimeError("unsupported")
        if self.compound_mode == "no_info_only":
            if clip_info is not None:
                return None
            return FakeTimelineItem("Compound Clip 1")
        compound_name = (clip_info or {}).get("name") or "Compound Clip 1"
        return FakeTimelineItem(compound_name)


class FakeMediaStorage:
    def __init__(self, media_pool, enabled=False):
        self.media_pool = media_pool
        self.enabled = enabled
        self.calls = []

    def AddItemListToMediaPool(self, paths):
        self.calls.append(list(paths))
        if not self.enabled:
            return []
        return self.media_pool._add_paths(paths)


class FakeMediaPool:
    def __init__(
        self,
        existing_clips=None,
        clip_metadata=None,
        import_mode="ok",
        timeline=None,
        fail_import_paths=None,
        drop_append_indices=None,
    ):
        self.root = FakeFolder(clips=existing_clips)
        self.clip_metadata = clip_metadata or {}
        self.import_mode = import_mode
        self.fail_import_paths = set(fail_import_paths or [])
        self.drop_append_indices = set(drop_append_indices or [])
        self.import_calls = []
        self.append_calls = []
        self.created_timelines = []
        self._timeline = timeline

    def _add_paths(self, paths):
        created = []
        for p in paths:
            if p in self.fail_import_paths:
                continue
            meta = self.clip_metadata.get(p, {})
            item = FakeMediaPoolItem(
                p,
                fps=meta.get("fps", "23.976"),
                frames=meta.get("frames", 34525),
                start_tc=meta.get("start_tc", "00:00:00:00"),
                start=meta.get("start", 0),
                clip_type=meta.get("type", "Video + Audio"),
            )
            self.root.clips.append(item)
            created.append(item)
        return created

    def GetRootFolder(self):
        return self.root

    def ImportMedia(self, arg):
        self.import_calls.append(arg)
        if self.import_mode == "fail_import_media":
            return []
        paths = [x["FilePath"] if isinstance(x, dict) else x for x in arg]
        if any(p in self.fail_import_paths for p in paths) and len(paths) > 1:
            return []
        return self._add_paths(paths)

    def CreateEmptyTimeline(self, name):
        tl = FakeTimeline(name=name)
        self.created_timelines.append(tl)
        self._timeline = tl
        return tl

    def AppendToTimeline(self, entries):
        self.append_calls.append(list(entries))
        out = []
        for idx, entry in enumerate(entries):
            if idx in self.drop_append_indices:
                continue
            if isinstance(entry, dict):
                mpi = entry["mediaPoolItem"]
                out.append(FakeTimelineItem(f"{mpi.GetName()}_{idx}", entry=entry))
            else:
                out.append(FakeTimelineItem(f"{entry.GetName()}_{idx}", entry=entry))
        return out


class FakeProject:
    def __init__(self, media_pool, timeline=None, timelines=None):
        self.media_pool = media_pool
        self.current_timeline = timeline
        self.timelines = list(timelines or ([timeline] if timeline else []))
        self.settings = {}

    def GetMediaPool(self):
        return self.media_pool

    def GetCurrentTimeline(self):
        return self.current_timeline

    def SetCurrentTimeline(self, tl):
        self.current_timeline = tl
        return True

    def GetTimelineCount(self):
        return len(self.timelines)

    def GetTimelineByIndex(self, idx):
        return self.timelines[idx - 1]

    def SetSetting(self, key, val):
        self.settings[key] = val
        return True

    def GetSetting(self, key):
        return self.settings.get(key, "")


class FakeProjectManager:
    def __init__(self, project):
        self.project = project

    def GetCurrentProject(self):
        return self.project

    def CreateProject(self, _name):
        return self.project


class FakeResolve:
    def __init__(self, project, version=(20, 0, 0, 0, ""), media_storage=None):
        self.pm = FakeProjectManager(project)
        self.version = version
        self.media_storage = media_storage

    def GetProjectManager(self):
        return self.pm

    def GetVersion(self):
        return list(self.version)

    def GetMediaStorage(self):
        return self.media_storage


class ResolveImportUnitTests(unittest.TestCase):
    def test_parse_fps_handles_ntsc_rationals_and_variants(self):
        self.assertAlmostEqual(ri.parse_fps("23.976"), 24000.0 / 1001.0, places=9)
        self.assertAlmostEqual(ri.parse_fps("29.97"), 30000.0 / 1001.0, places=9)
        self.assertAlmostEqual(ri.parse_fps("59.94 fps"), 60000.0 / 1001.0, places=9)
        self.assertAlmostEqual(ri.parse_fps("24000/1001"), 24000.0 / 1001.0, places=9)
        self.assertAlmostEqual(ri.parse_fps("23,976"), 24000.0 / 1001.0, places=9)
        self.assertEqual(ri.parse_fps(24), 24.0)
        self.assertIsNone(ri.parse_fps(""))
        self.assertIsNone(ri.parse_fps("0"))
        self.assertIsNone(ri.parse_fps(None))

    def test_frame_range_exclusive_vs_inclusive_and_clamping(self):
        fps = ri.parse_fps("23.976")
        # Resolve >= 19.1: exclusive endFrame, adjacent scenes share boundary seamlessly.
        s1 = ri.compute_frame_range(10.0, 15.0, fps, total_frames=34525, exclusive_end=True)
        s2 = ri.compute_frame_range(15.0, 20.0, fps, total_frames=34525, exclusive_end=True)
        self.assertEqual(s1, (240, 360))
        self.assertEqual(s2, (360, 480))

        # Resolve < 19.1: inclusive endFrame (duration = end - start + 1).
        old1 = ri.compute_frame_range(10.0, 15.0, fps, total_frames=34525, exclusive_end=False)
        old2 = ri.compute_frame_range(15.0, 20.0, fps, total_frames=34525, exclusive_end=False)
        self.assertEqual(old1, (240, 359))
        self.assertEqual(old2, (360, 479))

        # Clamps out-of-range tail and guarantees minimum 1-frame duration.
        clamped = ri.compute_frame_range(1439.0, 1450.0, fps, total_frames=34525, exclusive_end=True)
        self.assertEqual(clamped[1], 34525)
        tiny = ri.compute_frame_range(1.0, 1.005, 24.0, total_frames=240, exclusive_end=True)
        self.assertEqual(tiny, (24, 25))
        tiny_old = ri.compute_frame_range(1.0, 1.005, 24.0, total_frames=240, exclusive_end=False)
        self.assertEqual(tiny_old, (24, 24))

    def test_multi_scene_dedup_reuses_media_pool_item_and_ignores_nonzero_start_tc(self):
        ep_path = os.path.abspath("/videos/ep01.mkv")
        existing = FakeMediaPoolItem(
            ep_path, fps="23.976", frames=34525, start_tc="01:00:00:00", start=86400
        )
        timeline = FakeTimeline(name="AMV Timeline", fps="23.976")
        mp = FakeMediaPool(existing_clips=[existing], timeline=timeline)
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(20, 1, 0, 0, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [
                    {"path": ep_path, "startSec": 10.0, "endSec": 15.0},
                    {"path": ep_path, "startSec": 45.0, "endSec": 50.0},
                    {"path": ep_path, "startSec": 120.0, "endSec": 124.0},
                ],
                "appendToTimeline": True,
                "compoundClip": False,
            },
            check_exists=False,
        )

        # Already in Media Pool -> ImportMedia must not be called and existing markers stay untouched.
        self.assertEqual(mp.import_calls, [])
        self.assertFalse(existing.markers_cleared)
        self.assertEqual(res["placedCount"], 3)
        self.assertEqual(res["timelineName"], "AMV Timeline")
        self.assertFalse(res["compoundCreated"])

        # All 3 entries reference the same MediaPoolItem with 0-based source frames (NOT +86400!).
        self.assertEqual(len(mp.append_calls), 1)
        sent = mp.append_calls[0]
        self.assertEqual(len(sent), 3)
        self.assertTrue(all(e["mediaPoolItem"] is existing for e in sent))
        self.assertEqual((sent[0]["startFrame"], sent[0]["endFrame"]), (240, 360))
        self.assertEqual((sent[1]["startFrame"], sent[1]["endFrame"]), (1079, 1199))
        self.assertEqual((sent[2]["startFrame"], sent[2]["endFrame"]), (2877, 2973))

    def test_imports_unique_source_once_for_many_scenes_and_creates_compound_clip(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        ep2 = os.path.abspath("/videos/ep02.mkv")
        timeline = FakeTimeline(name="Edit 1", fps="29.97")
        mp = FakeMediaPool(
            clip_metadata={
                ep1: {"fps": "29.97", "frames": 43157},
                ep2: {"fps": "24", "frames": 34560},
            },
            timeline=timeline,
        )
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(19, 1, 3, 7, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [
                    {"path": ep1, "startSec": 0.0, "endSec": 2.0},
                    {"path": ep1, "startSec": 10.0, "endSec": 12.5},
                    {"path": ep2, "startSec": 5.0, "endSec": 8.0},
                ],
                "appendToTimeline": True,
                "compoundClip": True,
                "compoundClipName": "Fight Sequence",
            },
            check_exists=False,
        )

        # Only 2 unique files imported for 3 timeline clips.
        self.assertEqual(mp.import_calls, [[ep1, ep2]])
        self.assertEqual(res["placedCount"], 3)
        self.assertTrue(res["compoundCreated"])
        self.assertEqual(res["compoundName"], "Fight Sequence")
        self.assertIsNone(res["warning"])
        self.assertEqual(len(timeline.compound_calls), 1)
        comp_items, comp_info = timeline.compound_calls[0]
        self.assertEqual(len(comp_items), 3)
        # Markers on appended items must be cleared before compounding.
        self.assertTrue(all(it.markers_cleared for it in comp_items))
        self.assertEqual(comp_info, {"name": "Fight Sequence"})

        sent = mp.append_calls[0]
        self.assertEqual((sent[0]["startFrame"], sent[0]["endFrame"]), (0, 60))
        self.assertEqual((sent[1]["startFrame"], sent[1]["endFrame"]), (300, 375))
        self.assertEqual((sent[2]["startFrame"], sent[2]["endFrame"]), (120, 192))

    def test_compound_clip_fallback_when_resolve_returns_none_keeps_timeline_clips(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        timeline = FakeTimeline(name="Edit 1", fps="24", compound_mode="fail")
        mp = FakeMediaPool(clip_metadata={ep1: {"fps": "24", "frames": 2400}}, timeline=timeline)
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(20, 0, 0, 0, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [{"path": ep1, "startSec": 1.0, "endSec": 3.0}],
                "appendToTimeline": True,
                "compoundClip": True,
                "compoundClipName": "Block A",
            },
            check_exists=False,
        )

        self.assertEqual(res["placedCount"], 1)
        self.assertFalse(res["compoundCreated"])
        self.assertIsNone(res["compoundName"])
        self.assertIsNotNone(res["warning"])
        # Tried with clipInfo first, then retried without clipInfo.
        self.assertEqual(len(timeline.compound_calls), 2)
        self.assertEqual(timeline.compound_calls[0][1], {"name": "Block A"})
        self.assertIsNone(timeline.compound_calls[1][1])

    def test_compound_clip_retries_without_clip_info_when_dict_arg_rejected(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        timeline = FakeTimeline(name="Edit 1", fps="24", compound_mode="no_info_only")
        mp = FakeMediaPool(clip_metadata={ep1: {"fps": "24", "frames": 2400}}, timeline=timeline)
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(20, 0, 0, 0, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [{"path": ep1, "startSec": 1.0, "endSec": 3.0}],
                "appendToTimeline": True,
                "compoundClip": True,
                "compoundClipName": "Block A",
            },
            check_exists=False,
        )

        self.assertTrue(res["compoundCreated"])
        self.assertEqual(res["compoundName"], "Compound Clip 1")
        self.assertIsNone(res["warning"])

    def test_media_storage_fallback_and_legacy_whole_clip_append(self):
        ep1 = os.path.abspath("/videos/exported_0001.mp4")
        mp = FakeMediaPool(
            clip_metadata={ep1: {"fps": "24", "frames": 120}},
            import_mode="fail_import_media",
        )
        storage = FakeMediaStorage(mp, enabled=True)
        project = FakeProject(mp, timeline=None)
        resolve = FakeResolve(project, version=(18, 6, 6, 0, ""), media_storage=storage)

        res = ri.run_import(
            resolve,
            {
                "clips": [{"path": ep1}],
                "appendToTimeline": True,
                "compoundClip": False,
            },
            check_exists=False,
        )

        self.assertEqual(storage.calls, [[ep1]])
        self.assertTrue(res["timelineCreated"])
        self.assertEqual(res["placedCount"], 1)
        # Whole-clip append passes bare MediaPoolItem (not subrange dict).
        self.assertIsInstance(mp.append_calls[0][0], FakeMediaPoolItem)

    def test_dedup_skips_subclips_and_prefers_largest_frames_source_clip(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        ep2 = os.path.abspath("/videos/ep02.mkv")
        subclip_ep1 = FakeMediaPoolItem(ep1, fps="24", frames=120, clip_type="SubClip")
        short_ep1 = FakeMediaPoolItem(ep1, fps="24", frames=1000, clip_type="Video + Audio")
        full_ep1 = FakeMediaPoolItem(ep1, fps="24", frames=34560, clip_type="Video + Audio")
        only_subclip_ep2 = FakeMediaPoolItem(ep2, fps="24", frames=90, clip_type="SubClip")

        timeline = FakeTimeline(name="Edit 1", fps="24")
        mp = FakeMediaPool(
            existing_clips=[subclip_ep1, short_ep1, full_ep1, only_subclip_ep2],
            clip_metadata={ep2: {"fps": "24", "frames": 30000}},
            timeline=timeline,
        )
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(20, 0, 0, 0, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [
                    {"path": ep1, "startSec": 500.0, "endSec": 505.0},
                    {"path": ep2, "startSec": 100.0, "endSec": 104.0},
                ],
                "appendToTimeline": True,
                "compoundClip": False,
            },
            check_exists=False,
        )

        # ep1 reused full_ep1 (not subclip_ep1 or short_ep1); ep2 was imported fresh because only a SubClip existed.
        self.assertEqual(mp.import_calls, [[ep2]])
        self.assertEqual(res["placedCount"], 2)
        sent = mp.append_calls[0]
        self.assertIs(sent[0]["mediaPoolItem"], full_ep1)
        self.assertEqual((sent[0]["startFrame"], sent[0]["endFrame"]), (12000, 12120))
        self.assertIsNot(sent[1]["mediaPoolItem"], only_subclip_ep2)
        self.assertEqual((sent[1]["startFrame"], sent[1]["endFrame"]), (2400, 2496))

    def test_partial_import_and_partial_append_set_warnings(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        ep2 = os.path.abspath("/videos/ep02_bad.mkv")
        timeline = FakeTimeline(name="Edit 1", fps="24")
        mp = FakeMediaPool(
            clip_metadata={ep1: {"fps": "24", "frames": 2400}},
            fail_import_paths={ep2},
            timeline=timeline,
        )
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(20, 0, 0, 0, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [
                    {"path": ep1, "startSec": 1.0, "endSec": 3.0},
                    {"path": ep2, "startSec": 1.0, "endSec": 3.0},
                ],
                "appendToTimeline": True,
                "compoundClip": False,
            },
            check_exists=False,
        )
        self.assertEqual(res["placedCount"], 1)
        self.assertEqual(res["requestedCount"], 2)
        self.assertIsNotNone(res["warning"])
        self.assertIn("1 of 2", res["warning"])

        # Partial AppendToTimeline drop + Compound Clip failure combines both warnings.
        timeline2 = FakeTimeline(name="Edit 2", fps="24", compound_mode="fail")
        mp2 = FakeMediaPool(
            clip_metadata={ep1: {"fps": "24", "frames": 2400}},
            drop_append_indices={1},
            timeline=timeline2,
        )
        project2 = FakeProject(mp2, timeline=timeline2)
        resolve2 = FakeResolve(project2, version=(20, 0, 0, 0, ""))
        res2 = ri.run_import(
            resolve2,
            {
                "clips": [
                    {"path": ep1, "startSec": 1.0, "endSec": 2.0},
                    {"path": ep1, "startSec": 3.0, "endSec": 4.0},
                    {"path": ep1, "startSec": 5.0, "endSec": 6.0},
                ],
                "appendToTimeline": True,
                "compoundClip": True,
                "compoundClipName": "Combo",
            },
            check_exists=False,
        )
        self.assertEqual(res2["placedCount"], 2)
        self.assertEqual(res2["requestedCount"], 3)
        self.assertFalse(res2["compoundCreated"])
        self.assertIn("2 of 3", res2["warning"])
        self.assertIn("Compound Clip", res2["warning"])

    def test_index_clip_never_binds_mismatched_extra_path_when_file_path_present(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        ep2 = os.path.abspath("/videos/ep02.mkv")
        clip_ep1 = FakeMediaPoolItem(ep1, fps="24", frames=50000)
        clip_ep2 = FakeMediaPoolItem(ep2, fps="24", frames=10000)
        clip_no_path = FakeMediaPoolItem("", fps="24", frames=2400)

        index = {}
        ri.index_clip(index, clip_ep2)
        # Even though clip_ep1 has more frames, its non-empty File Path differs from ep2.
        ri.index_clip(index, clip_ep1, extra_path=ep2)
        self.assertIs(ri.lookup_clip(index, ep1), clip_ep1)
        self.assertIs(ri.lookup_clip(index, ep2), clip_ep2)

        # When Resolve omits File Path on a 1-file import, extra_path fallback still binds.
        ep3 = os.path.abspath("/videos/ep03.mkv")
        ri.index_clip(index, clip_no_path, extra_path=ep3)
        self.assertIs(ri.lookup_clip(index, ep3), clip_no_path)

    def test_reordered_batch_import_maps_each_clip_to_its_own_episode(self):
        ep1 = os.path.abspath("/videos/ep01.mkv")
        ep2 = os.path.abspath("/videos/ep02.mkv")

        class SortedBatchMediaPool(FakeMediaPool):
            def ImportMedia(self, arg):
                self.import_calls.append(arg)
                paths = [x["FilePath"] if isinstance(x, dict) else x for x in arg]
                created = self._add_paths(paths)
                # Simulate Resolve returning clips sorted by bin/filename ([ep01, ep02])
                # even when requested as [ep02, ep01].
                return sorted(created, key=lambda c: c.file_path)

        timeline = FakeTimeline(name="Edit 1", fps="24")
        mp = SortedBatchMediaPool(
            clip_metadata={
                ep1: {"fps": "24", "frames": 50000},
                ep2: {"fps": "24", "frames": 10000},
            },
            timeline=timeline,
        )
        project = FakeProject(mp, timeline=timeline)
        resolve = FakeResolve(project, version=(20, 0, 0, 0, ""))

        res = ri.run_import(
            resolve,
            {
                "clips": [
                    {"path": ep2, "startSec": 2.0, "endSec": 4.0},
                    {"path": ep1, "startSec": 10.0, "endSec": 12.0},
                ],
                "appendToTimeline": True,
                "compoundClip": False,
            },
            check_exists=False,
        )

        self.assertEqual(mp.import_calls, [[ep2, ep1]])
        self.assertEqual(res["placedCount"], 2)
        sent = mp.append_calls[0]
        self.assertEqual(sent[0]["mediaPoolItem"].file_path, ep2)
        self.assertEqual(sent[1]["mediaPoolItem"].file_path, ep1)
        self.assertIsNot(sent[0]["mediaPoolItem"], sent[1]["mediaPoolItem"])

    def test_partial_batch_import_retries_missing_and_reports_true_failures(self):
        p1 = os.path.abspath("/videos/ep01.mkv")
        p2 = os.path.abspath("/videos/ep02.mkv")

        class PartialBatchMediaPool(FakeMediaPool):
            def ImportMedia(self, arg):
                self.import_calls.append(arg)
                paths = [x["FilePath"] if isinstance(x, dict) else x for x in arg]
                # Batch returns only p1 (drops p2 silently instead of failing the whole batch).
                return self._add_paths(paths)

        # Case 1: p2 fails batch AND per-file retries -> reported in failed & appendToTimeline=False.
        mp = PartialBatchMediaPool(
            clip_metadata={p1: {"fps": "24", "frames": 2400}},
            fail_import_paths={p2},
            timeline=FakeTimeline(name="Edit 1", fps="24"),
        )
        storage = FakeMediaStorage(mp, enabled=False)
        project = FakeProject(mp, timeline=mp._timeline)
        resolve = FakeResolve(project, version=(20, 0, 0, 0, ""), media_storage=storage)

        res = ri.run_import(
            resolve,
            {
                "clips": [{"path": p1}, {"path": p2}],
                "appendToTimeline": False,
            },
            check_exists=False,
        )
        # Retried p2 individually via ImportMedia and MediaStorage after batch returned only [clip1].
        self.assertIn([p2], mp.import_calls)
        self.assertEqual(storage.calls, [[p2]])
        self.assertEqual(res["placedCount"], 1)
        self.assertEqual(res["requestedCount"], 2)
        self.assertIsNotNone(res["warning"])
        self.assertIn("1 of 2", res["warning"])

        # Case 2: p2 is dropped by batch ImportMedia, then succeeds via per-file MediaStorage fallback.
        class BatchOnlyDropsP2MediaPool(FakeMediaPool):
            def ImportMedia(self, arg):
                self.import_calls.append(arg)
                paths = [x["FilePath"] if isinstance(x, dict) else x for x in arg]
                allowed = [p for p in paths if p != p2]
                return self._add_paths(allowed)

        timeline2 = FakeTimeline(name="Edit 2", fps="24")
        mp2 = BatchOnlyDropsP2MediaPool(
            clip_metadata={
                p1: {"fps": "24", "frames": 2400},
                p2: {"fps": "24", "frames": 3600},
            },
            timeline=timeline2,
        )
        storage2 = FakeMediaStorage(mp2, enabled=True)
        project2 = FakeProject(mp2, timeline=timeline2)
        resolve2 = FakeResolve(project2, version=(20, 0, 0, 0, ""), media_storage=storage2)

        res2 = ri.run_import(
            resolve2,
            {
                "clips": [
                    {"path": p1, "startSec": 1.0, "endSec": 2.0},
                    {"path": p2, "startSec": 3.0, "endSec": 5.0},
                ],
                "appendToTimeline": True,
                "compoundClip": False,
            },
            check_exists=False,
        )
        self.assertEqual(storage2.calls, [[p2]])
        self.assertEqual(res2["placedCount"], 2)
        self.assertEqual(res2["requestedCount"], 2)
        self.assertIsNone(res2["warning"])
        sent2 = mp2.append_calls[0]
        self.assertEqual(sent2[0]["mediaPoolItem"].file_path, p1)
        self.assertEqual(sent2[1]["mediaPoolItem"].file_path, p2)


if __name__ == "__main__":
    unittest.main()
