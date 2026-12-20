import { useLayoutEffect, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { drawingOptions, type DrawingFile, type SheetProject } from '@shared/cad-sheets';
import { labelMotion, motionLabels, type EditorSnapshot, type MotionPreview } from './motionLabels';
import { authSession } from '../../../api/authSession';
import { cadApi } from '../../../api/cadApi';
import { canAll } from '../../../utils/permissions';

function explain(error: unknown) {
  const { code, status, details } = (error ?? {}) as {
    code?: string;
    status?: number;
    details?: { order?: string; pos?: number };
  };
  if (code === 'CAD_MOTION_MIXED') return 'Проверьте материал и толщину всех деталей на листе.';
  if (code === 'CAD_MOTION_DUPLICATE') return 'На листе больше экземпляров, чем в исходном заказе.';
  if (status === 429) return 'Движок занят расчётом. Повторите проверку позже.';
  if (code === 'CAD_MOTION_UNAVAILABLE' && status === 502)
    return 'Сервис траекторий недоступен. Повторите проверку позже.';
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
  port: MutableRefObject<MessagePort | undefined>,
  motionAvailable = false,
  newLine = false
) {
  const user = useSyncExternalStore(authSession.subscribe, authSession.getUser, authSession.getUser);
  const owner = useRef(user?.id);
  const allowed =
    enabled &&
    !data.stale &&
    user?.id === owner.current &&
    canAll(['cad.view', 'cad.edit', 'cut.view', 'orders.view', 'cad.export'], user);
  const [motion, setMotion] = useState<MotionPreview | 'pending'>();
  const ready = useRef(false);
  const capability = useRef(motionAvailable);
  const calculation = useRef<AbortController>();
  useLayoutEffect(() => {
    capability.current = motionAvailable;
    if (!motionAvailable) {
      calculation.current?.abort();
      setMotion(undefined);
    }
    if (ready.current) port.current?.postMessage({ type: 'motionAccess', allowed: motionAvailable });
  }, [port, motionAvailable]);
  const controller = useRef<AbortController>();
  const state = useRef({ allowed, busy: false, data, newLine });
  useLayoutEffect(() => {
    setMotion(undefined);
    const current = (state.current = { allowed, busy: false, data, newLine });
    if (ready.current) port.current?.postMessage({ type: 'drawingAccess', allowed });
    return () => {
      current.allowed = false;
      controller.current?.abort();
    };
  }, [allowed, data, port, newLine]);

  async function download(options: unknown, snapshot?: EditorSnapshot) {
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
    const simulation = parsed.data.format === 'motion';
    if (simulation && !capability.current) return;
    if (simulation) setMotion('pending');
    const abort = (controller.current = new AbortController());
    if (simulation) calculation.current = abort;
    current.busy = true;
    channel.postMessage({ type: 'drawingStatus', message: simulation ? 'Рассчитываю проходы…' : 'Строю чертёж…' });
    try {
      const body = {
        ...parsed.data,
        orderIds: current.data.source.orders.map((o) => o.id),
        sourceHash: current.data.sourceHash,
      };
      const labels =
        simulation && current.newLine && snapshot
          ? motionLabels(current.data.source, body.target, snapshot)
          : undefined;
      const file = simulation ? await cadApi.sheetDrawing(body, abort.signal) : await cadApi.sheetDrawing(body);
      if (
        (!simulation || capability.current) &&
        !abort.signal.aborted &&
        current.allowed &&
        current === state.current &&
        channel === port.current &&
        authSession.getUser()?.id === owner.current
      ) {
        if (simulation) {
          if (file.name !== 'sheet-motion.json') throw Error('Unsupported motion API');
          const result = JSON.parse(file.text);
          setMotion(labels ? labelMotion(result, labels) : result);
          return;
        }
        saveDrawing(file, parsed.data.format === 'svg');
        channel.postMessage({
          type: 'drawingStatus',
          message: 'Чертёж передан браузеру.',
        });
      }
    } catch (error) {
      if (current.allowed && current === state.current && simulation) setMotion(undefined);
      if (current.allowed && current === state.current && !abort.signal.aborted)
        channel.postMessage({
          type: 'drawingStatus',
          message: explain(error),
          error: true,
        });
    } finally {
      if (simulation && current === state.current) setMotion((value) => (value === 'pending' ? undefined : value));
      current.busy = false;
    }
  }
  function closeMotion() {
    controller.current?.abort();
    setMotion(undefined);
  }
  return { ready, capability, state, download, motion: allowed && motionAvailable ? motion : undefined, closeMotion };
}
