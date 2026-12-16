import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Dropdown from "../../common/Dropdown";
import SettingRow from "../../common/SettingRow";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import {
  EXPORT_AUDIO_CONTAINER_OPTIONS,
  EXPORT_CONTAINER_OPTIONS,
  getExportWorkflowOptions,
  getActiveExportProfile,
  getCodecFamily,
  getExportProfileSummary,
  getParallelExportLimit,
  isCodecGpuEligible,
  normalizeExportProfile,
  resolveEffectiveGpuBackend,
  supportsAudioMode,
  supportsContainerSelection,
  usesEncoding,
  type ExportProfile,
  type ExportWorkflow,
  type GpuEncoderCapabilities,
  type NvidiaEncoderProfile,
} from "../../../features/export/profiles";
import { renderProfileIcon } from "../../../features/export/profileIconUtils";
import useGpuEncoderDetection from "./hooks/useGpuEncoderDetection";
import ProfileActions from "./ProfileActions";
import ProfileIconPicker from "./ProfileIconPicker";
import ExportCodecSettings from "./ExportCodecSettings";
import ExportHardwareSettings from "./ExportHardwareSettings";
import SettingsSection from "../../common/SettingsSection";

function resolveGpuEncoderForCodec(
  codec: ExportProfile["codec"],
  capabilities: GpuEncoderCapabilities
): string | null {
  if (codec === "av1_main" || codec === "av1") return capabilities.av1Encoder;

  const family = getCodecFamily(codec);

  if (family === "h264") return capabilities.h264Encoder;
  if (family === "h265") return capabilities.h265Encoder;

  return null;
}

