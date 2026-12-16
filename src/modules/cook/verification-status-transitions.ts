import { BadRequestException } from '@nestjs/common';
import { VerificationStatus } from '@prisma/client';

/**
 * Verification status changes a CRM operator may make. An approved cook can
 * only be rejected (revoked), never sent back to "pending"; the CRM shows the
 * same lists. The cook's own document upload moves them to UNDER_REVIEW.
 */
export const ADMIN_VERIFICATION_STATUS_TRANSITIONS: Record<
  VerificationStatus,
  VerificationStatus[]
> = {
  [VerificationStatus.PENDING]: [
    VerificationStatus.UNDER_REVIEW,
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
  ],
  [VerificationStatus.UNDER_REVIEW]: [
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
  ],
  [VerificationStatus.APPROVED]: [VerificationStatus.REJECTED],
  [VerificationStatus.REJECTED]: [
    VerificationStatus.UNDER_REVIEW,
    VerificationStatus.APPROVED,
  ],
};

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
