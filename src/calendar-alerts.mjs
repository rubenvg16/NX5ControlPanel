const titles = {
  created: 'Evento creado',
  updated: 'Evento actualizado',
  cancelled: 'Evento cancelado',
};

export function createCalendarAlerts({ bus, invited, notifications, log }) {
  // publish returns the same object seen by subscribers. Keep private targeting
  // separate even when another server shares the bus or publishes recursively.
  const audiences = new WeakMap();

  function publish(change, operation, { participants, title }) {
    const audience = new Set();
    for (const email of participants) {
      if (email === change.actor || !invited.has(email)) continue;
      try {
        if (notifications.alertsFor(email).calendar) audience.add(email);
      } catch {
        log('Calendar preference unavailable');
      }
    }
    const event = bus.publish(change);
    if (event && typeof event === 'object') audiences.set(event, audience);
    for (const email of audience) {
      try {
        notifications.sendTo(email, { title: titles[operation], body: title, url: '/#calendar' });
      } catch {
        log('Calendar notification failed');
      }
    }
  }

  function forward(event, email, write) {
    if (event.action !== 'calendar_changed') return write('change', event);
    // Let synchronous publish finish associating the committed audience first.
    queueMicrotask(() => {
      const notify = audiences.get(event)?.has(email);
      try {
        write('change', notify ? { ...event, noticeForMe: true } : event);
      } catch {
        // Deferred writes run outside the bus's subscriber error boundary.
        log('Calendar refresh failed');
      }
    });
  }

  return { publish, forward };
}
