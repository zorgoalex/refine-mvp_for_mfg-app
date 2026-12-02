import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractPageHeader, extractMetadata } from './utils/pdfTextExtractor';
import { withDocumentMetadata } from './hooks/usePdfParser';
import { convertToImportRows } from './utils/pdfTextExtractor';
import { isDefinitiveRejection, readBazisCheckpoint } from './PdfImportModal';
import { ApiError } from '../../../../api/apiError';

const line = (text: string) => ({ text, y: 0, items: [{ text, x: 0, y: 0, width: 10, height: 10 }] }) as never;

describe('PDF Bazis import: project, designer and product before the import finishes', () => {
  it('reads «Разработал:» (the designer) and the header of every page', () => {
    const metadata = extractMetadata([line('Заказ: № 1762 / моика'), line('Разработал: Тапен Ж.К Дата печати: 25.11.2026г.')]);
    expect(metadata.designerName).toBe('Тапен Ж.К');
    expect(extractPageHeader([line('Компания: Zhihaz Best'), line('Заказ: № 1779 / Остров')]))
      .toEqual({ projectNumber: '1779', productName: 'Остров' });
    expect(extractPageHeader([line('Спецификация (на панели)')])).toEqual({ projectNumber: null, productName: null });
  });

  it('a row takes the project and product of its own page (several products in one PDF)', () => {
    const result = {
      metadata: {
        orderNumber: '1762', orderName: 'кухня', material: '', productName: 'кухня',
        pageHeaders: [{ projectNumber: '1762', productName: 'кухня' }, { projectNumber: '1762', productName: 'моика' }],
      },
      stats: { positionsCount: 0, totalQuantity: 0 }, details: [], pages: 2, parseErrors: [],
    };
    const rows = withDocumentMetadata([
      { sourceRowIndex: 0, sourcePageNumber: 1 },
      { sourceRowIndex: 1, sourcePageNumber: 2 },
      { sourceRowIndex: 2, sourcePageNumber: 2, basisProduct: 'тумба' },
      { sourceRowIndex: 3 },
    ], result as never);
    expect(rows.map((row) => `${row.basisProject}|${row.basisProduct}`)).toEqual(['1762|кухня', '1762|моика', '1762|тумба', '1762|кухня']);
  });

  it('the legacy parser keeps «№ N / product» but takes it from the page of each detail', () => {
    const detail = (position: number, pageNumber?: number) =>
      ({ designation: '01', name: 'Фасад', position, quantity: 1, length: 700, width: 400, ...(pageNumber ? { pageNumber } : {}) });
    const rows = convertToImportRows({
      metadata: {
        orderNumber: '1762', orderName: 'кухня', material: '', productName: 'кухня',
        pageHeaders: [{ projectNumber: '1762', productName: 'кухня' }, { projectNumber: '1779', productName: 'Остров' }],
      },
      stats: { positionsCount: 3, totalQuantity: 3 },
      details: [detail(1, 1), detail(2, 2), detail(3)],
      pages: 2,
      parseErrors: [],
    } as never);
    expect(rows.map((row) => `${row.basisProject}|${row.basisProduct ?? '-'}|${row.sourcePageNumber ?? '-'}`))
      .toEqual(['№ 1762 / кухня|кухня|1', '№ 1779 / Остров|Остров|2', '№ 1762 / кухня|-|-']);
  });

  it('the workspace checkpoint keeps the matching choices and the create waiting for an answer', () => {
    const request = { dowelingOrderName: '1762', idempotencyKey: 'pdf-import-bazis-project-1' };
    const restored = readBazisCheckpoint({
      manualNumber: '1762', productFill: 'моика', skipped: ['1779', 5], designEngineerId: 7, designerChosen: true,
      pending: { 1762: { request, designEngineerId: 7, designEngineer: 'Тапен Жамит' }, bad: { request: {} } },
      createdClients: [[99, 5], ['x', 1]],
    });
    expect(restored).toEqual({
      manualNumber: '1762', productFill: 'моика', skipped: ['1779'], designEngineerId: 7, designerChosen: true,
      pending: { 1762: { request, uncertain: true, designEngineerId: 7, designEngineer: 'Тапен Жамит' } },
      createdClients: [[99, 5]],
    });
    expect(readBazisCheckpoint(undefined).pending).toEqual({});
  });

  it('a create the server rejected is not replayed; an unknown outcome is', () => {
    const api = (status: number, code = 'X') => Object.assign(Object.create(ApiError.prototype), { status, code, message: 'x' });
    expect(isDefinitiveRejection(api(404, 'DOWELING_REFERENCE_NOT_FOUND'))).toBe(true);
    expect(isDefinitiveRejection(api(409, 'BAZIS_PROJECT_CLIENT_MISMATCH'))).toBe(true);
    expect(isDefinitiveRejection(api(403))).toBe(true);
    expect(isDefinitiveRejection(api(500))).toBe(false);
    expect(isDefinitiveRejection(api(504))).toBe(false);
    expect(isDefinitiveRejection(api(408))).toBe(false);
    expect(isDefinitiveRejection(api(400, 'RESPONSE_PARSE_ERROR'))).toBe(false);
    expect(isDefinitiveRejection(new TypeError('Failed to fetch'))).toBe(false);
    // malformed 4xx body: the client falls back to HTTP_<status> — not proven to come from the backend
    expect(isDefinitiveRejection(api(403, 'HTTP_403'))).toBe(false);
    expect(isDefinitiveRejection(api(404, ''))).toBe(false);
    const modal = readFileSync('src/pages/orders/components/import/PdfImportModal.tsx', 'utf8');
    expect(modal).toContain('setBazisPending(number, pendingAfterFailure(pending, isDefinitiveRejection(error)));');
    // a restored pending command has an unknown outcome
    expect(readBazisCheckpoint({ pending: { 1762: { request: { dowelingOrderName: '1762', idempotencyKey: 'k' } } } }).pending['1762'].uncertain).toBe(true);
  });

  it('the «Проверка» step: Bazis cards first, details only after success; the modal cannot close meanwhile', () => {
    const modal = readFileSync('src/pages/orders/components/import/PdfImportModal.tsx', 'utf8');
    expect(modal).toContain('<PdfBazisMatchPanel');
    const runAt = modal.indexOf('runBazisPlan(withPendingCreates(');
    const insertAt = modal.indexOf('addPdfImportedDetail(detail);');
    expect(runAt).toBeGreaterThan(0);
    expect(insertAt).toBeGreaterThan(runAt);
    expect(modal).toMatch(/if \(outcome\.failed\) \{[\s\S]*?return;\s*\}/);
    expect(modal).toContain("createDowelingIdempotencyKey('pdf-import-bazis-project')");
    expect(modal).toContain('clientId: header.order_id ? null : orderClientId,');
    expect(modal).toContain('closable={!importing}');
    expect(modal).toContain("can('doweling.create')");
    expect(modal).toContain("can('doweling.update')");
    // only rows that enter the order drive the Bazis actions
    expect(modal).toContain('importValidation.validatedRows.filter((row) => row.isValid)');
    // creates without an answer are replayed first, whatever the plan says
    expect(modal).toContain('runBazisPlan(withPendingCreates(Object.keys(bazisPendingRef.current), bazisPlan.items), owner)');
    expect(modal).toContain('if (isWorkspaceOperationOwnershipLost(error)) return;');
    expect(modal).toContain('(fresh.data.total ?? 0) > (fresh.data.data?.length ?? 0)');
    expect(modal).toContain('cards: [...formLinkedCards, ...bazisCards],');
    expect(modal).toContain('basis_product: row.basisProduct || productFill,');
  });
});
