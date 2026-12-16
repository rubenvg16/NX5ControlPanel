/** Small in-process event bus shared by the task store, resources and the event stream. */
export function createEventBus() {
  const listeners = new Set();
  let lastId = 0;
  return {
    /** Assigns the next increasing id (and `at` when missing), notifies every subscriber and returns the event. */
    publish(event) {
      const full = { id: ++lastId, ...event, at: event.at ?? new Date().toISOString() };
      full.id = lastId;
      for (const listener of [...listeners]) {
        try {
          listener(full);
        } catch {
          // One failing subscriber must not affect the mutation or the other subscribers.
        }
      }
      return full;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscriberCount: () => listeners.size,
  };
}

export const defaultBus = createEventBus();
export const publish = event => defaultBus.publish(event);
export const subscribe = listener => defaultBus.subscribe(listener);
