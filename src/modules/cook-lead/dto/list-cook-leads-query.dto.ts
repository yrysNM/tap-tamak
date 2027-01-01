import { ApiPropertyOptional } from '@nestjs/swagger';
import { CookLeadStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { LEAD_SOURCES, LeadSource } from '../lead-source';

export class ListCookLeadsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: CookLeadStatus })
  @IsOptional()
  @IsEnum(CookLeadStatus)
  status?: CookLeadStatus;

  @ApiPropertyOptional({
    enum: LEAD_SOURCES,
    description: 'tilda: cook questionnaires, from the old Tilda page and from our site. ' +
      'site-cook: only those from our site. site: landing contact form. Omit for all.',
  })
  @IsOptional()
  @IsIn(LEAD_SOURCES)
  source?: LeadSource;

  @ApiPropertyOptional({ description: 'Case-insensitive contains match on email' })
  @IsOptional()
  @IsString()
  @MaxLength(320)
  email?: string;
}
