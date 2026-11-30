// TEST/hr/supplier/dtos/update-supplier.dto.ts
import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CreateSupplierDto } from './create-supplier.dto';
import { SupplierCertificationDto } from './supplier-certification.dto';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpdateSupplierCertificationDto extends OmitType(
  SupplierCertificationDto,
  ['certificateNumber', 'documentUrl'] as const,
) {
  @ApiProperty({ example: 'CERT-2024-001' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  certificateNumber: string;

  @ApiPropertyOptional({
    description:
      'Omit to keep the stored document for this catalogueId. Required for newly added certifications.',
  })
  @IsOptional()
  @IsString()
  documentUrl?: string;
}

/**
 * Editable supplier details. Ownership (company, department, createdBy),
 * workflow and approval fields are intentionally not accepted here.
 * Omitted or null fields keep their stored value; an empty string clears
 * an optional text field.
 */
export class UpdateSupplierDto extends PartialType(
  PickType(CreateSupplierDto, [
    'products',
    'productServiceOffered',
    'address',
    'supplierType',
    'contactPerson',
    'contactNo',
    'riskCategory',
  ] as const),
) {
  @ApiPropertyOptional()
  @ValidateIf((_dto, value) => value !== undefined)
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  supplierName?: string;

  @ApiPropertyOptional({
    type: [UpdateSupplierCertificationDto],
    description:
      'Full certification list. Omit to leave certifications unchanged.',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateSupplierCertificationDto)
  certifications?: UpdateSupplierCertificationDto[];
}

export class ApproveSupplierDto {
  @ApiProperty({ example: '507f1f77bcf86cd799439011' })
  @IsString()
  id: string;

  @ApiProperty({ example: 'John Doe' })
  @IsString()
  approvedBy: string;

  @ApiPropertyOptional({ example: 'Approved raw material supply scope' })
  @IsOptional()
  @IsString()
  approvedScope?: string;
}

export class DisapproveSupplierDto {
  @ApiProperty({ example: '507f1f77bcf86cd799439011' })
  @IsString()
  id: string;

  @ApiProperty({ example: 'John Doe' })
  @IsString()
  disapprovedBy: string;

  @ApiProperty({ example: 'Quality issues' })
  @IsString()
  Reason: string;
}
