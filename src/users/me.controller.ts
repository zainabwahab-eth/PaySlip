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
  OnboardingDto,
  SalaryIncomeDto,
  UpdateNameDto,
  UpdateProfileDto,
  UpdateSalaryDateDto,
  UpdateSalaryIncomeDto,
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

  @Get('onboarding')
  @ApiOperation({
    summary: 'Onboarding progress',
    description:
      '"Complete Account Setup": step 1 sign up, step 2 profile and identity verification, step 3 the setup ' +
      'checklist (salary income source, first wallet, first beneficiary, first split rule), each with `done`, ' +
      'plus a percentage and which button to show next.',
  })
  @ApiOkEnvelope(OnboardingDto)
  @ApiErrorResponses(401, 403)
  onboarding(@CurrentUser() user: AuthUser): Promise<OnboardingDto> {
    return this.users.onboarding(user.id);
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

  @Patch('name')
  @ApiOperation({
    summary: 'Change your name',
    description:
      'First and last name (Profile Details, "Full Name"). The email can\'t be changed. Your verified identity ' +
      'is not re-checked against the new name.',
  })
  @ApiOkEnvelope(UserDto)
  @ApiErrorResponses(400, 401, 403)
  async updateName(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateNameDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<UserDto> {
    return toUserDto(
      await this.users.updateName(user.id, dto.firstName, dto.lastName, meta),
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

  @Get('salary-income')
  @ApiOperation({
    summary: 'Salary income source',
    description:
      'Salary setup step 1 ("Salary Income Source"): employer, usual monthly salary (kobo) and expected payday, ' +
      'with the next expected salary date. `complete` is true once all three are set. All informational: splits ' +
      'run when salary actually arrives, on the amount that arrives.',
  })
  @ApiOkEnvelope(SalaryIncomeDto)
  @ApiErrorResponses(401, 403)
  salaryIncome(@CurrentUser() user: AuthUser): Promise<SalaryIncomeDto> {
    return this.users.salaryIncome(user.id);
  }

  @Patch('salary-income')
  @ApiOperation({
    summary: 'Set salary income source',
    description:
      'Saves the employer, usual monthly salary (kobo) and expected payday of month. Send any of the three; at ' +
      'least one is required. The salary setup screen sends all three.',
  })
  @ApiOkEnvelope(SalaryIncomeDto)
  @ApiErrorResponses(400, 401, 403)
  updateSalaryIncome(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateSalaryIncomeDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SalaryIncomeDto> {
    return this.users.updateSalaryIncome(user.id, dto, meta);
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
