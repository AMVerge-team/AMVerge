# AMVerge -> DaVinci Resolve import & direct timeline insertion bridge.
#
# Config is injected by davinci_resolve.rs via __AMVERGE_CONFIG_JSON__ (with
# single quotes escaped as \u0027 so the raw triple-quoted literal cannot break).
#
# External scripting only answers on DaVinci Resolve Studio, with
# Preferences > System > General > External scripting using = Local.

import json
import math
import os
import re
import sys

CONFIG_JSON = r'''__AMVERGE_CONFIG_JSON__'''
TIMELINE_BASE_NAME = "AMVerge Import"
DEFAULT_COMPOUND_NAME = "AMVerge Clips"
RESULT_PREFIX = "AMVERGE_RESULT:"
ERROR_PREFIX = "AMVERGE_RESOLVE_ERROR:"

# Resolve reports standard NTSC frame rates rounded to 2-3 decimals (e.g. "23.976").
# Snapping back to the exact 1000/1001 rationals avoids drift across long episodes/movies.
STANDARD_NTSC_RATES = (
    (23.976, 24000.0 / 1001.0),
    (29.97, 30000.0 / 1001.0),
    (47.952, 48000.0 / 1001.0),
    (59.94, 60000.0 / 1001.0),
    (119.88, 120000.0 / 1001.0),
)


def prepare_dll_search_path():
    """fusionscript.dll pulls other DLLs from Resolve's install folder. Since
    Python 3.8 PATH no longer covers the dependencies of an extension loaded by
    absolute path, so the folder has to be registered explicitly -- without it
    the import dies with "initialization of fusionscript failed without raising
    an exception"."""
    if not hasattr(os, "add_dll_directory"):
        return
    lib = os.environ.get(
        "RESOLVE_SCRIPT_LIB",
        r"C:\Program Files\Blackmagic Design\DaVinci Resolve\fusionscript.dll",
    )
    folder = os.path.dirname(lib)
    if folder and os.path.isdir(folder):
        try:
            os.add_dll_directory(folder)
        except Exception:
            pass


def ensure_resolve_module():
    prepare_dll_search_path()
    try:
        import DaVinciResolveScript as dvr_script
        return dvr_script
    except Exception:
        pass

    candidates = []
    api_dir = os.environ.get("RESOLVE_SCRIPT_API")
    if api_dir:
        candidates.append(os.path.join(api_dir, "Modules"))
    if os.name == "nt":
        program_data = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
        candidates.append(os.path.join(
            program_data, "Blackmagic Design", "DaVinci Resolve",
            "Support", "Developer", "Scripting", "Modules",
        ))
    elif sys.platform == "darwin":
        candidates.append(
            "/Library/Application Support/Blackmagic Design/DaVinci Resolve"
            "/Developer/Scripting/Modules"
        )
    else:
        candidates.append("/opt/resolve/Developer/Scripting/Modules")

    for path in candidates:
        if os.path.isdir(path) and path not in sys.path:
            sys.path.append(path)

    import DaVinciResolveScript as dvr_script
    return dvr_script


def norm(p):
    return os.path.normcase(os.path.normpath(str(p or ""))).replace("\\", "/")


def path_keys(p):
    """Normalized keys for both the given path and its realpath (handles macOS /var -> /private/var and symlinks)."""
    raw = str(p or "").strip()
    if not raw:
        return []
    keys = [norm(raw)]
    try:
        real = norm(os.path.realpath(raw))
        if real and real not in keys:
            keys.append(real)
    except Exception:
        pass
    return keys


def iter_clips(folder):
    if not folder:
        return
    for clip in (folder.GetClipList() or []):
        yield clip
    for sub in (folder.GetSubFolderList() or []):
        for clip in iter_clips(sub):
            yield clip


NON_SOURCE_CLIP_TYPES = (
    "subclip",
    "timeline",
    "compound",
    "multicam",
    "fusion",
    "generator",
    "title",
    "subtitle",
)


