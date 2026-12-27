import { readView, writeView } from "../../shared/view-state";

const coveredJoinKey = "communities-covered-join.v1";

/** Records that this device's join of the community in `scope` published the
 * member's first profile there while the hosted sign-in `signIn` covered it. */
export const recordCoveredJoin = (scope: string, signIn: string) =>
  writeView(scope, coveredJoinKey, { signIn });

/** The hosted sign-in that this device's fresh join of `scope` completed
 * under; undefined for a community restored, joined before, or joined
 * without a covering sign-in. */
export function coveredJoinSignIn(scope: string): string | undefined {
  const value = readView<unknown>(scope, coveredJoinKey, null);
  return value &&
    typeof value === "object" &&
    "signIn" in value &&
    typeof value.signIn === "string"
    ? value.signIn
    : undefined;
}
