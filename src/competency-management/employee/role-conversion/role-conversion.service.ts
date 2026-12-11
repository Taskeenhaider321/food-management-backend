import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ProfileService } from '../../../admin-management/profile/profile.service';
import {
  User,
  UserDocument,
} from '../../../admin-management/users/schemas/user.schema';
import {
  Profile,
  ProfileDocument,
} from '../../../admin-management/profile/schemas/profile.schema';
import {
  Department,
  DepartmentDocument,
} from '../../../admin-management/department/schemas/department.schema';
import { Employee, EmployeeDocument } from '../schemas/employee.schema';
import { Trainer, TrainerDocument } from '../../trainer/schemas/trainer.schema';
import {
  InternalAuditor,
  InternalAuditorDocument,
} from '../../../internal-audit/internal-auditor/schemas/internal-auditor.schema';
import { MonthlyTrainingPlan } from '../../monthly-training-plan/schemas/monthly-training-plan.schema';
import { YearlyAuditingPlan } from '../../../internal-audit/yearly-auditing-plan/schemas/yearly-auditing-plan.schema';
import { MonthlyAuditingPlan } from '../../../internal-audit/monthly-auditing-plan/schemas/monthly-auditing-plan.schema';
import { assertActorMayAccessCompanyResource } from '../../utils/competency-tenant.util';
import { ConvertPersonRoleDto } from '../dtos/convert-person-role.dto';
import {
  CONVERTIBLE_ROLES,
  ConversionInput,
  ConvertibleRole,
  FieldOption,
  PersonSnapshot,
  ProfileDoc,
  ROLE_LABELS,
  allowedTargetRoles,
  conversionPermissionError,
  describeTargetFields,
  droppedFieldLabels,
  isConvertibleRole,
  isSupportedConversion,
  mergeDocs,
  mergeUnique,
  nextPersonRoles,
  nextRoleType,
  preservedFieldLabels,
  resolveConversionValues,
} from './role-conversion.rules';

type Lean = Record<string, any> & { _id: Types.ObjectId };

interface ConversionContext {
  sourceRole: ConvertibleRole;
  source: Lean;
  profile: Lean;
  user: Lean;
  /** Roles this person actually holds (from the role collections). */
  heldRoles: ConvertibleRole[];
}

const POPULATE_PERSON = {
  path: 'profileId',
  populate: {
    path: 'userId',
    populate: ['companyId', 'departmentId'],
  },
};

function article(label: string) {
  return /^[aeiou]/i.test(label) ? 'an' : 'a';
}

