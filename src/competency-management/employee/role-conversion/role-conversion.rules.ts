/**
 * Pure rules for converting a person between Employee, Trainer and Auditor.
 *
 * Kept free of Nest/Mongoose so the same rules drive the preview endpoint,
 * the conversion itself and the unit tests. The required fields mirror the
 * validation of each role's Add/Edit forms:
 *  - Employee: department, designation, gender
 *  - Trainer:  email (login account already exists for every person)
 *  - Auditor:  email, department, designation, role in team
 */

export const CONVERTIBLE_ROLES = ['employee', 'trainer', 'auditor'] as const;
export type ConvertibleRole = (typeof CONVERTIBLE_ROLES)[number];

export const ROLE_LABELS: Record<ConvertibleRole, string> = {
  employee: 'Employee',
  trainer: 'Trainer',
  auditor: 'Auditor',
};

export const GENDER_OPTIONS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
  { value: 'prefer-not-to-say', label: 'Prefer not to say' },
];

export const ROLE_IN_TEAM_OPTIONS = [
  { value: 'Staff Auditor', label: 'Staff Auditor' },
  { value: 'Lead Auditor', label: 'Lead Auditor' },
];

export const AUDITOR_TYPE_OPTIONS = [
  { value: 'internal', label: 'Internal' },
  { value: 'external', label: 'External' },
];

export type ConversionFieldKey =
  | 'user.email'
  | 'user.departmentId'
  | 'profile.gender'
  | 'profile.designation'
  | 'employee.designation'
  | 'trainer.specialities'
  | 'auditor.roleInTeam'
  | 'auditor.auditorType';

export type ConversionFieldType = 'text' | 'email' | 'select' | 'list';

export type FieldOption = { value: string; label: string };

export interface ConversionFieldDef {
  key: ConversionFieldKey;
  label: string;
  type: ConversionFieldType;
  required: boolean;
  /** Static options; `user.departmentId` options are filled per company. */
  options?: FieldOption[];
  /** Suggested value for the form when the record has none. */
  defaultValue?: string;
}

const FIELD_DEFS: Record<ConversionFieldKey, ConversionFieldDef> = {
  'user.email': {
    key: 'user.email',
    label: 'Email',
    type: 'email',
    required: true,
  },
  'user.departmentId': {
    key: 'user.departmentId',
    label: 'Department',
    type: 'select',
    required: true,
  },
  'profile.gender': {
    key: 'profile.gender',
    label: 'Gender',
    type: 'select',
    required: true,
    options: GENDER_OPTIONS,
  },
  'profile.designation': {
    key: 'profile.designation',
    label: 'Designation',
    type: 'text',
    required: true,
  },
  'employee.designation': {
    key: 'employee.designation',
    label: 'Designation',
    type: 'text',
    required: true,
  },
  'trainer.specialities': {
    key: 'trainer.specialities',
    label: 'Specialities',
    type: 'list',
    required: false,
  },
  'auditor.roleInTeam': {
    key: 'auditor.roleInTeam',
    label: 'Auditor role in team',
    type: 'select',
    required: true,
    options: ROLE_IN_TEAM_OPTIONS,
    defaultValue: 'Staff Auditor',
  },
  'auditor.auditorType': {
    key: 'auditor.auditorType',
    label: 'Auditor type',
    type: 'select',
    required: false,
    options: AUDITOR_TYPE_OPTIONS,
    defaultValue: 'internal',
  },
};

/** Fields collected for each target role, in display order. */
export const TARGET_ROLE_FIELDS: Record<ConvertibleRole, ConversionFieldKey[]> =
  {
    employee: ['user.departmentId', 'employee.designation', 'profile.gender'],
    trainer: ['user.email', 'trainer.specialities'],
    auditor: [
      'user.email',
      'user.departmentId',
      'profile.designation',
      'auditor.roleInTeam',
      'auditor.auditorType',
    ],
  };

export function isConvertibleRole(value: unknown): value is ConvertibleRole {
  return (
    typeof value === 'string' &&
    (CONVERTIBLE_ROLES as readonly string[]).includes(value)
  );
}

export function allowedTargetRoles(source: ConvertibleRole): ConvertibleRole[] {
  return CONVERTIBLE_ROLES.filter((role) => role !== source);
}

export function isSupportedConversion(
  source: unknown,
  target: unknown,
): boolean {
  return (
    isConvertibleRole(source) && isConvertibleRole(target) && source !== target
  );
}

export function fieldDef(key: ConversionFieldKey): ConversionFieldDef {
  return FIELD_DEFS[key];
}

/** What we already know about the person, read from user/profile/role docs. */
export interface PersonSnapshot {
  name?: string;
  email?: string;
  userDepartmentId?: string;
  gender?: string;
  profileDesignation?: string;
  /** Role-record specific values (only the source role's are set). */
  employeeDesignation?: string;
  auditorDepartmentId?: string;
}

