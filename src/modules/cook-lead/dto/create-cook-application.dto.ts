import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  COOK_EXPERIENCE,
  COOK_FOODS,
  COOK_FORM_LANGS,
  CookExperience,
  CookFood,
  CookFormLang,
  normalizeKzPhone,
} from '../cook-application';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** An empty optional field of a web form arrives as '' and means "not filled in". */
const trimToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

export class CreateCookApplicationDto {
  @ApiProperty({ example: 'Айгүл' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiProperty({ example: '+7 701 123 45 67' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeKzPhone(value) : value,
  )
  @IsString()
  @Matches(/^\+7\d{10}$/, { message: 'phone must be a Kazakhstan number' })
  phone: string;

  @ApiPropertyOptional({ example: 'cook@example.com' })
  @Transform(trimToUndefined)
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @ApiPropertyOptional({ example: 'Алматы' })
  @Transform(trimToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  city?: string;

  @ApiProperty({ enum: Object.keys(COOK_EXPERIENCE) })
  @IsIn(Object.keys(COOK_EXPERIENCE))
  experience: CookExperience;

  @ApiProperty({ enum: Object.keys(COOK_FOODS), isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(Object.keys(COOK_FOODS), { each: true })
  foods: CookFood[];

  @ApiPropertyOptional({ enum: Object.keys(COOK_FORM_LANGS) })
  @IsOptional()
  @IsIn(Object.keys(COOK_FORM_LANGS))
  lang?: CookFormLang;

  @ApiPropertyOptional({
    description:
      'Spam trap: a hidden form field that people leave empty. A filled one is not saved.',
  })
  @IsOptional()
  @IsString()
  website?: string;
}
