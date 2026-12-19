/**
 * Maps Crowdin / BCP-47 locale codes to bundled PNG flag icons under `public/flags/`.
 */
export const LOCALE_FLAGS: Readonly<Record<string, string>> = {
  "af-ZA": "/flags/south-africa.png",
  "ar-SA": "/flags/saudi-arabia.png",
  "ca-ES": "/flags/spain.png",
  "cs-CZ": "/flags/czechia.png",
  "da-DK": "/flags/denmark.png",
  "de-DE": "/flags/germany.png",
  "el-GR": "/flags/greece.png",
  en: "/flags/uk.png",
  "en-US": "/flags/uk.png",
  "es-ES": "/flags/spain.png",
  "fi-FI": "/flags/finland.png",
  "fr-FR": "/flags/france.png",
  "he-IL": "/flags/israel.png",
  "hu-HU": "/flags/hungary.png",
  "it-IT": "/flags/italy.png",
  "ja-JP": "/flags/japan.png",
  "ko-KR": "/flags/south-korea.png",
  "no-NO": "/flags/norway.png",
  "pl-PL": "/flags/poland.png",
  "pt-BR": "/flags/brazil.png",
  "pt-PT": "/flags/portugal.png",
  "ro-RO": "/flags/romania.png",
  "ru-RU": "/flags/russia.png",
  "sr-SP": "/flags/serbia.png",
  "sv-SE": "/flags/sweden.png",
  "tr-TR": "/flags/turkey.png",
  "uk-UA": "/flags/ukraine.png",
  "vi-VN": "/flags/vietnam.png",
  "zh-CN": "/flags/china.png",
  "zh-TW": "/flags/taiwan.png",
};

export function getLocaleFlag(locale: string): string | undefined {
  return LOCALE_FLAGS[locale];
}
