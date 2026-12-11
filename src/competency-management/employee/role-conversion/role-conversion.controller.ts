import { Body, Controller, Get, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { ConvertPersonRoleDto } from '../dtos/convert-person-role.dto';
import { RoleConversionService } from './role-conversion.service';

/**
 * Convert an existing person between Employee, Trainer and Auditor.
 *
 * Authorization: JWT via the global guard, then in the service — company
 * isolation plus RBAC keys for editing the source role and creating the
 * target role (see ROLE_PERMISSION_KEYS), so existing role assignments keep
 * working without reseeding permissions.
 */
@ApiTags('People')
@Controller('people/role-conversion')
export class RoleConversionController {
  constructor(private readonly roleConversionService: RoleConversionService) {}

  @Get(':sourceRole/:sourceId')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Preview role conversion: target roles, prefilled and missing required fields',
  })
  @ApiParam({ name: 'sourceRole', enum: ['employee', 'trainer', 'auditor'] })
  @ApiParam({
    name: 'sourceId',
    description: 'Employee, Trainer or Internal Auditor _id',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'Conversion options' })
  async preview(
    @Param('sourceRole') sourceRole: string,
    @Param('sourceId') sourceId: string,
    @CurrentUser() actor: any,
  ) {
    return this.roleConversionService.preview(sourceRole, sourceId, actor);
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Convert a person to another role (same user and profile)',
  })
  @ApiResponse({ status: HttpStatus.CREATED, description: 'Converted' })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Unsupported conversion or missing required fields',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'Already holds the target role, or active assignments block it',
  })
  async convert(@Body() dto: ConvertPersonRoleDto, @CurrentUser() actor: any) {
    return this.roleConversionService.convert(dto, actor);
  }
}
