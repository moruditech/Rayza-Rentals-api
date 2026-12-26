/**
 * The only way to import the cipher classes. The dependency-cruiser rule "encryption-placement"
 * allows this file to be imported only from modules/<name>/infra/ (Architecture 3.3, Section 11).
 */
export { FieldCipher, type SealContext } from './field-cipher.js';
export { BlobCipher } from './blob-cipher.js';
export { BlindIndex } from './blind-index.js';
export {
  NameTokenIndex,
  nameMatchesQuery,
  MIN_QUERY_LETTERS,
  type NameQuery,
} from './name-token-index.js';
