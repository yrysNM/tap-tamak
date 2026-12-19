import { BadRequestException } from '@nestjs/common';
import { VerificationStatus } from '@prisma/client';

/**
 * Verification status changes a CRM operator may make. Any status can be set
 * from any other, so a status set by mistake can be undone (for example an
 * approval sent back to UNDER_REVIEW). REJECTED still needs a reason. The CRM
 * shows the same lists. The cook's own document upload moves them to UNDER_REVIEW.
 */
const ALL_VERIFICATION_STATUSES = Object.values(VerificationStatus);

export const ADMIN_VERIFICATION_STATUS_TRANSITIONS: Record<
  VerificationStatus,
  VerificationStatus[]
> = Object.fromEntries(
  ALL_VERIFICATION_STATUSES.map((from) => [
    from,
    ALL_VERIFICATION_STATUSES.filter((to) => to !== from),
  ]),
) as Record<VerificationStatus, VerificationStatus[]>;

export function assertAdminVerificationTransition(
  from: VerificationStatus,
  to: VerificationStatus,
): void {
  const allowed = ADMIN_VERIFICATION_STATUS_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    const hint = allowed.length ? `Допустимо: ${allowed.join(', ')}.` : '';
    throw new BadRequestException(
      `Недопустимая смена статуса проверки: ${from} → ${to}. ${hint} Обновите страницу, если статус уже изменился.`,
    );
  }
}
