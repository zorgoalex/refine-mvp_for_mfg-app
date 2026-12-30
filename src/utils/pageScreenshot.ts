/** The chat itself never gets into the picture, nor do the short notices of the ERP. */
const LEFT_OUT = ['.messenger-panel', '.messenger-fab', '.ant-message'];
/** What the backend takes, with a reserve. */
const PNG_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * A picture of what is in sight on the page, with its open dialogs and scrolled tables. The browser draws a copy of the
 * page, so it asks for no permission; what other sites show inside frames stays empty.
 */
export async function takePageScreenshot(): Promise<Blob> {
  const { snapdom } = await import('@zumer/snapdom');
  const canvas = await snapdom.toCanvas(document.body, {
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    clip: 'viewport',
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    embedFonts: true,
    exclude: LEFT_OUT,
    excludeMode: 'remove',
  });
  const png = await toBlob(canvas, 'image/png');
  return png.size > PNG_LIMIT_BYTES ? toBlob(canvas, 'image/jpeg') : png;
}

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture is empty'))), type, 0.9);
  });
}
