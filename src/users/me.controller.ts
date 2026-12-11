import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  NextSalaryDateDto,
  UpdateProfileDto,
  UpdateSalaryDateDto,
} from './profile.dto.js';
import { toUserDto, UserDto } from './user.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('Me')
@ApiBearerAuth('access-token')
@Controller('me')
export class MeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Current user',
    description:
      'The signed-in user, including verification status (`kycStatus`) and eligibility `tier`.',
  })
  @ApiOkEnvelope(UserDto)
  @ApiErrorResponses(401, 403)
  async me(@CurrentUser() user: AuthUser): Promise<UserDto> {
    return toUserDto(
      await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
    );
  }

  @Patch('profile')
  @ApiOperation({
    summary: 'Set country and phone',
    description:
      'Step 1 of verification ("Profile basics"). Both fields are required; the phone is checked against the ' +
      "country's format. The country cannot change once the ID has been verified.",
  })
  @ApiOkEnvelope(UserDto)
  @ApiErrorResponses(400, 401, 403, 409)
  async updateProfile(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateProfileDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<UserDto> {
    return toUserDto(
      await this.users.updateProfile(user.id, dto.country, dto.phone, meta),
    );
  }

  @Patch('salary-date')
  @ApiOperation({
    summary: 'Set expected salary day',
    description:
      'Day of the month (1-31) salary usually arrives. Display only: splits run when salary actually arrives.',
  })
  @ApiOkEnvelope(NextSalaryDateDto)
  @ApiErrorResponses(400, 401, 403)
  setSalaryDate(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateSalaryDateDto,
  ): Promise<NextSalaryDateDto> {
    return this.users.setSalaryDay(user.id, dto.expectedSalaryDay);
  }

  @Get('next-salary-date')
  @ApiOperation({
    summary: 'Next expected salary date',
    description:
      'Computed from the expected salary day in Lagos time. A day the month does not have uses the last day ' +
      '(31 → 28 or 29 Feb). All fields are null until a salary day is set.',
  })
  @ApiOkEnvelope(NextSalaryDateDto)
  @ApiErrorResponses(401, 403)
  nextSalaryDate(@CurrentUser() user: AuthUser): Promise<NextSalaryDateDto> {
    return this.users.nextSalaryDate(user.id);
  }
}
