import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { RoleConversionService } from './role-conversion.service';
import { EmployeeService } from '../employee.service';
import { TrainerService } from '../../trainer/trainer.service';
import { InternalAuditorService } from '../../../internal-audit/internal-auditor/internal-auditor.service';
import { ConvertPersonRoleDto } from '../dtos/convert-person-role.dto';

// ── Minimal in-memory stand-in for a Mongoose model ──────────────────────

type Doc = Record<string, any>;

function valuesAt(doc: any, path: string): any[] {
  const [head, ...rest] = path.split('.');
  const value = doc?.[head];
  const items = Array.isArray(value) ? value : [value];
  if (!rest.length) return items;
  return items.flatMap((item) => valuesAt(item, rest.join('.')));
}

const same = (a: unknown, b: unknown) =>
  a != null && b != null && String(a) === String(b);

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return (cond as Doc[]).some((f) => matches(doc, f));
    const values = valuesAt(doc, key).filter((v) => v !== undefined);
    if (cond && typeof cond === 'object' && !(cond instanceof Types.ObjectId)) {
      if ('$ne' in cond) return !values.some((v) => same(v, cond.$ne));
      if ('$in' in cond) {
        return values.some((v) =>
          (cond.$in as unknown[]).some((c) => same(v, c)),
        );
      }
    }
    return values.some((v) => same(v, cond));
  });
}

/** Deep copy that keeps ObjectId and Date instances (like Mongo would). */
function clone<T>(v: T): T {
  if (v == null || typeof v !== 'object') return v;
  if (v instanceof Types.ObjectId || v instanceof Date) return v;
  if (Array.isArray(v)) return v.map((item) => clone(item)) as T;
  return Object.fromEntries(
    Object.entries(v).map(([k, item]) => [k, clone(item)]),
  ) as T;
}

class FakeQuery<T> {
  constructor(private readonly run: () => T) {}
  lean() {
    return this;
  }
  select() {
    return this;
  }
  sort() {
    return this;
  }
  populate() {
    return this;
  }
  session() {
    return this;
  }
  exec(): Promise<T> {
    return Promise.resolve().then(() => this.run());
  }
  then<R>(resolve: (v: T) => R, reject?: (e: unknown) => R) {
    return this.exec().then(resolve, reject);
  }
}

class FakeModel {
  docs: Doc[] = [];
  failNextUpdate = false;

  constructor(seed: Doc[] = []) {
    this.docs = seed.map((d) => clone(d));
  }

  findById = (id: unknown) =>
    new FakeQuery(() => clone(this.docs.find((d) => same(d._id, id)) ?? null));
  findOne = (filter: Doc) =>
    new FakeQuery(() =>
      clone(this.docs.find((d) => matches(d, filter)) ?? null),
    );
  find = (filter: Doc = {}) =>
    new FakeQuery(() => clone(this.docs.filter((d) => matches(d, filter))));
  exists = (filter: Doc) =>
    new FakeQuery(() => {
      const found = this.docs.find((d) => matches(d, filter));
      return found ? { _id: found._id } : null;
    });
  countDocuments = (filter: Doc) =>
    new FakeQuery(() => this.docs.filter((d) => matches(d, filter)).length);
  create = (docs: Doc[]) => {
    for (const doc of docs) {
      if (this.docs.some((d) => same(d._id, doc._id))) {
        throw new Error('E11000 duplicate key');
      }
      this.docs.push(clone({ _id: new Types.ObjectId(), ...doc }));
    }
    return Promise.resolve(docs);
  };
  findOneAndDelete = (filter: Doc) =>
    new FakeQuery(() => {
      const index = this.docs.findIndex((d) => matches(d, filter));
      if (index < 0) return null;
      return this.docs.splice(index, 1)[0];
    });
  deleteOne = (filter: Doc) =>
    new FakeQuery(() => {
      const index = this.docs.findIndex((d) => matches(d, filter));
      if (index >= 0) this.docs.splice(index, 1);
      return { deletedCount: index >= 0 ? 1 : 0 };
    });
  updateOne = (filter: Doc, update: Doc) =>
    new FakeQuery(() => {
      if (this.failNextUpdate) {
        this.failNextUpdate = false;
        throw new Error('write failed');
      }
      const doc = this.docs.find((d) => matches(d, filter));
      if (!doc) return { matchedCount: 0 };
      Object.assign(doc, clone(update.$set ?? {}));
      for (const key of Object.keys(update.$unset ?? {})) delete doc[key];
      return { matchedCount: 1 };
    });
}

