import { assertSafeXml } from '@shared/xml-text';
/**
 * Клиентский предпросмотр Bazis XML: строит дерево узлов прямо из файла
 * (DOMParser), ДО отправки на backend — чтобы показать состав проекта
 * на первом шаге визарда импорта.
 *
 * Упрощённое зеркало backend-парсера (bazis-xml-parser.ts): обходит
 * Проект → Изделие → СписокЭлементов (Объект / Сборка / Блок).
 */

export interface XmlPreviewNode {
  key: number;
  title: string;
  children?: XmlPreviewNode[];
}

export interface XmlPreviewBreakdown {
  /** Имена всех узлов (в порядке обхода) */
  allNodes: string[];
  panels: string[];
  hardware: string[];
  assemblies: string[];
  blocks: string[];
  /** Уникальные материалы в паре с контекстом, как их считает backend */
  materials: string[];
}

export interface XmlPreviewResult {
  bazisOrderNo: string | null;
  productName: string | null;
  totalNodes: number;
  tree: XmlPreviewNode[];
  breakdown: XmlPreviewBreakdown;
}

export class XmlPreviewError extends Error {}

const MAX_PREVIEW_NODES = 20_000;
const CONTAINER_TAGS = ['Сборка', 'Блок'];

export function swapImportedBazisPanelDimensions(
  sourceHeightMm: number | null,
  sourceWidthMm: number | null,
): { heightMm: number | null; widthMm: number | null } {
  return {
    heightMm: roundPanelDimensionMm(sourceWidthMm),
    widthMm: roundPanelDimensionMm(sourceHeightMm),
  };
}

function roundPanelDimensionMm(value: number | null): number | null {
  return value == null ? null : Math.round(value);
}

export function parseXmlPreview(xmlText: string): XmlPreviewResult {
  try { assertSafeXml(xmlText); } catch (error) { throw new XmlPreviewError((error as Error).message); }
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  if (doc.querySelector('parsererror')) {
    throw new XmlPreviewError('XML не распарсился');
  }

  const project = childByTag(doc, 'Проект');
  // Проект может содержать несколько Изделие — каждое отдельный корень дерева
  // (зеркало backend bazis-xml-parser).
  const products = project ? directChildren(project, 'Изделие') : [];
  if (!project || products.length === 0) {
    throw new XmlPreviewError('Не найден корень Проект/Изделие');
  }

  let counter = 0;
  const next = (): number => {
    counter += 1;
    if (counter > MAX_PREVIEW_NODES) {
      throw new XmlPreviewError(`Слишком большой проект: более ${MAX_PREVIEW_NODES} узлов`);
    }
    return counter;
  };

  const breakdown: XmlPreviewBreakdown = {
    allNodes: [],
    panels: [],
    hardware: [],
    assemblies: [],
    blocks: [],
    materials: [],
  };
  // Уникальность материалов — по паре (контекст, имя), как в backend-парсере.
  const materialKeys = new Set<string>();
  const recordMaterial = (kindLabel: string, name: string | null): void => {
    if (!name) return;
    const key = `${kindLabel}:${name.toLowerCase()}`;
    if (materialKeys.has(key)) return;
    materialKeys.add(key);
    breakdown.materials.push(`${name} (${kindLabel})`);
  };

  const collectMaterials = (element: Element, objectType: string | null): void => {
    const main = childByTag(element, 'ОсновнойМатериал');
    const mainName = main ? textOfChild(main, 'Наименование') : null;
    if (objectType === 'Панель') recordMaterial('лист', mainName);
    if (objectType === 'Фурнитура') recordMaterial('фурнитура', mainName);

    // Плёнка из свойств панели («Пленка», иначе «Пленка (обр)»), иначе плёнки пластей — тот же выбор, что в backend.
    const faceFilms = faceFilmNames(element);
    const propertyFilm = objectType === 'Панель'
      ? pickBazisPanelPropertyFilmName(userPropertyValue(element, 'пленка') ?? userPropertyValue(element, 'пленка (обр)'), faceFilms)
      : null;
    if (propertyFilm) {
      recordMaterial('плёнка', propertyFilm);
    } else {
      for (const film of faceFilms) recordMaterial('плёнка', formatBazisFaceFilmName(film));
    }

    for (const edgeKey of ['СписокКромок1', 'СписокКромок2', 'СписокКромок3', 'СписокКромок4']) {
      const list = childByTag(element, edgeKey);
      if (!list) continue;
      for (const edge of directChildren(list, 'Кромка')) {
        recordMaterial('кромка', textOfChild(edge, 'Наименование'));
      }
    }
  };

  const walk = (element: Element, fallbackTitle: string, kind: 'product' | 'assembly' | 'block' | 'object'): XmlPreviewNode => {
    const title =
      kind === 'product'
        ? stripBazisModelFileExtension(textOfChild(element, 'Наименование')) ?? fallbackTitle
        : buildTitle(element, fallbackTitle);
    const node: XmlPreviewNode = {
      key: next(),
      title,
    };

    breakdown.allNodes.push(title);
    const objectType = textOfChild(element, 'ТипОбъекта');
    if (objectType === 'Панель') breakdown.panels.push(title);
    if (objectType === 'Фурнитура') breakdown.hardware.push(title);
    if (kind === 'assembly') breakdown.assemblies.push(title);
    if (kind === 'block') breakdown.blocks.push(title);
    collectMaterials(element, objectType);

    const list = childByTag(element, 'СписокЭлементов');
    if (!list) {
      return node;
    }

    const children: XmlPreviewNode[] = [];
    for (const child of directChildren(list, 'Объект')) {
      children.push(walk(child, 'Объект', 'object'));
    }
    for (const tag of CONTAINER_TAGS) {
      for (const container of directChildren(list, tag)) {
        children.push(walk(container, tag, tag === 'Сборка' ? 'assembly' : 'block'));
      }
    }

    if (children.length > 0) {
      node.children = children;
    }
    return node;
  };

  const roots = products.map((product) => walk(product, 'Изделие', 'product'));
  const productNames = products
    .map((product) => stripBazisModelFileExtension(textOfChild(product, 'Наименование')))
    .filter((name): name is string => name !== null);
  const projectOrderName = project.getAttribute('Наименование')?.trim() || null;
  const firstProductOrderNo = products
    .map((product) => textOfChild(product, 'Заказ'))
    .find((value): value is string => value !== null) ?? null;
  return {
    bazisOrderNo: projectOrderName ?? firstProductOrderNo,
    productName: productNames.length > 0 ? productNames.join(' + ') : null,
    totalNodes: counter,
    tree: roots,
    breakdown,
  };
}

