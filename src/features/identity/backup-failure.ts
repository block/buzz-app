import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";

/**
 * A failure Try again may clear: its `cause`, which Settings shows alone (it
 * has no Try again), then what first run's failed page says to do.
 */
const retry = (
  cause: () => MessageDescriptor,
  message: () => MessageDescriptor,
) => ({
  get cause() {
    return cause();
  },
  get message() {
    return message();
  },
  retryable: true,
});

const fixed = (message: () => MessageDescriptor) => ({
  get message() {
    return message();
  },
  retryable: false,
});

const SIGNED_OUT = () =>
  msg`Your Builderlab sign-in is no longer valid, so your key wasn’t backed up.`;

/**
 * Why "Backing up your key…" did not complete: the copy the failed page shows
 * and whether Try again can help. Native code names its own kinds and retries
 * them all on its next wake; `unavailable`, `interrupted`, `timeout` and
 * `unknown` are the renderer's. A `cause` is what Settings shows before saying
 * a later Builderlab sign-in tries again: every retryable kind's, and
 * `signed_out`'s, which a new sign-in clears though a retry sending the same
 * credential cannot. `retryable` is that default; first run's backup step
 * overrides it for `signed_out`, since its Try again signs in again first
 * (`backupKey` in Welcome.tsx). No message carries a service or IPC
 * answer. A leaf module: vite.config.ts validates the development seed
 * against it through Node's native loader. Messages are descriptors resolved
 * by their consumer (`i18n._`/`t`), held behind getters so importing this
 * module — which the seed validation does — never calls the macro shim.
 */
export const BACKUP_FAILURES = {
  unavailable: fixed(
    () =>
      msg`Key backup isn’t configured for this build. You can continue without a backup.`,
  ),
  busy: retry(
    () => msg`Another backup of this key is in progress.`,
    () =>
      msg`Another backup of this key is in progress. Try again in a moment.`,
  ),
  interrupted: retry(
    () => msg`The backup was interrupted.`,
    () => msg`The backup was interrupted. Try again.`,
  ),
  timeout: retry(
    () => msg`Builderlab is taking too long to confirm your backup.`,
    () => msg`Builderlab is taking too long to confirm your backup. Try again.`,
  ),
  signed_out: {
    get cause() {
      return SIGNED_OUT();
    },
    get message() {
      return SIGNED_OUT();
    },
    retryable: false,
  },
  // Upstream 1.0.15: the session is live but the issuer wants fresh
  // credentials, which a same-session retry can’t give. New copy, not yet in
  // the catalogs; wrapped so `lingui extract` picks the msgids up.
  reauthentication_required: {
    get cause() {
      return msg`Sign in again to back up your key.`;
    },
    get message() {
      return msg`Sign in again to back up your key. Your current session is still usable.`;
    },
    retryable: false,
  },
  not_offered: fixed(
    () => msg`Builderlab doesn’t offer key backup for this account yet.`,
  ),
  not_linked: fixed(
    () =>
      msg`This key isn’t linked to your Builderlab account yet, so it can’t be backed up.`,
  ),
  other_key_linked: fixed(
    () =>
      msg`Your Builderlab account already has a different Buzz identity, so this one can’t be backed up there, and communities may refuse it when you sign in with this account. You may have used this identity with a different email before. Try that one. If that doesn’t work, contact support.`,
  ),
  invalid_service: fixed(
    () =>
      msg`Buzz couldn’t verify Builderlab’s backup service, so your key wasn’t sent.`,
  ),
  refused: fixed(() => msg`Builderlab refused this backup.`),
  unreachable: retry(
    () => msg`Couldn’t reach Builderlab to back up your key.`,
    () =>
      msg`Couldn’t reach Builderlab to back up your key. Check your connection and try again.`,
  ),
  // A retry re-sends the same encrypted bytes, which kgoose treats as stored.
  unconfirmed: retry(
    () => msg`Builderlab couldn’t confirm your backup.`,
    () => msg`Builderlab couldn’t confirm your backup. Try again.`,
  ),
  storage: retry(
    () => msg`Buzz couldn’t save backup progress on this device.`,
    () => msg`Buzz couldn’t save backup progress on this device. Try again.`,
  ),
  unknown: fixed(() => msg`Your key wasn’t backed up.`),
} as const satisfies Record<
  string,
  Readonly<{
    cause?: MessageDescriptor;
    message: MessageDescriptor;
    retryable: boolean;
  }>
>;

export type BackupFailureKind = keyof typeof BACKUP_FAILURES;

export const isBackupFailureKind = (
  value: unknown,
): value is BackupFailureKind =>
  typeof value === "string" && Object.hasOwn(BACKUP_FAILURES, value);
