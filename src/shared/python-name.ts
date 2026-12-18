/** PyPI's normal form of a library's name (PEP 503): lowercase, every run of `-`, `_` and `.` one `-`. */
export const normalName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');
