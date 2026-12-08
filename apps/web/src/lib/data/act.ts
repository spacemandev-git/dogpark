/** Runs an action a person started and tells them how it went, so a failure is never silent. */
import { messageOf } from '../errors.ts';
import { toasts } from '../ui/toast.svelte.ts';

/** Answers the action's result, or undefined after showing why it failed. */
export async function act<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const result = await work();
    if (done) toasts.show(done, 'success');
    return result;
  } catch (error) {
    toasts.show(messageOf(error), 'danger', 7000);
    return undefined;
  }
}