def is_source_media_clip(clip):
    """True for full source media items; rejects SubClips/Timelines/Compounds
    that share a File Path with the original media but cover a trimmed range."""
    try:
        clip_type = clip.GetClipProperty("Type")
    except Exception:
        clip_type = ""
    text = str(clip_type or "").strip().lower()
    if not text:
        return True
    return not any(kind in text for kind in NON_SOURCE_CLIP_TYPES)


def clip_file_path(clip):
    try:
        props = clip.GetClipProperty() or {}
        if isinstance(props, dict):
            return props.get("File Path") or props.get("FilePath") or ""
    except Exception:
        pass
    try:
        return clip.GetClipProperty("File Path") or ""
    except Exception:
        return ""


def index_clip(index, clip, extra_path=None):
    if not clip or not is_source_media_clip(clip):
        return
    new_frames = clip_total_frames(clip) or 0
    actual_path = clip_file_path(clip)
    actual_keys = path_keys(actual_path)
    paths_to_index = [actual_path]
    if extra_path:
        extra_keys = path_keys(extra_path)
        # Never bind extra_path when Resolve already reports a different File Path.
        if not actual_keys or any(k in actual_keys for k in extra_keys):
            paths_to_index.append(extra_path)
    for p in paths_to_index:
        for key in path_keys(p):
            if not key:
                continue
            existing = index.get(key)
            if existing is None or new_frames > (clip_total_frames(existing) or 0):
                index[key] = clip


def clips_by_path(media_pool):
    """Media Pool clips indexed by normalized file path (and realpath), so an
    already-imported source clip is reused instead of duplicated."""
    index = {}
    try:
        root = media_pool.GetRootFolder()
    except Exception:
        return index
    for clip in iter_clips(root):
        index_clip(index, clip)
    return index


def lookup_clip(known, path):
    for key in path_keys(path):
        if key in known:
            return known[key]
    return None


def _as_list(value):
    if not value:
        return []
    return list(value) if isinstance(value, (list, tuple)) else [value]


def _try_media_storage_import(resolve, paths):
    try:
        storage = resolve.GetMediaStorage() if resolve else None
    except Exception:
        storage = None
    if not storage:
        return []
    try:
        return _as_list(storage.AddItemListToMediaPool(paths))
    except Exception:
        return []


def _import_single_path(resolve, media_pool, path):
    one = _as_list(media_pool.ImportMedia([path]))
    if not one:
        one = _try_media_storage_import(resolve, [path])
    if not one:
        one = _as_list(media_pool.ImportMedia([{"FilePath": path}]))
    return one


def import_media(resolve, media_pool, paths):
    """Import paths into the Media Pool via ImportMedia (with MediaStorage and
    clip-info fallbacks, then per-file retry for any requested paths still
    missing from the Media Pool so one bad file cannot sink a batch and
    reordered batch returns never mis-map paths). Returns (imported_pairs,
    failed_paths)."""
    if not paths:
        return [], []

    if len(paths) == 1:
        p = paths[0]
        one = _import_single_path(resolve, media_pool, p)
        if not one:
            return [], [p]
        known = {}
        if len(one) == 1:
            pairs = [(p, one[0])]
            index_clip(known, one[0], extra_path=p)
        else:
            pairs = [(None, clip) for clip in one]
            for clip in one:
                index_clip(known, clip)
        if lookup_clip(known, p) is None:
            return pairs, [p]
        return pairs, []

    imported = _as_list(media_pool.ImportMedia(paths))
    if not imported:
        imported = _try_media_storage_import(resolve, paths)
    if not imported:
        imported = _as_list(media_pool.ImportMedia([{"FilePath": p} for p in paths]))

    # Never zip multi-path batch results positionally: Resolve may return clips
    # in bin/filename order rather than input order.
    pairs = [(None, clip) for clip in imported]

    known = clips_by_path(media_pool)
    for clip in imported:
        index_clip(known, clip)

    missing = [p for p in paths if lookup_clip(known, p) is None]
    if not missing:
        return pairs, []

    failed = []
    for p in missing:
        one = _import_single_path(resolve, media_pool, p)
        if not one:
            failed.append(p)
            continue
        if len(one) == 1:
            pairs.append((p, one[0]))
            index_clip(known, one[0], extra_path=p)
        else:
            for clip in one:
                pairs.append((None, clip))
                index_clip(known, clip)
        if lookup_clip(known, p) is None:
            failed.append(p)
    return pairs, failed


