/** The live `LocationKit`: the social client records a shared location; `here` only asks the device. */

import type { LocationKit } from '../location.ts';
import { social, platform } from './client.ts';

export const locationKit: LocationKit = {
  share: () => social.session.shareLocation(),
  async here() {
    const permission = await platform.location.permission();
    // A refused browser never asks again, so asking would only fail without a word.
    if (permission === 'denied') return 'denied';
    if (permission === 'unsupported') return 'unavailable';
    const point = await platform.location.current({ fresh: true });
    if (point) return point;
    return (await platform.location.permission()) === 'denied' ? 'denied' : 'unavailable';
  },
};
