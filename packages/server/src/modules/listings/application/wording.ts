/** Plain English wording shared by messages and page tags. */
export const roomLabel = (roomType: string | null): string => {
  const text = (roomType ?? 'room').replaceAll('_', ' ');
  return /room|flat/i.test(text) ? text : `${text} room`;
};

export const rand = (cents: number): string =>
  `R${(cents / 100).toLocaleString('en-ZA', { minimumFractionDigits: cents % 100 === 0 ? 0 : 2 })}`.replace(
    /\u00a0/g,
    ' ',
  );
