import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Model, Types, createConnection } from 'mongoose';
import request from 'supertest';
import { EffectiveAccessGuard } from '../../auth/guards/effective-access.guard';
import { AuthorizationService } from '../../rbac/authorization.service';
import { MASTER_PERMISSION_SEED } from '../../rbac/constants/master-access.seed';
import { MasterModule } from '../../rbac/schemas/master-module.schema';
import { MasterPermission } from '../../rbac/schemas/master-permission.schema';
import { SupplierSchema } from './schemas/supplier.schema';
import { SupplierController } from './supplier.controller';
import { SupplierService } from './supplier.service';

const companyA = '507f1f77bcf86cd799439011';
const companyB = '507f1f77bcf86cd799439012';
const departmentA = '607f1f77bcf86cd7994390aa';
const supplierId = '707f1f77bcf86cd7994390aa';
const EDIT_KEY = 'EP_PATCH_SUPPLIERS_ID';
const OLD_URL = 'https://res.cloudinary.com/demo/raw/upload/v1/old.pdf';
const NEW_URL = 'https://res.cloudinary.com/demo/raw/upload/v1/new.pdf';
const UPLOADED_AT = new Date('2025-01-02T03:04:05.000Z');

const editor = {
  _id: '807f1f77bcf86cd799439011',
  name: 'Edith Editor',
  roleType: 'company-user',
  companyId: companyA,
  resolvedPermissions: [EDIT_KEY],
};

const storedCert = {
  catalogueId: 'iso-9001',
  label: 'ISO 9001',
  kind: 'certification',
  certificateNumber: 'OLD-1',
  expiryDate: new Date('2030-12-31'),
  documentUrl: OLD_URL,
  uploadedAt: UPLOADED_AT,
};

const storedSupplier = {
  _id: supplierId,
  supplierCode: 'S001',
  supplierName: 'Old name',
  companyId: companyA,
  supplierType: 'Manufacturer',
  contactPerson: 'Old person',
  contactNo: ['111'],
  productServiceOffered: ['Salt'],
  address: { line1: 'Old street', city: 'Lahore' },
  riskCategory: 'medium',
  certifications: [storedCert],
  workflowStatus: 'approved',
  approvalStatus: 'approved',
  approvedBy: 'Boss',
  createdBy: 'Creator',
};

/**
 * Real controller, DTOs, validation pipe, guard, seed rows, service and
 * mongoose documents. Only database I/O is replaced.
 */
