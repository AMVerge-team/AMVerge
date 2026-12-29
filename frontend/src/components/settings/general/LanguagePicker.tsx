import { useTranslation } from "react-i18next";
import Dropdown, { type DropdownOption } from "../../common/Dropdown";
import { resolveLanguage, useLanguageStore, type LanguagePreference } from "../../../i18n";
import { getLocaleFlag } from "../../../i18n/localeFlags";

function renderFlagIcon(locale: string) {
  const src = getLocaleFlag(locale);
  if (!src) return undefined;
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      className="language-flag-icon"
      width={18}
      height={12}
      draggable={false}
    />
  );
}

/** settings > general language choice; takes effect at once, no save step */
export default function LanguagePicker() {
  const { t } = useTranslation("common");
  const preference = useLanguageStore((s) => s.preference);
  const setPreference = useLanguageStore((s) => s.setPreference);
  const systemLanguage = resolveLanguage("system");

  const options: DropdownOption<LanguagePreference>[] = [
    {
      value: "system",
      label: t("language.system"),
      trailingLabel: t(`language.${systemLanguage}`),
      icon: renderFlagIcon(systemLanguage),
    },
    { value: "en", label: t("language.en"), icon: renderFlagIcon("en") },
    { value: "zh-CN", label: t("language.zh-CN"), icon: renderFlagIcon("zh-CN") },
    { value: "fr-FR", label: t("language.fr-FR"), icon: renderFlagIcon("fr-FR") },
    { value: "ro-RO", label: t("language.ro-RO"), icon: renderFlagIcon("ro-RO") },
  ];

  return (
    <Dropdown
      className="language-dropdown"
      options={options}
      value={preference}
      onChange={setPreference}
      showTriggerDescription={false}
    />
  );
}
