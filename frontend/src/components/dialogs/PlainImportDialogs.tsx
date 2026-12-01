import { useState } from "react";
import { t } from "../../i18n";
import { ConfirmModal } from "../settings/general/ConfirmModal";
import {
  answerMove,
  answerSource,
  usePlainImportPromptStore,
} from "../../features/import/plainImportPrompts";

function MovePrompt({ target, count }: { target: string; count: number }) {
  const [always, setAlways] = useState(false);
  return (
    <ConfirmModal
      title={t("jobs:plainImport.moveTitle")}
      message={
        <span className="app-notice-message">
          <span style={{ display: "block", marginBottom: 8 }}>{t("jobs:plainImport.moveIntro")}</span>
          <span style={{ display: "block" }}>{t("jobs:plainImport.moveQuestion", { count })}</span>
          <code style={{ display: "block", margin: "6px 0 8px", wordBreak: "break-all" }}>{target}</code>
          <span style={{ display: "block", marginBottom: 10 }}>{t("jobs:plainImport.moveKeepNote")}</span>
          {/* the box is a fixed 25px, so the text sits beside it, not inside */}
          <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
            <span className="custom-checkbox" style={{ flex: "none", margin: 0 }}>
              <input
                type="checkbox"
                className="checkbox"
                checked={always}
                onChange={(e) => setAlways(e.target.checked)}
              />
              <span className="checkmark"></span>
            </span>
            <span>{t("jobs:plainImport.alwaysMove")}</span>
          </label>
        </span>
      }
      confirmLabel={t("jobs:plainImport.move")}
      onConfirm={() => answerMove({ move: true, always })}
      secondary={{ label: t("jobs:plainImport.keep"), onClick: () => answerMove({ move: false, always: false }) }}
      onClose={() => answerMove(null)}
    />
  );
}

/** the questions a no-detection import asks: files or folder, and move or keep */
export function PlainImportDialogs() {
  const move = usePlainImportPromptStore((s) => s.move);
  const source = usePlainImportPromptStore((s) => s.source);

  if (move) return <MovePrompt target={move.target} count={move.count} />;
  if (source) {
    return (
      <ConfirmModal
        title={t("jobs:plainImport.sourceTitle")}
        message={<span className="app-notice-message">{t("jobs:plainImport.sourceMsg")}</span>}
        confirmLabel={t("jobs:plainImport.chooseFiles")}
        onConfirm={() => answerSource("files")}
        secondary={{ label: t("jobs:plainImport.chooseFolder"), onClick: () => answerSource("folder") }}
        onClose={() => answerSource(null)}
      />
    );
  }
  return null;
}

export default PlainImportDialogs;
