import { EventEmitter } from 'node:events';
import { currentTenant } from './tenant.js';

// Bus event di memori untuk update realtime (Server-Sent Events).
// Cukup untuk satu proses backend; kalau nanti backend dijalankan lebih dari satu instance,
// ganti dengan Postgres LISTEN/NOTIFY.
const bus = new EventEmitter();
bus.setMaxListeners(100);

// type: 'kitchen:new' (pesanan baru masuk dapur), 'bill:changed' (bill dibuat/diubah/dibayar/status dapur)
// Mode coba gratis: event hanya diteruskan ke layar milik pendaftar yang sama (schema sama).
export const publish = (type, data = {}) =>
    bus.emit('event', { type, data, at: new Date().toISOString(), tenant: currentTenant()?.schema });

export const subscribe = (fn) => {
    const tenant = currentTenant()?.schema;
    const handler = (event) => {
        if (event.tenant === tenant) fn(event);
    };
    bus.on('event', handler);
    return () => bus.off('event', handler);
};
