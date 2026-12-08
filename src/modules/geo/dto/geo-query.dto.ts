import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

const LANGS = ['ru', 'kk', 'en'] as const;

export class GeoSearchQueryDto {
  @ApiProperty({ example: 'Абая 150' })
  @IsString()
  @Length(2, 200)
  q!: string;

  @ApiPropertyOptional({ description: 'Bias latitude (default: Almaty center)' })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  @ApiPropertyOptional({ description: 'Bias longitude (default: Almaty center)' })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  lng?: number;

  @ApiPropertyOptional({ default: 8, minimum: 1, maximum: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(15)
  limit?: number;

  @ApiPropertyOptional({ enum: LANGS, default: 'ru' })
  @IsOptional()
  @IsIn(LANGS as unknown as string[])
  lang?: string;
}

export class GeoReverseQueryDto {
  @ApiProperty()
  @Type(() => Number)
  @IsLatitude()
  lat!: number;

  @ApiProperty()
  @Type(() => Number)
  @IsLongitude()
  lng!: number;

  @ApiPropertyOptional({ enum: LANGS, default: 'ru' })
  @IsOptional()
  @IsIn(LANGS as unknown as string[])
  lang?: string;
}
