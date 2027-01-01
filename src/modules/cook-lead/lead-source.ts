/**
 * Where a lead came from (`CookLead.source`):
 * - `tilda`: cook questionnaire on the old Tilda page
 * - `site-cook`: cook questionnaire on the landing site
 * - `site`: contact form on the landing site
 */
export const LEAD_SOURCES = ['tilda', 'site', 'site-cook'] as const;

export type LeadSource = (typeof LEAD_SOURCES)[number];

/**
 * The CRM page "Заявки поваров" asks for `tilda`. The questionnaire has since moved
 * to our own site, so that filter covers both places.
 */
export const sourcesForFilter = (source: LeadSource): LeadSource[] =>
  source === 'tilda' ? ['tilda', 'site-cook'] : [source];
