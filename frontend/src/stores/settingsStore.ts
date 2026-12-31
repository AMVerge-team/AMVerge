import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
    createExportProfile,
    DEFAULT_EXPORT_PROFILE_ID,
    DEFAULT_EXPORT_PROFILES,
    normalizeExportProfile,
    type ExportProfile,
} from "../features/export/profiles";
import {
    DEFAULT_POST_EXPORT_PASSES,
    anyPassEnabled,
    normalizePostExportPasses,
    type PostExportPasses,
    type PostExportPassKind,
} from "../features/export/postPasses";

export type ExportFormat = "mp4" | "mov" | "xml";
/** "none" imports videos as they are, with no scene cuts */
export type SceneDetectionMethod = "transnetv2_gpu" | "keyframe_detection" | "none";
export type ScoutIndexingQuality = "instant" | "fast" | "balanced" | "thorough";
export type ScoutComputeDevice = string;
export type importMethod = "video_files" | "webp_files";

export type PreviewTranscodeMode = "off" | "hevc" | "always";
export type PreviewTranscodeQuality = "360p" | "480p" | "720p" | "1080p";

export const PREVIEW_TRANSCODE_PRESETS: Record<
    PreviewTranscodeQuality,
    { height: number; crf: number }
> = {
    "360p": { height: 360, crf: 32 },
    "480p": { height: 480, crf: 30 },
    "720p": { height: 720, crf: 28 },
    "1080p": { height: 1080, crf: 26 },
};

export type GeneralSettings = {
    episodesPath: string | null;
    exportFormat: "mp4" | "mov" | "xml";
    exportPath: string | null;
    mergeClipsEnabled: boolean;
    openFileLocationAfterExport: boolean;
    exportProfiles: ExportProfile[];
    customProfileIcons: string[];
    activeExportProfileId: string;
    audioPlaybackHover: boolean;
    previewAudioEnabled: boolean;
    previewAudioStreamIndex: number | null;
    previewAudioLanguage: string | null;
    playbackVolume: number;
    playbackMuted: boolean;
    playbackSpeed: number;
    discordRPCEnabled: boolean;
    rpcShowFilename: boolean;
    rpcShowMiniIcons: boolean;
    rpcShowElapsed: boolean;
    rpcShowLinks: boolean;
    sceneDetectionMethod: SceneDetectionMethod;
    /** a no-detection import moves its videos into storage without asking */
    alwaysMoveSourceFiles: boolean;
    importMethod: importMethod;
    previewTranscodeMode: PreviewTranscodeMode;
    /** true once the user picks a mode in settings */
    previewTranscodeModeUserSet: boolean;
    previewTranscodeQuality: PreviewTranscodeQuality;
    postExportPasses: PostExportPasses;
    postExportPassesEnabled: boolean;
    scenepacksEnabled: boolean;
    /** settings > features switches (see features/featureToggles.ts) */
    aiSceneDetectionEnabled: boolean;
    sceneScoutEnabled: boolean;
    depthPassEnabled: boolean;
    upscalePassEnabled: boolean;
    vocalIsolationEnabled: boolean;
    characterRecognitionEnabled: boolean;
    /** a switched-off feature disappears from the ui instead of being greyed out */
    hideDisabledFeatures: boolean;
    davinciResolveEnabled: boolean;
    davinciExportSelected: boolean;
    davinciCompoundClip: boolean;
    scoutAutoUpgradeDatabases: boolean;
    scoutBackupBeforeUpgrade: boolean;
    scoutIndexingQuality: ScoutIndexingQuality;
    scoutComputeDevice: ScoutComputeDevice;
    shortcutOverrides: Partial<Record<string, string[]>>;
    autoCrashReporting: boolean;
};

