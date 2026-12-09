/** A CSS time, as a motion token computes, in milliseconds: built CSS writes
 * `220ms` as `.22s`. `NaN` when the value is not a time. */
export const milliseconds = (value: string) =>
  value.endsWith("ms")
    ? Number.parseFloat(value)
    : value.endsWith("s")
      ? Number.parseFloat(value) * 1000
      : Number.NaN;
