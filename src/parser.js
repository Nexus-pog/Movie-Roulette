import fs from 'node:fs';

const PART_TYPE_MAP = {
  1: 'movie',
  2: 'tv',
  3: 'anime_series',
  4: 'anime_movie',
  5: 'other',
  6: 'movie',
  7: 'tv',
  8: 'anime_series',
  9: 'anime_movie',
  10: 'movie',
  11: 'tv',
  12: 'movie',
  13: 'movie',
  14: 'tv',
  15: 'anime_series',
};

function resolveItemType(partNumber, subcategory) {
  if (partNumber === 15) {
    return /anime\s+movies?/i.test(subcategory) ? 'anime_movie' : 'anime_series';
  }
  return PART_TYPE_MAP[partNumber] ?? 'other';
}

const PART_RE = /^PART\s+(\d+):\s+(.+?)\s*\(\d+\)\s*$/;
const SUBCATEGORY_RE = /^\[(.+)\]$/;
const ENTRY_RE = /^(\d{3})\.\s+(.+?)\s+\(([^()]+)\)\s+\|\s+(.+)$/;

/**
 * Parse the read-only recommendations list into structured media entries.
 * @param {string} filePath
 * @returns {{ items: Array<object>, parts: string[], subcategories: string[] }}
 */
export function parseRecommendations(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  const items = [];
  const parts = [];
  const subcategories = [];

  let currentPartNumber = 0;
  let currentPartName = '';
  let currentSubcategory = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    const partMatch = line.match(PART_RE);
    if (partMatch) {
      currentPartNumber = Number(partMatch[1]);
      currentPartName = `PART ${currentPartNumber}: ${partMatch[2].trim()}`;
      if (!parts.includes(currentPartName)) parts.push(currentPartName);
      continue;
    }

    const subMatch = line.match(SUBCATEGORY_RE);
    if (subMatch) {
      currentSubcategory = subMatch[1].trim();
      if (!subcategories.includes(currentSubcategory)) subcategories.push(currentSubcategory);
      continue;
    }

    const entryMatch = line.match(ENTRY_RE);
    if (entryMatch) {
      const [, id, title, year, language] = entryMatch;
      let synopsis = '';
      if (i + 1 < lines.length) {
        const nextLine = lines[i + 1].trim();
        if (nextLine && !ENTRY_RE.test(nextLine) && !SUBCATEGORY_RE.test(nextLine) && !PART_RE.test(nextLine)) {
          synopsis = nextLine;
          i += 1;
        }
      }

      items.push({
        id,
        num: Number(id),
        title: title.trim(),
        year: year.trim(),
        language: language.trim(),
        synopsis,
        tier: currentPartNumber <= 5 ? 'underrated' : 'essential',
        type: resolveItemType(currentPartNumber, currentSubcategory),
        part: currentPartName,
        subcategory: currentSubcategory,
      });
    }
  }

  return { items, parts, subcategories };
}