def timeline_names(project):
    names = set()
    try:
        count = int(project.GetTimelineCount() or 0)
    except Exception:
        return names
    for i in range(1, count + 1):
        try:
            tl = project.GetTimelineByIndex(i)
            if tl:
                names.add(tl.GetName())
        except Exception:
            pass
    return names


def unique_timeline_name(project, base):
    """Resolve refuses duplicate timeline names, so the free name is picked
    BEFORE creating rather than by retrying blind."""
    taken = timeline_names(project)
    if base not in taken:
        return base
    for i in range(2, 1000):
        candidate = "%s (%d)" % (base, i)
        if candidate not in taken:
            return candidate
    return "%s (%d)" % (base, len(taken) + 2)


def parse_fps(raw):
    """Parse Resolve FPS property strings/numbers into an exact float frame rate."""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
    else:
        text = str(raw).strip().replace(",", ".")
        if not text:
            return None
        frac = re.match(r"^(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)$", text)
        if frac:
            num, den = float(frac.group(1)), float(frac.group(2))
            if den <= 0:
                return None
            val = num / den
        else:
            match = re.search(r"(\d+(?:\.\d+)?)", text)
            if not match:
                return None
            val = float(match.group(1))
    if not math.isfinite(val) or val <= 0:
        return None
    for display_rate, exact_rate in STANDARD_NTSC_RATES:
        if abs(val - display_rate) <= 0.002:
            return exact_rate
    return val


def parse_positive_int(raw):
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = int(float(str(raw).strip()))
    except Exception:
        return None
    return val if val > 0 else None


def clip_fps(item):
    try:
        return item.GetClipProperty("FPS")
    except Exception:
        return None


def clip_total_frames(item):
    try:
        return parse_positive_int(item.GetClipProperty("Frames"))
    except Exception:
        return None


def resolve_clip_fps(item, timeline, project):
    """Resolve a clip's frame rate from its MediaPoolItem, falling back to the
    timeline or project frame rate when metadata is absent."""
    for candidate in (clip_fps(item),):
        fps = parse_fps(candidate)
        if fps is not None:
            return fps
    for owner in (timeline, project):
        if not owner:
            continue
        try:
            fps = parse_fps(owner.GetSetting("timelineFrameRate"))
            if fps is not None:
                return fps
        except Exception:
            pass
    return None


def parse_resolve_version(resolve):
    """Return (major, minor) from Resolve.GetVersion(), or None if unavailable."""
    try:
        raw = resolve.GetVersion() if resolve else None
    except Exception:
        raw = None
    if isinstance(raw, (list, tuple)) and len(raw) >= 2:
        try:
            return (int(raw[0]), int(raw[1]))
        except Exception:
            return None
    if isinstance(raw, str):
        parts = re.findall(r"\d+", raw)
        if len(parts) >= 2:
            return (int(parts[0]), int(parts[1]))
    return None


def uses_exclusive_end_frame(resolve):
    """DaVinci Resolve 19.1+ treats AppendToTimeline clipInfo endFrame as an
    exclusive half-open bound (duration = endFrame - startFrame); versions below
    19.1 treated endFrame as inclusive (duration = endFrame - startFrame + 1)."""
    ver = parse_resolve_version(resolve)
    if ver is None:
        return True
    return ver >= (19, 1)


