/**
 * Phone numbers are stored in E.164. Nigerian numbers are checked against the
 * national format (11 digits starting 07, 08 or 09, i.e. +234 7/8/9 then 9
 * digits); other countries only get a generic E.164 check.
 */
const NIGERIA = /^(?:\+?234|0)([789]\d{9})$/;
const E164 = /^\+[1-9]\d{7,14}$/;

export function normalisePhone(country: string, input: string): string | null {
  const compact = input.replace(/[\s()-]/g, '');
  if (country === 'NG') {
    const m = NIGERIA.exec(compact);
    return m ? `+234${m[1]}` : null;
  }
  return E164.test(compact) ? compact : null;
}
