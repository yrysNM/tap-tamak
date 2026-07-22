import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CancelOrderDto {
  @ApiPropertyOptional({
    description: 'Cancellation reason (e.g. payment timeout). Stored as rejectionReason.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}
