import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import * as CryptoJS from 'crypto-js';
import { createHash, randomBytes } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { EmailService } from '../../email/email.service';
import { resolveFrontendBaseUrl } from '../../config/frontend-url';
import { AuthorizationService } from '../../rbac/authorization.service';
import { RbacService } from '../../rbac/rbac.service';
import {
  assertActorMayAccessCompany,
  assertActorMayAccessUserRecord,
  actorIdString,
  actorCompanyIdString,
  actorDepartmentIdString,
  isCompanyAdminActor,
  isCompanyUserActor,
  isSuperAdminActor,
  isSuperStaffActor,
} from '../../auth/utils/request-actor.util';
import { CreateSuperAdminDto } from './dtos/create-super-admin.dto';
import { CreateUserDto } from './dtos/create-user.dto';
import { UpdateUserDto } from './dtos/update-user.dto';
import { UpdateMyProfileDto } from './dtos/update-my-profile.dto';
import {
  PersonRole,
  User,
  UserDocument,
  UserRoleType,
} from './schemas/user.schema';
import { normalizeOptionalEmail } from './utils/person-name.util';

@Injectable()
export class UserService {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel('Company') private companyModel: Model<any>,
    @InjectModel('Department') private departmentModel: Model<any>,
    private emailService: EmailService,
    @Inject(forwardRef(() => AuthorizationService))
    private readonly authorizationService: AuthorizationService,
    @Inject(forwardRef(() => RbacService))
    private readonly rbacService: RbacService,
  ) {}

  async createSuperAdmin(
    createSuperAdminDto: CreateSuperAdminDto,
  ): Promise<{ status: boolean; message: string; data: UserDocument }> {
    const { name, email, userName, password } = createSuperAdminDto;

    const existingUser = await this.userModel.findOne({ userName });
    if (existingUser) {
      throw new ConflictException(`User ${userName} already exists`);
    }

    // Ensure master RBAC exists before first Super Admin login (fresh DB safety).
    await this.rbacService.bootstrapRbac();
    const superAdminRole = await this.rbacService.getSuperAdminRole();

    const encryptedPassword = this.encryptPassword(password);

    // Super Admin is system-level — no company tenant.
    const superAdmin = new this.userModel({
      name,
      email,
      userName,
      password: encryptedPassword,
      roleType: 'super-admin',
      companyId: undefined,
      roleId: superAdminRole?._id,
      isSuspended: false,
    });

    const savedUser = await superAdmin.save();

    if (savedUser.email) {
      try {
        await this.emailService.sendRegistrationEmail(
          savedUser.email,
          savedUser.name,
          savedUser.userName,
          password,
        );
      } catch (error) {
        console.error('Email sending failed:', error);
      }
    }

    return {
      status: true,
      message: 'Super admin created successfully',
      data: await this.requirePopulatedUser(savedUser._id.toString()),
    };
  }

  async createUser(
    createUserDto: CreateUserDto,
    actor?: any,
  ): Promise<{ status: boolean; message: string; data: UserDocument[] }> {
    const { users } = createUserDto;

    const addedUsers: UserDocument[] = [];

    for (const u of users) {
      const existingUser = await this.userModel.findOne({
        userName: u.userName,
      });

      if (existingUser) {
        throw new ConflictException(`User ${u.userName} already exists`);
      }

      const encryptedPassword = this.encryptPassword(u.password);

      let companyOid: Types.ObjectId | undefined;
      // Company-scoped actors always bind users to their own company —
      // never trust a foreign companyId from the request body.
      if (isCompanyAdminActor(actor) || isCompanyUserActor(actor)) {
        const mine = actorCompanyIdString(actor);
        if (!mine) {
          throw new ForbiddenException('Company context is required');
        }
        if (u.companyId && String(u.companyId) !== mine) {
          throw new ForbiddenException(
            'You may only create users for your company',
          );
        }
        companyOid = new Types.ObjectId(mine);
      } else if (u.companyId) {
        // Super Admin / Super Staff may create company users only when the
        // payload explicitly includes companyId. Do NOT inherit actor.companyId.
        companyOid = new Types.ObjectId(u.companyId);
      }

      let deptId: Types.ObjectId | undefined;
      if (u.departmentId) {
        const dept = await this.departmentModel.findById(u.departmentId);
        if (!dept) {
          throw new NotFoundException(
            `Department not found for user ${u.userName}`,
          );
        }
        const deptCompanyId =
          dept.companyId != null ? String(dept.companyId) : null;
        if (!companyOid || !deptCompanyId) {
          throw new ForbiddenException(
            'Department must belong to the assigned company',
          );
        }
        if (deptCompanyId !== String(companyOid)) {
          throw new ForbiddenException(
            'You may only assign departments from your company',
          );
        }
        deptId = dept._id as Types.ObjectId;
      }

      const provisionalUser = {
        companyId: companyOid,
        roleType: companyOid
          ? UserRoleType.COMPANY_USER
          : UserRoleType.SUPER_STAFF,
      };

      if (u.roleId && actor) {
        await this.rbacService.assertRoleAssignmentAllowed(
          actor,
          provisionalUser,
          u.roleId,
        );
      }

      const newUser = new this.userModel({
        name: u.name,
        email: u.email,
        userName: u.userName,
        password: encryptedPassword,
        roleType: provisionalUser.roleType,
        companyId: companyOid,
        departmentId: deptId,
        roleId: u.roleId ? new Types.ObjectId(u.roleId) : undefined,
        isSuspended: false,
      });

      const savedUser = await newUser.save();

      addedUsers.push(
        await this.requirePopulatedUser(savedUser._id.toString()),
      );

      if (newUser.email) {
        try {
          await this.emailService.sendRegistrationEmail(
            newUser.email,
            newUser.name,
            newUser.userName,
            u.password,
          );
        } catch (error) {
          console.error('Email sending failed:', error);
        }
      }
    }

    return {
      status: true,
      message: 'Users created successfully',
      data: addedUsers,
    };
  }

  async createUserRecord(
    params: {
      name: string;
      firstName?: string;
      lastName?: string;
      email?: string;
      userName: string;
      passwordPlain: string;
      roleType?: string;
      companyId: string;
      departmentId?: string;
      roleId?: string;
      personRoles?: PersonRole[];
    },
    session?: ClientSession | null,
  ): Promise<UserDocument> {
    const existingUser = await this.userModel
      .findOne({ userName: params.userName })
      .session(session ?? null);
    if (existingUser) {
      throw new ConflictException(`User ${params.userName} already exists`);
    }

    const normalizedEmail = normalizeOptionalEmail(params.email);
    if (normalizedEmail) {
      const emailTaken = await this.userModel
        .findOne({ email: normalizedEmail })
        .session(session ?? null);
      if (emailTaken) {
        throw new ConflictException('User with this email already exists');
      }
    }

    const company = await this.companyModel
      .findById(params.companyId)
      .session(session ?? null);
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    let deptId: Types.ObjectId | undefined;
    if (params.departmentId) {
      const d = await this.departmentModel
        .findOne({ _id: params.departmentId })
        .session(session ?? null);
      if (!d) {
        throw new NotFoundException('Department not found');
      }
      const deptCompanyId = d.companyId != null ? String(d.companyId) : null;
      if (!deptCompanyId || deptCompanyId !== String(params.companyId)) {
        throw new ForbiddenException(
          'You may only assign departments from your company',
        );
      }
      deptId = d._id as Types.ObjectId;
    }

    const roleType = (params.roleType ||
      UserRoleType.COMPANY_USER) as UserRoleType;

    const doc = new this.userModel({
      name: params.name,
      ...(params.firstName ? { firstName: params.firstName } : {}),
      ...(params.lastName ? { lastName: params.lastName } : {}),
      ...(normalizedEmail ? { email: normalizedEmail } : {}),
      userName: params.userName,
      password: this.encryptPassword(params.passwordPlain),
      roleType,
      companyId: new Types.ObjectId(params.companyId),
      departmentId: deptId,
      roleId: params.roleId ? new Types.ObjectId(params.roleId) : undefined,
      personRoles: params.personRoles ?? [],
      isSuspended: false,
    });

    if (session != null) {
      return doc.save({ session });
    }
    return doc.save();
  }

  async getUser(userId: string, _actor?: any) {
    const user = await this.getPopulatedUser(userId);
    if (!user) {
      throw new NotFoundException(
        `User document with this ID: ${userId} not found`,
      );
    }

    if (_actor) {
      assertActorMayAccessUserRecord(_actor, user);
    }

    const data = await this.buildUserPayload(user);
    return { status: true, data };
  }

  // ---------------------------------------------------------------------------
  // Password setup invitations (Company Admin onboarding)
  // ---------------------------------------------------------------------------

  /** Random, unguessable password for accounts that must set their own. */
  generateUnusablePassword(): string {
    return randomBytes(24).toString('base64url');
  }

  private hashSetupToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private passwordSetupTtlHours(): number {
    const n = Number(process.env.PASSWORD_SETUP_TOKEN_TTL_HOURS);
    return Number.isFinite(n) && n > 0 ? n : 72;
  }

  /**
   * Issue a fresh single-use setup token for a user (invalidates any earlier
   * one) and email the invitation. Returns whether the email was sent.
   */
  async sendCompanyAdminInvite(
    userId: string,
  ): Promise<{ emailSent: boolean; email?: string; error?: string }> {
    const user = await this.userModel
      .findById(userId)
      .populate('companyId')
      .exec();
    if (!user) throw new NotFoundException('User not found');
    if (!user.email) {
      return { emailSent: false, error: 'User has no email address' };
    }

    // Resolve the frontend URL before issuing a token: if it is missing or
    // invalid we must not email a broken/localhost link, and must not
    // invalidate a previously issued (still valid) link either.
    let base: string;
    try {
      base = resolveFrontendBaseUrl();
    } catch (error: any) {
      console.error(`Company admin invite not sent: ${error?.message}`);
      return {
        emailSent: false,
        email: user.email,
        error:
          'the frontend URL is not configured on the server (FRONTEND_URL)',
      };
    }

    const token = randomBytes(32).toString('base64url');
    const ttlHours = this.passwordSetupTtlHours();
    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordSetupTokenHash: this.hashSetupToken(token),
          passwordSetupTokenExpiresAt: new Date(
            Date.now() + ttlHours * 3600_000,
          ),
        },
      },
    );

    const company = user.companyId as any;
    try {
      await this.emailService.sendCompanyAdminInviteEmail({
        email: user.email,
        name: user.name,
        userName: user.userName,
        companyName: company?.companyName,
        setupUrl: `${base}/set-password?token=${encodeURIComponent(token)}`,
        signInUrl: `${base}/signin?username=${encodeURIComponent(user.userName)}`,
        websiteUrl: base,
        expiresInHours: ttlHours,
      });
      return { emailSent: true, email: user.email };
    } catch (error: any) {
      console.error('Company admin invite email failed:', error);
      return {
        emailSent: false,
        email: user.email,
        error: error?.message || 'Email delivery failed',
      };
    }
  }

  private async findUserBySetupToken(token: string) {
    const raw = String(token || '').trim();
    if (!raw) return null;
    return this.userModel
      .findOne({
        passwordSetupTokenHash: this.hashSetupToken(raw),
        passwordSetupTokenExpiresAt: { $gt: new Date() },
      })
      .select('+passwordSetupTokenHash +passwordSetupTokenExpiresAt')
      .populate('companyId')
      .exec();
  }

  async verifyPasswordSetupToken(token: string) {
    const user = await this.findUserBySetupToken(token);
    if (!user) {
      throw new BadRequestException(
        'This password setup link is invalid or has expired. Ask your administrator to resend the invitation.',
      );
    }
    const company = user.companyId as any;
    return {
      status: true,
      data: {
        name: user.name,
        userName: user.userName,
        email: user.email,
        companyName: company?.companyName ?? null,
      },
    };
  }

  async completePasswordSetup(token: string, password: string) {
    if (typeof password !== 'string' || password.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }
    const user = await this.findUserBySetupToken(token);
    if (!user) {
      throw new BadRequestException(
        'This password setup link is invalid or has expired. Ask your administrator to resend the invitation.',
      );
    }
    // Single use: the token hash is removed in the same update.
    const res = await this.userModel.updateOne(
      { _id: user._id, passwordSetupTokenHash: user.passwordSetupTokenHash },
      {
        $set: { password: this.encryptPassword(password) },
        $unset: { passwordSetupTokenHash: '', passwordSetupTokenExpiresAt: '' },
      },
    );
    if (res.modifiedCount !== 1) {
      throw new BadRequestException(
        'This password setup link was already used.',
      );
    }
    return {
      status: true,
      message: 'Password set successfully. You can now sign in.',
      data: { userName: user.userName },
    };
  }

  // ---------------------------------------------------------------------------
  // Self-service profile (/users/me/profile)
  // The target is always the JWT actor — never an id from the request.
  // ---------------------------------------------------------------------------

  async getMyProfile(actor: any) {
    const userId = actorIdString(actor);
    if (!userId) throw new UnauthorizedException();
    const user = await this.userModel
      .findById(userId)
      .populate('companyId')
      .populate('departmentId')
      .populate({ path: 'roleId', select: 'roleName systemRole' })
      .exec();
    if (!user) throw new NotFoundException('User not found');
    return { status: true, data: this.toProfilePayload(user) };
  }

  async updateMyProfile(actor: any, dto: UpdateMyProfileDto) {
    const userId = actorIdString(actor);
    if (!userId) throw new UnauthorizedException();
    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException('User not found');

    const trim = (v: unknown) => (typeof v === 'string' ? v.trim() : v);
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, ''> = {};
    for (const key of [
      'firstName',
      'lastName',
      'phone',
      'bio',
      'country',
      'city',
      'avatarUrl',
    ] as const) {
      if (dto[key] !== undefined) $set[key] = trim(dto[key]);
    }

    if (dto.email !== undefined) {
      const email = normalizeOptionalEmail(dto.email);
      if (email && email !== user.email) {
        const taken = await this.userModel
          .findOne({ email, _id: { $ne: user._id } })
          .select('_id')
          .lean()
          .exec();
        if (taken) {
          throw new ConflictException('User with this email already exists');
        }
      }
      if (email) $set.email = email;
      else $unset.email = '';
    }

    // Display name: explicit `name` wins; otherwise rebuild from first/last.
    const explicitName = typeof dto.name === 'string' ? dto.name.trim() : '';
    if (explicitName) {
      $set.name = explicitName;
    } else if (dto.firstName !== undefined || dto.lastName !== undefined) {
      const first = String($set.firstName ?? user.firstName ?? '').trim();
      const last = String($set.lastName ?? user.lastName ?? '').trim();
      const combined = [first, last].filter(Boolean).join(' ');
      if (combined) $set.name = combined;
    }

    const updated = await this.userModel
      .findByIdAndUpdate(
        userId,
        Object.keys($unset).length ? { $set, $unset } : { $set },
        { returnDocument: 'after' },
      )
      .populate('companyId')
      .populate('departmentId')
      .populate({ path: 'roleId', select: 'roleName systemRole' })
      .exec();
    if (!updated) throw new NotFoundException('User not found');

    return {
      status: true,
      message: 'Profile updated successfully',
      data: this.toProfilePayload(updated),
    };
  }

  async changeMyPassword(
    actor: any,
    currentPassword: string,
    newPassword: string,
  ) {
    const userId = actorIdString(actor);
    if (!userId) throw new UnauthorizedException();
    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException('User not found');

    const stored = CryptoJS.AES.decrypt(
      user.password,
      process.env.PASS_CODE || 'default-secret',
    ).toString(CryptoJS.enc.Utf8);
    if (!stored || stored !== currentPassword) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (newPassword === currentPassword) {
      throw new BadRequestException(
        'New password must be different from the current password',
      );
    }

    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: { password: this.encryptPassword(newPassword) },
        // Any outstanding invitation link must not override the new password.
        $unset: { passwordSetupTokenHash: '', passwordSetupTokenExpiresAt: '' },
      },
    );
    return { status: true, message: 'Password changed successfully' };
  }

  private toProfilePayload(user: UserDocument) {
    const raw: any = user.toObject();
    const role =
      raw.roleId && typeof raw.roleId === 'object' ? raw.roleId : null;
    return {
      _id: raw._id,
      name: raw.name,
      firstName: raw.firstName ?? '',
      lastName: raw.lastName ?? '',
      userName: raw.userName,
      email: raw.email ?? '',
      phone: raw.phone ?? '',
      bio: raw.bio ?? '',
      country: raw.country ?? '',
      city: raw.city ?? '',
      avatarUrl: raw.avatarUrl ?? '',
      roleType: raw.roleType,
      roleName: role?.roleName ?? null,
      personRoles: raw.personRoles ?? [],
      companyId: this.sanitizeCompanyForSession(raw.companyId),
      departmentId: this.sanitizeDepartmentForSession(raw.departmentId),
      isSuspended: raw.isSuspended,
      created_at: raw.created_at,
      updated_at: raw.updated_at,
    };
  }

  async getUserByCompany(companyId: string, _actor?: any) {
    if (!_actor) {
      throw new ForbiddenException('Authentication required');
    }

    if (isSuperAdminActor(_actor)) {
      const users = await this.userModel
        .find({ companyId: new Types.ObjectId(companyId) })
        .populate('departmentId')
        .populate('companyId')
        .exec();

      return { status: true, data: users };
    }

    // company-admin: full listing inside their own company
    if (isCompanyAdminActor(_actor)) {
      assertActorMayAccessCompany(_actor, companyId);
      const users = await this.userModel
        .find({ companyId: new Types.ObjectId(companyId) })
        .populate('departmentId')
        .populate('companyId')
        .exec();

      return { status: true, data: users };
    }

    // company-user / trainer / employee: self-only
    const selfCompanyId = actorCompanyIdString(_actor);
    if (!selfCompanyId || selfCompanyId !== String(companyId)) {
      throw new ForbiddenException('You may only access your own user record');
    }

    const self = await this.userModel
      .findOne({ _id: new Types.ObjectId(String(_actor._id)) })
      .populate('departmentId')
      .populate('companyId')
      .exec();

    return { status: true, data: self ? [self] : [] };
  }

  async getUsersByDepartment(departmentId: string, _actor?: any) {
    if (!_actor) {
      throw new ForbiddenException('Authentication required');
    }

    if (isSuperAdminActor(_actor)) {
      const users = await this.userModel
        .find({ departmentId: new Types.ObjectId(departmentId) })
        .populate('departmentId')
        .populate('companyId')
        .exec();
      return { status: true, data: users };
    }

    if (isCompanyAdminActor(_actor)) {
      const dept = await this.departmentModel.findById(departmentId).lean();
      if (!dept) throw new NotFoundException('Department not found');
      assertActorMayAccessCompany(_actor, String(dept.companyId));

      const users = await this.userModel
        .find({ departmentId: new Types.ObjectId(departmentId) })
        .populate('departmentId')
        .populate('companyId')
        .exec();
      return { status: true, data: users };
    }

    // company-user / trainer / employee: self-only (department scoped)
    const selfDeptId = actorDepartmentIdString(_actor);
    if (!selfDeptId || selfDeptId !== String(departmentId)) {
      throw new ForbiddenException('You may only access your own user record');
    }

    const self = await this.userModel
      .findOne({ _id: new Types.ObjectId(String(_actor._id)) })
      .populate('departmentId')
      .populate('companyId')
      .exec();

    return { status: true, data: self ? [self] : [] };
  }

  async getAllUsers(departmentId: string, _actor?: any) {
    if (!_actor) {
      throw new ForbiddenException('Authentication required');
    }

    if (isSuperAdminActor(_actor)) {
      const departmentExist = await this.departmentModel.findById(departmentId);
      if (!departmentExist) {
        throw new NotFoundException(
          `Department document with ID: ${departmentId} not found`,
        );
      }

      const users = await this.userModel
        .find({ departmentId: new Types.ObjectId(departmentId) })
        .populate('departmentId')
        .populate('companyId')
        .exec();

      const totalUsers = users.length;

      return { status: true, total: totalUsers, data: users };
    }

    if (isCompanyAdminActor(_actor)) {
      const departmentExist = await this.departmentModel
        .findById(departmentId)
        .lean();
      if (!departmentExist) {
        throw new NotFoundException(
          `Department document with ID: ${departmentId} not found`,
        );
      }
      assertActorMayAccessCompany(_actor, String(departmentExist.companyId));

      const users = await this.userModel
        .find({ departmentId: new Types.ObjectId(departmentId) })
        .populate('departmentId')
        .populate('companyId')
        .exec();

      return {
        status: true,
        total: users.length,
        data: users,
      };
    }

    // company-user / trainer / employee: self-only (department scoped)
    const selfDeptId = actorDepartmentIdString(_actor);
    if (!selfDeptId || selfDeptId !== String(departmentId)) {
      throw new ForbiddenException('You may only access your own user record');
    }

    const self = await this.userModel
      .findOne({ _id: new Types.ObjectId(String(_actor._id)) })
      .populate('departmentId')
      .populate('companyId')
      .exec();

    return {
      status: true,
      total: self ? 1 : 0,
      data: self ? [self] : [],
    };
  }

  async getUsersByCompanyAndDepartment(
    companyId: string,
    departmentId: string,
    _actor?: any,
  ) {
    if (!_actor) {
      throw new ForbiddenException('Authentication required');
    }

    const dept = await this.departmentModel.findById(departmentId).lean();
    if (!dept) {
      throw new NotFoundException(
        `Department document with ID: ${departmentId} not found`,
      );
    }

    if (isSuperAdminActor(_actor)) {
      // no restriction
    } else if (isCompanyAdminActor(_actor)) {
      assertActorMayAccessCompany(_actor, companyId);
    } else {
      // company-user / trainer / employee: self-only
      const selfCompanyId = actorCompanyIdString(_actor);
      const selfDeptId = actorDepartmentIdString(_actor);
      if (
        !selfCompanyId ||
        !selfDeptId ||
        selfCompanyId !== String(companyId) ||
        selfDeptId !== String(departmentId)
      ) {
        throw new ForbiddenException(
          'You may only access your own user record',
        );
      }
    }

    const users = await this.userModel
      .find({
        companyId: new Types.ObjectId(companyId),
        departmentId: new Types.ObjectId(departmentId),
      })
      .populate('departmentId')
      .populate('companyId')
      .exec();

    if (!isSuperAdminActor(_actor)) {
      // self-only actors get only their own record even if department matches
      if (!isCompanyAdminActor(_actor)) {
        const self = users.find((u) => String(u._id) === String(_actor._id));
        return { status: true, data: self ? [self] : [] };
      }
    }

    return { status: true, data: users };
  }

  async deleteUser(userId: string, _actor?: any) {
    if (_actor) {
      const target = await this.userModel.findById(userId).lean();
      assertActorMayAccessUserRecord(_actor, target);
    }
    const deletedUser = await this.userModel.findByIdAndDelete(userId);
    if (!deletedUser) {
      throw new NotFoundException(`User document with ID: ${userId} not found`);
    }

    return {
      status: true,
      message: 'User document deleted successfully',
      data: deletedUser,
    };
  }

  async updateUser(updateData: UpdateUserDto, _actor?: any) {
    const { userId, password, ...updates } = updateData;
    if (!userId) {
      throw new BadRequestException('userId is required');
    }

    const target = await this.userModel.findById(userId);
    if (!target) {
      throw new NotFoundException(`User document with ID: ${userId} not found`);
    }

    if (_actor) {
      assertActorMayAccessUserRecord(_actor, target);
    }

    const payload: Record<string, unknown> = { ...updates };
    if (password) {
      payload.password = this.encryptPassword(password);
    }

    if (_actor && updates.roleId) {
      const projected = {
        ...target.toObject(),
        companyId:
          updates.companyId != null ? updates.companyId : target.companyId,
        roleType: updates.roleType ?? target.roleType,
      };
      await this.rbacService.assertRoleAssignmentAllowed(
        _actor,
        projected,
        String(updates.roleId),
      );
    }

    // Company actors must not move users across companies or escalate roleType.
    if (_actor && !isSuperAdminActor(_actor)) {
      if (
        updates.companyId != null &&
        !isSuperStaffActor(_actor) &&
        String(updates.companyId) !== actorCompanyIdString(_actor)
      ) {
        throw new ForbiddenException('You may only keep users in your company');
      }
      if (
        updates.roleType &&
        ['super-admin', 'super-staff'].includes(String(updates.roleType))
      ) {
        throw new ForbiddenException(
          'Only Super Admin may grant global system role types',
        );
      }
    }

    if (
      isSuperStaffActor(_actor) &&
      updates.companyId != null &&
      String(updates.companyId).length > 0
    ) {
      throw new ForbiddenException(
        'System users may not attach company scope to users via update',
      );
    }

    const updatedUser = await this.userModel
      .findByIdAndUpdate(userId, payload, { returnDocument: 'after' })
      .populate('departmentId')
      .populate('companyId')
      .exec();

    if (!updatedUser) {
      throw new NotFoundException(`User document with ID: ${userId} not found`);
    }

    return {
      status: true,
      message: 'User document updated successfully',
      data: updatedUser,
    };
  }

  async assignRole(
    userId: string,
    roleData: { roleId: string; companyId?: string },
    _actor?: any,
  ) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException(`User document with ID: ${userId} not found`);
    }

    if (_actor) {
      assertActorMayAccessUserRecord(_actor, user);
    }

    if (!Types.ObjectId.isValid(roleData.roleId)) {
      throw new BadRequestException('Invalid roleId');
    }

    await this.rbacService.assertRoleAssignmentAllowed(
      _actor,
      user,
      roleData.roleId,
    );

    user.roleId = new Types.ObjectId(roleData.roleId) as any;
    await user.save();

    return {
      status: true,
      message: 'Role assigned successfully',
      data: await this.getPopulatedUser(userId),
    };
  }

  async userLogin(loginData: { userName: string; password: string }) {
    const userName = String(loginData.userName || '').trim();
    // Exact match first, then case-insensitive (usernames are stored trimmed).
    let user = await this.userModel
      .findOne({ userName })
      .populate('departmentId')
      .populate('companyId')
      .populate({
        path: 'roleId',
        populate: [
          { path: 'moduleIds' },
          {
            path: 'derivedModuleIds',
            populate: [
              { path: 'masterModuleId' },
              { path: 'selectedPermissionIds' },
            ],
          },
        ],
      })
      .exec();

    if (!user && userName) {
      const escaped = userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      user = await this.userModel
        .findOne({ userName: { $regex: `^${escaped}$`, $options: 'i' } })
        .populate('departmentId')
        .populate('companyId')
        .populate({
          path: 'roleId',
          populate: [
            { path: 'moduleIds' },
            {
              path: 'derivedModuleIds',
              populate: [
                { path: 'masterModuleId' },
                { path: 'selectedPermissionIds' },
              ],
            },
          ],
        })
        .exec();
    }

    if (!user) {
      throw new UnauthorizedException('User not Exist or Wrong Credentials!');
    }

    const storedPasswordHash = CryptoJS.AES.decrypt(
      user.password,
      process.env.PASS_CODE || 'default-secret',
    );
    const storedPassword = storedPasswordHash.toString(CryptoJS.enc.Utf8);

    if (!storedPassword || storedPassword !== loginData.password) {
      throw new BadRequestException('Wrong Password');
    }

    if (user.isSuspended) {
      throw new ForbiddenException('Access denied.');
    }

    const company = user.companyId as any;

    const accessToken = jwt.sign(
      {
        userId: user._id,
        companyId: company?._id || user.companyId,
      },
      process.env.JWT_CODE,
      { expiresIn: '2d' },
    );

    const userPayload = await this.buildUserPayload(user);

    return {
      status: true,
      message: 'User Logged In successfully',
      ...userPayload,
      Token: accessToken,
    };
  }

  async reassignAccess(userId: string, _actor?: any) {
    if (_actor) {
      const target = await this.userModel.findById(userId).lean();
      assertActorMayAccessUserRecord(_actor, target);
    }
    const updatedUser = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: { isSuspended: false } },
      { returnDocument: 'after' },
    );
    if (!updatedUser) {
      throw new NotFoundException(`User with ID: ${userId} not found`);
    }

    return {
      status: true,
      message: 'Access reassigned successfully',
      data: updatedUser,
    };
  }

  async suspendUser(userId: string, suspended: boolean, _actor?: any) {
    if (_actor) {
      const target = await this.userModel.findById(userId).lean();
      assertActorMayAccessUserRecord(_actor, target);
    }
    const updated = await this.userModel.findByIdAndUpdate(
      userId,
      { $set: { isSuspended: suspended } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      throw new NotFoundException(`User with ID: ${userId} not found`);
    }

    return {
      status: true,
      message: suspended
        ? 'User suspended successfully'
        : 'User activated successfully',
      data: updated,
    };
  }

  async changePassword(userId: string, newPassword: string, actor?: any) {
    if (!userId || !newPassword) {
      throw new BadRequestException('userId and newPassword are required');
    }

    if (actor) {
      const target = await this.userModel.findById(userId).lean();
      if (!target) throw new NotFoundException('User not found');
      assertActorMayAccessUserRecord(actor, target);
    }

    const hashedPassword = this.encryptPassword(newPassword);

    const updatedUser = await this.userModel
      .findByIdAndUpdate(
        userId,
        {
          $set: { password: hashedPassword },
          $unset: {
            passwordSetupTokenHash: '',
            passwordSetupTokenExpiresAt: '',
          },
        },
        { new: true },
      )
      .select('-password');

    if (!updatedUser) {
      throw new NotFoundException('User not found');
    }

    return {
      status: true,
      message: 'Password changed successfully',
      data: updatedUser,
    };
  }

  async resetCredentials(
    userId: any,
    newUserName: string,
    newPassword: string,
  ) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');

    const existingUser = await this.userModel.findOne({
      userName: newUserName,
      _id: { $ne: userId },
    });
    if (existingUser) {
      throw new ConflictException('Username already taken');
    }

    user.userName = newUserName;
    user.password = this.encryptPassword(newPassword);
    await user.save();

    return {
      status: true,
      message: 'Credentials reset successfully',
      data: user,
    };
  }

  async findByCompany(companyId: string): Promise<UserDocument[]> {
    const result = await this.getUserByCompany(companyId);
    return result.data;
  }

  async findByDepartment(departmentId: string): Promise<UserDocument[]> {
    const result = await this.getUsersByDepartment(departmentId);
    return result.data;
  }

  async findOne(id: string, _actor?: any): Promise<UserDocument> {
    const user = await this.getPopulatedUser(id);
    if (!user) {
      throw new NotFoundException(
        `User document with this ID: ${id} not found`,
      );
    }
    return user;
  }

  async checkEmailAvailable(email: string) {
    const normalized = String(email || '')
      .trim()
      .toLowerCase();
    if (!normalized) {
      return {
        status: true,
        available: false,
        message: 'Email is required',
      };
    }
    const existing = await this.userModel
      .findOne({ email: normalized })
      .select('_id')
      .lean()
      .exec();
    return {
      status: true,
      available: !existing,
      message: existing
        ? 'User with this email already exists'
        : 'Email is available',
    };
  }

  async checkUsernameAvailable(userName: string) {
    const normalized = String(userName || '').trim();
    if (!normalized) {
      return {
        status: true,
        available: false,
        message: 'Username is required',
      };
    }
    const existing = await this.userModel
      .findOne({ userName: normalized })
      .select('_id')
      .lean()
      .exec();
    return {
      status: true,
      available: !existing,
      message: existing ? 'Username already exists' : 'Username is available',
    };
  }

  async findAll(_actor?: any): Promise<UserDocument[]> {
    if (!_actor) {
      throw new ForbiddenException('Authentication required');
    }

    if (isSuperAdminActor(_actor)) {
      return this.userModel
        .find()
        .populate('companyId')
        .populate('departmentId')
        .exec();
    }

    if (isSuperStaffActor(_actor)) {
      return this.userModel
        .find({
          $or: [{ companyId: null }, { companyId: { $exists: false } }],
        })
        .populate('companyId')
        .populate('departmentId')
        .exec();
    }

    if (isCompanyAdminActor(_actor)) {
      const companyId = actorCompanyIdString(_actor);
      if (!companyId) return [];
      return this.userModel
        .find({ companyId: new Types.ObjectId(companyId) })
        .populate('companyId')
        .populate('departmentId')
        .exec();
    }

    // company-user / trainer / employee: self-only
    const selfId = actorIdString(_actor);
    if (!selfId) return [];
    return this.userModel
      .find({ _id: new Types.ObjectId(selfId) })
      .populate('companyId')
      .populate('departmentId')
      .exec();
  }

  async update(
    id: string,
    updateUserDto: UpdateUserDto,
    actor?: any,
  ): Promise<UserDocument> {
    const { userId: _omit, ...rest } = updateUserDto;
    const result = await this.updateUser({ userId: id, ...rest }, actor);
    return result.data;
  }

  async remove(id: string, actor?: any): Promise<void> {
    await this.deleteUser(id, actor);
  }

  private async buildUserPayload(
    user: UserDocument,
  ): Promise<Record<string, unknown>> {
    const raw = user.toObject();
    delete raw.password;
    delete raw.__v;

    const { companyId, departmentId, ...rest } = raw;
    const access = await this.authorizationService.buildAccessForUser(raw);

    return {
      ...rest,
      companyId: this.sanitizeCompanyForSession(companyId),
      departmentId: this.sanitizeDepartmentForSession(departmentId),
      access,
    };
  }

  private sanitizeCompanyForSession(company: any): unknown {
    if (company == null) return null;
    if (typeof company !== 'object') return company;
    if (!('companyName' in company) && company._id) {
      return { _id: company._id };
    }
    return {
      _id: company._id,
      companyName: company.companyName,
      shortName: company.shortName,
      address: company.address,
      contactNo: company.contactNo,
      email: company.email,
      status: company.status,
      companyLogo: company.companyLogo,
      created_at: company.created_at,
      updated_at: company.updated_at,
    };
  }

  private sanitizeDepartmentForSession(dept: any): unknown {
    if (dept == null) return null;
    if (typeof dept !== 'object') return dept;
    if (!('departmentName' in dept) && dept._id) {
      return { _id: dept._id };
    }
    return {
      _id: dept._id,
      departmentName: dept.departmentName,
      shortName: dept.shortName,
      created_at: dept.created_at,
      updated_at: dept.updated_at,
    };
  }

  private encryptPassword(password: string) {
    return CryptoJS.AES.encrypt(
      password,
      process.env.PASS_CODE || 'default-secret',
    ).toString();
  }

  private async getPopulatedUser(userId: string) {
    return this.userModel
      .findById(userId)
      .populate('departmentId')
      .populate('companyId')
      .exec();
  }

  private async requirePopulatedUser(userId: string) {
    const user = await this.getPopulatedUser(userId);
    if (!user) {
      throw new NotFoundException(`User document with ID: ${userId} not found`);
    }

    return user;
  }
}
