import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Express } from 'express';
import { Prisma, VerificationStatus } from '@prisma/client';
import { PrismaService } from '../../core/database/prisma.service';
import { StorageService } from '../../core/storage/storage.service';
import { SubmitCookVerificationDto } from './dto/submit-cook-verification.dto';
import { assertAdminVerificationTransition } from './verification-status-transitions';

const IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const PDF_MIME = 'application/pdf';
const MAX_KITCHEN_PHOTOS = 6;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_PDF_BYTES = 15 * 1024 * 1024;

function extForImageMime(mime: string): string {
  switch (mime) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    default:
      return '';
  }
}

function isAllowedCertificateMime(mime: string): boolean {
  return IMAGE_MIMES.has(mime) || mime === PDF_MIME;
}

function extForCertificateMime(mime: string): string {
  if (mime === PDF_MIME) {
    return '.pdf';
  }
  return extForImageMime(mime);
}

/** Treat legacy empty / whitespace-only DB values as absent. */
function healthCertPathOrNull(
  stored: string | null | undefined,
): string | null {
  if (stored == null || stored.trim() === '') {
    return null;
  }
  return stored;
}

/**
 * Older DBs (or pending migrations) keep `healthCertUrl` NOT NULL; use '' for “no file”.
 * Nullable columns accept '' as well.
 */
function healthCertPathForDb(path: string | null): string {
  return healthCertPathOrNull(path) ?? '';
}

export interface VerificationUploadResult {
  verificationStatus: VerificationStatus;
  latitude: number | null;
  longitude: number | null;
  kitchenPhotoUrls: string[];
  healthCertUrl: string | null;
  certificateUrl: string;
}

export interface CookVerificationStatusResponse {
  verificationStatus: VerificationStatus;
  businessName: string;
  latitude: number | null;
  longitude: number | null;
  documents: {
    kitchenPhotoUrls: string[];
    healthCertUrl: string | null;
    certificateUrl: string;
    rejectionReason: string | null;
    submittedAt: Date;
    updatedAt: Date;
  } | null;
}

type CookForVerification = Prisma.CookGetPayload<{
  select: {
    id: true;
    userId: true;
    businessName: true;
    verificationStatus: true;
    latitude: true;
    longitude: true;
    verification: true;
  };
}>;

type CookForCrm = Prisma.CookGetPayload<{
  select: {
    id: true;
    businessName: true;
    verificationStatus: true;
    latitude: true;
    longitude: true;
    user: {
      select: {
        id: true;
        phone: true;
        firstName: true;
        lastName: true;
        email: true;
      };
    };
    verification: true;
  };
}>;

