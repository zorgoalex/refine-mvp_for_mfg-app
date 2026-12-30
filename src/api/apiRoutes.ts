export const BACKEND_API_VERSION = 'v1';
export const BACKEND_API_PREFIX = `/api/${BACKEND_API_VERSION}`;

export function backendApiPath(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${BACKEND_API_PREFIX}${normalizedPath}`;
}

const orderGroupsRoute = (orderId: number) => backendApiPath(`/orders/${orderId}/groups`);
const groupsRoutes = {
  list: backendApiPath('/groups'),
  lookup: backendApiPath('/groups/lookup'),
  byId: (groupId: string) => backendApiPath(`/groups/${groupId}`),
  overview: (groupId: string) => backendApiPath(`/groups/${groupId}/overview`),
  entityLinks: (groupId: string) => backendApiPath(`/groups/${groupId}/entity-links`),
  batchLink: (groupId: string) => backendApiPath(`/groups/${groupId}/batch-link`),
  participants: (groupId: string) => backendApiPath(`/groups/${groupId}/participants`),
  participantRoles: backendApiPath('/groups/participant-roles'),
  reports: {
    deadlineStatusCounts: backendApiPath('/groups/reports/deadline-status-counts'),
  },
} as const;

export const apiRoutes = {
  performance: {
    rum: backendApiPath('/performance/rum'),
    rumSummary: backendApiPath('/performance/rum-summary'),
    queryHistograms: backendApiPath('/performance/query-histograms'),
  },
  messenger: {
    session: backendApiPath('/messenger/session'),
    look: backendApiPath('/messenger/look'),
    status: backendApiPath('/messenger/status'),
    files: backendApiPath('/messenger/files'),
    panel: backendApiPath('/messenger/panel'),
    recipients: backendApiPath('/messenger/recipients'),
    share: backendApiPath('/messenger/share'),
    sharePicture: backendApiPath('/messenger/share-picture'),
  },
  auth: {
    login: backendApiPath('/auth/login'),
    refresh: backendApiPath('/auth/refresh'),
    logout: backendApiPath('/auth/logout'),
    me: backendApiPath('/me'),
    handoffCodes: backendApiPath('/auth/handoff-codes'),
    workosAuthorize: backendApiPath('/auth/workos/authorize'),
    workosCallback: backendApiPath('/auth/workos/callback'),
    workosLinkStart: backendApiPath('/auth/workos/link/start'),
    workosLinkCallback: backendApiPath('/auth/workos/link/callback'),
    workosInvitationStart: backendApiPath('/auth/workos/invitations/start'),
    workosInvitationCallback: backendApiPath('/auth/workos/invitations/callback'),
    workosLinks: backendApiPath('/auth/workos/links'),
    workosSettings: backendApiPath('/auth/workos/settings'),
    workosLinkById: (identityId: string) => backendApiPath(`/auth/workos/links/${identityId}`),
    workosAdminLinks: (userId: string) => backendApiPath(`/auth/workos/admin/users/${userId}/links`),
    workosAdminLinkById: (userId: string, identityId: string) =>
      backendApiPath(`/auth/workos/admin/users/${userId}/links/${identityId}`),
    workosAdminSettings: (userId: string) =>
      backendApiPath(`/auth/workos/admin/users/${userId}/settings`),
    workosAdminInvitations: (userId: string) =>
      backendApiPath(`/auth/workos/admin/users/${userId}/invitations`),
  },
  profile: {
    preferences: backendApiPath('/me/preferences'),
    referenceUsage: backendApiPath('/me/preferences/reference-usage'),
    telegramNotifications: backendApiPath('/me/notification-channels/telegram'),
    telegramNotificationsLink: backendApiPath('/me/notification-channels/telegram/link'),
  },
  orders: {
    list: backendApiPath('/orders'),
    formData: backendApiPath('/orders/form-data'),
    managerOptions: backendApiPath('/orders/manager-options'),
    resourceDemands: backendApiPath('/orders/resource-demands'),
    resourceDemandsByMaterial: backendApiPath('/orders/resource-demands/by-material'),
    resourceDemandsOnecDocuments: backendApiPath('/orders/resource-demands/onec-documents'),
    resourceDemandsFilterOptions: backendApiPath('/orders/resource-demands/filter-options'),
    resourceDemandCard: (orderId: number) => backendApiPath(`/orders/${orderId}/resource-demands`),
    resourceProcurement: (orderId: number, resourceKey: string) =>
      backendApiPath(`/orders/${orderId}/resource-procurement/${encodeURIComponent(resourceKey)}`),
    resourceProcurementBulk: backendApiPath('/orders/resource-procurement/bulk'),
    nameSuggestion: backendApiPath('/orders/name-suggestion'),
    statusBoard: backendApiPath('/orders/status-board'),
    statusBoardMdfManualMoves: backendApiPath('/orders/status-board/mdf-manual-moves'),
    statusBoardMdfPublished: backendApiPath('/orders/status-board/mdf'),
    statusBoardMdfManualMove: (cardKind: string, cardId: string) =>
      backendApiPath(`/orders/status-board/mdf-manual-moves/${encodeURIComponent(cardKind)}/${encodeURIComponent(cardId)}`),
    statusBoardMdfEngineMode: backendApiPath('/orders/status-board/mdf-engine'),
    statusBoardMdfBathDuplicates: backendApiPath('/orders/status-board/mdf-bath-duplicates'),
    statusBoardMdfBathDuplicatesResolve: backendApiPath('/orders/status-board/mdf-bath-duplicates/resolve'),
    statusBoardMdfCorrection: (cardKind: string, cardId: string) =>
      backendApiPath(`/orders/status-board/mdf-corrections/${encodeURIComponent(cardKind)}/${encodeURIComponent(cardId)}`),
    byId: (orderId: number) => backendApiPath(`/orders/${orderId}`),
    recalculateHdf: (orderId: number) => backendApiPath(`/orders/${orderId}/recalculate-hdf`),
    refresh: (orderId: number) => backendApiPath(`/orders/${orderId}/refresh`),
    history: (orderId: number) => backendApiPath(`/orders/${orderId}/history`),
    detailLiveState: (orderId: number) =>
      backendApiPath(`/orders/${orderId}/detail-live-state`),
    liveEvents: (orderId: number) => backendApiPath(`/orders/${orderId}/live-events`),
    transferTargets: (orderId: number) => backendApiPath(`/orders/${orderId}/transfer-targets`),
    transferDetails: (orderId: number) => backendApiPath(`/orders/${orderId}/details/transfer`),
    convertToProduction: (orderId: number) =>
      backendApiPath(`/orders/${orderId}/convert-to-production`),
    restore: (orderId: number) => backendApiPath(`/orders/${orderId}/restore`),
    status: (orderId: number) => backendApiPath(`/orders/${orderId}/status`),
    paymentStatus: (orderId: number) => backendApiPath(`/orders/${orderId}/payment-status`),
    productionStatus: (orderId: number) => backendApiPath(`/orders/${orderId}/production-status`),
    autoProductionStatusMode: (orderId: number) => backendApiPath(`/orders/${orderId}/production-status-mode/auto`),
    manualProductionStatusMode: (orderId: number) => backendApiPath(`/orders/${orderId}/production-status-mode/manual`),
    calendarDate: (orderId: number) => backendApiPath(`/orders/${orderId}/calendar-date`),
    orderStatus: (orderId: number) => backendApiPath(`/orders/${orderId}/order-status`),
    productionStageEvent: (orderId: number, productionStatusId: number) =>
      backendApiPath(`/orders/${orderId}/production-stage-events/${productionStatusId}`),
    exportGoogleDrive: (orderId: number) =>
      backendApiPath(`/orders/${orderId}/export/google-drive`),
    snapshot: (orderId: number) => backendApiPath(`/orders/${orderId}/snapshot`),
    snapshotBatch: backendApiPath('/orders/snapshot/batch'),
    importSnapshot: backendApiPath('/orders/snapshot/import'),
    importSnapshotBatch: backendApiPath('/orders/snapshot/import-batch'),
    deadlines: (orderId: number) => backendApiPath(`/orders/${orderId}/deadlines`),
    deadlineEvents: (orderId: number) => backendApiPath(`/orders/${orderId}/deadline-events`),
    deadlineSummary: (orderId: number) => backendApiPath(`/orders/${orderId}/deadline-summary`),
    deadlineEffectiveRules: (orderId: number) =>
      backendApiPath(`/orders/${orderId}/deadline-effective-rules`),
    deadlineActionPreview: (orderId: number) =>
      backendApiPath(`/orders/${orderId}/deadline-action-preview`),
    deadlineOverrides: (orderId: number) =>
      backendApiPath(`/orders/${orderId}/deadline-overrides`),
    deadlineOverride: (orderId: number, overrideId: string) =>
      backendApiPath(`/orders/${orderId}/deadline-overrides/${overrideId}`),
    groups: orderGroupsRoute,
    whatsappSends: (orderId: number) => backendApiPath(`/orders/${orderId}/whatsapp-sends`),
    whatsappSendClientContacts: (orderId: number) => backendApiPath(`/orders/${orderId}/whatsapp-sends/client-contacts`),
  },
  clientScreen: {
    settings: backendApiPath('/client-screen/settings'),
  },
  procurement: {
    worklist: backendApiPath('/procurement/worklist'),
    savedViews: backendApiPath('/procurement/worklist/saved-views'),
    settings: backendApiPath('/procurement/settings'),
    history: backendApiPath('/procurement/history'),
    supplierRequests: {
      list: backendApiPath('/procurement/supplier-requests'),
      drafts: backendApiPath('/procurement/supplier-requests/drafts'),
      byId: (supplierRequestId: number) => backendApiPath(`/procurement/supplier-requests/${supplierRequestId}`),
      send: (supplierRequestId: number) => backendApiPath(`/procurement/supplier-requests/${supplierRequestId}/send`),
      close: (supplierRequestId: number) => backendApiPath(`/procurement/supplier-requests/${supplierRequestId}/close`),
      cancel: (supplierRequestId: number) => backendApiPath(`/procurement/supplier-requests/${supplierRequestId}/cancel`),
      whatsappMenu: (supplierRequestId: number) => backendApiPath(`/procurement/supplier-requests/${supplierRequestId}/whatsapp-menu`),
      whatsappSends: (supplierRequestId: number) => backendApiPath(`/procurement/supplier-requests/${supplierRequestId}/whatsapp-sends`),
    },
    supplierTextTemplates: {
      list: backendApiPath('/procurement/supplier-text-templates'),
      byId: (templateId: number) => backendApiPath(`/procurement/supplier-text-templates/${templateId}`),
      setDefault: (templateId: number) => backendApiPath(`/procurement/supplier-text-templates/${templateId}/default`),
    },
    // Личные шаблоны: отдельный маршрут — старый backend его не знает и не сохранит личный текст как общий.
    mySupplierTextTemplates: {
      list: backendApiPath('/procurement/my-supplier-text-templates'),
      byId: (templateId: number) => backendApiPath(`/procurement/my-supplier-text-templates/${templateId}`),
      setDefault: (templateId: number) => backendApiPath(`/procurement/my-supplier-text-templates/${templateId}/default`),
    },
  },
  clientsRead: {
    listFacts: backendApiPath('/clients/list-facts'),
    orders: (clientId: number) => backendApiPath(`/clients/${clientId}/orders`),
    payments: (clientId: number) => backendApiPath(`/clients/${clientId}/payments`),
    analyticsDashboard: backendApiPath('/clients-analytics/dashboard'),
    analyticsCard: (clientId: number) => backendApiPath(`/clients-analytics/clients/${clientId}`),
  },
  paymentsAnalytics: {
    summary: backendApiPath('/payments-analytics/summary'),
    dashboard: backendApiPath('/payments-analytics/dashboard'),
  },
  paymentsOnec: {
    receipts: backendApiPath('/payments/onec-receipts'),
    receipt: (lineId: number) => backendApiPath(`/payments/onec-receipts/${lineId}`),
    receiptMatch: (lineId: number) => backendApiPath(`/payments/onec-receipts/${lineId}/match`),
    receiptUnmatch: (lineId: number) => backendApiPath(`/payments/onec-receipts/${lineId}/unmatch`),
    receiptDismiss: (lineId: number) => backendApiPath(`/payments/onec-receipts/${lineId}/dismiss`),
    receiptOrderLink: (lineId: number) => backendApiPath(`/payments/onec-receipts/${lineId}/order-link`),
    receiptOrderUnlink: (lineId: number) => backendApiPath(`/payments/onec-receipts/${lineId}/order-unlink`),
    autoMatch: backendApiPath('/payments/onec-receipts/auto-match'),
  },
  onecDocuments: {
    list: backendApiPath('/procurement/onec-documents'),
    card: (documentId: number) => backendApiPath(`/procurement/onec-documents/${documentId}`),
    allocations: (documentId: number, lineId: number) =>
      backendApiPath(`/procurement/onec-documents/${documentId}/lines/${lineId}/allocations`),
    allocation: (documentId: number, lineId: number, allocationId: number) =>
      backendApiPath(`/procurement/onec-documents/${documentId}/lines/${lineId}/allocations/${allocationId}`),
    allocationSuggestions: (documentId: number) =>
      backendApiPath(`/procurement/onec-documents/${documentId}/allocation-suggestions`),
    allocationsBatch: (documentId: number) =>
      backendApiPath(`/procurement/onec-documents/${documentId}/allocations/batch`),
    requestLinks: (documentId: number, lineId: number, allocationId: number) =>
      backendApiPath(`/procurement/onec-documents/${documentId}/lines/${lineId}/allocations/${allocationId}/request-links`),
    requestLink: (documentId: number, lineId: number, allocationId: number, linkId: number) =>
      backendApiPath(`/procurement/onec-documents/${documentId}/lines/${lineId}/allocations/${allocationId}/request-links/${linkId}`),
  },
  orderDetails: {
    productionStageEvent: (detailId: number, productionStatusId: number) =>
      backendApiPath(`/order-details/${detailId}/production-stage-events/${productionStatusId}`),
  },
  payments: {
    list: backendApiPath('/payments'),
    byId: (paymentId: number) => backendApiPath(`/payments/${paymentId}`),
  },
  bitrix24: {
    orderStages: backendApiPath('/bitrix24/order-stages'),
    incomingRequests: backendApiPath('/bitrix24/incoming-requests'),
    incomingRequest: (requestId: number) =>
      backendApiPath(`/bitrix24/incoming-requests/${requestId}`),
    incomingRequestDetails: (requestId: number) =>
      backendApiPath(`/bitrix24/incoming-requests/${requestId}/details`),
    archiveIncomingRequest: (requestId: number) =>
      backendApiPath(`/bitrix24/incoming-requests/${requestId}/archive`),
    materializePayments: (requestId: number) =>
      backendApiPath(`/bitrix24/incoming-requests/${requestId}/materialize-payments`),
    reconcileIncomingRequest: (requestId: number) =>
      backendApiPath(`/bitrix24/incoming-requests/${requestId}/reconcile`),
    productMappings: backendApiPath('/bitrix24/product-mappings'),
    productMapping: (bitrixProductId: string) =>
      backendApiPath(`/bitrix24/product-mappings/${encodeURIComponent(bitrixProductId)}`),
    materializeMappedOrderPayments: (orderId: number) =>
      backendApiPath(`/bitrix24/mapped-orders/${orderId}/materialize-payments`),
    mappedOrderPayments: (orderId: number) =>
      backendApiPath(`/bitrix24/mapped-orders/${orderId}/payments`),
    reconcileMappedOrderPayments: (orderId: number) =>
      backendApiPath(`/bitrix24/mapped-orders/${orderId}/reconcile-payments`),
    userMappings: backendApiPath('/bitrix24/user-mappings'),
    userMappingTargets: backendApiPath('/bitrix24/user-mapping-targets'),
    userMapping: (bitrixUserId: string) =>
      backendApiPath(`/bitrix24/user-mappings/${encodeURIComponent(bitrixUserId)}`),
    paymentTypeMappings: backendApiPath('/bitrix24/payment-type-mappings'),
    paymentTypeMapping: (paySystemId: number) =>
      backendApiPath(`/bitrix24/payment-type-mappings/${paySystemId}`),
    refreshPaymentSystems: backendApiPath('/bitrix24/payment-systems/refresh'),
    ambiguousPaymentCommands: backendApiPath('/bitrix24/payment-commands/ambiguous'),
    resolvePaymentAmbiguity: (commandId: string) =>
      backendApiPath(`/bitrix24/payment-commands/${encodeURIComponent(commandId)}/resolve-ambiguity`),
    syncHealth: backendApiPath('/bitrix24/sync-health'),
    retryFailed: backendApiPath('/bitrix24/sync-health/retry-failed'),
    retryFailedOutbound: backendApiPath('/bitrix24/sync-health/retry-failed-outbound'),
  },
  cutJobs: {
    list: backendApiPath('/cut-jobs'),
    placements: backendApiPath('/cut-jobs/placements'),
    detailLastReady: backendApiPath('/cut-jobs/detail-last-ready'),
    orderIssues: backendApiPath('/cut-jobs/order-issues'),
    orderDistribution: backendApiPath('/cut-jobs/order-distribution'),
    /** Variant B Task 11: cut.view-gated sheet-type lookup (no sheet_materials.view required). */
    sheetTypes: backendApiPath('/cut-jobs/sheet-types'),
    filmOptions: backendApiPath('/cut-jobs/film-options'),
    eligibleDetailsPreview: backendApiPath('/cut-jobs/eligible-details'),
    byId: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}`),
    mdfBoardCard: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/mdf-board-card`),
    deleteImpact: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/delete-impact`),
    results: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/results`),
    result: (cutJobId: number, resultNo: number) => backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}`),
    resultCurrent: (cutJobId: number, resultNo: number) => backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}/current`),
    resultArchive: (cutJobId: number, resultNo: number) => backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}/archive`),
    items: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/items`),
    item: (cutJobId: number, itemId: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/items/${itemId}`),
    calculate: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/calculate`),
    eligibleDetails: (cutJobId: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/eligible-details`),
    sheetPng: (cutJobId: number, groupId: number, sheetIndex: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/groups/${groupId}/sheets/${sheetIndex}.png`),
    resultSheetPng: (cutJobId: number, resultNo: number, groupId: number, sheetIndex: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}/groups/${groupId}/sheets/${sheetIndex}.png`),
    sheetSvg: (cutJobId: number, groupId: number, sheetIndex: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/groups/${groupId}/sheets/${sheetIndex}.svg`),
    resultSheetSvg: (cutJobId: number, resultNo: number, groupId: number, sheetIndex: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}/groups/${groupId}/sheets/${sheetIndex}.svg`),
    groupPdf: (cutJobId: number, groupId: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/groups/${groupId}/export.pdf`),
    resultGroupPdf: (cutJobId: number, resultNo: number, groupId: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}/groups/${groupId}/export.pdf`),
    jobPdf: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/export.pdf`),
    resultJobPdf: (cutJobId: number, resultNo: number) => backendApiPath(`/cut-jobs/${cutJobId}/results/${resultNo}/export.pdf`),
    jobPdfTemplate: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/pdf-template`),
    name: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/name`),
    groupPdfTemplate: (cutJobId: number, groupId: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/groups/${groupId}/pdf-template`),
    profile: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/profile`),
    sheetMaterial: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/sheet-material`),
    combineFilms: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/combine-films`),
    splitByMaterial: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/split-by-material`),
    rotationAllowed: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/rotation-allowed`),
    textureDirection: (cutJobId: number) => backendApiPath(`/cut-jobs/${cutJobId}/texture-direction`),
    manualLayout: (cutJobId: number, groupId: number) =>
      backendApiPath(`/cut-jobs/${cutJobId}/groups/${groupId}/manual-layout`),
  },
  cutConfig: {
    root: backendApiPath('/cut-config'),
    engineVersion: backendApiPath('/cut-config/engine-version'),
    setting: (key: string) => backendApiPath(`/cut-config/settings/${encodeURIComponent(key)}`),
    paramProfiles: backendApiPath('/cut-config/param-profiles'),
    paramProfile: (id: number) => backendApiPath(`/cut-config/param-profiles/${id}`),
    renderPresets: backendApiPath('/cut-config/render-presets'),
    renderPreset: (id: number) => backendApiPath(`/cut-config/render-presets/${id}`),
    pdfTemplateFields: backendApiPath('/cut-config/pdf-template-fields'),
    pdfTemplates: backendApiPath('/cut-config/pdf-templates'),
    pdfTemplate: (id: number) => backendApiPath(`/cut-config/pdf-templates/${id}`),
  },
  productionTechSettings: {
    hdf: backendApiPath('/production-tech-settings/hdf'),
    extraResources: backendApiPath('/production-tech-settings/hdf/extra-resources'),
    extraResource: (extraResourceId: number) =>
      backendApiPath(`/production-tech-settings/hdf/extra-resources/${extraResourceId}`),
    hdfMillingType: (millingTypeId: number) =>
      backendApiPath(`/production-tech-settings/hdf/milling-types/${millingTypeId}`),
  },
  cncTelegram: {
    today: backendApiPath('/cnc-telegram/today'),
    mdfBoardHistoryOrders: backendApiPath('/cnc-telegram/mdf-board/history/orders'),
    mdfBoardHistory: (orderId: number) => backendApiPath(`/cnc-telegram/mdf-board/history/${orderId}`),
    ingest: backendApiPath('/cnc-telegram/ingest'),
    manualSvgUpload: backendApiPath('/cnc-telegram/manual-svg-upload'),
    manualSvgCommentPresets: backendApiPath('/cnc-telegram/manual-svg-comment-presets'),
    autoCutStatus: backendApiPath('/cnc-telegram/auto-cut-status'),
    orderCuttingSequences: (orderId: number) => backendApiPath(`/cnc-telegram/orders/${orderId}/cutting-sequences`),
    orderScreenshots: (orderId: number) => backendApiPath(`/cnc-telegram/orders/${orderId}/screenshots`),
    orderManualSvgFile: (orderId: number, fileId: string) =>
      backendApiPath(`/cnc-telegram/orders/${orderId}/manual-svg-files/${encodeURIComponent(fileId)}`),
    orderScreenshotPreview: (orderId: number, packetId: string) =>
      backendApiPath(`/cnc-telegram/orders/${orderId}/screenshots/${encodeURIComponent(packetId)}/preview`),
    orderScreenshotImage: (orderId: number, packetId: string) =>
      backendApiPath(`/cnc-telegram/orders/${orderId}/screenshots/${encodeURIComponent(packetId)}/image`),
    orderScreenshotRestore: (orderId: number, packetId: string) =>
      backendApiPath(`/cnc-telegram/orders/${orderId}/screenshots/${encodeURIComponent(packetId)}/restore`),
    workerLogs: backendApiPath('/cnc-telegram/worker-logs'),
    workerLogsExport: backendApiPath('/cnc-telegram/worker-logs/export'),
    workerHealth: backendApiPath('/cnc-telegram/worker-logs/health'),
    workerTechnicalLogs: backendApiPath('/cnc-telegram/worker-logs/technical'),
    workerTechnicalLogsExport: backendApiPath('/cnc-telegram/worker-logs/technical/export'),
    importScans: backendApiPath('/cnc-telegram/import-scans'),
    importScan: (scanId: string) => backendApiPath(`/cnc-telegram/import-scans/${encodeURIComponent(scanId)}`),
    importScanCandidates: (scanId: string) => backendApiPath(`/cnc-telegram/import-scans/${encodeURIComponent(scanId)}/candidates`),
    importScanMessages: (scanId: string) => backendApiPath(`/cnc-telegram/import-scans/${encodeURIComponent(scanId)}/messages`),
    importPrepare: (scanId: string) => backendApiPath(`/cnc-telegram/import-scans/${encodeURIComponent(scanId)}/imports/prepare`),
    importConfirm: (importRequestId: string) => backendApiPath(`/cnc-telegram/imports/${encodeURIComponent(importRequestId)}/confirm`),
    importRepeatPrepare: (importRequestId: string) => backendApiPath(`/cnc-telegram/imports/${encodeURIComponent(importRequestId)}/repeat/prepare`),
    importRequest: (importRequestId: string) => backendApiPath(`/cnc-telegram/imports/${encodeURIComponent(importRequestId)}`),
    sawnSignals: backendApiPath('/cnc-telegram/sawn-signals'),
    sawnSignalSettings: backendApiPath('/cnc-telegram/sawn-signals/settings'),
    sawnSignalsApplyPreview: backendApiPath('/cnc-telegram/sawn-signals/apply-pending/preview'),
    sawnSignalsApplyConfirm: backendApiPath('/cnc-telegram/sawn-signals/apply-pending/confirm'),
  },
  sheetMaterials: {
    list: backendApiPath('/sheet-material-types'),
    byId: (id: number) => backendApiPath(`/sheet-material-types/${id}`),
    capabilities: backendApiPath('/sheet-material-types/capabilities'),
    onecItems: backendApiPath('/sheet-material-types/onec-items'),
  },
  labels: {
    fields: backendApiPath('/label-fields'),
    templates: backendApiPath('/label-templates'),
    rendererCapabilities: backendApiPath('/label-templates/renderer-capabilities'),
    template: (id: number) => backendApiPath(`/label-templates/${id}`),
    orderData: (orderId: number) => backendApiPath(`/orders/${orderId}/label-data`),
    orderPreview: (orderId: number) => backendApiPath(`/orders/${orderId}/labels/preview`),
    orderGenerate: (orderId: number) => backendApiPath(`/orders/${orderId}/labels/generate`),
    orderCutMapOptions: (orderId: number) => backendApiPath(`/orders/${orderId}/labels/cut-map-options`),
    latest: (orderId: number) => backendApiPath(`/orders/${orderId}/labels/latest`),
    latestExport: (orderId: number) => backendApiPath(`/orders/${orderId}/labels/latest/export`),
    generationExport: (orderId: number, generationId: number) =>
      backendApiPath(`/orders/${orderId}/labels/generations/${generationId}/export`),
    detailPreview: backendApiPath('/labels/preview'),
    detailGenerate: backendApiPath('/labels/generate'),
    detailGenerationExport: (generationId: number) =>
      backendApiPath(`/labels/generations/${generationId}/export`),
    qrTemplates: backendApiPath('/label-qr-templates'),
    qrTemplate: (id: number) => backendApiPath(`/label-qr-templates/${id}`),
    scanResolve: () => backendApiPath('/labels/scan-resolve'),
    scanResolveImage: () => backendApiPath('/labels/scan-resolve-image'),
    ocrTemplates: backendApiPath('/label-ocr-templates'),
    ocrTemplate: (id: number) => backendApiPath(`/label-ocr-templates/${id}`),
    ocrTemplatePreview: () => backendApiPath('/label-ocr-templates/preview'),
    ocrTemplateTest: () => backendApiPath('/label-ocr-templates/test'),
  },
  clientPhones: {
    list: backendApiPath('/client-phones'),
    byId: (phoneId: number) => backendApiPath(`/client-phones/${phoneId}`),
  },
  dowelingOrders: {
    create: backendApiPath('/doweling-orders'),
    /** Bazis project card quick-create with its client (new route: an older backend answers 404, not a lost client). */
    createCard: backendApiPath('/bazis/cards'),
    update: (dowelingOrderId: number) => backendApiPath(`/doweling-orders/${dowelingOrderId}`),
  },
  bazis: {
    imports: backendApiPath('/bazis/imports'),
    /** Import into a Bazis project card (new route: an older backend answers 404 instead of losing the card). */
    cardImports: backendApiPath('/bazis/cards/imports'),
    projects: backendApiPath('/bazis/projects'),
    project: (id: number) => backendApiPath(`/bazis/projects/${id}`),
    projectDesignEngineer: (id: number) => backendApiPath(`/bazis/projects/${id}/design-engineer`),
    node: (id: number) => backendApiPath(`/bazis/nodes/${id}`),
    nodeNotes: (id: number) => backendApiPath(`/bazis/nodes/${id}/notes`),
    revisionTree: (id: number) => backendApiPath(`/bazis/revisions/${id}/tree`),
    revisionNodesSearch: (id: number) => backendApiPath(`/bazis/revisions/${id}/nodes/search`),
    revisionMaterialsSummary: (id: number) => backendApiPath(`/bazis/revisions/${id}/materials-summary`),
    revisionOrders: (id: number) => backendApiPath(`/bazis/revisions/${id}/orders`),
    revisionEstimate: (id: number) => backendApiPath(`/bazis/revisions/${id}/estimate`),
    revisionCutXls: (id: number) => backendApiPath(`/bazis/revisions/${id}/export-cut.xls`),
    materialMappings: backendApiPath('/bazis/material-mappings'),
    pdfTablePatterns: backendApiPath('/bazis/pdf-table-patterns'),
    matchPdfTablePatterns: backendApiPath('/bazis/pdf-table-patterns/match'),
    pdfTablePattern: (fingerprint: string) => backendApiPath(`/bazis/pdf-table-patterns/${fingerprint}`),
    createOrder: (revisionId: number) => backendApiPath(`/bazis/revisions/${revisionId}/create-order`),
  },
  deadlines: {
    list: backendApiPath('/deadlines'),
    byId: (deadlineId: string) => backendApiPath(`/deadlines/${deadlineId}`),
    override: (deadlineId: string) => backendApiPath(`/deadlines/${deadlineId}/override`),
    pause: (deadlineId: string) => backendApiPath(`/deadlines/${deadlineId}/pause`),
    resume: (deadlineId: string) => backendApiPath(`/deadlines/${deadlineId}/resume`),
    cancel: (deadlineId: string) => backendApiPath(`/deadlines/${deadlineId}/cancel`),
  },
  notifications: {
    list: backendApiPath('/notifications'),
    byId: (notificationId: string) => backendApiPath(`/notifications/${notificationId}`),
    read: (notificationId: string) => backendApiPath(`/notifications/${notificationId}/read`),
    readAll: backendApiPath('/notifications/read-all'),
    balloonsClaim: backendApiPath('/notifications/balloons/claim'),
    balloonsAck: backendApiPath('/notifications/balloons/ack'),
    stream: backendApiPath('/notifications/stream'),
  },
  deadlinePolicies: {
    list: backendApiPath('/deadline-policies'),
    byId: (policyId: string) => backendApiPath(`/deadline-policies/${policyId}`),
  },
  deadlineSettings: {
    root: backendApiPath('/deadline-settings'),
  },
  deadlineDefaultSchedule: {
    root: backendApiPath('/deadline-default-schedule'),
  },
  deadlineTransitionRules: {
    list: backendApiPath('/deadline-transition-rules'),
    byId: (actionRuleId: string) => backendApiPath(`/deadline-transition-rules/${actionRuleId}`),
  },
  notificationRules: {
    list: backendApiPath('/notification-rules'),
    byId: (ruleId: string) => backendApiPath(`/notification-rules/${encodeURIComponent(ruleId)}`),
    eventTypes: backendApiPath('/notification-event-types'),
  },
  accessGroups: {
    list: backendApiPath('/permissions/access-groups'),
    settings: backendApiPath('/permissions/access-groups/settings'),
    lookup: backendApiPath('/permissions/access-groups/lookup'),
    byId: (groupId: number) => backendApiPath(`/permissions/access-groups/${groupId}`),
    permissions: (groupId: number) => backendApiPath(`/permissions/access-groups/${groupId}/permissions`),
    members: (groupId: number) => backendApiPath(`/permissions/access-groups/${groupId}/members`),
  },
  permissions: {
    rolesMatrix: backendApiPath('/permissions/roles-matrix'),
    resetRoleToDefaults: (roleId: number) =>
      backendApiPath(`/permissions/roles/${roleId}/reset-to-defaults`),
  },
  statusAutomation: {
    rules: backendApiPath('/status-automation/rules'),
    ruleById: (ruleId: number) => backendApiPath(`/status-automation/rules/${ruleId}`),
    eventTypes: backendApiPath('/status-automation/event-types'),
    refreshRecentOrders: backendApiPath('/status-automation/refresh-recent-orders'),
  },
  inboundSignals: {
    signalOptions: backendApiPath('/message-processing/signals'),
    list: backendApiPath('/inbound-signals'),
    detail: (id: string) => backendApiPath(`/inbound-signals/${encodeURIComponent(id)}`),
    command: (id: string, action: 'resolve-preview' | 'resolve' | 'dismiss' | 'retry') => backendApiPath(`/inbound-signals/${encodeURIComponent(id)}/${action}`),
    orders: backendApiPath('/inbound-signals/order-options'),
    configuration: backendApiPath('/message-processing/configuration'),
    test: backendApiPath('/message-processing/test'),
  },
  integrationDuplicates: {
    list: backendApiPath('/integration-duplicates'),
    rules: backendApiPath('/integration-duplicates/rules'),
    detail: (caseId: number) => backendApiPath(`/integration-duplicates/${caseId}`),
    command: (caseId: number, action: 'dismiss' | 'external' | 'reopen') =>
      backendApiPath(`/integration-duplicates/${caseId}/${action}`),
  },
  clientMerges: {
    mergePreview: (caseId: number) => backendApiPath(`/integration-duplicates/${caseId}/merge-preview`),
    merge: (caseId: number) => backendApiPath(`/integration-duplicates/${caseId}/merge`),
    list: backendApiPath('/client-merges'),
    byId: (mergeId: number) => backendApiPath(`/client-merges/${mergeId}`),
    undoPreview: (mergeId: number) => backendApiPath(`/client-merges/${mergeId}/undo-preview`),
    undo: (mergeId: number) => backendApiPath(`/client-merges/${mergeId}/undo`),
  },
  employees: {
    contacts: (employeeId: number) => backendApiPath(`/employees/${employeeId}/contacts`),
    contactsList: backendApiPath('/employee-contacts'),
  },
  bazisSawOrders: {
    list: backendApiPath('/bazis-saw-orders'),
    row: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}`),
    document: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}/document`),
    cuttingChoices: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}/cutting-choices`),
    onecCandidates: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}/onec-candidates`),
    onecLink: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}/onec-link`),
    onecUnlink: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}/onec-unlink`),
    notInOnec: (orderId: number) => backendApiPath(`/bazis-saw-orders/${orderId}/not-in-onec`),
    rematch: backendApiPath('/bazis-saw-orders/rematch'),
    agents: backendApiPath('/bazis-agents'),
    registrationCodes: backendApiPath('/bazis-agents/registration-codes'),
    agentRevoke: (agentId: number) => backendApiPath(`/bazis-agents/${agentId}/revoke`),
    agent: (agentId: number) => backendApiPath(`/bazis-agents/${agentId}`),
  },
  ldspBoard: {
    board: backendApiPath('/ldsp-board'),
    stage: (orderId: number) => backendApiPath(`/ldsp-board/cards/${orderId}/stage`),
    moves: (orderId: number) => backendApiPath(`/ldsp-board/cards/${orderId}/moves`),
  },
  dbReader: {
    agents: backendApiPath('/db-reader/agents'),
    agentRevoke: (agentId: string) => backendApiPath(`/db-reader/agents/${encodeURIComponent(agentId)}/revoke`),
  },
  labelPrint: {
    events: backendApiPath('/label-print/events'),
    daily: backendApiPath('/label-print/daily'),
    orders: backendApiPath('/label-print/orders'),
    orderMaps: backendApiPath('/label-print/orders/maps'),
    stations: backendApiPath('/label-print/stations'),
    station: (stationId: number) => backendApiPath(`/label-print/stations/${stationId}`),
    registrationCodes: (stationId: number) => backendApiPath(`/label-print/stations/${stationId}/registration-codes`),
    agents: backendApiPath('/label-print/agents'),
    agentRevoke: (agentId: string) => backendApiPath(`/label-print/agents/${agentId}/revoke`),
    agent: (agentId: string) => backendApiPath(`/label-print/agents/${agentId}`),
    sawOrderMarks: backendApiPath('/label-print/saw-orders/marks'),
    sawOrderPrints: (orderId: number) => backendApiPath(`/label-print/saw-orders/${orderId}/prints`),
    cutSetLabels: (setId: number) => backendApiPath(`/label-print/cut-sets/${setId}/labels`),
  },
  clientContacts: {
    list: backendApiPath('/client-contacts'),
    row: (clientId: number) => backendApiPath(`/client-contacts/${clientId}`),
    contacts: (clientId: number) => backendApiPath(`/client-contacts/${clientId}/contacts`),
    phones: (clientId: number) => backendApiPath(`/client-contacts/${clientId}/phones`),
  },
  partyContacts: {
    contacts: (party: 'supplier' | 'vendor' | 'client', id: number) => backendApiPath(`/${party}s/${id}/contacts`),
    contactsList: (party: 'supplier' | 'vendor') => backendApiPath(`/${party}-contacts`),
    supplierCounterparties: backendApiPath('/supplier-counterparties'),
    supplierCounterparty: (supplierId: number) => backendApiPath(`/suppliers/${supplierId}/counterparty`),
    supplierFromCounterparty: backendApiPath('/suppliers/from-counterparty'),
    supplierOnecSync: (supplierId: number) => backendApiPath(`/suppliers/${supplierId}/contacts/onec-sync`),
    clientContactsOnecSync: (clientId: number) => backendApiPath(`/clients/${clientId}/contacts/onec-sync`),
    clientCounterparty: (clientId: number) => backendApiPath(`/clients/${clientId}/counterparty`),
    clientCounterpartyCandidates: (clientId: number) => backendApiPath(`/clients/${clientId}/counterparty-candidates`),
    clientOnecDocuments: (clientId: number) => backendApiPath(`/clients/${clientId}/onec-documents`),
    clientCounterpartyMatches: backendApiPath('/client-counterparty-matches'),
    clientCounterpartyMatchesConfirm: backendApiPath('/client-counterparty-matches/confirm'),
    clientCounterpartyCreation: backendApiPath('/client-counterparty-creation'),
    clientCounterpartyCreationLink: backendApiPath('/client-counterparty-creation/link'),
  },
  whatsapp: {
    preview: backendApiPath('/whatsapp/rules/preview'),
    status: backendApiPath('/whatsapp/status'),
    groups: backendApiPath('/whatsapp/groups'),
    mySends: backendApiPath('/whatsapp/my-sends'),
    qr: backendApiPath('/whatsapp/qr'),
    restart: backendApiPath('/whatsapp/restart'),
    templates: backendApiPath('/whatsapp/templates'),
    templateById: (id: number) => backendApiPath(`/whatsapp/templates/${id}`),
    rules: backendApiPath('/whatsapp/rules'),
    ruleById: (id: number) => backendApiPath(`/whatsapp/rules/${id}`),
    queue: backendApiPath('/whatsapp/queue'),
    retryJob: (id: number) => backendApiPath(`/whatsapp/queue/${id}/retry`),
    processNow: backendApiPath('/whatsapp/queue/process-now'),
    audit: backendApiPath('/whatsapp/audit'),
    technicalLogs: backendApiPath('/whatsapp/technical-logs'),
    technicalLogsExport: backendApiPath('/whatsapp/technical-logs/export'),
    notificationChannel: backendApiPath('/whatsapp/notifications/channel'),
    notificationDeliveries: backendApiPath('/whatsapp/notifications/deliveries'),
    dailyDigest: {
      settings: backendApiPath('/whatsapp/daily-digest/settings'),
      preview: backendApiPath('/whatsapp/daily-digest/preview'),
      runs: backendApiPath('/whatsapp/daily-digest/runs'),
      runById: (runId: string) =>
        backendApiPath(`/whatsapp/daily-digest/runs/${encodeURIComponent(runId)}`),
      pageImage: (runId: string, pageIndex: number) =>
        backendApiPath(`/whatsapp/daily-digest/runs/${encodeURIComponent(runId)}/pages/${pageIndex}/image`),
      retry: (runId: string) =>
        backendApiPath(`/whatsapp/daily-digest/runs/${encodeURIComponent(runId)}/retry`),
    },
    orderSend: {
      settings: backendApiPath('/whatsapp/order-send/settings'),
      menu: backendApiPath('/whatsapp/order-send/menu'),
      queue: backendApiPath('/whatsapp/order-send/queue'),
      cancel: (sendId: string) => backendApiPath(`/whatsapp/order-send/sends/${encodeURIComponent(sendId)}/cancel`),
    },
    broadcasts: {
      list: backendApiPath('/whatsapp/broadcasts'),
      control: backendApiPath('/whatsapp/broadcasts/control'),
      catalog: backendApiPath('/whatsapp/broadcasts/catalog'),
      legacyDigestRuns: backendApiPath('/whatsapp/broadcasts/legacy-digest-runs'),
      byId: (id: number) => backendApiPath(`/whatsapp/broadcasts/${id}`),
      archive: (id: number) => backendApiPath(`/whatsapp/broadcasts/${id}/archive`),
      preview: (id: number) => backendApiPath(`/whatsapp/broadcasts/${id}/preview`),
      runs: (id: number) => backendApiPath(`/whatsapp/broadcasts/${id}/runs`),
      replanToday: (id: number) => backendApiPath(`/whatsapp/broadcasts/${id}/schedule/today/replan`),
      calendarSend: backendApiPath('/whatsapp/calendar-send'),
      calendarSendRuns: backendApiPath('/whatsapp/calendar-send/runs'),
      calendarSendAvailability: backendApiPath('/whatsapp/calendar-send/availability'),
      runById: (runId: string) =>
        backendApiPath(`/whatsapp/broadcast-runs/${encodeURIComponent(runId)}`),
      messageImage: (runId: string, seq: number) =>
        backendApiPath(`/whatsapp/broadcast-runs/${encodeURIComponent(runId)}/messages/${seq}/image`),
      retry: (runId: string) =>
        backendApiPath(`/whatsapp/broadcast-runs/${encodeURIComponent(runId)}/retry`),
    },
  },
  groups: groupsRoutes,
  projects: {
    list: backendApiPath('/projects'),
    byId: (id: number | string) => backendApiPath(`/projects/${id}`),
    merge: (id: number | string) => backendApiPath(`/projects/${id}/merge`),
    moveOrder: (orderId: number | string) => backendApiPath(`/orders/${orderId}/project`),
  },
  org: {
    directions: backendApiPath('/org/directions'),
    directionById: (directionId: number) => backendApiPath(`/org/directions/${directionId}`),
    directionWithConfirm: (directionId: number) => backendApiPath(`/org/directions/${directionId}?confirm=true`),
    directionWorkshops: (directionId: number) => backendApiPath(`/org/directions/${directionId}/workshops`),
    directionWorkCenters: (directionId: number) => backendApiPath(`/org/directions/${directionId}/work-centers`),
    directionHeads: (directionId: number) => backendApiPath(`/org/directions/${directionId}/heads`),
    workshopHeads: (workshopId: number) => backendApiPath(`/org/workshops/${workshopId}/heads`),
    assignableUsers: backendApiPath('/org/lookups/assignable-users'),
    lookupWorkshops: backendApiPath('/org/lookups/workshops'),
    lookupWorkCenters: backendApiPath('/org/lookups/work-centers'),
  },
  users: {
    list: backendApiPath('/users'),
    byId: (userId: number) => backendApiPath(`/users/${userId}`),
    changePassword: (userId: number) => backendApiPath(`/users/${userId}/change-password`),
    deactivate: (userId: number) => backendApiPath(`/users/${userId}/deactivate`),
    activate: (userId: number) => backendApiPath(`/users/${userId}/activate`),
    authorization: (userId: number) => backendApiPath(`/users/${userId}/authorization`),
    accessGroups: (userId: number) => backendApiPath(`/users/${userId}/access-groups`),
  },
  vlm: {
    health: backendApiPath('/vlm/health'),
    upload: backendApiPath('/vlm/upload'),
    analyze: backendApiPath('/vlm/analyze'),
  },
  audit: {
    bitrixStatus: backendApiPath('/audit/bitrix24/status'),
    bitrixQueue: backendApiPath('/audit/bitrix24/queue'),
    bitrixEvents: backendApiPath('/audit/bitrix24/event-options'),
    list: backendApiPath('/audit'),
    filterOptions: backendApiPath('/audit/filter-options'),
    orderOptions: backendApiPath('/audit/order-options'),
    participantOptions: backendApiPath('/audit/participant-options'),
  },
} as const;
