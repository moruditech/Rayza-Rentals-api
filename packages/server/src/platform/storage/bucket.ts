export interface PutOptions {
  readonly contentType: string;
  /** For public images: long cache lifetimes (Detailed Design 3.3). */
  readonly cacheControl?: string;
}

export interface ObjectBucket {
  put(key: string, body: Buffer, options: PutOptions): Promise<void>;
  /** Throws AppError NOT_FOUND if the object does not exist. */
  get(key: string): Promise<Buffer>;
  /** Succeeds if the object is already gone. */
  delete(key: string): Promise<void>;
}
