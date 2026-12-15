/**
 * The dev gallery's sample pictures. Imported as URLs so Vite bundles them only into what imports
 * them: the gallery, which production builds leave out, so none of them ship.
 */
import avatarJonah from './avatar-jonah.svg?url';
import avatarPriya from './avatar-priya.svg?url';
import garden from './garden.svg?url';
import lights from './lights.svg?url';
import park from './park.svg?url';
import river from './river.svg?url';
import run from './run.svg?url';
import seedlings from './seedlings.svg?url';

export const FIXTURE_IMAGES: Readonly<Record<string, string>> = {
  'avatar-jonah': avatarJonah,
  'avatar-priya': avatarPriya,
  garden,
  lights,
  park,
  river,
  run,
  seedlings,
};

/** A sample picture by name (`park`, `avatar-priya`, …). */
export const fx = (name: string): string => FIXTURE_IMAGES[name] ?? park;
