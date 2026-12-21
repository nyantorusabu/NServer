// Concrete H06/H07 adapter for the reviewed versioned catalog index. Pass the
// same Ne:Server SQLite connection to the catalog and rank store, never a user
// database. The catalog still owns approval, source bytes and revocation.
export function catalogPublishedRankSource(database) {
  const check=database.prepare(`SELECT 1 AS ok FROM items i
    JOIN work_versions v ON v.item_id=i.id
    JOIN item_maps m ON m.item=i.id AND m.ordinal=?
    WHERE v.root_id=? AND i.version=? AND i.kind='map' AND i.status='published'
      AND v.published_at IS NOT NULL AND i.format=? AND i.digest=? AND m.map_hash=?`);
  return s=>!!check.get(s.ordinal,s.itemId,s.itemVersion,s.format,s.assetRevision,s.mapHash);
}
