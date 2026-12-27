import { Prisma } from '@prisma/client';

/** Cook fields the CRM shows next to a menu or a dish: who it is and how to call them. */
export const crmCookSelect = Prisma.validator<Prisma.CookSelect>()({
  id: true,
  businessName: true,
  user: { select: { id: true, firstName: true, lastName: true, phone: true } },
});