/**
 * Зеркало backend bazis-panel-film: «Экспорт фасадов» пишет поставщика плёнки
 * отдельной строкой («Название⏎Поставщик») → «Название; Поставщик», как в справочнике.
 */
export function formatBazisFaceFilmName(value: string | null): string | null {
  if (value == null) return null;
  const lines = value
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 ? lines.join('; ') : null;
}

function filmLines(value: string): string[] {
  return value.split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line.length > 0);
}

function normalizeFilmName(value: string): string {
  return value.trim().toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

/** Названия плёнок обеих пластей панели, как они записаны в XML. */
function faceFilmNames(element: Element): string[] {
  const names: string[] = [];
  for (const faceKey of ['ОблицовкаПласти1', 'ОблицовкаПласти2']) {
    const face = childByTag(element, faceKey);
    if (!face) continue;
    for (const plast of directChildren(face, 'Пласть')) {
      const name = textOfChild(plast, 'Наименование');
      if (name) names.push(name);
    }
  }
  return names;
}

function userPropertyValue(element: Element, acceptedName: string): string | null {
  const nested = childByTag(element, 'ПользовательскиеСвойства');
  const properties = [...(nested ? directChildren(nested, 'Свойство') : []), ...directChildren(element, 'Свойство')];
  for (const property of properties) {
    const name = textOfChild(property, 'Имя') ?? textOfChild(property, 'Наименование');
    if (!name || normalizeFilmName(name) !== acceptedName) continue;
    const value = textOfChild(property, 'Значение');
    if (value) return value;
  }
  return null;
}

/**
 * Зеркало backend bazisPanelPropertyFilmName: плёнка из свойства «Пленка», иначе «Пленка (обр)»; если на пласти та же
 * плёнка записана с поставщиком — берётся «Название; Поставщик».
 */
export function pickBazisPanelPropertyFilmName(propertyFilm: string | null, faceFilms: readonly string[]): string | null {
  if (!propertyFilm) return null;
  const lines = filmLines(propertyFilm);
  if (lines.length === 0) return null;
  if (lines.length > 1) return lines.join('; ');
  const wanted = normalizeFilmName(lines[0]);
  for (const film of faceFilms) {
    const faceLines = filmLines(film);
    if (faceLines.length > 1 && normalizeFilmName(faceLines[0]) === wanted) return faceLines.join('; ');
  }
  return propertyFilm;
}

/** «Радиусная вытяжка.b3d» → «Радиусная вытяжка» (зеркало backend). */
export function stripBazisModelFileExtension(value: string | null): string | null {
  if (value == null) return null;
  const stripped = value.trim().replace(/\.b3d$/i, '').trim();
  return stripped.length > 0 ? stripped : value.trim() || null;
}

function buildTitle(element: Element, fallbackTitle: string): string {
  const name = textOfChild(element, 'Наименование') ?? fallbackTitle;
  const objectType = textOfChild(element, 'ТипОбъекта');
  if (objectType !== 'Панель') {
    return name;
  }

  const sourceHeight =
    numberOfChild(element, 'Длина_готовой_детали') ?? numberOfChild(element, 'Длина');
  const sourceWidth =
    numberOfChild(element, 'Ширина_готовой_детали') ?? numberOfChild(element, 'Ширина');
  const { heightMm, widthMm } = swapImportedBazisPanelDimensions(sourceHeight, sourceWidth);
  const quantity = textOfChild(element, 'Количество');
  const parts = [
    heightMm != null && widthMm != null ? `${heightMm}x${widthMm}` : null,
    quantity ? `кол-во ${quantity}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${name} — ${parts.join(', ')}` : name;
}

function childByTag(parent: ParentNode, tag: string): Element | null {
  for (const child of Array.from(parent.children ?? [])) {
    if (child.tagName === tag) {
      return child;
    }
  }
  return null;
}

function directChildren(parent: Element, tag: string): Element[] {
  return Array.from(parent.children).filter((child) => child.tagName === tag);
}

function textOfChild(parent: Element, tag: string): string | null {
  const child = childByTag(parent, tag);
  const text = child?.textContent?.trim();
  return text ? text : null;
}

function numberOfChild(parent: Element, tag: string): number | null {
  const text = textOfChild(parent, tag);
  if (text == null) return null;
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}
