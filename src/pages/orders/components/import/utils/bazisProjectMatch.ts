// Импорт PDF Базиса: сопоставление Базис-проекта, конструктора и изделия перед завершением импорта.
// «Заказ: № 1762 / моика» в шапке PDF — номер Базис-проекта (запись в ERP), «Разработал: Тапен Ж.К» — конструктор.
// Чистые функции: что найдено, что предложить; запись — в окне импорта через ту же команду, что быстрое создание.

export interface BazisCardCandidate {
  id: number;
  name: string;
  clientId: number | null;
  designEngineerId: number | null;
  designEngineer: string | null;
}

export interface EmployeeOption {
  id: number;
  name: string;
}

/** Что сделать с номером Базис-проекта при импорте. */
export type BazisProjectAction = 'linked' | 'link' | 'create' | 'otherClient' | 'none';

export interface BazisProjectResolution {
  number: string;
  action: BazisProjectAction;
  card: BazisCardCandidate | null;
}

const normalize = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase().replace(/ё/g, 'е');

/**
 * Номер Базис-проекта из значения детали: «1762» и старый формат отчёта «№ 1762 / моика» → «1762».
 * Значение без номера в начале — не номер проекта (Базис-проект по нему не ищем и не создаём).
 */
export function projectNumberOf(value: string | null | undefined): string | null {
  const match = String(value ?? '').trim().match(/^(?:№\s*)?(\d+)(?=$|[\s/\\|:–—-])/);
  return match ? match[1] : null;
}

/** Номера Базис-проекта из строк импорта (в порядке появления, без пустых и повторов). */
export function uniqueProjectNumbers(rows: ReadonlyArray<{ basisProject?: string | null }>): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const number = projectNumberOf(row.basisProject);
    if (number) seen.add(number);
  }
  return [...seen];
}

/** Изделия из строк импорта (в порядке появления) и есть ли строки без изделия. */
export function productSummary(rows: ReadonlyArray<{ basisProduct?: string | null }>): { products: string[]; missing: number } {
  const products = new Set<string>();
  let missing = 0;
  for (const row of rows) {
    const value = String(row.basisProduct ?? '').trim();
    if (value) products.add(value);
    else missing += 1;
  }
  return { products: [...products], missing };
}

/**
 * «Тапен Ж.К» / «Тапен Ж.» / «Тапен» → сотрудник «Тапен Жамит». Фамилия — первое слово, совпадает целиком;
 * инициал (если есть) — первая буква имени. Только единственное совпадение, иначе null (выбирает пользователь).
 */
export function matchEmployeeByShortName(text: string | null | undefined, employees: readonly EmployeeOption[]): number | null {
  const source = normalize(String(text ?? '').replace(/[.,]/g, ' '));
  if (!source) return null;
  const [surname, initials = ''] = source.split(' ');
  const initial = initials.charAt(0);
  const found = employees.filter((employee) => {
    const [employeeSurname, employeeName = ''] = normalize(employee.name).split(' ');
    return employeeSurname === surname && (!initial || employeeName.startsWith(initial));
  });
  return found.length === 1 ? found[0].id : null;
}

/** Базис-проект с таким номером: название совпадает с номером (без учёта пробелов и регистра). */
export function findCardByNumber(cards: readonly BazisCardCandidate[], number: string): BazisCardCandidate | null {
  const target = normalize(number);
  return cards.find((card) => normalize(card.name) === target) ?? null;
}

/**
 * Что делать с номером: уже связан с заказом — ничего; есть Базис-проект того же клиента — связать; есть у другого
 * клиента — не связывать (Базис-проект привязывается только к заказам своего клиента), предупредить; нет — создать.
 */
export function resolveBazisProject(args: {
  number: string;
  cards: readonly BazisCardCandidate[];
  orderClientId: number | null;
  linkedCardIds: readonly number[];
}): BazisProjectResolution {
  const target = normalize(args.number);
  // номера Базис-проектов не уникальны (бывают повторы): сначала уже связанный, потом Базис-проект клиента заказа
  const matches = args.cards.filter((card) => normalize(card.name) === target);
  if (!matches.length) return { number: args.number, action: 'create', card: null };
  const compatible = (card: BazisCardCandidate) =>
    card.clientId == null || args.orderClientId == null || card.clientId === args.orderClientId;
  const linked = matches.find((card) => args.linkedCardIds.includes(card.id));
  // уже связанный Базис-проект, но клиент заказа с тех пор сменился — связь не годится, предупредить
  if (linked) return { number: args.number, action: compatible(linked) ? 'linked' : 'otherClient', card: linked };
  const sameClient = matches.find(compatible);
  if (sameClient) return { number: args.number, action: 'link', card: sameClient };
  return { number: args.number, action: 'otherClient', card: matches[0] };
}

/** Выбранное действие с Базис-проектом при импорте. */
export interface BazisPlanItem {
  number: string;
  action: 'link' | 'create';
  card: BazisCardCandidate | null;
}

/**
 * Что импорт сделает с Базис-проектами и что этому мешает (пока есть помехи — детали не вставляются).
 * Без права создавать Базис-проекты «создать» не предлагается вовсе.
 */
