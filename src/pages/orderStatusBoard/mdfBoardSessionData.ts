/** What the MDF board does with the data it shows when it is shown again or the auth session changes. */

/** The key of the shown data: its dataset and the auth session it was read under. */
export const mdfShownDataKey = (datasetKey: string, sessionGeneration: number) => `${datasetKey}|${sessionGeneration}`;

/** Coming back to the board: keep what it shows (and refresh in the background) only for the same dataset of the
 * same auth session, and only if it shows something; otherwise clear and load again. */
export function keepsShownMdfBoard(shownKey: string | null, currentKey: string, hasData: boolean): boolean {
  return shownKey !== null && shownKey === currentKey && hasData;
}
