/** Answers of the cook questionnaire, with the wording operators see in the CRM. */
export const COOK_EXPERIENCE = {
  home: 'Домашний повар / любитель',
  professional: 'Профессионал, работал или работает в ресторане',
  company: 'Компания, хочет размещать свои товары',
} as const;

export const COOK_FOODS = {
  homemade: 'Домашняя еда',
  fitness: 'Фитнес еда',
  bakery: 'Выпечка',
  cakes: 'Торты / десерты',
  confectionery: 'Кондитерские изделия',
  other: 'Другое',
} as const;

export const COOK_FORM_LANGS = { ru: 'русский', kk: 'казахский' } as const;

export type CookExperience = keyof typeof COOK_EXPERIENCE;
export type CookFood = keyof typeof COOK_FOODS;
export type CookFormLang = keyof typeof COOK_FORM_LANGS;

/** `8 701 123-45-67`, `+7 (701) 1234567` and `7011234567` all become `+77011234567`. */
export const normalizeKzPhone = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 10) return `+7${digits}`;
  if (digits.length === 11 && /^[78]/.test(digits))
    return `+7${digits.slice(1)}`;
  return value.trim();
};

export const describeCookApplication = (a: {
  city?: string;
  experience: CookExperience;
  foods: CookFood[];
  lang?: CookFormLang;
}): string =>
  [
    a.city && `Город: ${a.city}`,
    `Опыт: ${COOK_EXPERIENCE[a.experience]}`,
    `Будет продавать: ${a.foods.map((f) => COOK_FOODS[f]).join(', ')}`,
    a.lang && `Язык анкеты: ${COOK_FORM_LANGS[a.lang]}`,
  ]
    .filter(Boolean)
    .join('\n');
