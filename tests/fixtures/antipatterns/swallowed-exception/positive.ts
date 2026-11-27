// error-handling/swallowed-exception (TypeScript): every handler listed in expected.json fires.
import { mailer } from './mailer';

export async function notify(user: { email: string }): Promise<void> {
  try {
    await mailer.send(user.email);
  } catch (err: unknown) {}
}
