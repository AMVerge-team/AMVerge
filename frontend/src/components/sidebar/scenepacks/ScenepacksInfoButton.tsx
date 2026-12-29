import { useMemo } from "react";
import { Trans, useTranslation } from "react-i18next";
import InfoButton from "../../common/InfoButton";
import { useUIStateStore } from "../../../stores/UIStore";

export default function ScenepacksInfoButton() {
  const { t } = useTranslation(["preview", "library"]);
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);

  const modKey = useMemo(
    () => (typeof navigator !== "undefined" && /mac/i.test(navigator.userAgent) ? "Cmd" : "Ctrl"),
    []
  );

  return (
    <InfoButton
      title={t("preview:howToUse.titles.scenepacks")}
      variant="toolbar"
      icon="question"
      modalClassName="how-to-use-modal"
    >
      <p>
        Scene Packs lets you organize your favorite clips from different episodes into reusable packs so you can
        browse, preview, and export them together anytime.
      </p>
      <ul className="steps-list">
        {["scenepacks.create", "scenepacks.add", "scenepacks.characters", "scenepacks.open", "select", "exportNow"].map(
          (step) => (
            <li key={step}>
              <span className="step-text">
                <Trans
                  t={t}
                  ns="preview"
                  i18nKey={`howToUse.steps.${step}`}
                  values={{ mod: modKey }}
                  components={{ b: <b /> }}
                />
              </span>
            </li>
          )
        )}
      </ul>
      <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          className="event-host-btn"
          style={{ fontSize: 12, padding: "7px 14px" }}
          onClick={() => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            window.setTimeout(() => setTourSeen("scenepacks", false), 0);
          }}
        >
          {t("preview:howToUse.showTour")}
        </button>
      </div>
    </InfoButton>
  );
}
