import { type FreePlan, type InitOffer, storageSize } from "@velloo/protocol";
import { vellooCommand } from "@velloo/renderer/velloo-command";

/**
 * What an agent tells someone who isn't signed in. Signing in and signing up
 * are the same step: the page the device flow opens does both, which is the
 * part nobody guesses from the words "log in".
 */
export function askToSignIn(): string {
  return `Ask the user to sign in from the canvas, or to run \`${vellooCommand("login")}\`: the page it opens can also create a free account. Creating it, accepting the terms and approving the sign-in are theirs to do.`;
}

/**
 * What a free Velloo Cloud account includes, a sentence each. The amounts are
 * the cloud's (`GET /v1/auth/config`); one it doesn't send is left unsaid
 * rather than guessed.
 */
export function freeAccountFacts(status: {
  freePlan?: FreePlan | undefined;
  initOffer?: InitOffer | undefined;
}): string[] {
  const { shareLinks, storageBytes, linkDays } = status.freePlan ?? {};
  const facts: string[] = [];
  if (shareLinks) facts.push(`${shareLinks} live share ${shareLinks === 1 ? "link" : "links"}`);
  if (storageBytes) facts.push(`${storageSize(storageBytes)} of storage`);
  if (linkDays) facts.push(`A link lives ${linkDays} days after its last publish`);
  facts.push("Links are public: private and password-protected ones need a paid plan");
  if (status.initOffer) facts.push(`${status.initOffer.title}: ${status.initOffer.body}`);
  return facts;
}
