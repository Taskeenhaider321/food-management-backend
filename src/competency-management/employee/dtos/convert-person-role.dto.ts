import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { CONVERTIBLE_ROLES } from '../role-conversion/role-conversion.rules';
import type { ConvertibleRole } from '../role-conversion/role-conversion.rules';

/**
 * Only the fields a conversion may need. Anything already on record is reused
 * by the server, so every field is optional here; the service enforces the
 * target role's required fields after merging with the existing record.
 */
export class ConvertRoleUserDto {
  @ApiPropertyOptional({ example: 'ali@test.com' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  departmentId?: string;
}

export class ConvertRoleProfileDto {
  @ApiPropertyOptional({
    enum: ['male', 'female', 'other', 'prefer-not-to-say'],
  })
  @IsOptional()
  @IsIn(['male', 'female', 'other', 'prefer-not-to-say'])
  gender?: string;

  @ApiPropertyOptional({ description: 'Designation stored on the profile' })
  @IsOptional()
  @IsString()
  designation?: string;
}

export class ConvertRoleEmployeeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  designation?: string;
}

export class ConvertRoleTrainerDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  specialities?: string[];
}

export class ConvertRoleAuditorDto {
  @ApiPropertyOptional({ enum: ['Lead Auditor', 'Staff Auditor'] })
  @IsOptional()
  @IsIn(['Lead Auditor', 'Staff Auditor'])
  roleInTeam?: string;

  @ApiPropertyOptional({ enum: ['internal', 'external'] })
  @IsOptional()
  @IsIn(['internal', 'external'])
  auditorType?: string;
}

export class ConvertPersonRoleDto {
  @ApiProperty({ enum: CONVERTIBLE_ROLES })
  @IsIn(CONVERTIBLE_ROLES)
  sourceRole: ConvertibleRole;

  @ApiProperty({ description: 'Employee, Trainer or Internal Auditor _id' })
  @IsMongoId()
  sourceId: string;

  @ApiProperty({ enum: CONVERTIBLE_ROLES })
  @IsIn(CONVERTIBLE_ROLES)
  targetRole: ConvertibleRole;

  @ApiPropertyOptional({ type: ConvertRoleUserDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConvertRoleUserDto)
  user?: ConvertRoleUserDto;

  @ApiPropertyOptional({ type: ConvertRoleProfileDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConvertRoleProfileDto)
  profile?: ConvertRoleProfileDto;

  @ApiPropertyOptional({ type: ConvertRoleEmployeeDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConvertRoleEmployeeDto)
  employee?: ConvertRoleEmployeeDto;

  @ApiPropertyOptional({ type: ConvertRoleTrainerDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConvertRoleTrainerDto)
  trainer?: ConvertRoleTrainerDto;

  @ApiPropertyOptional({ type: ConvertRoleAuditorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConvertRoleAuditorDto)
  auditor?: ConvertRoleAuditorDto;
}