export type ConversionValue = string | string[] | undefined;
export type ConversionInput = Partial<Record<ConversionFieldKey, unknown>>;

export function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** The value already on record for a target field, if any. */
export function existingValueFor(
  key: ConversionFieldKey,
  snapshot: PersonSnapshot,
): ConversionValue {
  const pick = (...values: (string | undefined)[]) =>
    values.find((v) => !isBlank(v))?.trim();
  switch (key) {
    case 'user.email':
      return pick(snapshot.email);
    case 'user.departmentId':
      return pick(snapshot.userDepartmentId, snapshot.auditorDepartmentId);
    case 'profile.gender':
      return pick(snapshot.gender);
    case 'profile.designation':
      return pick(snapshot.profileDesignation, snapshot.employeeDesignation);
    case 'employee.designation':
      return pick(snapshot.employeeDesignation, snapshot.profileDesignation);
    default:
      // Target-role-only data (specialities, roleInTeam, auditorType) never
      // exists on a person who does not hold that role yet.
      return undefined;
  }
}

export interface DescribedField extends ConversionFieldDef {
  value: ConversionValue;
  /** Required and not on record: the user must supply it. */
  missing: boolean;
}

export function describeTargetFields(
  target: ConvertibleRole,
  snapshot: PersonSnapshot,
  departmentOptions: FieldOption[] = [],
): DescribedField[] {
  return TARGET_ROLE_FIELDS[target].map((key) => {
    const def = FIELD_DEFS[key];
    const value = existingValueFor(key, snapshot);
    return {
      ...def,
      ...(key === 'user.departmentId' ? { options: departmentOptions } : {}),
      value,
      missing: def.required && isBlank(value),
    };
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeInput(
  def: ConversionFieldDef,
  raw: unknown,
): { value: ConversionValue; error?: string } {
  if (isBlank(raw)) return { value: undefined };
  if (def.type === 'list') {
    const items = (Array.isArray(raw) ? raw : String(raw).split(','))
      .map((item) => String(item).trim())
      .filter(Boolean);
    return { value: [...new Set(items)] };
  }
  if (typeof raw !== 'string') {
    return { value: undefined, error: `${def.label} must be text.` };
  }
  const value = def.type === 'email' ? raw.trim().toLowerCase() : raw.trim();
  if (def.type === 'email' && !EMAIL_RE.test(value)) {
    return { value, error: 'Enter a valid email address.' };
  }
  if (
    def.type === 'select' &&
    def.options?.length &&
    !def.options.some((o) => o.value === value)
  ) {
    return { value, error: `${def.label} is not a valid option.` };
  }
  return { value };
}

export interface ResolvedConversion {
  values: Partial<Record<ConversionFieldKey, ConversionValue>>;
  /** Labels of required fields that are neither on record nor supplied. */
  missing: string[];
  /** Field key → validation message. */
  errors: Partial<Record<ConversionFieldKey, string>>;
}

/**
 * Merge what the user supplied with what is already on record, applying the
 * same rules as the role's Add/Edit validation. Supplied values win; existing
 * values fill the gaps so the user never re-enters known information.
 */
export function resolveConversionValues(
  target: ConvertibleRole,
  snapshot: PersonSnapshot,
  input: ConversionInput,
): ResolvedConversion {
  const values: ResolvedConversion['values'] = {};
  const errors: ResolvedConversion['errors'] = {};
  const missing: string[] = [];

  for (const key of TARGET_ROLE_FIELDS[target]) {
    const def = FIELD_DEFS[key];
    const supplied = normalizeInput(def, input[key]);
    if (supplied.error) {
      errors[key] = supplied.error;
      continue;
    }
    const value = isBlank(supplied.value)
      ? existingValueFor(key, snapshot)
      : supplied.value;
    if (def.required && isBlank(value)) {
      missing.push(def.label);
      errors[key] = `${def.label} is required.`;
      continue;
    }
    if (!isBlank(value)) values[key] = value;
  }

  return { values, missing, errors };
}

/** Role-record data that cannot move to the target role. */
export function droppedFieldLabels(source: ConvertibleRole): string[] {
  switch (source) {
    case 'employee':
      return ['Employee training assignments and results'];
    case 'trainer':
      return ['Trainer training capabilities'];
    case 'auditor':
      return [
        'Auditor role in team and type',
        'Approved auditor status',
        'Auditor enabled/disabled status',
      ];
  }
}

/** Role-record data that is moved onto the shared profile. */
export function preservedFieldLabels(source: ConvertibleRole): string[] {
  switch (source) {
    case 'employee':
      return ['CV (kept in profile documents)', 'Designation'];
    case 'trainer':
      return ['Specialities (kept as profile skills)'];
    case 'auditor':
      return [
        'Supporting and approval documents (kept in profile documents)',
        'Skills, education and experience (kept on the profile)',
      ];
  }
}

/** Person roles after the conversion, given the roles currently held. */
export function nextPersonRoles(
  current: ConvertibleRole[],
  source: ConvertibleRole,
  target: ConvertibleRole,
): ConvertibleRole[] {
  const set = new Set(current.filter((role) => role !== source));
  set.add(target);
  return CONVERTIBLE_ROLES.filter((role) => set.has(role));
}

/** Role types that are derived from person roles and safe to recompute. */
export const PERSON_DERIVED_ROLE_TYPES = [
  'company-employee',
  'company-trainer',
  'company-user',
] as const;

/**
 * Same precedence as PeopleService.resolveRoleType. Admin/staff role types
 * are never touched: converting an admin's person role must not demote them.
 */
export function nextRoleType(
  currentRoleType: string | undefined,
  roles: ConvertibleRole[],
): string | undefined {
  if (
    currentRoleType &&
    !(PERSON_DERIVED_ROLE_TYPES as readonly string[]).includes(currentRoleType)
  ) {
    return currentRoleType;
  }
  if (roles.includes('employee')) return 'company-employee';
  if (roles.includes('trainer')) return 'company-trainer';
  return 'company-user';
}

/**
 * RBAC keys (from the master permission seed) a non-super actor needs:
 * permission to manage the source role and to create the target role.
 * `POST /employees/create-person` creates any person role from the People
 * hub, so it counts as create permission for every role.
 */
export const ROLE_PERMISSION_KEYS: Record<
  ConvertibleRole,
  { manage: string[]; create: string[] }
> = {
  employee: {
    manage: ['EP_PATCH_EMPLOYEES_ID'],
    create: [
      'EP_POST_EMPLOYEES_ADDEMPLOYEE',
      'EP_POST_EMPLOYEES_CREATE_PERSON',
    ],
  },
  trainer: {
    manage: ['EP_PATCH_TRAINERS_ID'],
    create: ['EP_POST_TRAINERS_ADDTRAINER', 'EP_POST_EMPLOYEES_CREATE_PERSON'],
  },
  auditor: {
    // The auditor edit route has no seeded key; managing auditors is gated
    // by the auditor create/delete permissions.
    manage: [
      'EP_POST_INTERNAL_AUDITOR_ADDAUDITOR',
      'EP_DELETE_INTERNAL_AUDITOR_DELETEAUDITOR',
    ],
    create: [
      'EP_POST_INTERNAL_AUDITOR_ADDAUDITOR',
      'EP_POST_EMPLOYEES_CREATE_PERSON',
    ],
  },
};

/** Returns a reason when the actor may not run this conversion, else null. */
export function conversionPermissionError(
  actor: { roleType?: string; resolvedPermissions?: unknown } | undefined,
  source: ConvertibleRole,
  target: ConvertibleRole,
): string | null {
  if (!actor) return 'Authentication required';
  if (actor.roleType === 'super-admin') return null;
  const granted = Array.isArray(actor.resolvedPermissions)
    ? (actor.resolvedPermissions as string[])
    : [];
  if (granted.includes('*')) return null;
  const hasAny = (keys: string[]) => keys.some((k) => granted.includes(k));
  if (!hasAny(ROLE_PERMISSION_KEYS[source].manage)) {
    return `You do not have permission to edit ${ROLE_LABELS[source].toLowerCase()}s`;
  }
  if (!hasAny(ROLE_PERMISSION_KEYS[target].create)) {
    return `You do not have permission to create ${ROLE_LABELS[target].toLowerCase()}s`;
  }
  return null;
}

/** Append items to a list without duplicates (case-insensitive for text). */
export function mergeUnique(
  existing: string[] | undefined,
  additions: (string | undefined | null)[],
): string[] {
  const out = [...(existing ?? [])];
  const seen = new Set(out.map((v) => v.trim().toLowerCase()));
  for (const raw of additions) {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    out.push(value);
  }
  return out;
}

export type ProfileDoc = { label?: string; url?: string };

/** Append documents to a profile's docs, skipping URLs already present. */
export function mergeDocs(
  existing: ProfileDoc[] | undefined,
  additions: ProfileDoc[],
): ProfileDoc[] {
  const out = [...(existing ?? [])];
  const urls = new Set(out.map((d) => d.url).filter(Boolean));
  for (const doc of additions) {
    if (!doc.url || urls.has(doc.url)) continue;
    urls.add(doc.url);
    out.push({ label: doc.label || 'Document', url: doc.url });
  }
  return out;
}
