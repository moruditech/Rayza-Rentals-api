import type {
  Inclusion,
  RoomType,
  SharingArrangement,
  VisitItemDto,
  VisitItemKind,
  VisitResult,
} from '../../../shared/index.js';

/** The parts of a listing an inspection is compared with. */
export interface ListedRoom {
  propertyId: string;
  areaName: string;
  address: string;
  roomType: RoomType | null;
  rentCents: number | null;
  depositCents: number | null;
  inclusions: Inclusion[];
  otherInclusions: string[];
  sharing: SharingArrangement | null;
  rules: string[];
  photos: Array<{ id: string }>;
}

export interface Check {
  result: VisitResult;
  note: string;
  /** What the listing said when this was checked. A different value voids the check. */
  value: string;
}

export interface ListedItem {
  key: string;
  kind: VisitItemKind;
  value: string;
  text: string | null;
  cents: number | null;
  roomType: RoomType | null;
  sharing: SharingArrangement | null;
  inclusion: Inclusion | null;
}

export const MIN_PHOTOS = 3;

const item = (kind: VisitItemKind, value: unknown, rest: Partial<ListedItem> = {}): ListedItem => ({
  key: kind,
  kind,
  value: JSON.stringify(value),
  text: null,
  cents: null,
  roomType: null,
  sharing: null,
  inclusion: null,
  ...rest,
});

const photoIds = (room: ListedRoom): string[] => room.photos.map((photo) => photo.id).sort();

export function listedItems(room: ListedRoom): ListedItem[] {
  return [
    item('address', [room.propertyId, room.address, room.areaName], {
      text: `${room.address}, ${room.areaName}`,
    }),
    item('room_type', room.roomType, { roomType: room.roomType }),
    item('sharing', room.sharing, { sharing: room.sharing }),
    item('rent', room.rentCents, { cents: room.rentCents }),
    item('deposit', room.depositCents, { cents: room.depositCents }),
    ...room.inclusions.map((inclusion) =>
      item('included', inclusion, { key: `included:${inclusion}`, inclusion }),
    ),
    ...room.otherInclusions.map((text) => item('included', text, { key: `other:${text}`, text })),
    item('photos', photoIds(room)),
    ...(room.rules.length === 0
      ? []
      : [item('rules', room.rules, { text: room.rules.join('; ') })]),
  ];
}

export function checklist(room: ListedRoom, checks: Record<string, Check>): VisitItemDto[] {
  return listedItems(room).map(({ value, ...listed }) => {
    const check = Object.hasOwn(checks, listed.key) ? checks[listed.key] : undefined;
    const current = check !== undefined && check.value === value;
    return {
      ...listed,
      result: current ? check.result : null,
      note: check?.note ?? '',
      changed: check !== undefined && !current,
    };
  });
}

export type Missing = 'room_type' | 'rent' | 'sharing' | 'photos';

/** What a room must have before it can carry the badge. */
export function missingFrom(room: ListedRoom): Missing[] {
  return [
    ...(room.roomType === null ? (['room_type'] as const) : []),
    ...(room.rentCents === null ? (['rent'] as const) : []),
    ...(room.sharing === null ? (['sharing'] as const) : []),
    ...(room.photos.length < MIN_PHOTOS ? (['photos'] as const) : []),
  ];
}

/** A change to any of these takes the badge away. Rent, deposit, rules and photo order do not. */
export function badgeKeys(room: ListedRoom): string {
  return JSON.stringify([
    room.propertyId,
    room.address,
    room.areaName,
    room.roomType,
    room.sharing,
    [...room.inclusions].sort(),
    [...room.otherInclusions].sort(),
    photoIds(room),
  ]);
}

/** True once everything the agent marked as different has been changed on the listing. */
export function differencesAddressed(room: ListedRoom, checks: Record<string, Check>): boolean {
  const values = new Map(listedItems(room).map((listed) => [listed.key, listed.value]));
  return Object.entries(checks)
    .filter(([, check]) => check.result === 'differs')
    .every(([key, check]) => values.get(key) !== check.value);
}

/** 12 months after the visit. */
export function badgeEnds(visitedAt: Date): Date {
  const end = new Date(visitedAt.getTime());
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  return end;
}

/** One line of the list a landlord is emailed. */
export function itemName(listed: Pick<VisitItemDto, 'kind' | 'text' | 'inclusion'>): string {
  if (listed.kind === 'included') {
    return `Included: ${listed.text ?? (listed.inclusion ?? '').replaceAll('_', ' ')}`;
  }
  const names: Record<Exclude<VisitItemKind, 'included'>, string> = {
    address: 'Address',
    room_type: 'Room type',
    sharing: 'Sharing',
    rent: 'Rent',
    deposit: 'Deposit',
    photos: 'Photos',
    rules: 'House rules',
  };
  return names[listed.kind];
}
