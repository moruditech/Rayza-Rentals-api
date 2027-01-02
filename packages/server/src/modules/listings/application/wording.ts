import type { RoomType } from '../../../shared/index.js';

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

const ROOM_TYPE_NAMES: Record<RoomType, string> = {
  single_room: 'Single room',
  bachelor_flat: 'Bachelor flat',
  shared_room: 'Shared room',
  room_with_bathroom: 'Room with bathroom',
};

/** "Single room in Klarinet". */
export const roomName = (roomType: RoomType | null, areaName: string): string =>
  `${roomType === null ? 'Room' : ROOM_TYPE_NAMES[roomType]} in ${areaName}`;
