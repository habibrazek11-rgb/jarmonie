// Chargé avant l'application pendant les tests : coupe Internet. Seule la boucle locale reste joignable.
const net = require('node:net');
const { appendFileSync } = require('node:fs');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = (o && typeof o === 'object' ? o.host : null) ?? 'localhost';
  if (!(o && o.path) && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    appendFileSync(process.env.JM_NET_LOG, `${host}\n`);
    process.nextTick(() => this.destroy(new Error('Internet coupé (test)')));
    return this;
  }
  return connect.apply(this, args);
};