@Injectable()
export class CookVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private toPublicUrls(paths: string[]): string[] {
    return paths.map((p) => this.storage.getPublicUrl(p));
  }

  /**
   * Keep Cook reads resilient when local DB lags behind latest Prisma schema:
   * select only fields this service actually needs.
   */
  private readonly cookWithVerificationSelect = {
    id: true,
    userId: true,
    businessName: true,
    verificationStatus: true,
    latitude: true,
    longitude: true,
    verification: true,
  } satisfies Prisma.CookSelect;

  private readonly cookCrmSelect = {
    id: true,
    businessName: true,
    verificationStatus: true,
    latitude: true,
    longitude: true,
    user: {
      select: {
        id: true,
        phone: true,
        firstName: true,
        lastName: true,
        email: true,
      },
    },
    verification: true,
  } satisfies Prisma.CookSelect;

  private mapVerificationDocumentsToPublic(v: {
    kitchenPhotoUrls: string[];
    healthCertUrl: string | null;
    certificateUrl: string;
    rejectionReason: string | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    const healthRel = healthCertPathOrNull(v.healthCertUrl);
    return {
      kitchenPhotoUrls: this.toPublicUrls(v.kitchenPhotoUrls),
      healthCertUrl: healthRel
        ? this.storage.getPublicUrl(healthRel)
        : null,
      certificateUrl: this.storage.getPublicUrl(v.certificateUrl),
      rejectionReason: v.rejectionReason,
      submittedAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  }

  /**
   * Every cook user must have a `Cook` row. Legacy signups (or role changes)
   * may have `User.role === COOK` without a profile; create one using the name on file.
   */
  private async loadCookForUserOrCreate(userId: string) {
    let cook = await this.prisma.cook.findUnique({
      where: { userId },
      select: this.cookWithVerificationSelect,
    });
    if (cook) {
      return cook;
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    await this.prisma.cook.create({
      data: {
        userId,
        businessName: user.firstName.trim() || 'Cook',
      },
    });
    cook = await this.prisma.cook.findUnique({
      where: { userId },
      select: this.cookWithVerificationSelect,
    });
    if (!cook) {
      throw new NotFoundException('Cook profile not found');
    }
    return cook;
  }

  async getStatusForUser(
    userId: string,
  ): Promise<CookVerificationStatusResponse> {
    const cook = await this.loadCookForUserOrCreate(userId);
    return {
      verificationStatus: cook.verificationStatus,
      businessName: cook.businessName,
      latitude: cook.latitude,
      longitude: cook.longitude,
      documents: cook.verification
        ? this.mapVerificationDocumentsToPublic(cook.verification)
        : null,
    };
  }

  async submitForUser(
    userId: string,
    files: {
      kitchenPhotos?: Express.Multer.File[];
      healthCert?: Express.Multer.File[];
      certificate?: Express.Multer.File[];
    },
    location: SubmitCookVerificationDto,
  ): Promise<VerificationUploadResult> {
    const cook = await this.loadCookForUserOrCreate(userId);
    return this.submitDocuments(cook, files, location);
  }

  async submitDocuments(
    cook: Pick<CookForVerification, 'id'>,
    files: {
      kitchenPhotos?: Express.Multer.File[];
      healthCert?: Express.Multer.File[];
      certificate?: Express.Multer.File[];
    },
    location: SubmitCookVerificationDto,
  ): Promise<VerificationUploadResult> {
    const kitchen = files.kitchenPhotos ?? [];
    const health = files.healthCert?.[0];
    const cert = files.certificate?.[0];

    if (kitchen.length < 1 || kitchen.length > MAX_KITCHEN_PHOTOS) {
      throw new BadRequestException(
        `kitchenPhotos must contain between 1 and ${MAX_KITCHEN_PHOTOS} images`,
      );
    }
    if (!cert) {
      throw new BadRequestException('certificate is required');
    }

    for (const f of kitchen) {
      if (!IMAGE_MIMES.has(f.mimetype)) {
        throw new BadRequestException(
          `Kitchen photo must be JPEG, PNG, or WebP (got ${f.mimetype})`,
        );
      }
      if (f.size > MAX_PHOTO_BYTES) {
        throw new BadRequestException('Each kitchen photo must be at most 8MB');
      }
    }
    if (health) {
      if (health.mimetype !== PDF_MIME) {
        throw new BadRequestException(
          `Expected PDF for healthCert (got ${health.mimetype})`,
        );
      }
      if (health.size > MAX_PDF_BYTES) {
        throw new BadRequestException('Each PDF must be at most 15MB');
      }
    }
    if (!isAllowedCertificateMime(cert.mimetype)) {
      throw new BadRequestException(
        `Certificate must be JPEG, PNG, WebP, or PDF (got ${cert.mimetype})`,
      );
    }
    if (cert.mimetype === PDF_MIME) {
      if (cert.size > MAX_PDF_BYTES) {
        throw new BadRequestException('Certificate PDF must be at most 15MB');
      }
    } else if (cert.size > MAX_PHOTO_BYTES) {
      throw new BadRequestException('Certificate image must be at most 8MB');
    }

    const existing = await this.prisma.cookVerification.findUnique({
      where: { cookId: cook.id },
    });
    const oldPaths: string[] = [];
    if (existing) {
      oldPaths.push(...existing.kitchenPhotoUrls);
      const prevHealth = healthCertPathOrNull(existing.healthCertUrl);
      if (health && prevHealth) {
        oldPaths.push(prevHealth);
      }
      oldPaths.push(existing.certificateUrl);
    }

    const kitchenPaths: string[] = [];
    for (let i = 0; i < kitchen.length; i++) {
      const f = kitchen[i];
      const ext = extForImageMime(f.mimetype);
      const rel = await this.storage.saveVerificationFile(
        cook.id,
        'kitchen',
        i,
        f.buffer,
        ext,
      );
      kitchenPaths.push(rel);
    }

    let healthPath: string | null = null;
    if (health) {
      healthPath = await this.storage.saveVerificationFile(
        cook.id,
        'healthCert',
        undefined,
        health.buffer,
        '.pdf',
      );
    } else if (existing) {
      healthPath = healthCertPathOrNull(existing.healthCertUrl);
    }
    const certPath = await this.storage.saveVerificationFile(
      cook.id,
      'certificate',
      undefined,
      cert.buffer,
      extForCertificateMime(cert.mimetype),
    );

    await this.storage.removeStoredFiles(oldPaths);

    await this.prisma.$transaction([
      this.prisma.cookVerification.upsert({
        where: { cookId: cook.id },
        create: {
          cookId: cook.id,
          kitchenPhotoUrls: kitchenPaths,
          healthCertUrl: healthCertPathForDb(healthPath),
          certificateUrl: certPath,
        },
        update: {
          kitchenPhotoUrls: kitchenPaths,
          healthCertUrl: healthCertPathForDb(healthPath),
          certificateUrl: certPath,
          rejectionReason: null,
        },
      }),
      this.prisma.cook.updateMany({
        where: { id: cook.id },
        data: {
          verificationStatus: VerificationStatus.UNDER_REVIEW,
          latitude: location.latitude,
          longitude: location.longitude,
        },
      }),
    ]);

    return {
      verificationStatus: VerificationStatus.UNDER_REVIEW,
      latitude: location.latitude,
      longitude: location.longitude,
      kitchenPhotoUrls: this.toPublicUrls(kitchenPaths),
      healthCertUrl: healthPath
        ? this.storage.getPublicUrl(healthPath)
        : null,
      certificateUrl: this.storage.getPublicUrl(certPath),
    };
  }

  async findManyForCrm(query: {
    page: number;
    limit: number;
    status?: VerificationStatus;
  }) {
    const { page, limit, status } = query;
    const where: Prisma.CookWhereInput = {};
    if (status !== undefined) {
      where.verificationStatus = status;
    }

    const [total, cooks] = await this.prisma.$transaction([
      this.prisma.cook.count({ where }),
      this.prisma.cook.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        select: this.cookCrmSelect,
      }),
    ]);

    const items = cooks.map((c) => this.mapCookVerificationRow(c));
    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async findOneForCrm(cookId: string) {
    const cook = await this.prisma.cook.findUnique({
      where: { id: cookId },
      select: this.cookCrmSelect,
    });
    if (!cook) {
      throw new NotFoundException('Cook not found');
    }
    return this.mapCookVerificationRow(cook);
  }

  private mapCookVerificationRow(
    cook: CookForCrm,
  ) {
    const v = cook.verification;
    return {
      cookId: cook.id,
      businessName: cook.businessName,
      verificationStatus: cook.verificationStatus,
      latitude: cook.latitude,
      longitude: cook.longitude,
      user: cook.user,
      documents: v ? this.mapVerificationDocumentsToPublic(v) : null,
    };
  }

  async updateStatusByAdmin(
    cookId: string,
    status: VerificationStatus,
    rejectionReason?: string,
  ) {
    const cook = await this.prisma.cook.findUnique({
      where: { id: cookId },
      select: this.cookWithVerificationSelect,
    });
    if (!cook) {
      throw new NotFoundException('Cook not found');
    }
    if (!cook.verification) {
      throw new ConflictException('Cook has not submitted verification documents yet');
    }
    assertAdminVerificationTransition(cook.verificationStatus, status);

    if (status === VerificationStatus.REJECTED) {
      if (!rejectionReason?.trim()) {
        throw new BadRequestException(
          'rejectionReason is required when status is REJECTED',
        );
      }
    }

    await this.prisma.$transaction([
      this.prisma.cook.updateMany({
        where: { id: cookId },
        data: { verificationStatus: status },
      }),
      this.prisma.cookVerification.update({
        where: { cookId },
        data: {
          rejectionReason:
            status === VerificationStatus.REJECTED
              ? rejectionReason!.trim()
              : null,
        },
      }),
    ]);

    const updated = await this.prisma.cook.findUnique({
      where: { id: cookId },
      select: this.cookCrmSelect,
    });
    if (!updated) {
      throw new NotFoundException('Cook not found');
    }
    return this.mapCookVerificationRow(updated);
  }
}