@Injectable()
export class RoleConversionService {
  constructor(
    @InjectModel(Employee.name) private employeeModel: Model<EmployeeDocument>,
    @InjectModel(Trainer.name) private trainerModel: Model<TrainerDocument>,
    @InjectModel(InternalAuditor.name)
    private auditorModel: Model<InternalAuditorDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Department.name)
    private departmentModel: Model<DepartmentDocument>,
    @InjectModel(MonthlyTrainingPlan.name)
    private monthlyTrainingPlanModel: Model<any>,
    @InjectModel(YearlyAuditingPlan.name)
    private yearlyAuditingPlanModel: Model<any>,
    @InjectModel(MonthlyAuditingPlan.name)
    private monthlyAuditingPlanModel: Model<any>,
    private readonly profileService: ProfileService,
  ) {}

  private roleModel(role: ConvertibleRole): Model<any> {
    switch (role) {
      case 'employee':
        return this.employeeModel;
      case 'trainer':
        return this.trainerModel;
      case 'auditor':
        return this.auditorModel;
    }
  }

  // ── Loading & checks ────────────────────────────────────────────────

  private async loadContext(
    sourceRole: unknown,
    sourceId: string,
  ): Promise<ConversionContext> {
    if (!isConvertibleRole(sourceRole)) {
      throw new BadRequestException(
        `Unsupported role "${String(sourceRole)}". Use one of: ${CONVERTIBLE_ROLES.join(', ')}`,
      );
    }
    if (!Types.ObjectId.isValid(sourceId)) {
      throw new BadRequestException('Invalid person id');
    }
    const label = ROLE_LABELS[sourceRole];
    const source = (await this.roleModel(sourceRole)
      .findById(sourceId)
      .lean()
      .exec()) as Lean | null;
    if (!source) {
      throw new NotFoundException(`${label} not found`);
    }
    const profile = (await this.profileModel
      .findById(source.profileId)
      .lean()
      .exec()) as Lean | null;
    if (!profile) {
      throw new NotFoundException(`${label} profile not found`);
    }
    const user = (await this.userModel
      .findById(profile.userId)
      .lean()
      .exec()) as Lean | null;
    if (!user) {
      throw new NotFoundException(`${label} user account not found`);
    }

    const held = await Promise.all(
      CONVERTIBLE_ROLES.map(async (role) => {
        const found = await this.roleModel(role)
          .exists({ profileId: profile._id })
          .exec();
        return found ? role : null;
      }),
    );

    return {
      sourceRole,
      source,
      profile,
      user,
      heldRoles: held.filter((r): r is ConvertibleRole => r !== null),
    };
  }

  /** Company isolation, same rule as the role services' update/delete. */
  private assertScope(actor: any, ctx: ConversionContext) {
    assertActorMayAccessCompanyResource(actor, ctx.user.companyId);
  }

  private selfConversionError(actor: any, ctx: ConversionContext) {
    return actor?._id != null && String(actor._id) === String(ctx.user._id)
      ? 'You cannot convert your own role'
      : null;
  }

  private snapshot(ctx: ConversionContext): PersonSnapshot {
    const { source, profile, user, sourceRole } = ctx;
    return {
      name: user.name,
      email: user.email,
      userDepartmentId: user.departmentId ? String(user.departmentId) : '',
      gender: profile.gender,
      profileDesignation: profile.designation,
      employeeDesignation:
        sourceRole === 'employee' ? source.designation : undefined,
      auditorDepartmentId:
        sourceRole === 'auditor' && source.departmentId
          ? String(source.departmentId)
          : undefined,
    };
  }

  private async departmentOptions(companyId: unknown): Promise<FieldOption[]> {
    if (!companyId) return [];
    const rows = (await this.departmentModel
      .find({ companyId })
      .select('departmentName shortName')
      .lean()
      .exec()) as Lean[];
    return rows
      .map((d) => ({
        value: String(d._id),
        label: d.departmentName || d.shortName || String(d._id),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Records elsewhere that point at the role being removed. Converting would
   * orphan them (and the person's history), so the conversion is refused
   * until they are reassigned.
   */
  private async findBlockers(ctx: ConversionContext): Promise<string[]> {
    const { sourceRole, source, user } = ctx;
    const blockers: string[] = [];

    if (sourceRole === 'employee') {
      const plans = await this.monthlyTrainingPlanModel
        .countDocuments({
          $or: [
            { Employee: source._id },
            { 'SessionEvaluations.employeeId': source._id },
          ],
        })
        .exec();
      if (plans > 0) {
        blockers.push(
          `This employee is on ${plans} training plan(s); their training records point at the employee record. Remove them from those plans before converting.`,
        );
      }
    }

    if (sourceRole === 'trainer') {
      const plans = await this.monthlyTrainingPlanModel
        .countDocuments({
          $or: [{ Trainer: user._id }, { Trainers: user._id }],
          TrainingResultStatus: { $ne: 'Conducted' },
          ScheduleStatus: { $ne: 'Cancelled' },
        })
        .exec();
      if (plans > 0) {
        blockers.push(
          `This trainer is assigned to ${plans} upcoming training session(s). Reassign those sessions before converting.`,
        );
      }
    }

    if (sourceRole === 'auditor') {
      const yearly = await this.yearlyAuditingPlanModel
        .countDocuments({ 'Selected.AssignedAuditor': source._id })
        .exec();
      if (yearly > 0) {
        blockers.push(
          `This auditor is assigned in ${yearly} yearly audit plan(s). Reassign them before converting.`,
        );
      }
      const monthly = await this.monthlyAuditingPlanModel
        .countDocuments({
          $or: [{ LeadAuditor: user._id }, { TeamAuditor: user._id }],
          AuditResultStatus: { $ne: 'Conducted' },
        })
        .exec();
      if (monthly > 0) {
        blockers.push(
          `This auditor is on ${monthly} audit(s) that are not conducted yet. Reassign them before converting.`,
        );
      }
    }

    return blockers;
  }

  // ── Preview ─────────────────────────────────────────────────────────

  /**
   * What converting this person to each other role needs: which required
   * fields are already on record (prefilled) and which are missing, plus
   * anything that would block the conversion.
   */
  async preview(sourceRole: string, sourceId: string, actor: any) {
    const ctx = await this.loadContext(sourceRole, sourceId);
    this.assertScope(actor, ctx);

    const snapshot = this.snapshot(ctx);
    const [departments, blockers] = await Promise.all([
      this.departmentOptions(ctx.user.companyId),
      this.findBlockers(ctx),
    ]);
    const selfError = this.selfConversionError(actor, ctx);

    const targets = allowedTargetRoles(ctx.sourceRole).map((target) => {
      const label = ROLE_LABELS[target];
      const reasons = [
        selfError,
        conversionPermissionError(actor, ctx.sourceRole, target),
        ctx.heldRoles.includes(target)
          ? `This person is already ${article(label)} ${label.toLowerCase()}`
          : null,
        ...blockers,
      ].filter((r): r is string => Boolean(r));
      return {
        role: target,
        label,
        allowed: reasons.length === 0,
        reasons,
        fields: describeTargetFields(target, snapshot, departments),
        droppedFields: droppedFieldLabels(ctx.sourceRole),
        preservedFields: preservedFieldLabels(ctx.sourceRole),
      };
    });

    return {
      status: true,
      message: 'Role conversion options',
      data: {
        sourceRole: ctx.sourceRole,
        sourceId: String(ctx.source._id),
        person: {
          name: ctx.user.name,
          email: ctx.user.email,
          userName: ctx.user.userName,
        },
        targets,
      },
    };
  }

  // ── Conversion ──────────────────────────────────────────────────────

  private flattenInput(dto: ConvertPersonRoleDto): ConversionInput {
    return {
      'user.email': dto.user?.email,
      'user.departmentId': dto.user?.departmentId,
      'profile.gender': dto.profile?.gender,
      'profile.designation': dto.profile?.designation,
      'employee.designation': dto.employee?.designation,
      'trainer.specialities': dto.trainer?.specialities,
      'auditor.roleInTeam': dto.auditor?.roleInTeam,
      'auditor.auditorType': dto.auditor?.auditorType,
    };
  }

  async convert(dto: ConvertPersonRoleDto, actor: any) {
    const { sourceRole, targetRole, sourceId } = dto;
    if (!isSupportedConversion(sourceRole, targetRole)) {
      throw new BadRequestException(
        `Unsupported conversion: ${String(sourceRole)} → ${String(targetRole)}`,
      );
    }

    const ctx = await this.loadContext(sourceRole, sourceId);
    this.assertScope(actor, ctx);

    const selfError = this.selfConversionError(actor, ctx);
    if (selfError) throw new ForbiddenException(selfError);
    const permissionError = conversionPermissionError(
      actor,
      sourceRole,
      targetRole,
    );
    if (permissionError) throw new ForbiddenException(permissionError);

    const targetLabel = ROLE_LABELS[targetRole];
    if (ctx.heldRoles.includes(targetRole)) {
      throw new ConflictException(
        `This person is already ${article(targetLabel)} ${targetLabel.toLowerCase()}`,
      );
    }

    const resolved = resolveConversionValues(
      targetRole,
      this.snapshot(ctx),
      this.flattenInput(dto),
    );
    if (Object.keys(resolved.errors).length > 0) {
      const message = resolved.missing.length
        ? `Missing required fields for ${targetLabel}: ${resolved.missing.join(', ')}`
        : `Invalid fields for ${targetLabel}: ${Object.values(resolved.errors).join(' ')}`;
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message,
        missingFields: resolved.missing,
        fieldErrors: resolved.errors,
      });
    }
    const values = resolved.values;

    const departmentId = values['user.departmentId'] as string | undefined;
    if (departmentId) {
      if (!Types.ObjectId.isValid(departmentId)) {
        throw new BadRequestException('Invalid department');
      }
      const dept = (await this.departmentModel
        .findById(departmentId)
        .lean()
        .exec()) as Lean | null;
      if (!dept || String(dept.companyId) !== String(ctx.user.companyId)) {
        throw new BadRequestException(
          "Department not found in this person's company",
        );
      }
    }

    const email = values['user.email'] as string | undefined;
    if (email && email !== String(ctx.user.email || '').toLowerCase()) {
      const taken = await this.userModel
        .exists({ email, _id: { $ne: ctx.user._id } })
        .exec();
      if (taken) throw new ConflictException('Email already in use');
    }

    const blockers = await this.findBlockers(ctx);
    if (blockers.length) throw new ConflictException(blockers.join(' '));

    const targetId = await this.runConversion(ctx, targetRole, values, actor);

    const record = await this.roleModel(targetRole)
      .findById(targetId)
      .populate(POPULATE_PERSON)
      .exec();

    return {
      status: true,
      message: `${ctx.user.name || 'Person'} converted from ${ROLE_LABELS[sourceRole]} to ${targetLabel}`,
      data: {
        role: targetRole,
        id: String(targetId),
        previousRole: sourceRole,
        previousId: String(ctx.source._id),
        record,
      },
    };
  }

  /** New role record, built only from the target role's own fields. */
  private buildTargetDoc(
    ctx: ConversionContext,
    targetRole: ConvertibleRole,
    values: Record<string, unknown>,
    actor: any,
  ): Record<string, unknown> {
    const base = { profileId: ctx.profile._id };
    switch (targetRole) {
      case 'employee':
        return {
          ...base,
          designation: values['employee.designation'],
          trainings: [],
        };
      case 'trainer':
        return {
          ...base,
          specialities: (values['trainer.specialities'] as string[]) ?? [],
          trainings: [],
        };
      case 'auditor':
        return {
          ...base,
          departmentId: new Types.ObjectId(
            values['user.departmentId'] as string,
          ),
          roleInTeam: values['auditor.roleInTeam'],
          auditorType: values['auditor.auditorType'] ?? 'internal',
          skills: [],
          supportingDocuments: [],
          approvalDocuments: [],
          isApprovedAuditor: false,
          isEnabled: true,
          ...(actor?._id != null ? { createdBy: String(actor._id) } : {}),
        };
    }
  }

  /**
   * Shared-profile changes: the target's profile fields, plus the source
   * role's reusable data (documents, skills…) so nothing shared is lost.
   */
  private buildProfileSet(
    ctx: ConversionContext,
    values: Record<string, unknown>,
  ): Record<string, unknown> {
    const { source, profile, sourceRole } = ctx;
    const $set: Record<string, unknown> = {};

    if (values['profile.gender']) $set.gender = values['profile.gender'];
    if (values['profile.designation']) {
      $set.designation = values['profile.designation'];
    } else if (
      sourceRole === 'employee' &&
      !profile.designation &&
      source.designation
    ) {
      $set.designation = source.designation;
    }

    const docs: ProfileDoc[] = [];
    if (sourceRole === 'employee' && source.cv) {
      docs.push({ label: 'CV', url: source.cv });
    }
    if (sourceRole === 'auditor') {
      for (const url of source.supportingDocuments ?? []) {
        docs.push({ label: 'Supporting document', url });
      }
      for (const url of source.approvalDocuments ?? []) {
        docs.push({ label: 'Approval document', url });
      }
      if (source.approvedAuditorLetter) {
        docs.push({
          label: 'Approved auditor letter',
          url: source.approvedAuditorLetter,
        });
      }
    }
    if (docs.length) {
      const merged = mergeDocs(profile.docs, docs);
      if (merged.length !== (profile.docs ?? []).length) $set.docs = merged;
    }

    const extraSkills =
      sourceRole === 'trainer'
        ? (source.specialities ?? [])
        : sourceRole === 'auditor'
          ? (source.skills ?? [])
          : [];
    if (extraSkills.length) {
      $set.skills = mergeUnique(profile.skills, extraSkills);
    }
    if (sourceRole === 'auditor') {
      if (source.education) {
        $set.qualification = mergeUnique(profile.qualification, [
          source.education,
        ]);
      }
      if (source.experience) {
        $set.experience = mergeUnique(profile.experience, [source.experience]);
      }
    }
    return $set;
  }

  private buildUserSet(
    ctx: ConversionContext,
    targetRole: ConvertibleRole,
    values: Record<string, unknown>,
  ): Record<string, unknown> {
    const roles = nextPersonRoles(
      ctx.heldRoles.length ? ctx.heldRoles : [ctx.sourceRole],
      ctx.sourceRole,
      targetRole,
    );
    const $set: Record<string, unknown> = { personRoles: roles };
    const roleType = nextRoleType(ctx.user.roleType, roles);
    if (roleType && roleType !== ctx.user.roleType) $set.roleType = roleType;
    if (values['user.email']) $set.email = values['user.email'];
    if (values['user.departmentId']) {
      $set.departmentId = new Types.ObjectId(
        values['user.departmentId'] as string,
      );
    }
    return $set;
  }

  /**
   * Create the target record, remove the source record and update the shared
   * user/profile in one transaction. The new record reuses the source _id so
   * the person keeps a stable id across roles. Without replica-set
   * transactions, completed steps are compensated on failure.
   */
  private async runConversion(
    ctx: ConversionContext,
    targetRole: ConvertibleRole,
    values: Record<string, unknown>,
    actor: any,
  ): Promise<Types.ObjectId> {
    const sourceModel = this.roleModel(ctx.sourceRole);
    const targetModel = this.roleModel(targetRole);
    const targetDoc = this.buildTargetDoc(ctx, targetRole, values, actor);
    const profileSet = this.buildProfileSet(ctx, values);
    const userSet = this.buildUserSet(ctx, targetRole, values);
    const targetLabel = ROLE_LABELS[targetRole];

    return this.profileService.withTransaction(
      async (session: ClientSession | null) => {
        const done = {
          created: null as Types.ObjectId | null,
          deleted: false,
          profile: false,
          user: false,
        };
        try {
          // Re-check inside the transaction: a concurrent request may have
          // added this role in the meantime.
          const duplicate = await targetModel
            .exists({ profileId: ctx.profile._id })
            .session(session)
            .exec();
          if (duplicate) {
            throw new ConflictException(
              `This person is already ${article(targetLabel)} ${targetLabel.toLowerCase()}`,
            );
          }

          const idTaken = await targetModel
            .exists({ _id: ctx.source._id })
            .session(session)
            .exec();
          const targetId = idTaken ? new Types.ObjectId() : ctx.source._id;

          await targetModel.create(
            [{ ...targetDoc, _id: targetId }],
            session ? { session } : {},
          );
          done.created = targetId;

          const removed = await sourceModel
            .findOneAndDelete(
              { _id: ctx.source._id, profileId: ctx.profile._id },
              session ? { session } : {},
            )
            .exec();
          if (!removed) {
            throw new ConflictException(
              'This person was already converted or removed. Refresh and try again.',
            );
          }
          done.deleted = true;

          if (Object.keys(profileSet).length) {
            await this.profileModel
              .updateOne({ _id: ctx.profile._id }, { $set: profileSet })
              .session(session)
              .exec();
            done.profile = true;
          }

          await this.userModel
            .updateOne({ _id: ctx.user._id }, { $set: userSet })
            .session(session)
            .exec();
          done.user = true;

          return targetId;
        } catch (err) {
          if (!session) await this.compensate(ctx, targetModel, done);
          throw err;
        }
      },
    );
  }

  /** Undo completed steps when running without a transaction. */
  private async compensate(
    ctx: ConversionContext,
    targetModel: Model<any>,
    done: {
      created: Types.ObjectId | null;
      deleted: boolean;
      profile: boolean;
      user: boolean;
    },
  ) {
    // Restore the original values; fields that did not exist are unset.
    const restore = (doc: Lean, keys: string[]) => {
      const $set: Record<string, unknown> = {};
      const $unset: Record<string, ''> = {};
      for (const k of keys) {
        if (doc[k] === undefined) $unset[k] = '';
        else $set[k] = doc[k];
      }
      return { $set, ...(Object.keys($unset).length ? { $unset } : {}) };
    };
    try {
      if (done.user) {
        await this.userModel
          .updateOne(
            { _id: ctx.user._id },
            restore(ctx.user, [
              'personRoles',
              'roleType',
              'email',
              'departmentId',
            ]),
          )
          .exec();
      }
      if (done.profile) {
        await this.profileModel
          .updateOne(
            { _id: ctx.profile._id },
            restore(ctx.profile, [
              'gender',
              'designation',
              'docs',
              'skills',
              'qualification',
              'experience',
            ]),
          )
          .exec();
      }
      if (done.deleted) {
        await this.roleModel(ctx.sourceRole).create([ctx.source]);
      }
      if (done.created) {
        await targetModel.deleteOne({ _id: done.created }).exec();
      }
    } catch (rollbackErr) {
      console.error('Role conversion rollback failed:', rollbackErr);
    }
  }
}