export default function ExportSection() {
  const { t } = useTranslation("settingsExport");
  const exportProfiles = useGeneralSettingsStore((state) => state.exportProfiles);
  const activeExportProfileId = useGeneralSettingsStore((state) => state.activeExportProfileId);
  const setActiveExportProfileId = useGeneralSettingsStore((state) => state.setActiveExportProfileId);
  const addExportProfile = useGeneralSettingsStore((state) => state.addExportProfile);
  const deleteExportProfile = useGeneralSettingsStore((state) => state.deleteExportProfile);
  const updateExportProfile = useGeneralSettingsStore((state) => state.updateExportProfile);
  const customProfileIcons = useGeneralSettingsStore((state) => state.customProfileIcons);
  const addCustomProfileIcon = useGeneralSettingsStore((state) => state.addCustomProfileIcon);
  const removeCustomProfileIcon = useGeneralSettingsStore((state) => state.removeCustomProfileIcon);
  const openFileLocationAfterExport = useGeneralSettingsStore(
    (state) => state.openFileLocationAfterExport
  );
  const setOpenFileLocationAfterExport = useGeneralSettingsStore(
    (state) => state.setOpenFileLocationAfterExport
  );

  const {
    nvidiaDetection,
    gpuCapabilities,
    gpuProbeComplete,
  } = useGpuEncoderDetection();

  const activeProfile = useMemo(
    () => getActiveExportProfile(exportProfiles, activeExportProfileId),
    [exportProfiles, activeExportProfileId]
  );

  const profileOptions = useMemo(
    () =>
      exportProfiles.map((profile) => ({
        value: profile.id,
        label: profile.name.trim() || t("profile.untitled"),
        description: getExportProfileSummary(profile).replace(/ • /g, " / "),
        icon: renderProfileIcon(profile),
      })),
    // t changes with the language, so summaries re-translate on switch
    [exportProfiles, t]
  );

  const encodingWorkflow = usesEncoding(activeProfile.workflow);
  const showAudioSetting = supportsAudioMode(activeProfile.workflow);
  const showContainerSetting = supportsContainerSelection(activeProfile.workflow);

  const codecGpuEligible = isCodecGpuEligible(activeProfile.codec);
  const selectedGpuEncoder = resolveGpuEncoderForCodec(activeProfile.codec, gpuCapabilities);
  const gpuReadyForCodec = Boolean(selectedGpuEncoder);
  const encoderLockedToCpu = encodingWorkflow && !codecGpuEligible;

  const effectiveGpuBackend = resolveEffectiveGpuBackend(
    activeProfile.gpuBackend,
    gpuCapabilities.preferredBackend,
    gpuCapabilities.availableBackends
  );
  const nvidiaParallelLimit = getParallelExportLimit(activeProfile);
  const parallelLimit =
    !encodingWorkflow || activeProfile.hardwareMode === "cpu"
      ? 1
      : !codecGpuEligible || !gpuReadyForCodec
        ? 1
        : effectiveGpuBackend === "nvidia"
          ? nvidiaParallelLimit
          : 1;

  const parallelLocked = parallelLimit <= 1;
  const effectiveParallelExports = Math.min(activeProfile.parallelExports, parallelLimit);

  const parallelExportOptions = useMemo(
    () =>
      Array.from({ length: parallelLimit }, (_, i) => {
        const value = parallelLimit - i;

        return {
          value,
          label:
            value === parallelLimit && parallelLimit > 1
              ? t("hardware.parallelMax", { count: value })
              : t("hardware.parallelCount", { count: value }),
        };
      }),
    [parallelLimit, t]
  );

  // syncs the encoder profile to the gpu probe and clamps parallel exports down when the limit shrinks, never up
  useEffect(() => {
    if (!gpuProbeComplete || !encodingWorkflow) return;

    const resolvedProfile: NvidiaEncoderProfile = nvidiaDetection.hasNvidiaGpu
      ? nvidiaDetection.profile
      : "unsupported";

    const detectedEncoderForCodec = resolveGpuEncoderForCodec(activeProfile.codec, gpuCapabilities);

    const nextParallelLimit =
      resolvedProfile !== "unsupported" &&
      effectiveGpuBackend === "nvidia" &&
      Boolean(detectedEncoderForCodec) &&
      codecGpuEligible
        ? getParallelExportLimit({
            ...activeProfile,
            nvidiaEncoderProfile: resolvedProfile,
          })
        : 1;

    const clampedParallelExports = Math.max(
      1,
      Math.min(activeProfile.parallelExports, nextParallelLimit)
    );

    if (
      activeProfile.nvidiaEncoderProfile !== resolvedProfile ||
      clampedParallelExports !== activeProfile.parallelExports
    ) {
      updateExportProfile(activeProfile.id, {
        nvidiaEncoderProfile: resolvedProfile,
        parallelExports: clampedParallelExports,
      });
    }
  }, [
    activeProfile,
    activeProfile.id,
    activeProfile.nvidiaEncoderProfile,
    activeProfile.parallelExports,
    activeProfile.codec,
    codecGpuEligible,
    encodingWorkflow,
    gpuProbeComplete,
    gpuCapabilities,
    effectiveGpuBackend,
    nvidiaDetection.hasNvidiaGpu,
    nvidiaDetection.profile,
    updateExportProfile,
  ]);

  // codecs that have no gpu encoder path (for example prores) must be cpu
  useEffect(() => {
    if (!encoderLockedToCpu) return;
    if (activeProfile.hardwareMode === "cpu") return;

    updateExportProfile(activeProfile.id, { hardwareMode: "cpu" });
  }, [activeProfile.hardwareMode, activeProfile.id, encoderLockedToCpu, updateExportProfile]);

  useEffect(() => {
    const normalized = normalizeExportProfile(activeProfile);

    if (
      normalized.parallelExports !== activeProfile.parallelExports ||
      normalized.hardwareMode !== activeProfile.hardwareMode ||
      normalized.editorTarget !== activeProfile.editorTarget ||
      normalized.codec !== activeProfile.codec ||
      normalized.nvidiaEncoderProfile !== activeProfile.nvidiaEncoderProfile
    ) {
      updateExportProfile(activeProfile.id, {
        parallelExports: normalized.parallelExports,
        hardwareMode: normalized.hardwareMode,
        editorTarget: normalized.editorTarget,
        codec: normalized.codec,
        nvidiaEncoderProfile: normalized.nvidiaEncoderProfile,
      });
    }
  }, [activeProfile, updateExportProfile]);

  const updateActiveProfile = (changes: Partial<ExportProfile>) => {
    updateExportProfile(activeProfile.id, changes);
  };

  const handleWorkflowChange = (workflow: ExportWorkflow) => {
    const nextContainer =
      workflow === "audio_only"
        ? activeProfile.container === "wav"
          ? "wav"
          : "mp3"
        : activeProfile.container === "mp3" || activeProfile.container === "wav"
          ? "mp4"
          : activeProfile.container;
    updateActiveProfile({
      workflow,
      container: nextContainer,
      audioMode: workflow === "audio_only" ? (nextContainer === "wav" ? "pcm16" : "mp3") : activeProfile.audioMode,
      mergeEnabled: workflow === "audio_only" ? false : activeProfile.mergeEnabled,
      hardwareMode: usesEncoding(workflow) ? activeProfile.hardwareMode : "cpu",
      parallelExports: usesEncoding(workflow) ? activeProfile.parallelExports : 1,
    });
  };

  return (
    <section className="panel menu-panel settings-panel export-settings-panel">
      <h3>{t("title")}</h3>

      <div className="about-content">
        <SettingsSection id="export.profile" title={t("profile.section")}>
        <SettingRow
          label={t("profile.active.label")}
          description={t("profile.active.description")}
          control={
            <Dropdown
              className="settings-wide-dropdown export-profile-dropdown"
              options={profileOptions}
              value={activeProfile.id}
              onChange={setActiveExportProfileId}
            />
          }
        />

        <ProfileActions
          canDelete={exportProfiles.length > 1}
          onAddProfile={addExportProfile}
          onDeleteProfile={() => deleteExportProfile(activeProfile.id)}
        />

        <SettingRow
          label={t("profile.name.label")}
          description={t("profile.name.description")}
          control={
            <input
              id="export-profile-name"
              className="settings-text-input"
              value={activeProfile.name}
              onChange={(event) => updateActiveProfile({ name: event.target.value })}
            />
          }
        />

        <SettingRow
          label={t("profile.icon.label")}
          description={t("profile.icon.description")}
          control={
            <ProfileIconPicker
              activeProfile={activeProfile}
              customProfileIcons={customProfileIcons}
              addCustomProfileIcon={addCustomProfileIcon}
              removeCustomProfileIcon={removeCustomProfileIcon}
              updateActiveProfile={updateActiveProfile}
            />
          }
        />
        </SettingsSection>

        <SettingsSection id="export.workflow" title={t("workflow.section")}>
        <SettingRow
          label="Quick Presets"
          description="One-click starting points for the active profile. Tweak details under Advanced Encoding below."
          control={
            <div className="settings-quick-presets">
              <button
                type="button"
                className="settings-preset-btn"
                onClick={() =>
                  updateActiveProfile({
                    workflow: "video_encode",
                    container: "mp4",
                    codec: "h264_high",
                    audioMode: "aac_320",
                  })
                }
              >
                Standard MP4 <span className="settings-rec-badge">Recommended</span>
              </button>
              <button
                type="button"
                className="settings-preset-btn"
                onClick={() =>
                  updateActiveProfile({
                    workflow: "video_encode",
                    container: "mov",
                    codec: "h264_high",
                    audioMode: "pcm16",
                  })
                }
              >
                H.264 MOV
              </button>
              <button
                type="button"
                className="settings-preset-btn"
                onClick={() => updateActiveProfile({ workflow: "video_remux" })}
              >
                Instant Cut (Fastest)
              </button>
              <button
                type="button"
                className="settings-preset-btn"
                onClick={() =>
                  updateActiveProfile({
                    workflow: "video_encode",
                    container: "mov",
                    codec: "prores_422_hq",
                    audioMode: "pcm16",
                  })
                }
              >
                After Effects / ProRes
              </button>
            </div>
          }
        />

        <SettingRow
          label={t("workflow.label")}
          description={t("workflow.description")}
          control={
            <Dropdown
              className="settings-wide-dropdown"
              options={getExportWorkflowOptions()}
              value={activeProfile.workflow}
              onChange={handleWorkflowChange}
            />
          }
        />

        <SettingRow
          label={t("openLocation.label")}
          description={t("openLocation.description")}
          control={
            <label className="custom-checkbox" aria-label={t("openLocation.toggle")}>
              <input
                type="checkbox"
                className="checkbox"
                checked={openFileLocationAfterExport}
                onChange={(event) => setOpenFileLocationAfterExport(event.target.checked)}
              />
              <span className="checkmark" />
            </label>
          }
        />
        </SettingsSection>

        {(encodingWorkflow || showAudioSetting || showContainerSetting) && (
          <SettingsSection id="export.advanced" title="Advanced Encoding" defaultOpen={false}>
            {(encodingWorkflow || showAudioSetting) && (
              <ExportCodecSettings
                activeProfile={activeProfile}
                showCodecSettings={encodingWorkflow}
                showAudioSetting={showAudioSetting}
                updateActiveProfile={updateActiveProfile}
              />
            )}

            {encodingWorkflow && (
              <ExportHardwareSettings
                activeProfile={activeProfile}
                nvidiaDetection={nvidiaDetection}
                gpuCapabilities={gpuCapabilities}
                effectiveGpuBackend={effectiveGpuBackend}
                gpuProbeComplete={gpuProbeComplete}
                selectedGpuEncoder={selectedGpuEncoder}
                gpuReadyForCodec={gpuReadyForCodec}
                encoderLockedToCpu={encoderLockedToCpu}
                parallelLocked={parallelLocked}
                parallelLimit={parallelLimit}
                effectiveParallelExports={effectiveParallelExports}
                parallelExportOptions={parallelExportOptions}
                updateActiveProfile={updateActiveProfile}
              />
            )}

            {showContainerSetting && (
              <SettingRow
                label={t("container.label")}
                description={
                  activeProfile.workflow === "audio_only"
                    ? "The audio format: MP3 (320 kbps) or lossless WAV."
                    : t("container.description")
                }
                control={
                  <Dropdown
                    className="settings-wide-dropdown"
                    options={
                      activeProfile.workflow === "audio_only"
                        ? EXPORT_AUDIO_CONTAINER_OPTIONS
                        : EXPORT_CONTAINER_OPTIONS
                    }
                    value={activeProfile.container}
                    onChange={(container) =>
                      updateActiveProfile({
                        container,
                        ...(activeProfile.workflow === "audio_only"
                          ? { audioMode: container === "wav" ? "pcm16" : "mp3" }
                          : {}),
                      })
                    }
                  />
                }
              />
            )}
          </SettingsSection>
        )}
      </div>
    </section>
  );
}