export type GeneralSettingsStore = GeneralSettings & {
    setEpisodesPath: (path: string | null) => void;
    setExportFormat: (format: ExportFormat) => void;
    setExportPath: (path: string | null) => void;
    setMergeClipsEnabled: (enabled: boolean) => void;
    setOpenFileLocationAfterExport: (enabled: boolean) => void;
    setActiveExportProfileId: (profileId: string) => void;
    addExportProfile: () => void;
    deleteExportProfile: (profileId: string) => void;
    updateExportProfile: (profileId: string, changes: Partial<ExportProfile>) => void;
    addCustomProfileIcon: (iconPath: string) => void;
    removeCustomProfileIcon: (iconPath: string) => void;
    setAudioPlaybackHover: (enabled: boolean) => void;
    setPreviewAudioEnabled: (enabled: boolean) => void;
    setPreviewAudioStreamIndex: (index: number | null) => void;
    setPreviewAudioLanguage: (language: string | null) => void;
    setPlaybackVolume: (volume: number) => void;
    setPlaybackMuted: (muted: boolean) => void;
    setPlaybackSpeed: (speed: number) => void;
    setDiscordRPCEnabled: (enabled: boolean) => void;
    setRpcShowFilename: (enabled: boolean) => void;
    setRpcShowMiniIcons: (enabled: boolean) => void;
    setRpcShowElapsed: (enabled: boolean) => void;
    setRpcShowLinks: (enabled: boolean) => void;
    setScenepacksEnabled: (enabled: boolean) => void;
    setDavinciResolveEnabled: (enabled: boolean) => void;
    setDavinciExportSelected: (selected: boolean) => void;
    setDavinciCompoundClip: (enabled: boolean) => void;
    resetGeneralSettings: () => void;
    setSceneDetectionMethod: (method: SceneDetectionMethod) => void;
    setImportMethod: (method: importMethod) => void;
    setPreviewTranscodeMode: (mode: PreviewTranscodeMode) => void;
    setPreviewTranscodeQuality: (quality: PreviewTranscodeQuality) => void;
    setScoutIndexingQuality: (quality: ScoutIndexingQuality) => void;
    setScoutComputeDevice: (device: ScoutComputeDevice) => void;
    setAutoCrashReporting: (enabled: boolean) => void;
    setPostExportPassesEnabled: (enabled: boolean) => void;
    updatePostExportPasses: <K extends PostExportPassKind>(
        pass: K,
        changes: Partial<PostExportPasses[K]>,
    ) => void;
    setShortcutOverride: (id: string, combos: string[]) => void;
    resetShortcutOverride: (id: string) => void;
    resetAllShortcuts: () => void;
};

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
    episodesPath: null,
    exportFormat: "mp4",
    exportPath: null,
    mergeClipsEnabled: true,
    openFileLocationAfterExport: true,
    exportProfiles: DEFAULT_EXPORT_PROFILES.map((profile) => ({ ...profile })),
    customProfileIcons: [],
    activeExportProfileId: DEFAULT_EXPORT_PROFILE_ID,
    audioPlaybackHover: false,
    previewAudioEnabled: false,
    previewAudioStreamIndex: null,
    previewAudioLanguage: null,
    playbackVolume: 0.2,
    playbackMuted: false,
    playbackSpeed: 1,
    discordRPCEnabled: true,
    rpcShowFilename: true,
    rpcShowMiniIcons: true,
    rpcShowElapsed: true,
    rpcShowLinks: true,
    sceneDetectionMethod: "keyframe_detection",
    alwaysMoveSourceFiles: false,
    importMethod: "video_files",
    previewTranscodeMode: "hevc",
    previewTranscodeModeUserSet: false,
    previewTranscodeQuality: "480p",
    postExportPasses: DEFAULT_POST_EXPORT_PASSES,
    postExportPassesEnabled: false,
    scenepacksEnabled: false,
    // a fresh install starts with every feature off; switching one on downloads what it needs
    aiSceneDetectionEnabled: false,
    sceneScoutEnabled: false,
    depthPassEnabled: false,
    upscalePassEnabled: false,
    vocalIsolationEnabled: false,
    characterRecognitionEnabled: false,
    hideDisabledFeatures: false,
    davinciResolveEnabled: false,
    davinciExportSelected: false,
    davinciCompoundClip: false,
    scoutAutoUpgradeDatabases: false,
    scoutBackupBeforeUpgrade: true,
    scoutIndexingQuality: "balanced",
    scoutComputeDevice: "auto",
    shortcutOverrides: {},
    autoCrashReporting: false,
};

const LEGACY_FAST_REMUX_PROFILE_ID = "remux-fast-mov";
const LEGACY_FAST_REMUX_PROFILE_NAME = "Fast Remux MOV";
const AUTO_FAST_REMUX_PROFILE_NAME = "Fast Remux (Auto Container)";