// ── Fixtures ─────────────────────────────────────────────────────────────

const oid = () => new Types.ObjectId();
const companyA = oid();
const companyB = oid();
const deptQuality = oid();
const deptOtherCompany = oid();
const ALL_KEYS = [
  'EP_PATCH_EMPLOYEES_ID',
  'EP_POST_EMPLOYEES_ADDEMPLOYEE',
  'EP_PATCH_TRAINERS_ID',
  'EP_POST_TRAINERS_ADDTRAINER',
  'EP_POST_INTERNAL_AUDITOR_ADDAUDITOR',
];
const companyAdmin = {
  _id: oid(),
  roleType: 'company-admin',
  companyId: companyA,
  resolvedPermissions: ALL_KEYS,
};

function setup() {
  const models = {
    user: new FakeModel(),
    profile: new FakeModel(),
    employee: new FakeModel(),
    trainer: new FakeModel(),
    auditor: new FakeModel(),
    department: new FakeModel([
      { _id: deptQuality, companyId: companyA, departmentName: 'Quality' },
      { _id: deptOtherCompany, companyId: companyB, departmentName: 'Other' },
    ]),
    monthlyTrainingPlan: new FakeModel(),
    yearlyAuditingPlan: new FakeModel(),
    monthlyAuditingPlan: new FakeModel(),
  };
  const profileService = {
    // Standalone MongoDB path: no session, so compensation is exercised.
    withTransaction: jest.fn((fn: (s: null) => Promise<unknown>) => fn(null)),
  };
  const service = new RoleConversionService(
    models.employee as any,
    models.trainer as any,
    models.auditor as any,
    models.user as any,
    models.profile as any,
    models.department as any,
    models.monthlyTrainingPlan as any,
    models.yearlyAuditingPlan as any,
    models.monthlyAuditingPlan as any,
    profileService as any,
  );

  function person(opts: {
    role: 'employee' | 'trainer' | 'auditor';
    email?: string;
    departmentId?: Types.ObjectId;
    gender?: string;
    companyId?: Types.ObjectId;
    profile?: Doc;
    record?: Doc;
  }) {
    const user = {
      _id: oid(),
      name: 'Ali Khan',
      userName: 'alikhan1234',
      password: 'encrypted-secret',
      companyId: opts.companyId ?? companyA,
      ...(opts.email ? { email: opts.email } : {}),
      ...(opts.departmentId ? { departmentId: opts.departmentId } : {}),
      roleType:
        opts.role === 'employee'
          ? 'company-employee'
          : opts.role === 'trainer'
            ? 'company-trainer'
            : 'company-user',
      personRoles: [opts.role],
    };
    const profile = {
      _id: oid(),
      userId: user._id,
      phoneNo: '0300-1234567',
      address: 'Lahore',
      docs: [],
      skills: [],
      qualification: [],
      experience: [],
      ...(opts.gender ? { gender: opts.gender } : {}),
      ...opts.profile,
    };
    const record = { _id: oid(), profileId: profile._id, ...opts.record };
    models.user.docs.push(user);
    models.profile.docs.push(profile);
    models[opts.role].docs.push(record);
    return { user, profile, record };
  }

  return { models, service, person, profileService };
}

const dto = (
  sourceRole: ConvertPersonRoleDto['sourceRole'],
  sourceId: unknown,
  targetRole: ConvertPersonRoleDto['targetRole'],
  extra: Partial<ConvertPersonRoleDto> = {},
): ConvertPersonRoleDto =>
  ({ sourceRole, sourceId: String(sourceId), targetRole, ...extra }) as any;

const fullEmployee = {
  role: 'employee' as const,
  email: 'ali@test.com',
  departmentId: deptQuality,
  gender: 'male',
  record: {
    designation: 'QA Officer',
    cv: 'https://files/cv.pdf',
    trainings: [],
  },
};

// ── Tests ────────────────────────────────────────────────────────────────

