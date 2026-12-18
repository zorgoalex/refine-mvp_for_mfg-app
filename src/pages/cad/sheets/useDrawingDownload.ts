import { useLayoutEffect, useRef, useSyncExternalStore, type MutableRefObject } from 'react';
import { drawingOptions, type DrawingFile, type SheetProject } from '@shared/cad-sheets';
import { authSession } from '../../../api/authSession';
import { cadApi } from '../../../api/cadApi';
import { canAll } from '../../../utils/permissions';

function explain(error: unknown) {
  const { code, status, details } = (error ?? {}) as {
    code?: string;
    status?: number;
    details?: { order?: string; pos?: number };
  };
  if (code === 'CAD_DRAWING_ASSIGNMENT') {
    const where = details?.order && details.pos ? 'Заказ ' + details.order + ', позиция ' + details.pos + '. ' : '';
    return where + 'Назначьте шаблон фрезеровки. Типовые эскизы не выгружаются.';
  }
  if (code === 'CAD_DRAWING_TOOL') return 'У траектории не указана фреза. Проверьте шаблон.';
  if (status === 401 || status === 403 || status === 404) return 'Нет доступа к выгрузке или заказу.';
  if (status === 409) return 'Состав заказа или назначение изменились. Откройте проект заново.';
  if (status === 413) return 'Чертёж слишком большой. Разделите раскладку на несколько листов.';
  if (status === 422) return 'Не удалось построить все траектории. Проверьте размеры и назначения.';
  if (status === 504) return 'Время построения истекло. Повторите выгрузку.';
  return 'Чертёж не получен. Повторите попытку позже.';
}

function saveDrawing(file: DrawingFile, svg: boolean) {
  const url = URL.createObjectURL(new Blob([file.text], { type: svg ? 'image/svg+xml' : 'application/dxf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function useDrawingDownload(
  data: SheetProject,
  enabled: boolean,
  port: MutableRefObject<MessagePort | undefined>
) {
  const user = useSyncExternalStore(authSession.subscribe, authSession.getUser, authSession.getUser);
  const owner = useRef(user?.id);
  const allowed =
    enabled &&
    !data.stale &&
    user?.id === owner.current &&
    canAll(['cad.view', 'cad.edit', 'cut.view', 'orders.view', 'cad.export'], user);
  const ready = useRef(false);
  const state = useRef({ allowed, busy: false, data });
  useLayoutEffect(() => {
    const current = (state.current = { allowed, busy: false, data });
    if (ready.current) port.current?.postMessage({ type: 'drawingAccess', allowed });
    return () => {
      current.allowed = false;
    };
  }, [allowed, data, port]);

  async function download(options: unknown) {
    const current = state.current;
    const channel = port.current;
    if (!current.allowed || current.busy || !channel) return;
    const parsed = drawingOptions.safeParse(options);
    if (!parsed.success) {
      channel.postMessage({
        type: 'drawingStatus',
        message: 'Проверьте размер листа и размещение деталей.',
        error: true,
      });
      return;
    }
    current.busy = true;
    channel.postMessage({ type: 'drawingStatus', message: 'Строю чертёж…' });
    try {
      const file = await cadApi.sheetDrawing({
        ...parsed.data,
        orderIds: current.data.source.orders.map((o) => o.id),
        sourceHash: current.data.sourceHash,
      });
      if (
        current.allowed &&
        current === state.current &&
        channel === port.current &&
        authSession.getUser()?.id === owner.current
      ) {
        saveDrawing(file, parsed.data.format === 'svg');
        channel.postMessage({
          type: 'drawingStatus',
          message: 'Чертёж передан браузеру.',
        });
      }
    } catch (error) {
      if (current.allowed && current === state.current)
        channel.postMessage({
          type: 'drawingStatus',
          message: explain(error),
          error: true,
        });
    } finally {
      current.busy = false;
    }
  }
  return { ready, state, download };
}
