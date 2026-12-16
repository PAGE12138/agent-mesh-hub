export class RunRegistry {
  private readonly controllers = new Map<string, Set<AbortController>>();
  private readonly delegations = new Map<string, { ctrl: AbortController; conversationId: string }>();

  register(conversationId: string, ctrl: AbortController) {
    let set = this.controllers.get(conversationId);
    if (!set) {
      set = new Set();
      this.controllers.set(conversationId, set);
    }
    set.add(ctrl);
  }

  unregister(conversationId: string, ctrl: AbortController) {
    const set = this.controllers.get(conversationId);
    if (!set) return;
    set.delete(ctrl);
    if (set.size === 0) this.controllers.delete(conversationId);
  }

  registerDelegation(delegationId: string, conversationId: string, ctrl: AbortController) {
    this.register(conversationId, ctrl);
    this.delegations.set(delegationId, { ctrl, conversationId });
  }

  unregisterDelegation(delegationId: string) {
    const entry = this.delegations.get(delegationId);
    if (!entry) return;
    this.delegations.delete(delegationId);
    this.unregister(entry.conversationId, entry.ctrl);
  }

  abortDelegation(delegationId: string): boolean {
    const entry = this.delegations.get(delegationId);
    if (!entry) return false;
    entry.ctrl.abort();
    this.delegations.delete(delegationId);
    this.unregister(entry.conversationId, entry.ctrl);
    return true;
  }

  abortAll(conversationId: string) {
    const set = this.controllers.get(conversationId);
    if (!set) return;
    for (const ctrl of Array.from(set)) {
      ctrl.abort();
    }
    this.controllers.delete(conversationId);
    for (const [did, entry] of this.delegations.entries()) {
      if (entry.conversationId === conversationId) {
        this.delegations.delete(did);
      }
    }
  }

  abortAllRuns(): number {
    let count = 0;
    for (const set of this.controllers.values()) {
      for (const ctrl of Array.from(set)) {
        ctrl.abort();
        count++;
      }
    }
    this.controllers.clear();
    this.delegations.clear();
    return count;
  }
}

export const runRegistry = new RunRegistry();