describe('RoleConversionService', () => {
  describe('each supported conversion', () => {
    it('Employee → Trainer with all required fields already on record', async () => {
      const { service, models, person } = setup();
      const { user, profile, record } = person(fullEmployee);

      const result = await service.convert(
        dto('employee', record._id, 'trainer'),
        companyAdmin,
      );

      expect(result.data).toMatchObject({
        role: 'trainer',
        id: String(record._id),
        previousRole: 'employee',
      });
      expect(models.employee.docs).toHaveLength(0);
      expect(models.trainer.docs).toEqual([
        expect.objectContaining({ _id: record._id, profileId: profile._id }),
      ]);
      const u = models.user.docs[0];
      expect(u).toMatchObject({
        _id: user._id,
        personRoles: ['trainer'],
        roleType: 'company-trainer',
      });
    });

    it('Employee → Auditor asks only for the auditor role and reuses the rest', async () => {
      const { service, models, person } = setup();
      const { record, profile } = person(fullEmployee);

      await service.convert(
        dto('employee', record._id, 'auditor', {
          auditor: { roleInTeam: 'Lead Auditor' },
        }),
        companyAdmin,
      );

      expect(models.auditor.docs[0]).toMatchObject({
        profileId: profile._id,
        departmentId: deptQuality,
        roleInTeam: 'Lead Auditor',
        auditorType: 'internal',
        isEnabled: true,
      });
      expect(models.profile.docs[0].designation).toBe('QA Officer');
      expect(models.user.docs[0]).toMatchObject({
        personRoles: ['auditor'],
        roleType: 'company-user',
      });
    });

    it('Trainer → Employee with missing required fields supplied', async () => {
      const { service, models, person } = setup();
      const { record } = person({
        role: 'trainer',
        email: 'trainer@test.com',
        record: { specialities: ['HACCP'], trainings: [] },
      });

      await service.convert(
        dto('trainer', record._id, 'employee', {
          user: { departmentId: String(deptQuality) },
          employee: { designation: 'Supervisor' },
          profile: { gender: 'female' },
        }),
        companyAdmin,
      );

      expect(models.trainer.docs).toHaveLength(0);
      expect(models.employee.docs[0]).toMatchObject({
        designation: 'Supervisor',
      });
      expect(models.user.docs[0]).toMatchObject({
        departmentId: deptQuality,
        personRoles: ['employee'],
        roleType: 'company-employee',
      });
      expect(models.profile.docs[0]).toMatchObject({
        gender: 'female',
        // Specialities move onto the shared profile instead of being lost.
        skills: ['HACCP'],
      });
    });

    it('Trainer → Auditor', async () => {
      const { service, models, person } = setup();
      const { record } = person({
        role: 'trainer',
        email: 'trainer@test.com',
      });

      await service.convert(
        dto('trainer', record._id, 'auditor', {
          user: { departmentId: String(deptQuality) },
          profile: { designation: 'Food Technologist' },
          auditor: { roleInTeam: 'Staff Auditor', auditorType: 'external' },
        }),
        companyAdmin,
      );

      expect(models.auditor.docs[0]).toMatchObject({
        departmentId: deptQuality,
        auditorType: 'external',
      });
      expect(models.trainer.docs).toHaveLength(0);
    });

    it('Auditor → Employee keeps auditor documents and skills on the profile', async () => {
      const { service, models, person } = setup();
      const { record } = person({
        role: 'auditor',
        email: 'aud@test.com',
        departmentId: deptQuality,
        profile: { designation: 'Lead QA' },
        record: {
          departmentId: deptQuality,
          roleInTeam: 'Lead Auditor',
          skills: ['ISO 22000'],
          education: 'MSc Food Science',
          experience: '5 years',
          supportingDocuments: ['https://files/support.pdf'],
          approvalDocuments: ['https://files/approval.pdf'],
        },
      });

      await service.convert(
        dto('auditor', record._id, 'employee', {
          profile: { gender: 'male' },
        }),
        companyAdmin,
      );

      expect(models.employee.docs[0]).toMatchObject({
        designation: 'Lead QA',
      });
      expect(models.profile.docs[0]).toMatchObject({
        skills: ['ISO 22000'],
        qualification: ['MSc Food Science'],
        experience: ['5 years'],
        docs: [
          { label: 'Supporting document', url: 'https://files/support.pdf' },
          { label: 'Approval document', url: 'https://files/approval.pdf' },
        ],
      });
      expect(models.auditor.docs).toHaveLength(0);
    });

    it('Auditor → Trainer', async () => {
      const { service, models, person } = setup();
      const { record } = person({
        role: 'auditor',
        email: 'aud@test.com',
        record: { departmentId: deptQuality, roleInTeam: 'Staff Auditor' },
      });

      await service.convert(
        dto('auditor', record._id, 'trainer', {
          trainer: { specialities: ['GMP'] },
        }),
        companyAdmin,
      );

      expect(models.trainer.docs[0]).toMatchObject({ specialities: ['GMP'] });
      expect(models.user.docs[0]).toMatchObject({
        personRoles: ['trainer'],
        roleType: 'company-trainer',
      });
    });
  });

  describe('required fields', () => {
    it('fails validation listing the missing fields and changes nothing', async () => {
      const { service, models, person } = setup();
      const { record } = person({ role: 'trainer', email: 't@test.com' });

      const error = await service
        .convert(dto('trainer', record._id, 'employee'), companyAdmin)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        missingFields: ['Department', 'Designation', 'Gender'],
      });
      expect(models.trainer.docs).toHaveLength(1);
      expect(models.employee.docs).toHaveLength(0);
    });

    it('requires an email when an employee without one becomes a trainer', async () => {
      const { service, person } = setup();
      const { record } = person({ ...fullEmployee, email: undefined });

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), companyAdmin),
      ).rejects.toThrow(/Missing required fields for Trainer: Email/);
    });

    it('rejects a department from another company', async () => {
      const { service, person } = setup();
      const { record } = person({ role: 'trainer', email: 't@test.com' });

      await expect(
        service.convert(
          dto('trainer', record._id, 'employee', {
            user: { departmentId: String(deptOtherCompany) },
            employee: { designation: 'x' },
            profile: { gender: 'male' },
          }),
          companyAdmin,
        ),
      ).rejects.toThrow(/Department not found/);
    });

    it('rejects an email used by someone else', async () => {
      const { service, models, person } = setup();
      const { record } = person({ ...fullEmployee, email: undefined });
      models.user.docs.push({ _id: oid(), email: 'taken@test.com' });

      await expect(
        service.convert(
          dto('employee', record._id, 'trainer', {
            user: { email: 'taken@test.com' },
          }),
          companyAdmin,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('authorization', () => {
    it('blocks actors from another company', async () => {
      const { service, person } = setup();
      const { record } = person(fullEmployee);

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), {
          ...companyAdmin,
          companyId: companyB,
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.preview('employee', String(record._id), {
          ...companyAdmin,
          companyId: companyB,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('blocks actors without edit/create permissions', async () => {
      const { service, models, person } = setup();
      const { record } = person(fullEmployee);

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), {
          ...companyAdmin,
          resolvedPermissions: ['EP_PATCH_EMPLOYEES_ID'],
        }),
      ).rejects.toThrow(/create trainers/);
      expect(models.employee.docs).toHaveLength(1);
    });

    it('blocks converting your own account', async () => {
      const { service, person } = setup();
      const { record, user } = person(fullEmployee);

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), {
          ...companyAdmin,
          _id: user._id,
        }),
      ).rejects.toThrow(/own role/);
    });

    it('lets super admins convert across companies', async () => {
      const { service, person } = setup();
      const { record } = person({ ...fullEmployee, companyId: companyB });

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), {
          _id: oid(),
          roleType: 'super-admin',
        }),
      ).resolves.toMatchObject({ status: true });
    });
  });

  describe('invalid input', () => {
    it('rejects malformed and unknown ids', async () => {
      const { service } = setup();
      await expect(
        service.convert(dto('employee', 'not-an-id', 'trainer'), companyAdmin),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.convert(dto('employee', oid(), 'trainer'), companyAdmin),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.preview('auditor', String(oid()), companyAdmin),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects unsupported conversions', async () => {
      const { service, person } = setup();
      const { record } = person(fullEmployee);
      await expect(
        service.convert(dto('employee', record._id, 'employee'), companyAdmin),
      ).rejects.toThrow(/Unsupported conversion/);
      await expect(
        service.convert(
          dto('employee', record._id, 'manager' as any),
          companyAdmin,
        ),
      ).rejects.toThrow(/Unsupported conversion/);
      await expect(
        service.preview('manager', String(record._id), companyAdmin),
      ).rejects.toThrow(/Unsupported role/);
    });
  });

  describe('duplicate prevention and integrity', () => {
    it('refuses when the person already holds the target role', async () => {
      const { service, models, person } = setup();
      const { record, profile } = person(fullEmployee);
      models.trainer.docs.push({ _id: oid(), profileId: profile._id });

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), companyAdmin),
      ).rejects.toThrow(/already a trainer/);
      expect(models.employee.docs).toHaveLength(1);
      expect(models.trainer.docs).toHaveLength(1);

      const preview = await service.preview(
        'employee',
        String(record._id),
        companyAdmin,
      );
      const trainer = preview.data.targets.find((t) => t.role === 'trainer');
      expect(trainer).toMatchObject({ allowed: false });
      expect(trainer?.reasons.join()).toMatch(/already a trainer/);
    });

    it('keeps one user, one profile and one role record after converting', async () => {
      const { service, models, person } = setup();
      const { record } = person(fullEmployee);

      await service.convert(
        dto('employee', record._id, 'trainer'),
        companyAdmin,
      );
      // A second attempt with the stale source id must not duplicate.
      await expect(
        service.convert(dto('employee', record._id, 'trainer'), companyAdmin),
      ).rejects.toThrow(NotFoundException);

      expect(models.user.docs).toHaveLength(1);
      expect(models.profile.docs).toHaveLength(1);
      expect(models.employee.docs.length + models.trainer.docs.length).toBe(1);
    });

    it('preserves identity, credentials and shared profile information', async () => {
      const { service, models, person } = setup();
      const { user, profile, record } = person(fullEmployee);

      await service.convert(
        dto('employee', record._id, 'trainer'),
        companyAdmin,
      );

      expect(models.user.docs[0]).toMatchObject({
        _id: user._id,
        name: 'Ali Khan',
        userName: 'alikhan1234',
        password: 'encrypted-secret',
        email: 'ali@test.com',
        companyId: companyA,
        departmentId: deptQuality,
      });
      expect(models.profile.docs[0]).toMatchObject({
        _id: profile._id,
        userId: user._id,
        phoneNo: '0300-1234567',
        address: 'Lahore',
        gender: 'male',
        designation: 'QA Officer',
        docs: [{ label: 'CV', url: 'https://files/cv.pdf' }],
      });
      // The new role record keeps the same id.
      expect(String(models.trainer.docs[0]._id)).toBe(String(record._id));
    });

    it('refuses while the employee is referenced by training plans', async () => {
      const { service, models, person } = setup();
      const { record } = person(fullEmployee);
      models.monthlyTrainingPlan.docs.push({
        _id: oid(),
        Employee: [record._id],
        SessionEvaluations: [],
      });

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), companyAdmin),
      ).rejects.toThrow(/training plan/);
      expect(models.employee.docs).toHaveLength(1);
    });

    it('refuses while the trainer has upcoming sessions but not for conducted ones', async () => {
      const { service, models, person } = setup();
      const { record, user } = person({
        role: 'trainer',
        email: 't@test.com',
      });
      const plan = {
        _id: oid(),
        Trainers: [user._id],
        TrainingResultStatus: 'Not Conducted',
        ScheduleStatus: 'Scheduled',
      };
      models.monthlyTrainingPlan.docs.push(plan);

      await expect(
        service.convert(
          dto('trainer', record._id, 'auditor', {
            user: { departmentId: String(deptQuality) },
            profile: { designation: 'x' },
            auditor: { roleInTeam: 'Staff Auditor' },
          }),
          companyAdmin,
        ),
      ).rejects.toThrow(/upcoming training session/);

      models.monthlyTrainingPlan.docs[0].TrainingResultStatus = 'Conducted';
      await expect(
        service.convert(
          dto('trainer', record._id, 'auditor', {
            user: { departmentId: String(deptQuality) },
            profile: { designation: 'x' },
            auditor: { roleInTeam: 'Staff Auditor' },
          }),
          companyAdmin,
        ),
      ).resolves.toMatchObject({ status: true });
    });

    it('refuses while the auditor is assigned in a yearly audit plan', async () => {
      const { service, models, person } = setup();
      const { record } = person({
        role: 'auditor',
        email: 'a@test.com',
        record: { departmentId: deptQuality },
      });
      models.yearlyAuditingPlan.docs.push({
        _id: oid(),
        Selected: [{ AssignedAuditor: record._id }],
      });

      await expect(
        service.convert(dto('auditor', record._id, 'trainer'), companyAdmin),
      ).rejects.toThrow(/yearly audit plan/);
    });

    it('rolls back every step when a write fails without transactions', async () => {
      const { service, models, person } = setup();
      const { record, user } = person(fullEmployee);
      models.user.failNextUpdate = true;

      await expect(
        service.convert(dto('employee', record._id, 'trainer'), companyAdmin),
      ).rejects.toThrow('write failed');

      expect(models.trainer.docs).toHaveLength(0);
      expect(models.employee.docs).toEqual([
        expect.objectContaining({ _id: record._id, designation: 'QA Officer' }),
      ]);
      expect(models.user.docs[0]).toMatchObject({
        _id: user._id,
        personRoles: ['employee'],
        roleType: 'company-employee',
      });
      expect(models.profile.docs[0].docs).toEqual([]);
      expect(models.profile.docs[0].designation).toBeUndefined();
    });

    it('runs inside the shared transaction helper', async () => {
      const { service, person, profileService } = setup();
      const { record } = person(fullEmployee);
      await service.convert(
        dto('employee', record._id, 'trainer'),
        companyAdmin,
      );
      expect(profileService.withTransaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('preview', () => {
    it('lists both other roles with prefilled and missing fields', async () => {
      const { service, person } = setup();
      const { record } = person(fullEmployee);

      const { data } = await service.preview(
        'employee',
        String(record._id),
        companyAdmin,
      );

      expect(data.targets.map((t) => t.role)).toEqual(['trainer', 'auditor']);
      const auditor = data.targets.find((t) => t.role === 'auditor')!;
      expect(auditor.allowed).toBe(true);
      expect(auditor.fields.filter((f) => f.missing).map((f) => f.key)).toEqual(
        ['auditor.roleInTeam'],
      );
      const dept = auditor.fields.find((f) => f.key === 'user.departmentId');
      expect(dept).toMatchObject({
        value: String(deptQuality),
        options: [{ value: String(deptQuality), label: 'Quality' }],
      });
    });
  });

  describe('target role listing', () => {
    it('moves the person from the employee listing to the trainer listing', async () => {
      const { service, models, person } = setup();
      const { record } = person(fullEmployee);

      const employeeService = new EmployeeService(
        models.employee as any,
        models.user as any,
        models.profile as any,
        null as any,
        null as any,
        models.department as any,
        null as any,
        null as any,
        null as any,
      );
      const trainerService = new TrainerService(
        models.trainer as any,
        models.user as any,
        models.profile as any,
        null as any,
        null as any,
        models.department as any,
        null as any,
        null as any,
        null as any,
        null as any,
      );

      expect(
        (await employeeService.findAllForCompany(companyAdmin)).data,
      ).toHaveLength(1);
      expect(
        (await trainerService.findAllForCompany(companyAdmin)).data,
      ).toHaveLength(0);

      await service.convert(
        dto('employee', record._id, 'trainer'),
        companyAdmin,
      );

      expect(
        (await employeeService.findAllForCompany(companyAdmin)).data,
      ).toHaveLength(0);
      const trainers = (await trainerService.findAllForCompany(companyAdmin))
        .data;
      expect(trainers.map((t: any) => String(t._id))).toEqual([
        String(record._id),
      ]);
    });

    it('shows a converted auditor in the department auditor listing', async () => {
      const { service, models, person } = setup();
      const { record } = person(fullEmployee);
      const auditorService = new InternalAuditorService(
        models.auditor as any,
        models.user as any,
        models.profile as any,
        null as any,
        null as any,
        null as any,
        null as any,
        null as any,
      );

      await service.convert(
        dto('employee', record._id, 'auditor', {
          auditor: { roleInTeam: 'Staff Auditor' },
        }),
        companyAdmin,
      );

      const { data } = await auditorService.readAuditor(String(deptQuality));
      expect(data.map((a: any) => String(a._id))).toEqual([String(record._id)]);
    });
  });
});
