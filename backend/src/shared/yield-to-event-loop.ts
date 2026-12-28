/** Lets waiting requests and timers run between two long synchronous steps of a background job. It does not shorten a
 * step: a single long one still blocks for as long as it runs. */
export const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
