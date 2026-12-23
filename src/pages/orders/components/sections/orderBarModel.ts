/** «МДФ 16 мм» → «МДФ-16»; a name with a decor, a maker or another material stays as it is. */
export function shortOrderMaterialName(name: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  const board = /^(МДФ|MDF|ХДФ|HDF|ЛДСП|ДСП|ДВП)[\s-]*(\d+(?:[.,]\d+)?)\s*(?:мм|mm)?\.?$/iu.exec(clean);
  return board ? `${board[1].toUpperCase()}-${board[2]}` : clean;
}

/** Materials of the order in one short line, each name once. */
export function shortOrderMaterials(names: readonly string[]): string {
  return [...new Set(names.map(shortOrderMaterialName).filter(Boolean))].join(', ');
}

/** Whether the bar's items (at their full width, `gap` between them) need a second row. */
export function orderBarNeedsTwoRows(itemWidths: readonly number[], gap: number, available: number): boolean {
  const shown = itemWidths.filter((width) => width > 0);
  const needed = shown.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, shown.length - 1);
  return needed > available;
}
