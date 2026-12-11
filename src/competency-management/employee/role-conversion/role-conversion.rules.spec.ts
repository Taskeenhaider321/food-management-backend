import {
  ConvertibleRole,
  PersonSnapshot,
  allowedTargetRoles,
  conversionPermissionError,
  describeTargetFields,
  isSupportedConversion,
  mergeDocs,
  mergeUnique,
  nextPersonRoles,
  nextRoleType,
  resolveConversionValues,
} from './role-conversion.rules';

describe('role conversion rules', () => {
  describe('supported conversions', () => {
    it.each<[ConvertibleRole, ConvertibleRole[]]>([
      ['employee', ['trainer', 'auditor']],
      ['trainer', ['employee', 'auditor']],
      ['auditor', ['employee', 'trainer']],
    ])('%s can convert to %j', (source, targets) => {
      expect(allowedTargetRoles(source)).toEqual(targets);
    });

    it('rejects same-role and unknown roles', () => {
      expect(isSupportedConversion('employee', 'employee')).toBe(false);
      expect(isSupportedConversion('employee', 'manager')).toBe(false);
      expect(isSupportedConversion('admin', 'trainer')).toBe(false);
      expect(isSupportedConversion('trainer', 'auditor')).toBe(true);
    });
  });

  describe('required field detection', () => {
    const employeeSnapshot: PersonSnapshot = {
      email: 'ali@test.com',
      userDepartmentId: 'dept-1',
      gender: 'male',
      employeeDesignation: 'QA Officer',
    };

    it('prefills everything an employee already has when becoming an auditor', () => {
      const fields = describeTargetFields('auditor', employeeSnapshot);
      const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
      expect(byKey['user.email']).toMatchObject({
        value: 'ali@test.com',
        missing: false,
      });
      expect(byKey['user.departmentId']).toMatchObject({
        value: 'dept-1',
        missing: false,
      });
      // Employee designation is reused for the auditor's profile designation.
      expect(byKey['profile.designation']).toMatchObject({
        value: 'QA Officer',
        missing: false,
      });
      // Only the auditor-specific role is missing.
      expect(fields.filter((f) => f.missing).map((f) => f.key)).toEqual([
        'auditor.roleInTeam',
      ]);
    });

    it('asks a trainer without department/designation/gender for them when becoming an employee', () => {
      const fields = describeTargetFields('employee', {
        email: 't@test.com',
      });
      expect(fields.filter((f) => f.missing).map((f) => f.key)).toEqual([
        'user.departmentId',
        'employee.designation',
        'profile.gender',
      ]);
    });

    it('needs only an email to become a trainer', () => {
      expect(
        describeTargetFields('trainer', {})
          .filter((f) => f.missing)
          .map((f) => f.key),
      ).toEqual(['user.email']);
      expect(
        describeTargetFields('trainer', employeeSnapshot).some(
          (f) => f.missing,
        ),
      ).toBe(false);
    });

    it('fills department options for the department field', () => {
      const options = [{ value: 'dept-1', label: 'Quality' }];
      const dept = describeTargetFields(
        'employee',
        employeeSnapshot,
        options,
      ).find((f) => f.key === 'user.departmentId');
      expect(dept?.options).toEqual(options);
    });
  });

  describe('resolveConversionValues', () => {
    it('reuses existing values when nothing is supplied', () => {
      const result = resolveConversionValues(
        'trainer',
        { email: 'ali@test.com' },
        {},
      );
      expect(result.errors).toEqual({});
      expect(result.values['user.email']).toBe('ali@test.com');
    });

    it('reports every missing required field', () => {
      const result = resolveConversionValues('employee', {}, {});
      expect(result.missing).toEqual(['Department', 'Designation', 'Gender']);
      expect(Object.keys(result.errors)).toEqual([
        'user.departmentId',
        'employee.designation',
        'profile.gender',
      ]);
    });

    it('applies the same validation as the forms', () => {
      const result = resolveConversionValues(
        'auditor',
        {
          email: 'a@test.com',
          userDepartmentId: 'd',
          profileDesignation: 'x',
        },
        {
          'auditor.roleInTeam': 'Chief Auditor',
          'user.email': 'not-an-email',
        },
      );
      expect(result.errors['auditor.roleInTeam']).toMatch(/valid option/);
      expect(result.errors['user.email']).toMatch(/valid email/);
    });

    it('treats whitespace as missing and normalises email and lists', () => {
      const result = resolveConversionValues(
        'trainer',
        {},
        {
          'user.email': '  New@Test.com ',
          'trainer.specialities': [' HACCP ', 'HACCP', '', 'GMP'],
        },
      );
      expect(result.values['user.email']).toBe('new@test.com');
      expect(result.values['trainer.specialities']).toEqual(['HACCP', 'GMP']);

      const blank = resolveConversionValues(
        'employee',
        { userDepartmentId: 'd', gender: 'male' },
        { 'employee.designation': '   ' },
      );
      expect(blank.missing).toEqual(['Designation']);
    });
  });

  describe('person roles and role type', () => {
    it('swaps the source role for the target role', () => {
      expect(nextPersonRoles(['employee'], 'employee', 'trainer')).toEqual([
        'trainer',
      ]);
      expect(
        nextPersonRoles(['employee', 'auditor'], 'auditor', 'trainer'),
      ).toEqual(['employee', 'trainer']);
    });

    it('recomputes person-derived role types only', () => {
      expect(nextRoleType('company-employee', ['trainer'])).toBe(
        'company-trainer',
      );
      expect(nextRoleType('company-trainer', ['auditor'])).toBe('company-user');
      expect(nextRoleType('company-user', ['employee'])).toBe(
        'company-employee',
      );
      expect(nextRoleType('company-admin', ['trainer'])).toBe('company-admin');
    });
  });

  describe('permissions', () => {
    it('allows super admins and wildcard permissions', () => {
      expect(
        conversionPermissionError(
          { roleType: 'super-admin' },
          'employee',
          'trainer',
        ),
      ).toBeNull();
      expect(
        conversionPermissionError(
          { roleType: 'company-admin', resolvedPermissions: ['*'] },
          'employee',
          'trainer',
        ),
      ).toBeNull();
    });

    it('requires edit on the source and create on the target', () => {
      expect(
        conversionPermissionError(
          {
            roleType: 'company-user',
            resolvedPermissions: ['EP_POST_TRAINERS_ADDTRAINER'],
          },
          'employee',
          'trainer',
        ),
      ).toMatch(/edit employees/);
      expect(
        conversionPermissionError(
          {
            roleType: 'company-user',
            resolvedPermissions: ['EP_PATCH_EMPLOYEES_ID'],
          },
          'employee',
          'trainer',
        ),
      ).toMatch(/create trainers/);
      expect(
        conversionPermissionError(
          {
            roleType: 'company-user',
            resolvedPermissions: [
              'EP_PATCH_EMPLOYEES_ID',
              'EP_POST_EMPLOYEES_CREATE_PERSON',
            ],
          },
          'employee',
          'auditor',
        ),
      ).toBeNull();
      expect(conversionPermissionError(undefined, 'employee', 'trainer')).toBe(
        'Authentication required',
      );
    });
  });

  describe('merging shared profile data', () => {
    it('merges lists without duplicates', () => {
      expect(mergeUnique(['HACCP'], ['haccp', ' GMP ', null, ''])).toEqual([
        'HACCP',
        'GMP',
      ]);
    });

    it('merges docs by url', () => {
      expect(
        mergeDocs(
          [{ label: 'CV', url: 'u1' }],
          [
            { label: 'CV', url: 'u1' },
            { label: '', url: 'u2' },
            { label: 'x' },
          ],
        ),
      ).toEqual([
        { label: 'CV', url: 'u1' },
        { label: 'Document', url: 'u2' },
      ]);
    });
  });
});
