import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AdminCancelOrderDto {
  @ApiProperty({ description: 'Why the order is cancelled. Stored as rejectionReason, visible to the customer and the cook' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  rejectionReason!: string;
}