export function planBazisActions(args: {
  resolutions: readonly BazisProjectResolution[];
  skipped: ReadonlySet<string>;
  hasClient: boolean;
  /** поиск карточек по номерам завершён, без ошибки и целиком */
  lookupReady: boolean;
  canCreate: boolean;
  /** право привязывать Базис-проекты к заказу (doweling.update) — без него связь отклонит сохранение заказа */
  canLink: boolean;
  /** новый заказ: созданный Базис-проект привяжется сохранением заказа — тоже нужно doweling.update */
  newOrder: boolean;
  designEngineerId: number | null;
  /** у сохранённого заказа клиент изменён и не сохранён: команда возьмёт сохранённого клиента */
  unsavedClientChange: boolean;
}): { items: BazisPlanItem[]; blockers: string[] } {
  if (!args.hasClient) return { items: [], blockers: [] };
  const items: BazisPlanItem[] = [];
  for (const resolution of args.resolutions) {
    if (args.skipped.has(resolution.number)) continue;
    if (resolution.action === 'link' && args.canLink) items.push({ number: resolution.number, action: 'link', card: resolution.card });
    if (resolution.action === 'create' && args.canCreate && (args.canLink || !args.newOrder)) {
      items.push({ number: resolution.number, action: 'create', card: null });
    }
  }
  const blockers: string[] = [];
  if (!items.length) return { items, blockers };
  if (!args.lookupReady) blockers.push('Дождитесь проверки Базис-проектов (или снимите отметки)');
  if (args.unsavedClientChange) blockers.push('Клиент заказа изменён и не сохранён — сохраните заказ или снимите отметки Базис-проекта');
  if (items.some((item) => item.action === 'create') && args.designEngineerId == null) {
    blockers.push('Выберите конструктора нового Базис-проекта или снимите отметку «Создать»');
  }
  return { items, blockers };
}

export interface CreatedBazisCard {
  id: number;
  name: string;
  clientId: number | null;
  linkId?: number;
  designEngineerId?: number | null;
  designEngineer?: string | null;
}

/**
 * Выполнить план до вставки деталей. Перед созданием Базис-проект ищется заново (её могли создать за это время);
 * при первой ошибке выполнение останавливается — окно остаётся открытым, повтор идёт с тем же ключом.
 */
export async function runBazisActions(items: readonly BazisPlanItem[], deps: {
  orderClientId: number | null;
  /** свежий поиск карточек с номером; 'error' — проверить не удалось (или ответ неполный) */
  revalidate: (number: string) => Promise<BazisCardCandidate[] | 'error'>;
  /** у номера есть создание без ответа (ответ мог потеряться): повторяется та же команда, без поиска */
  hasPendingCreate: (number: string) => boolean;
  create: (number: string) => Promise<CreatedBazisCard>;
  link: (card: BazisCardCandidate) => void;
  linked: (card: CreatedBazisCard) => void;
  /** сессия сменилась (другой пользователь) — бросает; проверяется до каждой команды и после каждого ожидания */
  assertOwner: () => void;
  /** право привязывать (doweling.update): Базис-проект, появившийся при повторном поиске, без него не привязывается */
  canLink: boolean;
}): Promise<{ done: string[]; failed: { number: string; message: string } | null }> {
  const done: string[] = [];
  const failed = (number: string, message: string) => ({ done, failed: { number, message } });
  for (const item of items) {
    deps.assertOwner();
    // создание без ответа повторяется той же командой и тем же ключом, даже если поиск уже видит созданную
    // запись: только ответ команды несёт id связи, без него сохранение заказа вставило бы связь второй раз
    const replay = deps.hasPendingCreate(item.number);
    if (!replay && item.action === 'link' && item.card) {
      deps.link(item.card);
      done.push(`связан Базис-проект «${item.card.name}»`);
      continue;
    }
    if (!replay) {
      const fresh = await deps.revalidate(item.number);
      deps.assertOwner();
      if (fresh === 'error') return failed(item.number, 'Не удалось проверить, есть ли уже такой Базис-проект. Повторите.');
      const existing = resolveBazisProject({ number: item.number, cards: fresh, orderClientId: deps.orderClientId, linkedCardIds: [] });
      if (existing.action === 'link' && existing.card) {
        if (!deps.canLink) {
          return failed(item.number, `Базис-проект «${item.number}» уже создан, а права привязывать Базис-проекты у вас нет — снимите отметку.`);
        }
        deps.link(existing.card);
        done.push(`связан Базис-проект «${existing.card.name}»`);
        continue;
      }
      if (existing.action === 'otherClient') {
        return failed(item.number, `Базис-проект «${item.number}» уже есть у другого клиента — снимите отметку и свяжите вручную.`);
      }
    }
    let created: CreatedBazisCard;
    try {
      created = await deps.create(item.number);
    } catch (error) {
      deps.assertOwner();
      return failed(item.number, error instanceof Error && error.message ? error.message : 'Неизвестная ошибка');
    }
    deps.assertOwner();
    deps.linked(created);
    done.push(`создан Базис-проект «${created.name}»`);
  }
  return { done, failed: null };
}

/**
 * Что выполнить при импорте: сначала все создания без ответа (повтор той же командой — их нельзя потерять, даже если
 * номер с тех пор снят или его действие сменилось), затем выбранные действия по остальным номерам.
 */
export function withPendingCreates(pendingNumbers: readonly string[], items: readonly BazisPlanItem[]): BazisPlanItem[] {
  return [
    ...pendingNumbers.map((number) => ({ number, action: 'create' as const, card: null })),
    ...items.filter((item) => !pendingNumbers.includes(item.number)),
  ];
}

/**
 * Что делать с отправленной командой создания после ошибки. Забыть (null) — только если на эту команду пока был
 * единственный ответ и это отказ сервера (definitive): значит, она точно не выполнилась. Если раньше исход уже был
 * неизвестен (ответ потерялся), отказ повтора ничего не доказывает про первую попытку — команда остаётся (uncertain).
 */
export function pendingAfterFailure<T extends { uncertain?: boolean }>(pending: T, definitive: boolean): T | null {
  if (definitive && !pending.uncertain) return null;
  return { ...pending, uncertain: true };
}
