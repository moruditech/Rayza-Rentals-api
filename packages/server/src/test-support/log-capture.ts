export interface LogCapture {
  write: (line: string) => void;
  lines: () => Array<Record<string, unknown>>;
  /** Everything written, as one string, for "nothing sensitive was logged" checks. */
  text: () => string;
}

export function captureLogs(): LogCapture {
  const raw: string[] = [];
  return {
    write: (line) => {
      raw.push(line);
    },
    lines: () => raw.map((line) => JSON.parse(line) as Record<string, unknown>),
    text: () => raw.join('\n'),
  };
}
