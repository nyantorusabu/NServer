// Shared canonical text for queries, Map indexing and deterministic mixed-catalog ordering.
export const normalizeMapText=value=>value.normalize('NFKC').toLowerCase().trim();
