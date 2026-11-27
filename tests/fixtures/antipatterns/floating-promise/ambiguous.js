// Fixture (XLAP-012): async-ness can't be resolved, so no finding.
import { sendMail } from './mailer.js';

export function notify(user, client, api) {
  sendMail(user); // another file's function: not resolved here
  client.save(user); // the receiver's type is unknown
  api.fetch(user); // not the global fetch
  this.refresh(); // `this` outside a class
  user.onSaved?.(user);
}

export function shadowed(fetch, save) {
  fetch('/x'); // a parameter, not the global
  save();
}

export class Child extends Base {
  update() {
    this.inherited(); // defined in another class
  }
}

async function first() {}
let later = async () => {};

export function useLater() {
  later(); // a let binding may be reassigned
  const alias = first;
  alias(); // not followed through an alias
}

later = () => {};
