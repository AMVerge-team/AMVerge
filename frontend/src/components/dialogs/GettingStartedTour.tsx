import { useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { useUIStateStore } from "../../stores/UIStore";
import { useSettingsSectionsStore } from "../../stores/settingsSectionsStore";
import { SpotlightTour, type TourStep } from "../common/SpotlightTour";

type StepId =
  | "welcome"
  | "library"
  | "scenepacks"
  | "sceneScout"
  | "events"
  | "menu"
  | "quickSettings"
  | "sceneDetection"
  | "previewMethod"
  | "features"
  | "done";

const STEP_IDS: StepId[] = [
  "welcome",
  "library",
  "scenepacks",
  "sceneScout",
  "events",
  "menu",
  "quickSettings",
  "sceneDetection",
  "previewMethod",
  "features",
  "done",
];

function syncUiForStep(stepId: StepId) {
  const ui = useUIStateStore.getState();
  const sections = useSettingsSectionsStore.getState();
  if (
    stepId === "welcome" ||
    stepId === "library" ||
    stepId === "scenepacks" ||
    stepId === "sceneScout" ||
    stepId === "events"
  ) {
    ui.setQuickMenuOpen(false);
    ui.closeSettings();
    ui.setActivePage("home");
    if (stepId !== "welcome") ui.setSidebarEnabled(true);
  } else if (stepId === "menu") {
    ui.closeSettings();
    ui.setQuickMenuOpen(false);
  } else if (stepId === "quickSettings") {
    ui.closeSettings();
    ui.setQuickMenuOpen(true);
  } else if (stepId === "sceneDetection") {
    sections.setSectionOpen("general.import", true);
    ui.openSettings("general");
  } else if (stepId === "previewMethod") {
    sections.setSectionOpen("general.preview", true);
    ui.openSettings("general");
  } else if (stepId === "features") {
    sections.setSectionOpen("features.list", true);
    ui.openSettings("features");
  } else if (stepId === "done") {
    ui.setQuickMenuOpen(false);
    ui.closeSettings();
    ui.setActivePage("home");
  }
}

/** app-wide first-visit walkthrough, replayable from "how to use" in library */
export function GettingStartedTour() {
  const { t } = useTranslation("gettingStarted");
  const quickMenuOpen = useUIStateStore((s) => s.quickMenuOpen);
  const settingsOpen = useUIStateStore((s) => s.settingsOpen);
  const [index, setIndex] = useState(0);

  const steps = useMemo<TourStep[]>(
    () => [
      {
        id: "welcome",
        targets: [],
        title: t("steps.0.title"),
        body: <Trans t={t} i18nKey="steps.0.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("welcome"),
      },
      {
        id: "library",
        targets: ["nav-home"],
        title: t("steps.1.title"),
        body: <Trans t={t} i18nKey="steps.1.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("library"),
      },
      {
        id: "scenepacks",
        targets: ["nav-scenepacks"],
        title: t("steps.2.title"),
        body: <Trans t={t} i18nKey="steps.2.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("scenepacks"),
      },
      {
        id: "sceneScout",
        targets: ["nav-sceneScout"],
        title: t("steps.3.title"),
        body: <Trans t={t} i18nKey="steps.3.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("sceneScout"),
      },
      {
        id: "events",
        targets: ["nav-events"],
        title: t("steps.4.title"),
        body: <Trans t={t} i18nKey="steps.4.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("events"),
      },
      {
        id: "menu",
        targets: ["menu-btn"],
        interactive: true,
        title: t("steps.5.title"),
        body: <Trans t={t} i18nKey="steps.5.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("menu"),
      },
      {
        id: "quickSettings",
        targets: ["quick-settings"],
        interactive: true,
        title: t("steps.6.title"),
        body: <Trans t={t} i18nKey="steps.6.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("quickSettings"),
      },
      {
        id: "sceneDetection",
        targets: ["scene-detection"],
        scrollIntoView: true,
        title: t("steps.7.title"),
        body: <Trans t={t} i18nKey="steps.7.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("sceneDetection"),
      },
      {
        id: "previewMethod",
        targets: ["preview-method"],
        scrollIntoView: true,
        title: t("steps.8.title"),
        body: <Trans t={t} i18nKey="steps.8.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("previewMethod"),
      },
      {
        id: "features",
        targets: ["features-list", "settings-tab-features"],
        scrollIntoView: true,
        title: t("steps.9.title"),
        body: <Trans t={t} i18nKey="steps.9.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("features"),
      },
      {
        id: "done",
        targets: ["how-to-use"],
        scrollIntoView: true,
        title: t("steps.10.title"),
        body: <Trans t={t} i18nKey="steps.10.body" components={{ b: <b />, br: <br /> }} />,
        onEnter: () => syncUiForStep("done"),
      },
    ],
    [t]
  );

  // if the user clicks the ☰ button or the Settings card directly, advance automatically
  useEffect(() => {
    const stepId = STEP_IDS[index];
    if (stepId === "menu" && quickMenuOpen) {
      setIndex((i) => (STEP_IDS[i] === "menu" ? i + 1 : i));
    } else if (stepId === "quickSettings" && settingsOpen) {
      useSettingsSectionsStore.getState().setSectionOpen("general.import", true);
      useUIStateStore.getState().setSettingsTab("general");
      setIndex((i) => (STEP_IDS[i] === "quickSettings" ? i + 1 : i));
    }
  }, [index, quickMenuOpen, settingsOpen]);

  const finish = () => {
    const ui = useUIStateStore.getState();
    ui.setQuickMenuOpen(false);
    ui.closeSettings();
    ui.setActivePage("home");
    ui.setTourSeen("gettingStarted", true);
  };

  return (
    <SpotlightTour
      steps={steps}
      dataAttr="data-getting-started"
      ariaLabel={t("ariaLabel")}
      index={index}
      onIndexChange={setIndex}
      onFinish={finish}
      labels={{
        skip: t("skip"),
        back: t("back"),
        next: t("next"),
        finish: t("finish"),
      }}
    />
  );
}

export default GettingStartedTour;
