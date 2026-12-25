import { featureFlags } from '../../config/featureFlags';
import { isMessengerEnabled } from '../../config/runtimeConfig';

/** «Чат» needs the backend session: the backend signs the user in to the messenger. */
export function isMessengerActive(flags: { useBackendAuth: boolean } = featureFlags): boolean {
  return isMessengerEnabled() && flags.useBackendAuth === true;
}
