import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import { ApiErrorResponses, ApiOkEnvelope } from '../common/dto/envelope.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserDto, UserDto } from './user.dto.js';

@ApiTags('Me')
@ApiBearerAuth('access-token')
@Controller('me')
export class MeController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({
    summary: 'Current user',
    description: 'The signed-in user, including verification status (`kycStatus`) and eligibility `tier`.',
  })
  @ApiOkEnvelope(UserDto)
  @ApiErrorResponses(401, 403)
  async me(@CurrentUser() user: AuthUser): Promise<UserDto> {
    return toUserDto(await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } }));
  }
}
