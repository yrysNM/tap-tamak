import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SiteEventType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { siteSource } from '../site-source';

export const SITE_PAGES = ['home', 'cook'] as const;
export const SITE_LANGS = ['ru', 'kk'] as const;
export const SITE_BUTTONS = [
  'app_store',
  'google_play',
  'cook_open',
  'cook_form',
  'cook_send',
  'contact_send',
  'phone',
  'email',
] as const;
export const SITE_PLACES = [
  'header',
  'hero',
  'app',
  'cook',
  'contact',
  'form',
  'footer',
] as const;

export class CreateSiteEventDto {
  @ApiProperty({ description: 'Random id kept in the browser' })
  @IsUUID()
  visitorId: string;

  @ApiProperty({ enum: SiteEventType })
  @IsEnum(SiteEventType)
  type: SiteEventType;

  @ApiProperty({ enum: SITE_PAGES })
  @IsIn(SITE_PAGES)
  page: (typeof SITE_PAGES)[number];

  @ApiProperty({ enum: SITE_LANGS })
  @IsIn(SITE_LANGS)
  lang: (typeof SITE_LANGS)[number];

  @ApiPropertyOptional({
    description:
      'utm_source or the referring site, "direct" if neither. Only on the first view after the site was opened.',
    example: 'instagram',
  })
  @IsOptional()
  @Transform(({ value }) => siteSource(value))
  @IsString()
  @MaxLength(100)
  source?: string;

  @ApiPropertyOptional({ enum: SITE_BUTTONS, description: 'Clicks only' })
  @ValidateIf((dto: CreateSiteEventDto) => dto.type === SiteEventType.CLICK)
  @IsIn(SITE_BUTTONS)
  button?: (typeof SITE_BUTTONS)[number];

  @ApiPropertyOptional({ enum: SITE_PLACES, description: 'Clicks only' })
  @ValidateIf((dto: CreateSiteEventDto) => dto.type === SiteEventType.CLICK)
  @IsIn(SITE_PLACES)
  place?: (typeof SITE_PLACES)[number];
}