/** relabels the shipped fast remux preset now that it takes the source container; user profiles untouched */
export function migrateLegacyFastRemuxProfile(profile: ExportProfile): ExportProfile {
    if (
        profile.id !== LEGACY_FAST_REMUX_PROFILE_ID ||
        profile.workflow !== "video_remux" ||
        profile.name !== LEGACY_FAST_REMUX_PROFILE_NAME
    ) {
        return profile;
    }

    return { ...profile, name: AUTO_FAST_REMUX_PROFILE_NAME };
}

export const useGeneralSettingsStore = create<GeneralSettingsStore>()(
    persist(
        (set) => ({
            ...DEFAULT_GENERAL_SETTINGS,

            setEpisodesPath: (path) => set({ episodesPath: path }),
            setExportFormat: (format) => set({ exportFormat: format }),
            setExportPath: (path) => set({ exportPath: path }),
            setMergeClipsEnabled: (enabled) => set({ mergeClipsEnabled: enabled }),
            setOpenFileLocationAfterExport: (enabled) => set({ openFileLocationAfterExport: enabled }),
            setAutoCrashReporting: (enabled) => set({ autoCrashReporting: enabled }),
            setActiveExportProfileId: (profileId) =>
                set((state) => {
                    if (!state.exportProfiles.some((profile) => profile.id === profileId)) {
                        return {};
                    }
                    return { activeExportProfileId: profileId };
                }),
            addExportProfile: () =>
                set((state) => {
                    const profile = createExportProfile(state.exportProfiles.length + 1);
                    return {
                        exportProfiles: [...state.exportProfiles, profile],
                        activeExportProfileId: profile.id,
                    };
                }),
            deleteExportProfile: (profileId) =>
                set((state) => {
                    if (state.exportProfiles.length <= 1) {
                        return {};
                    }

                    const exportProfiles = state.exportProfiles.filter((profile) => profile.id !== profileId);
                    if (exportProfiles.length === state.exportProfiles.length) {
                        return {};
                    }

                    return {
                        exportProfiles,
                        activeExportProfileId:
                            state.activeExportProfileId === profileId
                                ? exportProfiles[0].id
                                : state.activeExportProfileId,
                    };
                }),
            updateExportProfile: (profileId, changes) =>
                set((state) => ({
                    exportProfiles: state.exportProfiles.map((profile) =>
                        profile.id === profileId
                            ? normalizeExportProfile({ ...profile, ...changes, id: profile.id })
                            : profile
                    ),
                })),
            addCustomProfileIcon: (iconPath) =>
                set((state) => {
                    const normalizedPath = iconPath.split("?")[0];
                    if (!normalizedPath) return {};
                    const alreadyExists = state.customProfileIcons.some(
                        (path) => path.split("?")[0] === normalizedPath
                    );
                    if (alreadyExists) return {};
                    return { customProfileIcons: [...state.customProfileIcons, normalizedPath] };
                }),
            removeCustomProfileIcon: (iconPath) =>
                set((state) => {
                    const normalizedPath = iconPath.split("?")[0];
                    const customProfileIcons = state.customProfileIcons.filter(
                        (path) => path.split("?")[0] !== normalizedPath
                    );

                    const exportProfiles = state.exportProfiles.map((profile) => {
                        const profileCustomPath = (profile.customIconPath || "").split("?")[0];
                        if (profile.icon === "custom" && profileCustomPath === normalizedPath) {
                            return normalizeExportProfile({
                                ...profile,
                                icon: "video",
                                customIconPath: null,
                            });
                        }
                        return profile;
                    });

                    return {
                        customProfileIcons,
                        exportProfiles,
                    };
                }),
            setSceneDetectionMethod: (method) => 
                set({ sceneDetectionMethod: method }),
            setImportMethod: (method) =>
                set({ importMethod: method }),
            setPreviewTranscodeMode: (mode) =>
                set({ previewTranscodeMode: mode, previewTranscodeModeUserSet: true }),
            setPreviewTranscodeQuality: (quality) =>
                set({ previewTranscodeQuality: quality }),
            setScoutIndexingQuality: (quality) =>
                set({ scoutIndexingQuality: quality }),
            setScoutComputeDevice: (device) =>
                set({ scoutComputeDevice: device }),
            setAudioPlaybackHover: (enabled) =>
                set({ audioPlaybackHover: enabled }),
            setPreviewAudioEnabled: (enabled) =>
                set({ previewAudioEnabled: enabled }),
            setPreviewAudioLanguage: (previewAudioLanguage) =>
                set((s) =>
                    s.previewAudioLanguage === previewAudioLanguage
                        ? s
                        : { previewAudioLanguage }
                ),
            setPreviewAudioStreamIndex: (index) =>
                set((s) =>
                    s.previewAudioStreamIndex === index
                        ? s
                        : { previewAudioStreamIndex: index }
                ),
            setPlaybackVolume: (volume) => set({ playbackVolume: volume }),
            setPlaybackMuted: (muted) => set({ playbackMuted: muted }),
            setPlaybackSpeed: (speed) => {
                const clamped = Math.max(0.5, Math.min(2, Math.round(speed * 100) / 100));
                set({ playbackSpeed: clamped });
            },
            setDiscordRPCEnabled: (enabled) =>
                set({ discordRPCEnabled: enabled }),
            setRpcShowFilename: (enabled) =>
                set({ rpcShowFilename: enabled }),
            setRpcShowMiniIcons: (enabled) =>
                set({ rpcShowMiniIcons: enabled }),
            setRpcShowElapsed: (enabled) =>
                set({ rpcShowElapsed: enabled }),
            setRpcShowLinks: (enabled) =>
                set({ rpcShowLinks: enabled }),
            setScenepacksEnabled: (enabled) =>
                set({ scenepacksEnabled: enabled }),
            setDavinciResolveEnabled: (enabled) =>
                set({ davinciResolveEnabled: enabled }),
            setDavinciExportSelected: (selected) =>
                set({ davinciExportSelected: selected }),
            setDavinciCompoundClip: (enabled) =>
                set({ davinciCompoundClip: enabled }),

            resetGeneralSettings: () => set(DEFAULT_GENERAL_SETTINGS),
            setPostExportPassesEnabled: (enabled) => set({ postExportPassesEnabled: enabled }),
            updatePostExportPasses: (pass, changes) =>
                set((state) => ({
                    ...(changes.enabled === true ? { postExportPassesEnabled: true } : {}),
                    postExportPasses: {
                        ...state.postExportPasses,
                        [pass]: { ...state.postExportPasses[pass], ...changes },
                    },
                })),
            setShortcutOverride: (id, combos) =>
                set((state) => ({
                    shortcutOverrides: {
                        ...state.shortcutOverrides,
                        [id]: combos,
                    },
                })),
            resetShortcutOverride: (id) =>
                set((state) => {
                    if (!(id in state.shortcutOverrides)) return {};
                    const next = { ...state.shortcutOverrides };
                    delete next[id];
                    return { shortcutOverrides: next };
                }),
            resetAllShortcuts: () => set({ shortcutOverrides: {} }),
        }),
        {
            name: "amverge.generalSettings.v2",
            version: 1,
            migrate: (persistedState, version) => {
                const persisted = (persistedState || {}) as Partial<GeneralSettings>;
                if (version >= 1 || !Array.isArray(persisted.exportProfiles)) {
                    return persisted;
                }

                return {
                    ...persisted,
                    exportProfiles: persisted.exportProfiles.map((profile) =>
                        migrateLegacyFastRemuxProfile(profile as ExportProfile)
                    ),
                };
            },
            merge: (persistedState, currentState) => {
                const persisted = (persistedState || {}) as Partial<GeneralSettings>;

                const persistedProfiles = Array.isArray(persisted.exportProfiles)
                    ? persisted.exportProfiles.map((profile) =>
                        normalizeExportProfile(profile as ExportProfile)
                    )
                    : currentState.exportProfiles;

                const activeExportProfileId =
                    persisted.activeExportProfileId &&
                    persistedProfiles.some((profile) => profile.id === persisted.activeExportProfileId)
                        ? persisted.activeExportProfileId
                        : (persistedProfiles[0]?.id ?? DEFAULT_EXPORT_PROFILE_ID);

                const rawExportFormat = persisted.exportFormat;
                const exportFormat: ExportFormat =
                    rawExportFormat === "mov" || rawExportFormat === "xml"
                        ? rawExportFormat
                        : "mp4";

                // settings saved before these switches existed had every feature on; an update keeps it that way
                const featuresBeforeToggles =
                    persistedState && persisted.aiSceneDetectionEnabled === undefined
                        ? {
                              aiSceneDetectionEnabled: true,
                              sceneScoutEnabled: true,
                              depthPassEnabled: true,
                          }
                        : {};

                return {
                    ...currentState,
                    ...featuresBeforeToggles,
                    ...persisted,
                    exportProfiles: persistedProfiles,
                    activeExportProfileId,
                    exportFormat,
                    sceneDetectionMethod:
                        persisted.sceneDetectionMethod === "keyframe_detection" ||
                        persisted.sceneDetectionMethod === "transnetv2_gpu"
                            ? persisted.sceneDetectionMethod
                            : currentState.sceneDetectionMethod,
                    importMethod:
                        persisted.importMethod === "webp_files" ||
                        persisted.importMethod === "video_files"
                            ? persisted.importMethod
                            : currentState.importMethod,
                    previewTranscodeMode:
                        persisted.previewTranscodeMode === "off" ||
                        persisted.previewTranscodeMode === "hevc" ||
                        persisted.previewTranscodeMode === "always"
                            ? persisted.previewTranscodeMode
                            : currentState.previewTranscodeMode,
                    // settings saved before this flag never made a choice the app can tell apart from the default
                    previewTranscodeModeUserSet: persisted.previewTranscodeModeUserSet === true,
                    previewTranscodeQuality:
                        persisted.previewTranscodeQuality !== undefined &&
                        persisted.previewTranscodeQuality in PREVIEW_TRANSCODE_PRESETS
                            ? persisted.previewTranscodeQuality
                            : currentState.previewTranscodeQuality,
                    postExportPasses: normalizePostExportPasses(persisted.postExportPasses),
                    postExportPassesEnabled: typeof persisted.postExportPassesEnabled === "boolean"
                        ? persisted.postExportPassesEnabled
                        : anyPassEnabled(normalizePostExportPasses(persisted.postExportPasses)),
                    scoutIndexingQuality:
                        persisted.scoutIndexingQuality === "instant" ||
                        persisted.scoutIndexingQuality === "fast" ||
                        persisted.scoutIndexingQuality === "balanced" ||
                        persisted.scoutIndexingQuality === "thorough"
                            ? persisted.scoutIndexingQuality
                            : currentState.scoutIndexingQuality,
                    scoutComputeDevice:
                        typeof persisted.scoutComputeDevice === "string" && persisted.scoutComputeDevice.trim()
                            ? persisted.scoutComputeDevice.trim().toLowerCase()
                            : currentState.scoutComputeDevice,
                    shortcutOverrides:
                        persisted.shortcutOverrides &&
                        typeof persisted.shortcutOverrides === "object" &&
                        !Array.isArray(persisted.shortcutOverrides)
                            ? Object.fromEntries(
                                  Object.entries(persisted.shortcutOverrides as Record<string, unknown>)
                                      .map(([k, v]): [string, string[]] | null => {
                                          if (Array.isArray(v)) {
                                              const cleaned = v.filter(
                                                  (item): item is string =>
                                                      typeof item === "string" && item.trim().length > 0
                                              );
                                              return [k, cleaned];
                                          }
                                          if (typeof v === "string" && v.trim().length > 0) {
                                              return [k, [v.trim()]];
                                          }
                                          return null;
                                      })
                                      .filter((entry): entry is [string, string[]] => entry !== null)
                              )
                            : currentState.shortcutOverrides,
                };
            },
        }
    )
);

export {
    DEFAULT_THEME_SETTINGS,
    DEFAULT_FONT_STACK,
    JERSEY_FONT,
    CJK_PIXEL_FONT,
    useThemeSettingsStore,
    isVideoBackgroundPath,
    fontStackFor,
    applyThemeSettings,
    getDarkerColor,
    type ThemeSettings,
    type ThemeSettingsStore,
} from "./themeSettingsStore";