describe('PATCH /suppliers/:id', () => {
  let app: INestApplication;
  let user: any;
  let stored: any;
  let save: jest.SpyInstance;
  let supplierModel: Model<any>;
  const departmentModel = { findById: jest.fn() };
  const connection = createConnection();
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    supplierModel = connection.model<any>('Supplier', SupplierSchema);
    const supplierRows = MASTER_PERMISSION_SEED.filter((p) =>
      p.path.startsWith('/suppliers'),
    ).map((p) => ({ ...p, moduleId: 'mod' }));
    const query = (rows: unknown[]) => ({
      select: () => ({ lean: () => Promise.resolve(rows) }),
    });

    const service = new SupplierService(
      supplierModel,
      {} as any,
      {} as any,
      {} as any,
      departmentModel as any,
      {} as any,
      {} as any,
    );
    const moduleRef = await Test.createTestingModule({
      controllers: [SupplierController],
      providers: [
        { provide: SupplierService, useValue: service },
        Reflector,
        {
          provide: AuthorizationService,
          useValue: {
            resolvePermissionKeysForUser: () => Promise.resolve([]),
          },
        },
        {
          provide: getModelToken(MasterPermission.name),
          useValue: { find: () => query(supplierRows) },
        },
        {
          provide: getModelToken(MasterModule.name),
          useValue: {
            find: () => query([{ _id: 'mod', key: 'SUPPLIER_MANAGEMENT' }]),
          },
        },
        { provide: APP_GUARD, useClass: EffectiveAccessGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use((req: any, _res: unknown, next: () => void) => {
      req.user = user;
      next();
    });
    // Same options as main.ts
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await connection.destroy();
  });

  beforeEach(() => {
    user = editor;
    stored = structuredClone(storedSupplier);
    departmentModel.findById.mockReset();

    jest.spyOn(supplierModel, 'findById').mockImplementation(((id: any) => {
      const found =
        stored && String(id) === supplierId
          ? supplierModel.hydrate(structuredClone(stored))
          : null;
      const chain = {
        populate: () => chain,
        exec: () => Promise.resolve(found),
        then: (resolve: (value: unknown) => void) => resolve(found),
      };
      return chain;
    }) as any);

    save = jest
      .spyOn(supplierModel.prototype, 'save')
      .mockImplementation(async function (this: any) {
        await this.validate();
        stored = this.toObject({ flattenObjectIds: true });
        return this;
      });
  });

  afterEach(() => jest.restoreAllMocks());

  const patch = (body: object, id = supplierId) =>
    request(server()).patch(`/suppliers/${id}`).send(body);
  const cert = (over: object = {}) => ({
    catalogueId: 'iso-9001',
    certificateNumber: 'OLD-1',
    expiryDate: '2030-12-31',
    ...over,
  });

  it('updates every editable field', async () => {
    const res = await patch({
      supplierName: '  New name ',
      supplierType: 'Retailer',
      contactPerson: 'New person',
      contactNo: ['222', ' 333 ', ''],
      productServiceOffered: ['Pepper', 'Cumin'],
      riskCategory: 'high',
      address: {
        line1: 'L1',
        line2: 'L2',
        city: 'Karachi',
        provinceState: 'Sindh',
        postalCode: '74000',
        country: 'Pakistan',
      },
      certifications: [
        cert({ certificateNumber: 'NEW-1', expiryDate: '2031-01-31' }),
        cert({ catalogueId: 'haccp', documentUrl: NEW_URL }),
      ],
    }).expect(200);

    expect(res.body.data).toMatchObject({
      supplierName: 'New name',
      supplierType: 'Retailer',
      contactPerson: 'New person',
      contactNo: ['222', '333'],
      productServiceOffered: ['Pepper', 'Cumin'],
      riskCategory: 'high',
      address: {
        line1: 'L1',
        line2: 'L2',
        city: 'Karachi',
        provinceState: 'Sindh',
        postalCode: '74000',
        country: 'Pakistan',
      },
    });
    expect(res.body.data.certifications).toHaveLength(2);
    expect(res.body.data.certifications[0]).toMatchObject({
      certificateNumber: 'NEW-1',
      expiryDate: '2031-01-31T00:00:00.000Z',
      documentUrl: OLD_URL,
    });
    expect(stored.reviewHistory.at(-1)).toMatchObject({
      action: 'updated',
      by: 'Edith Editor',
    });
  });

  it('keeps every omitted field, including certificates', async () => {
    await patch({ contactPerson: 'Someone' }).expect(200);
    expect(stored).toMatchObject({
      supplierName: 'Old name',
      supplierType: 'Manufacturer',
      contactPerson: 'Someone',
      contactNo: ['111'],
      productServiceOffered: ['Salt'],
      address: { line1: 'Old street', city: 'Lahore' },
      riskCategory: 'medium',
      certifications: [storedCert],
    });
  });

  it('treats null as omitted and empty strings as cleared', async () => {
    await patch({
      certifications: null,
      contactNo: null,
      contactPerson: '',
      address: { line1: '', city: null },
    }).expect(200);
    expect(stored.certifications).toHaveLength(1);
    expect(stored.contactNo).toEqual(['111']);
    expect(stored.contactPerson).toBeUndefined();
    expect(stored.address.line1).toBeUndefined();
    expect(stored.address.city).toBe('Lahore');
  });

  it('does not write when nothing changed', async () => {
    await patch({}).expect(200);
    expect(save).not.toHaveBeenCalled();
  });

  it('replaces a certificate document', async () => {
    await patch({ certifications: [cert({ documentUrl: NEW_URL })] }).expect(
      200,
    );
    expect(stored.certifications[0].documentUrl).toBe(NEW_URL);
    expect(stored.certifications[0].uploadedAt).not.toEqual(UPLOADED_AT);
  });

  it.each([[{}], [{ documentUrl: '' }], [{ documentUrl: OLD_URL }]])(
    'preserves the stored document and upload date for %p',
    async (over) => {
      await patch({
        certifications: [cert({ certificateNumber: 'N', ...over })],
      }).expect(200);
      expect(stored.certifications[0]).toMatchObject({
        certificateNumber: 'N',
        documentUrl: OLD_URL,
        uploadedAt: UPLOADED_AT,
        label: 'ISO 9001',
      });
    },
  );

  it('removes certificates left out of an explicit list', async () => {
    await patch({ certifications: [] }).expect(200);
    expect(stored.certifications).toEqual([]);
  });

  it('ignores ownership, workflow and approval fields', async () => {
    await patch({
      contactPerson: 'New',
      companyId: companyB,
      departmentId: departmentA,
      createdBy: 'x',
      supplierCode: 'S999',
      workflowStatus: 'draft',
      approvalStatus: 'pending',
      approvedBy: 'x',
      reviewHistory: [],
    }).expect(200);
    expect(String(stored.companyId)).toBe(companyA);
    expect(stored.departmentId).toBeUndefined();
    expect(stored).toMatchObject({
      createdBy: 'Creator',
      supplierCode: 'S001',
      workflowStatus: 'approved',
      approvalStatus: 'approved',
      approvedBy: 'Boss',
    });
  });

  it.each<[string, object]>([
    ['blank name', { supplierName: '  ' }],
    ['null name', { supplierName: null }],
    ['unknown type', { supplierType: 'Wizard' }],
    ['unknown risk', { riskCategory: 'extreme' }],
    [
      'blank certificate number',
      { certifications: [cert({ certificateNumber: ' ' })] },
    ],
    ['bad expiry', { certifications: [cert({ expiryDate: 'soon' })] }],
    ['missing expiry', { certifications: [cert({ expiryDate: undefined })] }],
    [
      'new certificate without document',
      { certifications: [cert({ catalogueId: 'haccp' })] },
    ],
    [
      'unsafe document URL',
      { certifications: [cert({ documentUrl: 'javascript:alert(1)' })] },
    ],
    ['duplicate certificate', { certifications: [cert(), cert()] }],
    ['certifications not a list', { certifications: cert() }],
  ])('rejects %s without saving', async (_name, body) => {
    await patch(body).expect(400);
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects an invalid id and an unknown supplier', async () => {
    await patch({ supplierName: 'X' }, 'not-an-id').expect(400);
    await patch({ supplierName: 'X' }, departmentA).expect(404);
  });

  it('requires authentication and the edit permission', async () => {
    user = null;
    await patch({ supplierName: 'X' }).expect(403);
    user = { ...editor, resolvedPermissions: ['EP_POST_SUPPLIERS_CREATE'] };
    await patch({ supplierName: 'X' }).expect(403);
    expect(save).not.toHaveBeenCalled();
  });

  it('does not let the edit permission reach the approve route', async () => {
    await request(server())
      .patch('/suppliers/approve')
      .send({ id: supplierId, approvedBy: 'x' })
      .expect(403);
  });

  it('forbids another company', async () => {
    user = { ...editor, companyId: companyB };
    await patch({ supplierName: 'X' }).expect(403);
    expect(save).not.toHaveBeenCalled();
  });

  it('allows super-admin', async () => {
    user = { roleType: 'super-admin', name: 'Root' };
    await patch({ supplierName: 'X' }).expect(200);
  });

  describe('legacy supplier without companyId', () => {
    const department = (companyId?: string) =>
      departmentModel.findById.mockReturnValue({
        select: () => ({
          lean: () =>
            Promise.resolve(
              companyId ? { companyId: new Types.ObjectId(companyId) } : null,
            ),
        }),
      });

    beforeEach(() => {
      delete stored.companyId;
      stored.departmentId = departmentA;
    });

    it('is editable by its department company', async () => {
      department(companyA);
      await patch({ supplierName: 'X' }).expect(200);
    });

    it('is denied to other companies', async () => {
      department(companyB);
      await patch({ supplierName: 'X' }).expect(403);
    });

    it('is denied when ownership cannot be resolved', async () => {
      department();
      await patch({ supplierName: 'X' }).expect(403);
      delete stored.departmentId;
      await patch({ supplierName: 'X' }).expect(403);
    });
  });

  describe('approval policy', () => {
    const expectApproved = () =>
      expect(stored).toMatchObject({
        workflowStatus: 'approved',
        approvalStatus: 'approved',
        approvedBy: 'Boss',
      });
    const expectReReview = () => {
      expect(stored).toMatchObject({
        workflowStatus: 'pending_review',
        approvalStatus: 'pending',
      });
      expect(stored.approvedBy).toBeUndefined();
      expect(stored.reviewHistory.at(-1).note).toMatch(/Re-review required/);
    };

    it.each<[string, object]>([
      ['contact person', { contactPerson: 'New' }],
      ['contact numbers', { contactNo: ['999'] }],
      ['address', { address: { city: 'Karachi' } }],
    ])('keeps approval when only %s changes', async (_name, body) => {
      const res = await patch(body).expect(200);
      expectApproved();
      expect(res.body.message).toBe('Supplier updated successfully.');
    });

    it.each<[string, object]>([
      [
        'replaced document',
        { certifications: [cert({ documentUrl: NEW_URL })] },
      ],
      ['removed certificate', { certifications: [] }],
      [
        'added certificate',
        {
          certifications: [
            cert(),
            cert({ catalogueId: 'haccp', documentUrl: NEW_URL }),
          ],
        },
      ],
      [
        'certificate number',
        { certifications: [cert({ certificateNumber: 'X' })] },
      ],
      ['expiry', { certifications: [cert({ expiryDate: '2031-01-01' })] }],
      ['name', { supplierName: 'Other' }],
      ['type', { supplierType: 'Retailer' }],
      ['products', { productServiceOffered: ['Pepper'] }],
      ['risk', { riskCategory: 'high' }],
      [
        'contact and risk together',
        { contactPerson: 'N', riskCategory: 'high' },
      ],
    ])('requires re-review: %s', async (_name, body) => {
      const res = await patch(body).expect(200);
      expectReReview();
      expect(res.body.message).toMatch(/sent back for review/);
    });

    it('keeps approval and does not save when resent values are identical', async () => {
      await patch({
        supplierName: 'Old name',
        supplierType: 'Manufacturer',
        productServiceOffered: ['Salt'],
        riskCategory: 'medium',
        certifications: [cert()],
      }).expect(200);
      expect(save).not.toHaveBeenCalled();
      expectApproved();
    });

    it('resets legacy approvals where only one status field says approved', async () => {
      stored.workflowStatus = 'pending_review';
      await patch({ riskCategory: 'high' }).expect(200);
      expectReReview();
    });

    it.each([
      ['pending_review', 'pending'],
      ['returned', 'pending'],
      ['on_hold', 'pending'],
      ['rejected', 'disapproved'],
    ])(
      'does not move a %s supplier',
      async (workflowStatus, approvalStatus) => {
        Object.assign(stored, { workflowStatus, approvalStatus });
        await patch({ certifications: [] }).expect(200);
        expect(stored).toMatchObject({ workflowStatus, approvalStatus });
      },
    );

    it('cannot be bypassed through the certifications route', async () => {
      user = { roleType: 'super-admin', name: 'Root' };
      const send = (over: object) =>
        request(server())
          .patch(`/suppliers/${supplierId}/certifications`)
          .send({ certifications: [cert({ documentUrl: OLD_URL, ...over })] })
          .expect(200);
      await send({});
      expectApproved();
      await send({ documentUrl: NEW_URL });
      expectReReview();
    });
  });

  it('leaves stored data intact when the database save fails', async () => {
    save.mockRejectedValueOnce(new Error('db down'));
    await patch({
      certifications: [cert({ documentUrl: NEW_URL })],
    }).expect(500);
    expect(stored).toEqual(storedSupplier);
  });
});
