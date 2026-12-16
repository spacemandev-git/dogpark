/** Countries' names for people to read, from the two letters the server keeps (`ZZ`: it cannot tell). */

const names = new Intl.DisplayNames('en', { type: 'region' });

/** "India", or "an unknown country". */
export const countryName = (code: string | null): string => (code && code !== 'ZZ' ? (names.of(code) ?? code) : 'an unknown country');