def compute_frame_range(start_sec, end_sec, fps, total_frames=None, exclusive_end=True):
    """Convert [start_sec, end_sec] into Resolve AppendToTimeline (startFrame, endFrame).

    AppendToTimeline source frame indices are 0-based offsets from the first frame
    of the media file (independent of Start TC such as 01:00:00:00) and are
    expressed in the source clip's own FPS.
    """
    if start_sec is None and end_sec is None:
        return None
    if fps is None or not math.isfinite(fps) or fps <= 0:
        raise RuntimeError("Could not determine source frame rate for timeline placement.")

    raw_start = 0 if start_sec is None else max(0, int(round(float(start_sec) * fps)))
    if end_sec is not None:
        raw_end_excl = int(round(float(end_sec) * fps))
    elif total_frames is not None and total_frames > 0:
        raw_end_excl = total_frames
    else:
        return None

    if total_frames is not None and total_frames > 0:
        start_frame = min(raw_start, max(0, total_frames - 1))
        end_excl = min(total_frames, max(start_frame + 1, raw_end_excl))
    else:
        start_frame = raw_start
        end_excl = max(start_frame + 1, raw_end_excl)

    end_frame = end_excl if exclusive_end else max(start_frame, end_excl - 1)
    return (start_frame, end_frame)


def ensure_timeline(project, media_pool, first_item):
    """Current timeline if there is one, otherwise a fresh timeline created at
    the clip's own frame rate -- setting timelineFrameRate BEFORE creation is
    what stops Resolve from reconforming the clips and drifting."""
    try:
        tl = project.GetCurrentTimeline()
    except Exception:
        tl = None
    if tl:
        return tl, False

    fps = clip_fps(first_item)
    if fps:
        try:
            project.SetSetting("timelineFrameRate", str(fps))
        except Exception:
            pass

    name = unique_timeline_name(project, TIMELINE_BASE_NAME)
    tl = media_pool.CreateEmptyTimeline(name)
    if not tl:
        raise RuntimeError("Resolve refused to create the timeline '%s'." % name)
    return tl, True


def append_items(media_pool, entries):
    """AppendToTimeline fails SILENTLY (empty return, no exception) on VFR
    sources, degenerate durations or a frame-rate mismatch, so the per-item
    retry is what tells a total failure from a partial one. Returns the timeline
    items that were created."""
    appended = [it for it in _as_list(media_pool.AppendToTimeline(entries)) if it]
    if appended:
        return appended
    placed = []
    for entry in entries:
        one = [it for it in _as_list(media_pool.AppendToTimeline([entry])) if it]
        if one:
            placed.extend(one)
    return placed


def clear_markers(objects):
    """Chapters embedded in source/exported files come back as markers on the
    imported clips, which is noise on the timeline. Only clips AMVerge itself
    just brought in are cleared, so markers the user placed on their own media
    are left alone."""
    for obj in objects:
        if not obj:
            continue
        try:
            obj.DeleteMarkersByColor("All")
        except Exception:
            pass


def safe_get_name(obj, fallback=""):
    if not obj:
        return fallback
    try:
        name = obj.GetName()
        return str(name) if name else fallback
    except Exception:
        return fallback


def create_compound_clip(timeline, timeline_items, name=None):
    """Wrap placed timeline items into a Compound Clip. Returns the created
    TimelineItem or None if Resolve refuses or does not support it."""
    if not timeline or not timeline_items:
        return None
    fn = getattr(timeline, "CreateCompoundClip", None)
    if not callable(fn):
        return None

    clean_name = str(name or "").strip()
    clip_info = {"name": clean_name} if clean_name else {}
    try:
        compound = fn(timeline_items, clip_info) if clip_info else fn(timeline_items)
        if compound:
            return compound
    except Exception:
        pass
    if clip_info:
        try:
            compound = fn(timeline_items)
            if compound:
                return compound
        except Exception:
            pass
    return None


