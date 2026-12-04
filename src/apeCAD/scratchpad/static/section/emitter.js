// The section client's events (client API 5, feature "engine"; ADR 0043, Proposed (prototype)).
// `on(type, fn)` returns the function that stops listening; an unknown event name is refused by
// name, so a host typo fails at once instead of never firing. A listener that throws does not
// stop the client or the other listeners: its error is rethrown on a microtask.
// No DOM, no module-scope state.

export const EVENTS = Object.freeze([
  "prompt", "command", "cursor", "view", "drafting", "message", "transaction", "contextmenu",
  "selection", // feature "selection" (ADR 0043 Errata 2): fires only with `create`'s `selection: true`
]);

export function createEmitter(names = EVENTS) {
  const known = new Set(names);
  const listeners = new Map(names.map((n) => [n, new Set()]));
  const check = (type) => {
    if (!known.has(type)) throw new Error(`APECADSection.on: unknown event ${JSON.stringify(type)}, expected one of ${names.join(", ")}`);
  };
  return {
    on(type, fn) {
      check(type);
      if (typeof fn !== "function") throw new Error(`APECADSection.on(${JSON.stringify(type)}): the listener must be a function`);
      const set = listeners.get(type);
      set.add(fn);
      return () => { set.delete(fn); };
    },
    emit(type, payload) {
      check(type);
      for (const fn of [...listeners.get(type)]) {
        try { fn(payload); } catch (err) { queueMicrotask(() => { throw err; }); }
      }
    },
    has: (type) => (listeners.get(type)?.size ?? 0) > 0,
    clear() { for (const set of listeners.values()) set.clear(); },
  };
}
