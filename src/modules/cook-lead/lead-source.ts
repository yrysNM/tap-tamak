/** Where a lead came from (`CookLead.source`). Each source has its own page in the CRM. */
export const LEAD_SOURCES = ['tilda', 'site'] as const;

export type LeadSource = (typeof LEAD_SOURCES)[number];