def build_append_entries(clip_specs, known, timeline, project, exclusive_end):
    entries = []
    source_items = []
    for spec in clip_specs:
        item = lookup_clip(known, spec["path"])
        if not item:
            continue
        source_items.append(item)
        start_sec = spec.get("startSec")
        end_sec = spec.get("endSec")
        if start_sec is None and end_sec is None:
            entries.append(item)
            continue
        fps = resolve_clip_fps(item, timeline, project)
        total_frames = clip_total_frames(item)
        frame_range = compute_frame_range(
            start_sec,
            end_sec,
            fps,
            total_frames=total_frames,
            exclusive_end=exclusive_end,
        )
        if frame_range is None:
            entries.append(item)
        else:
            start_frame, end_frame = frame_range
            entries.append({
                "mediaPoolItem": item,
                "startFrame": start_frame,
                "endFrame": end_frame,
            })
    return entries, source_items


def run_import(resolve, config, check_exists=True):
    """Execute the Media Pool import + optional timeline append + optional
    Compound Clip creation against a Resolve API object. Returns a structured
    result dict."""
    if not resolve:
        raise RuntimeError(
            "Could not connect to DaVinci Resolve. External scripting requires "
            "DaVinci Resolve Studio, running, with Preferences > System > "
            "General > External scripting using set to Local."
        )

    pm = resolve.GetProjectManager()
    project = pm.GetCurrentProject() if pm else None
    if not project:
        project = pm.CreateProject("AMVerge Auto Import") if pm else None
    if not project:
        raise RuntimeError(
            "No Resolve project is open, and AMVerge could not create one automatically."
        )

    media_pool = project.GetMediaPool()
    if not media_pool:
        raise RuntimeError("Could not access Resolve media pool.")

    raw_clips = config.get("clips") or []
    clip_specs = []
    unique_paths = []
    seen_keys = set()
    for raw in raw_clips:
        if isinstance(raw, str):
            spec = {"path": os.path.abspath(raw)}
        else:
            spec = dict(raw)
            spec["path"] = os.path.abspath(spec["path"])
        clip_specs.append(spec)
        keys = path_keys(spec["path"])
        if not any(k in seen_keys for k in keys):
            unique_paths.append(spec["path"])
            seen_keys.update(keys)

    if not clip_specs:
        raise RuntimeError("No clips were provided for DaVinci Resolve.")

    if check_exists:
        missing = [p for p in unique_paths if not os.path.exists(p)]
        if missing:
            raise RuntimeError("Resolve import paths not found: " + "; ".join(missing))

    known = clips_by_path(media_pool)
    to_import = [p for p in unique_paths if lookup_clip(known, p) is None]
    imported_pairs, failed = import_media(resolve, media_pool, to_import)
    if to_import and len(failed) == len(to_import):
        raise RuntimeError(
            "Resolve failed to import media into the current project. Failed paths: "
            + "; ".join(failed)
        )

    append_to_timeline = bool(config.get("appendToTimeline", True))
    if not append_to_timeline:
        imported_count = len(unique_paths) - len(failed)
        warning = None
        if failed:
            warning = (
                "Imported %d of %d clip(s) into the DaVinci Resolve media pool; %d clip(s) could not be imported."
                % (imported_count, len(unique_paths), len(failed))
            )
            msg = "Imported %d of %d clip(s) into the DaVinci Resolve media pool." % (
                imported_count,
                len(unique_paths),
            )
        else:
            msg = "Imported %d clip(s) into the DaVinci Resolve media pool." % imported_count
        return {
            "placedCount": imported_count,
            "requestedCount": len(unique_paths),
            "timelineName": "",
            "timelineCreated": False,
            "compoundCreated": False,
            "compoundName": None,
            "warning": warning,
            "message": msg,
        }

    known = clips_by_path(media_pool)
    for extra_path, clip in imported_pairs:
        index_clip(known, clip, extra_path=extra_path)

    first_item = None
    for spec in clip_specs:
        first_item = lookup_clip(known, spec["path"])
        if first_item:
            break
    if not first_item:
        raise RuntimeError("None of the imported clips could be found back in the media pool.")

    newly_imported = []
    seen_newly = set()
    for p in to_import:
        clip = lookup_clip(known, p)
        if clip and id(clip) not in seen_newly:
            seen_newly.add(id(clip))
            newly_imported.append(clip)
    clear_markers(newly_imported)

    timeline, created = ensure_timeline(project, media_pool, first_item)
    try:
        project.SetCurrentTimeline(timeline)
    except Exception:
        pass

    exclusive_end = uses_exclusive_end_frame(resolve)
    append_entries, source_items = build_append_entries(
        clip_specs, known, timeline, project, exclusive_end
    )
    if not append_entries:
        raise RuntimeError("None of the imported clips could be found back in the media pool.")

    appended = append_items(media_pool, append_entries)
    # Clear markers before CreateCompoundClip, since compounding replaces those timeline items.
    clear_markers(appended)
    placed = len(appended)
    timeline_name = safe_get_name(timeline, TIMELINE_BASE_NAME)

    if not placed:
        sample = []
        for item in source_items[:3]:
            sample.append("%s@%s" % (safe_get_name(item, "clip"), clip_fps(item)))
        raise RuntimeError(
            "Resolve refused to append the clips to '%s' (clips=%d [%s]). Variable "
            "frame rate sources or a frame-rate mismatch are the usual cause."
            % (timeline_name, len(append_entries), ", ".join(sample))
        )

    requested_count = len(clip_specs)
    partial = placed < requested_count
    want_compound = bool(config.get("compoundClip", False))
    compound_created = False
    compound_name = None
    warnings = []

    if partial:
        warnings.append(
            "Added %d of %d clip(s) to '%s'; %d clip(s) could not be placed."
            % (placed, requested_count, timeline_name, requested_count - placed)
        )

    if want_compound:
        requested_name = str(config.get("compoundClipName") or "").strip() or DEFAULT_COMPOUND_NAME
        compound = create_compound_clip(timeline, appended, requested_name)
        if compound:
            compound_created = True
            compound_name = safe_get_name(compound, requested_name)
        else:
            warnings.append(
                "Resolve could not wrap the clips into a Compound Clip."
            )

    warning = " ".join(warnings) if warnings else None

    suffix = " (created)" if created else ""
    count_label = "%d of %d" % (placed, requested_count) if partial else "%d" % placed
    if compound_created:
        msg = "Added %s clip(s) to the DaVinci Resolve timeline '%s'%s as Compound Clip '%s'." % (
            count_label, timeline_name, suffix, compound_name,
        )
    elif want_compound and not compound_created:
        msg = "Added %s clip(s) to the DaVinci Resolve timeline '%s'%s, but Resolve could not create a Compound Clip." % (
            count_label, timeline_name, suffix,
        )
    elif partial:
        msg = "Added %s clip(s) to the DaVinci Resolve timeline '%s'%s." % (
            count_label, timeline_name, suffix,
        )
    else:
        msg = "Sent %d clip(s) to the DaVinci Resolve timeline '%s'%s." % (
            placed, timeline_name, suffix,
        )

    return {
        "placedCount": placed,
        "requestedCount": requested_count,
        "timelineName": timeline_name,
        "timelineCreated": created,
        "compoundCreated": compound_created,
        "compoundName": compound_name,
        "warning": warning,
        "message": msg,
    }


def load_config():
    return json.loads(CONFIG_JSON)


def main():
    config = load_config()
    dvr_script = ensure_resolve_module()
    resolve = dvr_script.scriptapp("Resolve")
    result = run_import(resolve, config)
    print(result["message"])
    print(RESULT_PREFIX + json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as exc:
        sys.stderr.write(ERROR_PREFIX + " " + str(exc) + "\n")
        sys.exit(1)
