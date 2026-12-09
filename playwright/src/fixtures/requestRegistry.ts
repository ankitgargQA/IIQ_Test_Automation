import { ActorFactory } from './actors';

/** Remembers requests created during a test so they can be cancelled afterwards (shared-env hygiene). */
export class RequestRegistry {
  private readonly created: { requestId: string; username: string }[] = [];

  track(requestId: string, username: string): void {
    this.created.push({ requestId, username });
  }

  get ids(): string[] {
    return this.created.map((c) => c.requestId);
  }

  /** Cancels still-pending requests. Failures are swallowed so cleanup never fails a test. */
  async cleanup(actors: ActorFactory): Promise<void> {
    for (const { requestId, username } of this.created) {
      try {
        const actor = await actors.as(username);
        await actor.pages.trackRequests.cancelIfPending(requestId);
      } catch {
        /* best effort */
      }
    }
  }
}
