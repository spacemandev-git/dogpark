/** Native alerts for yes/no questions: they are what screen-reader users expect, on both platforms. */

import { Dialogs } from '@nativescript/core';

export async function confirm(title: string, message: string, okText: string, cancelText = 'Cancel'): Promise<boolean> {
  return (await Dialogs.confirm({ title, message, okButtonText: okText, cancelButtonText: cancelText })) === true;
}

/** A question with two ways to go ahead (`ok` and `other`, the neutral button) and a way out. */
export async function choose(title: string, message: string, okText: string, otherText: string, cancelText = 'Cancel'): Promise<'ok' | 'other' | 'cancel'> {
  const answer: boolean | undefined = await Dialogs.confirm({ title, message, okButtonText: okText, neutralButtonText: otherText, cancelButtonText: cancelText });
  return answer === true ? 'ok' : answer === undefined ? 'other' : 'cancel';
}
